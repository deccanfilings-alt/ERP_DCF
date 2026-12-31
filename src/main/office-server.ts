// Office files, office PC side (an owner turns it on from the tray: Office
// server -> Share this PC's folders). Keeps the list of shared folders
// (their paths never leave this PC), waits at the CRM for laptops asking to
// connect, answers them through a hidden window that holds the WebRTC
// connections, serves their requests (office-host.ts) and sends the file log.
// See the CRM's docs/office-files.md.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { BrowserWindow, app, dialog, ipcMain, powerSaveBlocker, type IpcMainEvent } from "electron";
import { officeCall } from "./crm";
import { HostSession, type LogLine } from "./office-host";
import type { FolderInfo } from "../shared/office-protocol";

interface SharedFolder {
  id: string;
  name: string;
  path: string;
}

interface Config {
  serverId: string;
  folders: SharedFolder[];
}

interface Live {
  host: HostSession;
  userName: string;
  deviceName: string;
  opened: boolean;
  logs: LogLine[];
  startedAt: number;
}

export interface OfficeServerStatus {
  /** The office server runs on Windows PCs only. */
  supported: boolean;
  on: boolean;
  online: boolean;
  folders: { id: string; name: string; path: string }[];
  connected: { userName: string; deviceName: string }[];
  error: string | null;
}

const configPath = () => path.join(app.getPath("userData"), "office-server.json");
const OPEN_WITHIN_MS = 60_000;

let config: Config | null = null;
let running = false;
let online = false;
let lastError: string | null = null;
let hostWin: BrowserWindow | null = null;
let blocker: number | null = null;
let ice: unknown[] = [];
let iceAt = 0;
let logTimer: NodeJS.Timeout | null = null;
const sessions = new Map<string, Live>();
let onChange: () => void = () => undefined;

function save(): void {
  if (!config) {
    fs.rmSync(configPath(), { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(config, null, 2));
}

function load(): Config | null {
  try {
    const c = JSON.parse(fs.readFileSync(configPath(), "utf8")) as Config;
    return typeof c.serverId === "string" && Array.isArray(c.folders) ? c : null;
  } catch {
    return null;
  }
}

export function officeServerStatus(): OfficeServerStatus {
  return {
    supported: process.platform === "win32",
    on: Boolean(config),
    online: running && online,
    folders: (config?.folders ?? []).map((f) => ({ id: f.id, name: f.name, path: f.path })),
    connected: Array.from(sessions.values())
      .filter((s) => s.opened)
      .map((s) => ({ userName: s.userName, deviceName: s.deviceName })),
    error: lastError,
  };
}

async function errorText(res: Response, fallback: string): Promise<string> {
  const b = (await res.json().catch(() => null)) as { error?: string } | null;
  return b?.error || `${fallback} (HTTP ${res.status})`;
}

// ---- turning it on and off -------------------------------------------------

/** Called whenever sharing changes (the tray menu and the Office files window redraw). */
export function onOfficeServerChange(fn: () => void): void {
  onChange = fn;
}

/** On start-up: carry on sharing if this PC was the office server. */
export function resumeOfficeServer(): void {
  config = load();
  if (config) start();
}

export async function turnOnOfficeServer(): Promise<void> {
  if (process.platform !== "win32") throw new Error("The office server runs on a Windows PC. Use this Mac to open the files.");
  const res = await officeCall("/api/workspace/office/server", {
    method: "POST",
    body: JSON.stringify({ name: os.hostname().slice(0, 100) }),
  });
  if (!res.ok) throw new Error(await errorText(res, "Couldn't make this PC the office server"));
  const { server_id } = (await res.json()) as { server_id: string };
  config = { serverId: server_id, folders: config?.serverId === server_id ? config.folders : [] };
  save();
  await syncFolders();
  start();
  onChange();
}

export async function turnOffOfficeServer(): Promise<void> {
  if (!config) return;
  await officeCall("/api/workspace/office/server", { method: "DELETE" }).catch(() => undefined);
  stop();
  config = null;
  save();
  onChange();
}

/** Folders nobody should share: a whole drive's system parts, Windows, programs. */
function badFolder(p: string): string | null {
  const n = path.resolve(p).toLowerCase();
  const sys = [process.env.SystemRoot, process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.ProgramData]
    .filter(Boolean)
    .map((x) => path.resolve(x!).toLowerCase());
  if (/^[a-z]:\\?$/.test(n) && n.startsWith((process.env.SystemDrive || "C:").toLowerCase())) return "Don't share the whole C: drive. Pick a folder.";
  if (sys.some((s) => n === s || n.startsWith(`${s}\\`))) return "That's a Windows system folder.";
  if (n === path.resolve(os.homedir()).toLowerCase()) return "Pick a folder inside your user folder, not the whole of it.";
  return null;
}

export async function addSharedFolder(parent?: BrowserWindow): Promise<string | null> {
  if (!config) return null;
  const pick = parent
    ? await dialog.showOpenDialog(parent, { title: "Share a folder with staff", properties: ["openDirectory"] })
    : await dialog.showOpenDialog({ title: "Share a folder with staff", properties: ["openDirectory"] });
  if (pick.canceled || !pick.filePaths[0]) return null;
  const p = pick.filePaths[0];
  const bad = badFolder(p);
  if (bad) throw new Error(bad);
  if (config.folders.some((f) => path.resolve(f.path).toLowerCase() === path.resolve(p).toLowerCase())) {
    throw new Error("That folder is already shared.");
  }
  let name = path.basename(p) || `${p.slice(0, 1).toUpperCase()} drive`;
  const taken = new Set(config.folders.map((f) => f.name.toLowerCase()));
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${path.basename(p) || "Folder"} (${i})`;
  config.folders.push({ id: "", name, path: p });
  try {
    await syncFolders();
  } catch (e) {
    config.folders = config.folders.filter((f) => f.id);
    throw e;
  }
  onChange();
  return name;
}

export async function removeSharedFolder(id: string): Promise<void> {
  if (!config) return;
  config.folders = config.folders.filter((f) => f.id !== id);
  await syncFolders();
  for (const s of sessions.values()) s.host.setFolders(s.host.visibleFolders().filter((f) => f.id !== id));
  onChange();
}

/** Send the folder names to the CRM (the full list); keep the ids it gives. */
async function syncFolders(): Promise<void> {
  if (!config) return;
  const res = await officeCall("/api/workspace/office/server", {
    method: "PUT",
    body: JSON.stringify({ folders: config.folders.map((f) => ({ id: f.id || undefined, name: f.name })) }),
  });
  if (!res.ok) throw new Error(await errorText(res, "Couldn't save the shared folders"));
  const { folders } = (await res.json()) as { folders: { id: string; name: string }[] };
  config.folders = config.folders.map((f, i) => ({ ...f, id: folders[i]?.id ?? f.id }));
  save();
}

// ---- running ---------------------------------------------------------------

function start(): void {
  if (running) return;
  running = true;
  lastError = null;
  // Keep the PC from sleeping while it shares (the screen may still turn off).
  if (blocker === null) blocker = powerSaveBlocker.start("prevent-app-suspension");
  ensureHostWindow();
  logTimer = setInterval(() => void flushLogs(), 10_000);
  void loop();
}

function stop(): void {
  running = false;
  online = false;
  for (const id of Array.from(sessions.keys())) drop(id, "The office PC stopped sharing.");
  if (blocker !== null) {
    powerSaveBlocker.stop(blocker);
    blocker = null;
  }
  if (logTimer) clearInterval(logTimer);
  logTimer = null;
  hostWin?.destroy();
  hostWin = null;
}

export function stopOfficeServerForQuit(): void {
  void flushLogs();
  running = false;
  for (const s of sessions.values()) void s.host.close();
  sessions.clear();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function refreshIce(): Promise<void> {
  if (Date.now() - iceAt < 3600_000 && ice.length) return;
  const res = await officeCall("/api/workspace/office").catch(() => null);
  if (!res?.ok) return;
  const body = (await res.json()) as { ice?: unknown[]; is_server?: boolean };
  if (body.ice?.length) {
    ice = body.ice;
    iceAt = Date.now();
  }
}

async function loop(): Promise<void> {
  while (running) {
    await refreshIce();
    let res: Response;
    try {
      res = await officeCall(`/api/workspace/office/server/wait?active=${Array.from(sessions.keys()).join(",")}`, {}, 45_000);
    } catch {
      setOnline(false, "No internet connection to the CRM.");
      await sleep(5000);
      continue;
    }
    if (!running) return;
    if (res.status === 401 || res.status === 403) {
      const msg = await errorText(res, "This PC can't share any more");
      stop();
      config = null;
      save();
      lastError = msg;
      onChange();
      return;
    }
    if (!res.ok) {
      setOnline(false, await errorText(res, "The CRM had a problem"));
      await sleep(5000);
      continue;
    }
    setOnline(true, null);
    const body = (await res.json()) as {
      sessions: { id: string; user_name: string; device_name: string; folders: FolderInfo[]; offer: string }[];
      live: Record<string, { folders: FolderInfo[] }>;
      ended: string[];
    };
    for (const id of body.ended) drop(id, "Your access to office files was removed.");
    for (const [id, l] of Object.entries(body.live)) {
      const s = sessions.get(id);
      if (!s) continue;
      const before = JSON.stringify(s.host.visibleFolders());
      s.host.setFolders(l.folders);
      if (JSON.stringify(s.host.visibleFolders()) !== before) toLaptop(id, JSON.stringify({ t: "folders", folders: s.host.visibleFolders() }));
    }
    for (const s of body.sessions) if (!sessions.has(s.id)) accept(s);
    // A laptop that never opened its connection: give up on it.
    for (const [id, s] of sessions) if (!s.opened && Date.now() - s.startedAt > OPEN_WITHIN_MS) drop(id, null);
  }
}

function setOnline(on: boolean, error: string | null): void {
  if (online === on && lastError === error) return;
  online = on;
  lastError = error;
  onChange();
}

function accept(s: { id: string; user_name: string; device_name: string; folders: FolderInfo[]; offer: string }): void {
  if (!config) return;
  const roots = new Map(config.folders.map((f) => [f.id, f.path]));
  const live: Live = {
    userName: s.user_name,
    deviceName: s.device_name,
    opened: false,
    logs: [],
    startedAt: Date.now(),
    host: new HostSession({
      roots,
      folders: s.folders,
      send: (data) => toLaptop(s.id, data),
      log: (line) => live.logs.push(line),
    }),
  };
  sessions.set(s.id, live);
  ensureHostWindow();
  hostWin!.webContents.send("office-host:offer", { sid: s.id, offer: s.offer, ice });
}

function toLaptop(sid: string, data: string | Uint8Array): void {
  hostWin?.webContents.send("office-host:out", { sid, data });
}

function drop(sid: string, reason: string | null): void {
  const s = sessions.get(sid);
  if (!s) return;
  if (reason) toLaptop(sid, JSON.stringify({ t: "bye", reason }));
  hostWin?.webContents.send("office-host:drop", { sid });
  void flushLogs(sid);
  void s.host.close();
  sessions.delete(sid);
  onChange();
}

async function flushLogs(only?: string): Promise<void> {
  for (const [sid, s] of sessions) {
    if (only && sid !== only) continue;
    if (!s.logs.length) continue;
    const entries = s.logs.splice(0, 100);
    const res = await officeCall("/api/workspace/office/log", {
      method: "POST",
      body: JSON.stringify({ session_id: sid, entries }),
    }).catch(() => null);
    if (!res?.ok) s.logs.unshift(...entries); // try again next time
  }
}

// ---- the hidden window that holds the connections ----------------------------

function ensureHostWindow(): void {
  if (hostWin && !hostWin.isDestroyed()) return;
  hostWin = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "office-preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  void hostWin.loadFile(path.join(__dirname, "..", "office", "server.html"));
  hostWin.on("closed", () => {
    hostWin = null;
  });
}

function fromHost(e: IpcMainEvent): boolean {
  return Boolean(hostWin && e.sender === hostWin.webContents);
}

export function wireOfficeServerIpc(): void {
  ipcMain.on("office-host:answer", (e, m: { sid: string; answer?: string; error?: string }) => {
    if (!fromHost(e)) return;
    void officeCall("/api/workspace/office/server/answer", {
      method: "POST",
      body: JSON.stringify(m.answer ? { session_id: m.sid, answer: m.answer } : { session_id: m.sid, refuse: true }),
    }).catch(() => undefined);
    if (!m.answer) drop(m.sid, null);
  });
  ipcMain.on("office-host:open", (e, m: { sid: string }) => {
    if (!fromHost(e)) return;
    const s = sessions.get(m.sid);
    if (!s) return;
    s.opened = true;
    toLaptop(m.sid, JSON.stringify({ t: "folders", folders: s.host.visibleFolders() }));
    onChange();
  });
  ipcMain.on("office-host:in", (e, m: { sid: string; data: string | Uint8Array | ArrayBuffer }) => {
    if (!fromHost(e)) return;
    void sessions.get(m.sid)?.host.onMessage(m.data);
  });
  ipcMain.on("office-host:closed", (e, m: { sid: string }) => {
    if (fromHost(e)) drop(m.sid, null);
  });
}
