// Office files, laptop side: the "Office files" window. The window holds the
// WebRTC connection to the office PC and speaks the protocol
// (src/office-ui/files-window.ts); main does what a web page can't: asks the
// CRM to connect, writes downloaded files, opens them, and reads uploads.

import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { BrowserWindow, app, dialog, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import { currentPairing, officeCall } from "./crm";
import { CHUNK, cleanFileName } from "../shared/office-protocol";
import { addSharedFolder, officeServerStatus, removeSharedFolder, turnOffOfficeServer, turnOnOfficeServer } from "./office-server";

/** The office PC's sharing changed: the window redraws its panel. */
export function officeServerChanged(): void {
  if (win && !win.isDestroyed()) win.webContents.send("office:host-changed", officeServerStatus());
}

async function tryIt(fn: () => Promise<unknown>): Promise<{ ok: boolean; error?: string; status: ReturnType<typeof officeServerStatus> }> {
  try {
    await fn();
    return { ok: true, status: officeServerStatus() };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), status: officeServerStatus() };
  }
}

let win: BrowserWindow | null = null;
let nextHandle = 1;
const saves = new Map<number, { fh: fsp.FileHandle; file: string; mode: "open" | "download"; viewOnly: boolean }>();
const uploads = new Map<string, { file: string; size: number }>();

/** Opened copies live here and are cleared when the app starts and quits. */
const openDir = () => path.join(app.getPath("temp"), "DF Workspace office files");

export function clearOpenedCopies(): void {
  try {
    for (const name of fs.readdirSync(openDir())) {
      const p = path.join(openDir(), name);
      // Read-only copies (view-only folders) need their flag cleared first.
      try {
        for (const f of fs.readdirSync(p)) fs.chmodSync(path.join(p, f), 0o666);
      } catch {
        /* not a folder */
      }
      fs.rmSync(p, { recursive: true, force: true });
    }
  } catch {
    /* nothing there, or a file still open in Excel: next time */
  }
}

export function openOfficeFiles(): void {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.focus();
    return;
  }
  win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 720,
    minHeight: 480,
    title: "Office files",
    autoHideMenuBar: true,
    backgroundColor: "#0f172a",
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "office-preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.setMenu(null);
  void win.loadFile(path.join(__dirname, "..", "office", "files.html"));
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.on("closed", () => {
    win = null;
    for (const s of saves.values()) void s.fh.close().catch(() => undefined);
    saves.clear();
    uploads.clear();
  });
}

function fromWin(e: IpcMainInvokeEvent): boolean {
  return Boolean(win && e.sender === win.webContents);
}

function handle(channel: string, fn: (arg: Record<string, unknown>) => unknown): void {
  ipcMain.handle(channel, async (e, arg) => {
    if (!fromWin(e)) throw new Error("not allowed");
    return fn((arg ?? {}) as Record<string, unknown>);
  });
}

async function json(res: Response): Promise<Record<string, unknown>> {
  return ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
}

export function wireOfficeClientIpc(): void {
  // ---- this PC as the office server (owners) -----------------------------------
  handle("office:host-status", async () => officeServerStatus());
  handle("office:host-start", async () =>
    tryIt(async () => {
      await turnOnOfficeServer();
      if (!officeServerStatus().folders.length) await addSharedFolder(win ?? undefined);
    }),
  );
  handle("office:host-add", async () => tryIt(() => addSharedFolder(win ?? undefined)));
  handle("office:host-remove", async ({ id }) => tryIt(() => removeSharedFolder(String(id))));
  handle("office:host-stop", async () => tryIt(() => turnOffOfficeServer()));

  handle("office:status", async () => {
    if (!currentPairing()) return { unpaired: true };
    try {
      const res = await officeCall("/api/workspace/office");
      const body = await json(res);
      if (res.status === 401) return { unpaired: true };
      if (!res.ok) return { error: (body.error as string) || `The CRM said ${res.status}`, ready: body.ready };
      return body;
    } catch {
      return { error: "No internet connection to the CRM." };
    }
  });

  handle("office:connect", async ({ offer }) => {
    const res = await officeCall("/api/workspace/office/sessions", { method: "POST", body: JSON.stringify({ offer }) });
    const body = await json(res);
    if (!res.ok) return { error: (body.error as string) || "Couldn't connect", ...body };
    const id = body.id as string;
    // Wait (up to about a minute) for the office PC's answer.
    for (let i = 0; i < 3; i++) {
      const r = await officeCall(`/api/workspace/office/sessions/${id}`, {}, 30_000).catch(() => null);
      if (!r?.ok) continue;
      const b = await json(r);
      if (b.answer) return { id, answer: b.answer };
      if (b.ended) return { error: "The office PC couldn't take the connection. Try again." };
    }
    await officeCall(`/api/workspace/office/sessions/${id}`, { method: "DELETE" }).catch(() => undefined);
    return { error: "The office PC didn't answer. It may be busy or its internet is slow. Try again." };
  });

  handle("office:keep", async ({ id }) => {
    const r = await officeCall(`/api/workspace/office/sessions/${String(id)}`, { method: "PATCH" }).catch(() => null);
    return { ok: Boolean(r?.ok), ended: r?.status === 410 || r?.status === 403 };
  });

  handle("office:end", async ({ id }) => {
    await officeCall(`/api/workspace/office/sessions/${String(id)}`, { method: "DELETE" }).catch(() => undefined);
    return { ok: true };
  });

  // ---- downloads: "open" (a copy in a temp folder, opened at once) or
  //      "download" (saved where the person chooses) ----------------------
  handle("office:save-start", async ({ name, mode, viewOnly }) => {
    const clean = cleanFileName(name) || "file";
    let file: string;
    if (mode === "download") {
      const pick = await dialog.showSaveDialog(win!, {
        title: "Save a copy",
        defaultPath: path.join(app.getPath("downloads"), clean),
      });
      if (pick.canceled || !pick.filePath) return { cancelled: true };
      file = pick.filePath;
    } else {
      const dir = path.join(openDir(), randomBytes(4).toString("hex"));
      await fsp.mkdir(dir, { recursive: true });
      file = path.join(dir, clean);
    }
    const fh = await fsp.open(file, "w");
    const h = nextHandle++;
    saves.set(h, { fh, file, mode: mode === "download" ? "download" : "open", viewOnly: viewOnly === true });
    return { handle: h };
  });

  handle("office:save-chunk", async ({ handle: h, offset, data }) => {
    const s = saves.get(Number(h));
    if (!s) throw new Error("closed");
    const buf = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
    await s.fh.write(buf, 0, buf.byteLength, Number(offset));
    return { ok: true };
  });

  handle("office:save-end", async ({ handle: h, ok }) => {
    const s = saves.get(Number(h));
    if (!s) return { ok: false };
    saves.delete(Number(h));
    await s.fh.close().catch(() => undefined);
    if (!ok) {
      await fsp.rm(s.file, { force: true }).catch(() => undefined);
      return { ok: false };
    }
    if (s.mode === "open") {
      // View-only folders: the copy is read-only, and cleared later.
      if (s.viewOnly) await fsp.chmod(s.file, 0o444).catch(() => undefined);
      const err = await shell.openPath(s.file);
      if (err) return { ok: false, error: `Windows couldn't open it: ${err}` };
    }
    return { ok: true, path: s.mode === "download" ? s.file : null };
  });

  handle("office:show", async ({ file }) => {
    if (typeof file === "string" && fs.existsSync(file)) shell.showItemInFolder(file);
    return { ok: true };
  });

  // ---- uploads --------------------------------------------------------------
  handle("office:pick-upload", async () => {
    const pick = await dialog.showOpenDialog(win!, { title: "Upload to the office PC", properties: ["openFile", "multiSelections"] });
    if (pick.canceled) return { files: [] };
    const files = [];
    for (const file of pick.filePaths.slice(0, 50)) {
      const st = await fsp.stat(file).catch(() => null);
      if (!st?.isFile()) continue;
      const token = randomBytes(8).toString("hex");
      uploads.set(token, { file, size: st.size });
      files.push({ token, name: path.basename(file), size: st.size });
    }
    return { files };
  });

  handle("office:read-upload", async ({ token, offset }) => {
    const u = uploads.get(String(token));
    if (!u) throw new Error("gone");
    const fh = await fsp.open(u.file, "r");
    try {
      const len = Math.min(CHUNK, Math.max(0, u.size - Number(offset)));
      const buf = Buffer.alloc(len);
      const { bytesRead } = await fh.read(buf, 0, len, Number(offset));
      return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
    } finally {
      await fh.close();
    }
  });

  handle("office:done-upload", async ({ token }) => {
    uploads.delete(String(token));
    return { ok: true };
  });
}
