import * as fs from "node:fs";
import * as path from "node:path";
import {
  app,
  BaseWindow,
  Menu,
  desktopCapturer,
  screen,
  Tray,
  WebContentsView,
  dialog,
  ipcMain,
  nativeImage,
  powerMonitor,
  session,
  shell,
  type IpcMainInvokeEvent,
  type NativeImage,
} from "electron";

import {
  QUICK_BUTTONS,
  PROTOCOL,
  addressToUrl,
  chromeUserAgent,
  deepLinkFromArgv,
  workFolderParts,
  isWebUrl,
  parseDeepLink,
  pickDownloadsRoot,
  uniqueFileName,
  type DeepLink,
} from "../shared/links";
import { DurableQueue } from "../shared/queue";
import { allowPermission } from "../shared/media-permissions";
import { makeSession, parseSession } from "../shared/session";
import { MAX_DOWNLOADS, parseDownloads, serializeDownloads, summarize, type DownloadRow } from "../shared/downloads";
import { Tracker, type Segment } from "../shared/tracker";
import {
  CRM_URL,
  UnpairedError,
  changeBreak,
  currentPairing,
  getClock,
  forgetPairing,
  listWork,
  loadPairing,
  pair,
  syncOnce,
} from "./crm";
import { ShiftLink, type BreakAction, type Step } from "../shared/shift-link";
import { WORK_KINDS, toWorkItem, workIds, type WorkItem, type WorkKind } from "../shared/work";
import { TabManager, portalSession, type Tab } from "./tabs";
import { Updater, type CheckResult } from "./updater";
import { compareVersions } from "../shared/update";
import { isSafeReplyPath, parseCliRequest, shimContent, type CliReply, type CliRequest } from "../shared/cli";
import { autoInstallReason, hourInIndia } from "../shared/update-timing";
import { clearOpenedCopies, officeServerChanged, openOfficeFiles, wireOfficeClientIpc } from "./office-client";
import {
  addSharedFolder,
  officeServerStatus,
  onOfficeServerChange,
  removeSharedFolder,
  resumeOfficeServer,
  stopOfficeServerForQuit,
  turnOffOfficeServer,
  turnOnOfficeServer,
  wireOfficeServerIpc,
} from "./office-server";

// ---------------------------------------------------------------
// Constants (the UI renders bars with the same heights)
// ---------------------------------------------------------------
const JOB_BAR_H = 44;
const RIGHT_BAR_H = 80; // tab strip + address bar
const SPLITTER_W = 6;
const IDLE_AFTER_S = 5 * 60;
const SYNC_EVERY_MS = 60_000;
const MAX_BACKOFF_MS = 15 * 60_000;
const CLOCK_EVERY_MS = 30_000;

// trim(): cmd's `set X=1 && app.exe` stores "1 " with a trailing space.
const devTools = !app.isPackaged || process.env.DFW_DEVTOOLS?.trim() === "1";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

// Government signer utilities (emSigner etc.) listen on localhost; Chromium's
// private-network checks would block portal pages from reaching them.
app.commandLine.appendSwitch(
  "disable-features",
  "BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,LocalNetworkAccessChecks",
);

// Dev-only smoke test: DFW_SMOKE_DIR=<folder> opens GST, saves pictures of
// the app's own views and its state there, then quits. Own user-data folder.
const SMOKE_DIR = !app.isPackaged ? process.env.DFW_SMOKE_DIR : undefined;
if (SMOKE_DIR) app.setPath("userData", path.join(SMOKE_DIR, "userdata"));
// Dev only: a separate profile folder, so testing never touches the real one.
else if (!app.isPackaged && process.env.DFW_USER_DATA) app.setPath("userData", process.env.DFW_USER_DATA);

// A `dfw` terminal command (0.1.14) rides along to the running app here:
// Chromium may reorder or add to argv, so this copy's own argv is sent too.
const startCli = parseCliRequest(process.argv);
if (!app.requestSingleInstanceLock(startCli ? { dfw: startCli } : undefined)) {
  app.quit();
  process.exit(0);
}

// ---------------------------------------------------------------
// State
// ---------------------------------------------------------------
let win: BaseWindow | null = null;
let ui: WebContentsView | null = null;
let crm: WebContentsView | null = null;
let tray: Tray | null = null;
let updater: Updater | null = null;
let tabs: TabManager;
let tracker: Tracker;
let queue: DurableQueue<Segment>;

let splitRatio = 0.42;
let crmCollapsed = false;
// A dialog is open in the UI: hide the web views ("tabs" keeps the CRM visible).
let overlay: false | "all" | "tabs" = false;
let panes = { crmW: 0, rightX: 0 };
/** What you're working on: a job, task or client (0.1.11), or nothing. */
let work: WorkItem | null = null;
let lastSync: { at: string; ok: boolean; message: string } | null = null;
let pendingLink: DeepLink | null = deepLinkFromArgv(process.argv);
let quitting = false;
/** Set when the window starts closing: its tabs are going away, so stop saving the session. */
let closing = false;

const downloads: DownloadRow[] = [];
/** Running downloads, so the panel can cancel them. */
const downloadItems = new Map<number, Electron.DownloadItem>();
let nextDownloadId = 1;

// ---------------------------------------------------------------
// Layout
// ---------------------------------------------------------------
function layout(): void {
  if (!win || !ui || !crm) return;
  const { width, height } = win.getContentBounds();
  ui.setBounds({ x: 0, y: 0, width, height });
  const top = JOB_BAR_H;
  const bodyH = Math.max(0, height - top);
  const crmW = crmCollapsed ? 0 : Math.round((width - SPLITTER_W) * splitRatio);
  const rightX = crmCollapsed ? 0 : crmW + SPLITTER_W;
  const rightW = Math.max(0, width - rightX);
  panes = { crmW, rightX };
  const tabTop = top + RIGHT_BAR_H;
  const tabH = Math.max(0, height - tabTop);

  crm.setVisible(overlay !== "all" && !crmCollapsed);
  crm.setBounds({ x: 0, y: top, width: crmW, height: bodyH });
  for (const t of tabs.tabs) {
    // A blank tab shows the start page, drawn by the UI underneath.
    const visible = !overlay && t.id === tabs.activeId && !tabs.isBlank(t);
    t.view.setVisible(visible);
    if (visible) t.view.setBounds({ x: rightX, y: tabTop, width: rightW, height: tabH });
  }
  push();
}

function attachTab(t: Tab): void {
  win?.contentView.addChildView(t.view);
  layout();
}

// ---------------------------------------------------------------
// State pushed to the UI
// ---------------------------------------------------------------
function snapshot() {
  const p = currentPairing();
  return {
    crmUrl: CRM_URL,
    paired: !!p,
    userName: p?.userName ?? null,
    work,
    onBreak: tracker?.onBreak ?? false,
    // Linked break: clocked out in the CRM (nothing tracked), and whether the
    // CRM clock is running (the break button also pauses it).
    offShift: tracker?.isOffShift ?? false,
    clockOn: !!shiftLink.clock && shiftLink.clock.status !== "none",
    tabs: tabs ? tabs.list() : [],
    activeTabId: tabs?.activeId ?? null,
    quick: QUICK_BUTTONS,
    splitRatio,
    crmCollapsed,
    panes,
    pending: queue?.size ?? 0,
    lastSync,
    // Newest first; "missing" when the file was moved or deleted since.
    downloads: downloads
      .slice()
      .reverse()
      .map((d) => ({ ...d, missing: d.state === "completed" && !fs.existsSync(d.file) })),
    downloadSummary: summarize(downloads),
    downloadsRoot: downloadsRoot(),
    version: app.getVersion(),
  };
}

let pushTimer: NodeJS.Timeout | null = null;
function push(): void {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (ui && !ui.webContents.isDestroyed()) ui.webContents.send("state", snapshot());
    updateTray();
  }, 30);
  scheduleSaveSession();
}

// ---------------------------------------------------------------
// Last session: reopen your tabs and job after closing the app or a
// restart (userData\session.json, this PC only; see shared/session.ts).
// ---------------------------------------------------------------
const sessionFile = () => path.join(app.getPath("userData"), "session.json");
let sessionTimer: NodeJS.Timeout | null = null;
let sessionRestored = false;

function scheduleSaveSession(): void {
  if (!sessionRestored || closing || sessionTimer) return;
  sessionTimer = setTimeout(() => {
    sessionTimer = null;
    saveSessionNow();
  }, 1000);
}

function saveSessionNow(): void {
  if (!sessionRestored || closing || !tabs) return;
  try {
    const live = tabs.tabs.filter((t) => !t.view.webContents.isDestroyed());
    const urls = live.map((t) => t.view.webContents.getURL());
    const active = live.findIndex((t) => t.id === tabs.activeId);
    const data = JSON.stringify(makeSession(urls, active, work ? { kind: work.kind, id: work.id } : null));
    const tmp = `${sessionFile()}.tmp`;
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, sessionFile());
  } catch (e) {
    console.warn("[session] not saved:", (e as Error).message);
  }
}

function restoreSession(restoreJob: boolean): void {
  let saved = null;
  try {
    saved = parseSession(fs.readFileSync(sessionFile(), "utf8"));
  } catch {
    /* first run: nothing saved */
  }
  sessionRestored = true;
  if (!saved) return;
  const opened = saved.tabs.map((url) => {
    const t = tabs.create(url);
    attachTab(t);
    return t;
  });
  const front = opened[saved.active] ?? opened[opened.length - 1];
  if (front) {
    tabs.activate(front.id);
    focusTab(front);
  }
  const last = saved.work;
  if (restoreJob && last && currentPairing()) {
    listWork(last.kind, { id: last.id })
      .then(([found]) => {
        if (found && !work) setWork(found);
      })
      .catch(() => undefined); // offline, or it's gone: start with nothing picked
  }
  push();
}

// ---------------------------------------------------------------
// Jobs and deep links
// ---------------------------------------------------------------
function setWork(next: WorkItem | null): void {
  work = next;
  tracker.setWork(workIds(next));
  push();
}

function openQuick(key: string): void {
  const q = QUICK_BUTTONS.find((b) => b.key === key);
  if (!q) return;
  // From a start page: open it right there instead of adding another tab.
  const here = tabs.active;
  if (here && tabs.isBlank(here)) {
    void here.view.webContents.loadURL(q.url).catch(() => undefined);
    focusTab(here);
    return;
  }
  const t = tabs.create(q.url);
  attachTab(t);
  focusTab(t);
}

/** New tab: with an address, open it; without, a start page with the address bar ready. */
function newTab(input = ""): void {
  const url = input ? addressToUrl(input) : "";
  const t = tabs.create(isWebUrl(url) ? url : "");
  attachTab(t);
  focusTab(t);
  if (!input) uiCommand("focus-address");
}

/** Ask the UI to do something (focus the address bar, open Find). */
function uiCommand(name: "focus-address" | "find"): void {
  if (!ui || ui.webContents.isDestroyed()) return;
  ui.webContents.focus();
  ui.webContents.send("command", name);
}

/**
 * Browser keyboard shortcuts, in the app's own bar and in portal tabs (never
 * the CRM pane, which keeps its own keys). Returns true when handled.
 */
function shortcut(input: Electron.Input): boolean {
  if (input.type !== "keyDown" || !tabs) return false;
  const k = input.key.toLowerCase();
  const ctrl = input.control || input.meta;
  const t = tabs.active;
  const wc = t?.view.webContents;
  const cycle = (dir: 1 | -1) => {
    if (tabs.tabs.length < 2 || !t) return;
    const i = tabs.tabs.findIndex((x) => x.id === t.id);
    const next = tabs.tabs[(i + dir + tabs.tabs.length) % tabs.tabs.length];
    tabs.activate(next.id);
    layout();
    focusTab(next);
  };
  if (ctrl && !input.shift && k === "t") newTab();
  else if (ctrl && k === "w") {
    if (t) {
      tabs.close(t.id);
      layout();
      focusTab(tabs.active);
    }
  } else if (ctrl && k === "tab") cycle(input.shift ? -1 : 1);
  else if (ctrl && (k === "l" || k === "e")) uiCommand("focus-address");
  else if (ctrl && k === "f") {
    if (t && !tabs.isBlank(t)) uiCommand("find");
  } else if (k === "f5" || (ctrl && k === "r")) wc?.reload();
  else if (input.alt && k === "arrowleft") wc?.navigationHistory.goBack();
  else if (input.alt && k === "arrowright") wc?.navigationHistory.goForward();
  else if (ctrl && (k === "=" || k === "+")) wc?.setZoomLevel(Math.min(5, wc.getZoomLevel() + 0.5));
  else if (ctrl && k === "-") wc?.setZoomLevel(Math.max(-5, wc.getZoomLevel() - 0.5));
  else if (ctrl && k === "0") wc?.setZoomLevel(0);
  else return false;
  push();
  return true;
}

async function handleDeepLink(link: DeepLink): Promise<void> {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  // "Open the app" (optionally a portal): no job lookup, no pairing needed.
  if (!link.jobId) {
    if (link.portal) openQuick(link.portal);
    return;
  }
  if (!currentPairing()) {
    pendingLink = link;
    push();
    return;
  }
  try {
    const [found] = await listWork("job", { id: link.jobId });
    if (!found) {
      void dialog.showMessageBox({ type: "warning", message: "That job wasn't found in the CRM for your account." });
      return;
    }
    setWork(found);
    if (link.portal) openQuick(link.portal);
  } catch (e) {
    if (e instanceof UnpairedError) {
      unpaired();
      pendingLink = link;
    } else void dialog.showMessageBox({ type: "error", message: `Couldn't open the job: ${(e as Error).message}` });
  }
}

function unpaired(): void {
  shiftLink = new ShiftLink();
  tracker.setOffShift(false);
  forgetPairing();
  setWork(null);
  push();
}

// ---------------------------------------------------------------
// Tracking hooks
// ---------------------------------------------------------------
function focusTab(t: Tab | null): void {
  if (!t) return tracker.focusTab(null);
  const wc = t.view.webContents;
  tracker.focusTab({ id: t.id, url: wc.getURL(), title: wc.getTitle() });
}

function record(s: Segment): void {
  queue.add(s);
  push();
}

let backoff = SYNC_EVERY_MS;
let syncTimer: NodeJS.Timeout | null = null;
let syncing = false;

async function sync(): Promise<void> {
  if (syncing) return;
  syncing = true;
  try {
    if (!currentPairing() || queue.size === 0) {
      backoff = SYNC_EVERY_MS;
      return;
    }
    const r = await syncOnce(queue);
    if ("error" in r) {
      if (r.unpaired) unpaired();
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
      lastSync = { at: new Date().toISOString(), ok: false, message: r.error };
    } else {
      backoff = SYNC_EVERY_MS;
      lastSync = { at: new Date().toISOString(), ok: true, message: r.dropped ? `sent ${r.sent}, ${r.dropped} refused` : `sent ${r.sent}` };
      if (r.dropped) console.warn(`[sync] ${r.dropped} segments refused by the CRM`);
    }
  } finally {
    syncing = false;
    push();
  }
}

function scheduleSync(): void {
  syncTimer = setTimeout(async () => {
    await sync();
    if (!quitting) scheduleSync();
  }, backoff);
}

// ---------------------------------------------------------------
// Linked break with the CRM clock (shared/shift-link.ts, CRM docs/workspace.md).
// The CRM clock is checked every 30 s and after each press; a change the
// CRM hasn't heard yet (offline) is sent again on the next check.
// ---------------------------------------------------------------
let shiftLink = new ShiftLink();
let clockTimer: NodeJS.Timeout | null = null;
let clockBusy = false;
let clockAgain = false;
let clockPausedUntil = 0;

function applyStep(step: Step): BreakAction | undefined {
  if (step.tracker === "start") tracker.startBreak();
  if (step.tracker === "end") tracker.endBreak();
  return step.send;
}

/** The break button (app or tray). */
function pressBreak(): void {
  const send = applyStep(shiftLink.press(tracker.onBreak));
  push();
  if (send) void clockRound(send);
}

async function clockRound(send?: BreakAction): Promise<void> {
  if (!currentPairing()) return;
  if (clockBusy) {
    clockAgain = true; // a check is running: look again right after it
    return;
  }
  clockBusy = true;
  try {
    for (let i = 0; i < 3; i++) {
      const r = send ? await changeBreak(send) : await getClock();
      if ("unpaired" in r && r.unpaired) return unpaired();
      if ("error" in r) return; // offline etc.: anything pending goes next time
      if ("unsupported" in r) {
        // This CRM can't take breaks from the app yet: the break stays private.
        if (send) {
          shiftLink.refused();
          send = undefined;
          continue;
        }
        clockPausedUntil = Date.now() + 10 * 60_000; // older CRM: ask again later
        return;
      }
      if ("refused" in r) {
        shiftLink.refused();
        if (!r.clock) {
          send = undefined;
          continue;
        }
      }
      send = applyStep(shiftLink.update(r.clock!, tracker.onBreak));
      tracker.setOffShift(shiftLink.offShift);
      if (!send) return;
    }
  } finally {
    clockBusy = false;
    push();
    if (clockAgain) {
      clockAgain = false;
      void clockRound();
    }
  }
}

function watchClock(): void {
  void clockRound();
  clockTimer = setInterval(() => {
    if (Date.now() >= clockPausedUntil) void clockRound();
  }, CLOCK_EVERY_MS);
}

let idleTimer: NodeJS.Timeout | null = null;
let isIdle = false;
let screenLocked = false;
function watchIdle(): void {
  idleTimer = setInterval(() => {
    const idle = powerMonitor.getSystemIdleTime();
    if (!isIdle && idle >= IDLE_AFTER_S) {
      isIdle = true;
      tracker.idleStart(idle);
    } else if (isIdle && idle < IDLE_AFTER_S) {
      isIdle = false;
      tracker.idleEnd();
    }
    tracker.tick();
    maybeAutoInstall(idle);
  }, 15_000);
  powerMonitor.on("lock-screen", () => {
    screenLocked = true;
    isIdle = true;
    tracker.idleStart(0);
  });
  powerMonitor.on("unlock-screen", () => {
    screenLocked = false;
    isIdle = false;
    tracker.idleEnd();
  });
  powerMonitor.on("suspend", () => tracker.flush());
}

// ---------------------------------------------------------------
// Downloads: C:\DF Workspace\<Client>\<Order - Service>\
// (a local folder, not OneDrive). Falls back to Documents\DF Workspace if
// C:\DF Workspace can't be created or written.
// ---------------------------------------------------------------
let downloadsRootCache: string | null = null;
function canWriteDir(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}
const downloadsRoot = (): string =>
  (downloadsRootCache ??= pickDownloadsRoot(
    [path.join(path.parse(app.getPath("home")).root, "DF Workspace"), path.join(app.getPath("documents"), "DF Workspace")],
    canWriteDir,
  ));
const downloadsFile = () => path.join(app.getPath("userData"), "downloads.json");
let downloadsSaveTimer: NodeJS.Timeout | null = null;

function loadDownloads(): void {
  try {
    for (const r of parseDownloads(fs.readFileSync(downloadsFile(), "utf8"))) downloads.push({ ...r, id: nextDownloadId++ });
  } catch {
    /* none yet */
  }
}

function saveDownloadsSoon(): void {
  if (downloadsSaveTimer) return;
  downloadsSaveTimer = setTimeout(() => {
    downloadsSaveTimer = null;
    try {
      const tmp = `${downloadsFile()}.tmp`;
      fs.writeFileSync(tmp, serializeDownloads(downloads));
      fs.renameSync(tmp, downloadsFile());
    } catch (e) {
      console.warn("[downloads] list not saved:", (e as Error).message);
    }
  }, 500);
}

function wireDownloads(): void {
  loadDownloads();
  portalSession().on("will-download", (_e, item) => {
    const dir = path.join(downloadsRoot(), ...workFolderParts(work));
    fs.mkdirSync(dir, { recursive: true });
    const name = uniqueFileName(item.getFilename(), (n) => fs.existsSync(path.join(dir, n)));
    const file = path.join(dir, name);
    item.setSavePath(file);
    const row: DownloadRow = {
      id: nextDownloadId++,
      name,
      folder: dir,
      file,
      state: "progressing",
      received: 0,
      total: item.getTotalBytes(),
      at: new Date().toISOString(),
    };
    downloads.push(row);
    if (downloads.length > MAX_DOWNLOADS) downloads.shift();
    downloadItems.set(row.id, item);
    saveDownloadsSoon();
    push();
    item.on("updated", (_ev, state) => {
      row.state = state === "interrupted" ? "interrupted" : "progressing";
      row.received = item.getReceivedBytes();
      push();
    });
    item.once("done", (_ev, state) => {
      row.state = state;
      row.received = item.getReceivedBytes();
      downloadItems.delete(row.id);
      saveDownloadsSoon();
      push();
    });
  });
}

// ---------------------------------------------------------------
// Security: permissions and navigation for every web page
// ---------------------------------------------------------------
// Clipboard and full screen everywhere; microphone, camera and screen sharing
// only for the CRM's own pages (Team Chat calls), in the CRM pane or when the
// CRM is opened in a tab (0.1.16). Portals never get them
// (src/shared/media-permissions.ts).
function harden(): void {
  for (const s of [portalSession(), crm!.webContents.session]) {
    s.setPermissionRequestHandler((wc, permission, cb, details) =>
      cb(allowPermission(permission, details.requestingUrl || wc.getURL(), CRM_URL)),
    );
    s.setPermissionCheckHandler((_wc, permission, origin) => allowPermission(permission, origin, CRM_URL));
    // "Share your screen" in a call: shares the whole main screen.
    s.setDisplayMediaRequestHandler((request, cb) => {
      if (!allowPermission("display-capture", request.frame?.url, CRM_URL)) return cb({});
      desktopCapturer
        .getSources({ types: ["screen"] })
        .then((sources) => cb(sources[0] ? { video: sources[0] } : {}))
        .catch(() => cb({}));
    });
  }
  // The app's own windows (the bar, Office files) never need a permission.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "clipboard-sanitized-write"));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === "clipboard-sanitized-write");
  portalSession().setUserAgent(chromeUserAgent(process.versions.chrome));

  app.on("web-contents-created", (_e, wc) => {
    wc.on("will-attach-webview", (ev) => ev.preventDefault());
    // Browser shortcuts in the app's bar and portal tabs only (not the CRM).
    wc.on("before-input-event", (ev, input) => {
      const ours = (ui && wc === ui.webContents) || wc.session === portalSession();
      if (ours && shortcut(input)) ev.preventDefault();
    });
    // F12 / Ctrl+Shift+I: DevTools for the pane in focus (only where DevTools
    // is allowed: dev builds, or an installed build started with DFW_DEVTOOLS=1).
    if (devTools) {
      wc.on("before-input-event", (ev, input) => {
        if (input.type !== "keyDown") return;
        const k = input.key.toLowerCase();
        if (k === "f12" || (input.control && input.shift && k === "i")) {
          ev.preventDefault();
          if (wc.isDevToolsOpened()) wc.closeDevTools();
          else wc.openDevTools({ mode: "detach" });
        }
      });
    }
  });

  // Signer utilities (emSigner etc.) serve https on this PC with their own
  // self-signed certificate. Chrome asks you to accept it once; Electron has
  // no such prompt, so accept it here, for loopback addresses in portal tabs
  // only. Every other certificate error is still refused.
  app.on("certificate-error", (ev, wc, url, error, _cert, callback) => {
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {
      /* refuse */
    }
    if (LOOPBACK.has(host) && wc.session === portalSession()) {
      ev.preventDefault();
      console.warn(`[cert] accepted local signer certificate for ${host} (${error})`);
      callback(true);
      return;
    }
    callback(false);
  });
}

function uiFile(): string {
  return path.join(__dirname, "..", "renderer", "index.html");
}

/** Only the app's own UI may call the IPC API. */
function fromUi(e: IpcMainInvokeEvent): boolean {
  return !!ui && e.sender === ui.webContents && e.senderFrame?.url.startsWith("file:") === true;
}

function handle(channel: string, fn: (arg: Record<string, unknown>) => unknown): void {
  ipcMain.handle(channel, async (e, arg) => {
    if (!fromUi(e)) throw new Error("not allowed");
    return fn(arg && typeof arg === "object" ? (arg as Record<string, unknown>) : {});
  });
}

const str = (v: unknown, max = 2000) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : NaN);

function wireIpc(): void {
  handle("state:get", () => snapshot());
  handle("office:open", () => openOfficeFiles());

  handle("pair", async (a) => {
    await pair(str(a.code, 20));
    push();
    if (pendingLink) {
      const l = pendingLink;
      pendingLink = null;
      void handleDeepLink(l);
    }
    void sync();
    void clockRound();
    return { ok: true };
  });
  handle("unpair", () => {
    unpaired();
    return { ok: true };
  });

  // The picker: jobs, tasks or clients (channel name kept from 0.1.10).
  handle("jobs:list", async (a) => {
    const kind: WorkKind = WORK_KINDS.find((k) => k === a.kind) ?? "job";
    try {
      return { items: await listWork(kind, { scope: a.scope === "all" ? "all" : "mine", q: str(a.q, 100) }) };
    } catch (e) {
      if (e instanceof UnpairedError) unpaired();
      return { error: (e as Error).message };
    }
  });
  handle("job:set", (a) => {
    if (a.work === null || a.work === undefined) {
      setWork(null);
      return { ok: true };
    }
    const w = toWorkItem(a.work);
    if (!w) throw new Error("bad work item");
    setWork(w);
    return { ok: true };
  });

  handle("break:toggle", () => {
    pressBreak();
    return { onBreak: tracker.onBreak };
  });

  handle("tab:new", (a) => newTab(str(a.url)));
  handle("tab:quick", (a) => openQuick(str(a.key, 20)));
  handle("tab:activate", (a) => {
    const t = tabs.activate(num(a.id));
    layout();
    focusTab(t);
  });
  handle("tab:close", (a) => {
    const id = num(a.id);
    const t = tabs.get(id);
    if (t) win?.contentView.removeChildView(t.view);
    tabs.close(id);
    layout();
    focusTab(tabs.active);
  });
  const withTab = (a: Record<string, unknown>) => tabs.get(num(a.id)) ?? tabs.active;
  handle("tab:navigate", (a) => {
    const t = withTab(a);
    const url = addressToUrl(str(a.input));
    if (t && isWebUrl(url)) void t.view.webContents.loadURL(url).catch(() => undefined);
  });
  handle("tab:back", (a) => withTab(a)?.view.webContents.navigationHistory.goBack());
  handle("tab:forward", (a) => withTab(a)?.view.webContents.navigationHistory.goForward());
  handle("tab:reload", (a) => withTab(a)?.view.webContents.reload());
  handle("tab:stop", (a) => withTab(a)?.view.webContents.stop());
  handle("tab:print", (a) => withTab(a)?.view.webContents.print());
  handle("tab:zoom", (a) => {
    const wc = withTab(a)?.view.webContents;
    if (!wc) return;
    const d = num(a.delta);
    wc.setZoomLevel(d === 0 ? 0 : Math.max(-5, Math.min(5, wc.getZoomLevel() + (d > 0 ? 0.5 : -0.5))));
    push();
  });
  handle("tab:find", (a) => {
    const wc = withTab(a)?.view.webContents;
    const text = str(a.text, 200);
    if (!wc) return;
    if (!text) wc.stopFindInPage("clearSelection");
    else wc.findInPage(text, { forward: a.forward !== false, findNext: a.next === true });
  });
  handle("tab:external", (a) => {
    const url = withTab(a)?.view.webContents.getURL() ?? "";
    if (!isWebUrl(url)) return;
    tracker.externalOpen(url);
    void shell.openExternal(url);
  });

  handle("layout:split", (a) => {
    const r = num(a.ratio);
    if (r >= 0.15 && r <= 0.85) splitRatio = r;
    layout();
  });
  handle("layout:collapse", (a) => {
    crmCollapsed = a.collapsed === true;
    layout();
    push();
  });
  handle("layout:overlay", (a) => {
    overlay = a.open !== true ? false : a.keepCrm === true ? "tabs" : "all";
    layout();
  });
  handle("crm:reload", () => crm?.webContents.reload());
  handle("crm:home", () => void crm?.webContents.loadURL(CRM_URL).catch(() => undefined));

  handle("download:open-folder", (a) => {
    const d = downloads.find((x) => x.id === num(a.id));
    if (!d) return;
    if (fs.existsSync(d.file)) shell.showItemInFolder(d.file);
    else if (fs.existsSync(d.folder)) void shell.openPath(d.folder);
  });
  handle("download:open", (a) => {
    const d = downloads.find((x) => x.id === num(a.id));
    if (d && d.state === "completed" && fs.existsSync(d.file)) void shell.openPath(d.file);
  });
  handle("download:cancel", (a) => {
    downloadItems.get(num(a.id))?.cancel();
  });
  handle("download:open-root", () => {
    fs.mkdirSync(downloadsRoot(), { recursive: true });
    void shell.openPath(downloadsRoot());
  });
  /** Clears the list only; the files stay where they are. Running downloads stay. */
  handle("download:clear", () => {
    const keep = downloads.filter((d) => d.state === "progressing");
    downloads.splice(0, downloads.length, ...keep);
    saveDownloadsSoon();
    push();
  });
}

// ---------------------------------------------------------------
// Tray: always shows whether tracking is on
// ---------------------------------------------------------------
function dot(r: number, g: number, b: number): NativeImage {
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - 15.5, y - 15.5);
      const i = (y * size + x) * 4;
      if (d <= 14) {
        buf[i] = b;
        buf[i + 1] = g;
        buf[i + 2] = r;
        buf[i + 3] = 255;
      }
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}
// The app icon with a green (tracking) or amber (break) dot; Electron picks
// the @2x file on high-DPI screens. The plain dot is only a fallback.
const asset = (f: string) => path.join(__dirname, "..", "assets", f);
function trayImage(file: string, r: number, g: number, b: number): NativeImage {
  const img = nativeImage.createFromPath(asset(file));
  return img.isEmpty() ? dot(r, g, b) : img;
}
const ICON_ON = () => trayImage("tray-on.png", 22, 163, 74);
const ICON_PAUSED = () => trayImage("tray-break.png", 217, 119, 6);
const APP_ICON = () => {
  const img = nativeImage.createFromPath(asset("icon.png"));
  return img.isEmpty() ? ICON_ON() : img;
};

function updateTray(): void {
  if (!tray) return;
  const paused = tracker.onBreak;
  const off = tracker.isOffShift;
  const status = paused
    ? "On a break: tracking paused"
    : off
      ? "Clocked out in the CRM: not tracking"
      : "Workspace tracking is ON";
  tray.setImage(paused || off ? ICON_PAUSED() : ICON_ON());
  tray.setToolTip(`Deccan Filings Workspace: ${status}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: status, enabled: false },
      { label: paused ? "End break" : "Take a break", click: () => pressBreak() },
      { type: "separator" },
      { label: "Office files", click: () => openOfficeFiles() },
      officeServerMenu(),
      { type: "separator" },
      {
        label: "Start with Windows",
        type: "checkbox",
        checked: app.getLoginItemSettings().openAtLogin,
        click: (m) => setAutoStart(m.checked),
      },
      { type: "separator" },
      { label: `Version ${app.getVersion()}`, enabled: false },
      ...(updater?.pendingVersion
        ? [{ label: `Restart to update to ${updater.pendingVersion}`, click: () => restartToUpdate() }]
        : updater
          ? [{ label: updater.busyNow ? "Checking for updates..." : "Check for updates", enabled: !updater.busyNow, click: () => void checkFromTray() }]
          : process.platform === "darwin"
            ? [{ label: "Get the newest version…", click: () => void shell.openExternal(`${CRM_URL}/workspace`) }]
            : []),
      { label: "Show", click: () => (win?.show(), win?.focus()) },
      { label: "Quit", click: () => app.quit() },
    ]),
  );
}

// ---------------------------------------------------------------
// Office server (owners, on the office PC): share folders for Office files.
// ---------------------------------------------------------------
async function officeAction(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (e) {
    void dialog.showMessageBox({ type: "warning", title: "Office server", message: e instanceof Error ? e.message : String(e) });
  }
  updateTray();
}

async function shareThisPc(): Promise<void> {
  const r = await dialog.showMessageBox({
    type: "question",
    title: "Office server",
    message: "Share this PC's folders with staff?",
    detail:
      "Staff open them from home through Office files in the Workspace app, only on laptops you approve in the CRM. " +
      "You choose the folders next. Nothing can be deleted or renamed from outside, and every open, download and upload is logged. " +
      "Keep this PC on (set Windows to never sleep) and the Workspace app running.",
    buttons: ["Share folders", "Cancel"],
    defaultId: 0,
    cancelId: 1,
  });
  if (r.response !== 0) return;
  await officeAction(async () => {
    await turnOnOfficeServer();
    if (!officeServerStatus().folders.length) await addSharedFolder();
  });
}

function officeServerMenu(): Electron.MenuItemConstructorOptions {
  const s = officeServerStatus();
  if (!s.supported) return { label: "Office server (Windows PCs only)", enabled: false };
  if (!s.on) {
    return {
      label: "Office server",
      submenu: [
        { label: "Share this PC's folders (owners)…", enabled: Boolean(currentPairing()), click: () => void shareThisPc() },
        ...(s.error ? [{ label: s.error, enabled: false }] : []),
      ],
    };
  }
  return {
    label: `Office server: ${s.online ? "sharing" : "offline"}`,
    submenu: [
      { label: s.online ? "Online: staff can connect" : s.error || "Connecting to the CRM…", enabled: false },
      {
        label: s.connected.length ? `Connected: ${s.connected.map((c) => c.userName).join(", ")}` : "Nobody connected",
        enabled: false,
      },
      { type: "separator" },
      ...s.folders.map((f) => ({
        label: f.name,
        submenu: [
          { label: f.path, enabled: false },
          { label: "Stop sharing this folder", click: () => void officeAction(() => removeSharedFolder(f.id)) },
        ],
      })),
      { label: "Add a shared folder…", click: () => void officeAction(() => addSharedFolder()) },
      { type: "separator" },
      { label: "Stop sharing (turn off)", click: () => void officeAction(() => turnOffOfficeServer()) },
    ],
  };
}

// ---------------------------------------------------------------
// Updates: the app downloads and checks new versions itself (updater.ts).
// ---------------------------------------------------------------
function restartToUpdate(): void {
  if (updater?.launchInstaller(true)) app.quit();
}

/** Tray "Check for updates": check now and say what was found. */
async function checkFromTray(): Promise<void> {
  if (!updater) return;
  const p = updater.check();
  updateTray();
  const r = await p;
  updateTray();
  // A new version shows the usual "ready" dialog (offerUpdate).
  if (r.state === "ready") return;
  const message =
    r.state === "up-to-date"
      ? `You have the newest version (${app.getVersion()}).`
      : r.state === "not-signed"
        ? `Version ${r.version} is on the CRM but isn't signed, so it wasn't installed.`
        : "Couldn't check for updates. Check the internet connection and try again.";
  const opts = { type: "info" as const, title: "Deccan Filings Workspace", message, buttons: ["OK"], noLink: true };
  void (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts));
}

// ---------------------------------------------------------------
// The `dfw` terminal command (0.1.14): status, check, update.
// cli/dfw.ps1 starts the exe with --dfw-cmd and --dfw-reply; the answer is
// written as JSON to the reply file (only a dfw-reply-*.json in temp).
// ---------------------------------------------------------------
let appReady = false;
const pendingCli: CliRequest[] = [];

function cliFromExtra(extra: unknown): CliRequest | null {
  const d = (extra as { dfw?: { cmd?: unknown; reply?: unknown } } | null)?.dfw;
  if (!d || typeof d.cmd !== "string" || typeof d.reply !== "string") return null;
  return parseCliRequest([`--dfw-cmd=${d.cmd}`, `--dfw-reply=${d.reply}`]);
}

function realDir(dir: string): string {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    return path.resolve(dir);
  }
}

/** The reply file, with its folder's real name, if it's a safe place to write; else null. */
function safeReplyFile(file: string): string | null {
  if (!path.isAbsolute(file)) return null;
  const real = path.join(realDir(path.dirname(file)), path.basename(file));
  const temps = [app.getPath("temp"), process.env.TEMP, process.env.TMP].filter((t): t is string => !!t);
  return temps.some((t) => isSafeReplyPath(real, realDir(t))) ? real : null;
}

function writeReply(file: string, r: CliReply): void {
  try {
    const tmp = `${file}.part`;
    fs.writeFileSync(tmp, JSON.stringify(r, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch (e) {
    console.warn("[dfw] could not write the reply:", e instanceof Error ? e.message : e);
  }
}

function cliMessage(cmd: CliRequest["cmd"], r: CheckResult, paired: boolean): { ok: boolean; message: string } {
  if (r.state === "error") return { ok: false, message: `Couldn't reach the CRM: ${r.error}` };
  if (r.state === "not-signed") return { ok: false, message: `Version ${r.version} is on the CRM but isn't signed, so it won't be installed.` };
  if (r.state === "ready") {
    if (cmd === "update") return { ok: true, message: `Installing ${r.version} now. The app closes and reopens in under a minute.` };
    return { ok: true, message: `Version ${r.version} is downloaded and verified. Run "dfw update" to install it now, or it installs by itself when you're away.` };
  }
  if (!paired) return { ok: false, message: "This app isn't paired with the CRM yet, so it can't check for updates." };
  if (cmd === "status" && r.latest && compareVersions(r.latest, app.getVersion()) > 0) {
    return { ok: true, message: `Version ${r.latest} is available. Run "dfw update" to get it.` };
  }
  return { ok: true, message: `You have the newest version (${app.getVersion()}).` };
}

async function runCli(req: CliRequest): Promise<void> {
  if (!appReady) {
    pendingCli.push(req);
    return;
  }
  const file = safeReplyFile(req.reply);
  if (!file) {
    console.warn("[dfw] ignored a reply file outside temp");
    return;
  }
  const paired = !!currentPairing();
  const base = { cmd: req.cmd, installed: app.getVersion(), paired };
  if (!updater) {
    writeReply(file, { ...base, ok: false, latest: null, checkedAt: null, pending: null, downloading: false, message: "Updates are off in this copy of the app." });
    return;
  }
  // "check" doesn't pop up the app's dialog: the terminal says what to do.
  const result = req.cmd === "status" ? await updater.peek() : await updater.check({ announce: false });
  updateTray();
  const last = updater.lastCheck;
  const { ok, message } = cliMessage(req.cmd, result, paired);
  writeReply(file, {
    ...base,
    ok,
    latest: last?.latest ?? null,
    checkedAt: last ? new Date(last.at).toISOString() : null,
    pending: updater.pendingVersion,
    downloading: updater.busyNow,
    message,
  });
  if (req.cmd === "update" && result.state === "ready") setTimeout(() => restartToUpdate(), 500);
}

/**
 * Puts dfw.cmd in the user's WindowsApps folder (on PATH for every Windows
 * user), pointing at this install's dfw.ps1. Installed builds only.
 */
function installCliShim(): void {
  if (!app.isPackaged || process.platform !== "win32" || !process.env.LOCALAPPDATA) return;
  const ps1 = path.join(process.resourcesPath, "cli", "dfw.ps1");
  if (!fs.existsSync(ps1)) return;
  const dir = path.join(process.env.LOCALAPPDATA, "Microsoft", "WindowsApps");
  const file = path.join(dir, "dfw.cmd");
  const want = shimContent(ps1);
  try {
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === want) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, want, "utf8");
  } catch (e) {
    console.warn("[dfw] could not add the dfw command:", e instanceof Error ? e.message : e);
  }
}

/** A ready update installs itself when the person is away at a safe moment (shared/update-timing.ts). */
function maybeAutoInstall(idleSeconds: number): void {
  if (!updater?.pendingVersion || quitting) return;
  const reason = autoInstallReason({
    idleSeconds,
    locked: screenLocked,
    clock: shiftLink.clock,
    hourIST: hourInIndia(new Date()),
    waitingMs: updater.waitingMs(),
  });
  if (!reason) return;
  console.log(`[update] installing ${updater.pendingVersion} by itself (${reason})`);
  restartToUpdate();
}

function offerUpdate(version: string): void {
  updateTray();
  const opts = {
    type: "info" as const,
    title: "Deccan Filings Workspace",
    message: `Version ${version} is ready`,
    detail:
      "Restart now to update (takes under a minute; your tabs and job come back). Or choose Later: it updates by itself when you are away from the PC (on break, after clocking out, at night, or after a day), or when you close the app.",
    buttons: ["Restart now", "Later"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  };
  void (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts)).then((r) => {
    if (r.response === 0) restartToUpdate();
  });
}

// ---------------------------------------------------------------
// Start with Windows: on by default. Turned on once per Windows user (the
// first run of a version that has this); after that the tray tick decides,
// so someone who turns it off keeps it off. Installed builds only.
// ---------------------------------------------------------------
// The marker holds the person's choice: "off" after they untick it, anything
// else means on. On every start an "on" choice is applied again, so it keeps
// pointing at this copy of the app (the install folder moved in 0.1.8).
const autoStartMarker = () => path.join(app.getPath("userData"), "autostart-default-applied");

function setAutoStart(on: boolean): void {
  try {
    app.setLoginItemSettings({ openAtLogin: on });
    fs.writeFileSync(autoStartMarker(), on ? `on ${new Date().toISOString()}` : "off");
  } catch (err) {
    console.warn("[autostart] could not change:", err instanceof Error ? err.message : err);
  }
}

function enableAutoStartOnce(): void {
  if (!app.isPackaged) return;
  let choice = "";
  try {
    choice = fs.readFileSync(autoStartMarker(), "utf8").trim();
  } catch {
    /* first run: default on */
  }
  if (choice === "off") return;
  const now = app.getLoginItemSettings();
  if (now.openAtLogin) return; // already set for this copy of the app
  if (!choice || choice.startsWith("on ")) return setAutoStart(true);
  // Marker from before 0.1.8 (a date): unticking wasn't recorded then, so turn
  // it on only if the old copy's start-up entry is still there and enabled.
  if ((now.launchItems ?? []).some((i) => i.enabled)) setAutoStart(true);
}

// ---------------------------------------------------------------
// Start
// ---------------------------------------------------------------
function createWindow(): void {
  const area = screen.getPrimaryDisplay().workAreaSize;
  win = new BaseWindow({
    width: Math.min(1500, area.width),
    height: Math.min(920, area.height),
    minWidth: 900,
    minHeight: 600,
    title: "Deccan Filings Workspace",
    icon: APP_ICON(),
    show: false,
  });
  win.setMenuBarVisibility(false);

  ui = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "ui-preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      devTools,
    },
  });
  ui.webContents.on("will-navigate", (e) => e.preventDefault());
  if (!app.isPackaged) {
    ui.webContents.on("console-message", (e) => console.log(`[ui] ${e.level}: ${e.message}`));
  }
  ui.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.contentView.addChildView(ui);
  void ui.webContents.loadFile(uiFile());

  crm = new WebContentsView({
    webPreferences: { partition: "persist:crm", contextIsolation: true, sandbox: true, nodeIntegration: false, devTools, spellcheck: true },
  });
  const crmWc = crm.webContents;
  crmWc.setWindowOpenHandler(({ url }) => {
    if (url.toLowerCase().startsWith(`${PROTOCOL}:`)) {
      const l = parseDeepLink(url);
      if (l) void handleDeepLink(l);
    } else if (isWebUrl(url)) {
      // Links the CRM opens in a new window (website order, documents) go to a tab.
      const t = tabs.create(url);
      attachTab(t);
      focusTab(t);
    }
    return { action: "deny" };
  });
  crmWc.on("will-navigate", (e, url) => {
    if (url.toLowerCase().startsWith(`${PROTOCOL}:`)) {
      e.preventDefault();
      const l = parseDeepLink(url);
      if (l) void handleDeepLink(l);
    } else if (!isWebUrl(url)) e.preventDefault();
  });
  // The CRM pane is not tracked as browsing.
  crmWc.on("focus", () => tracker.focusTab(null));
  win.contentView.addChildView(crm);
  void crmWc.loadURL(CRM_URL).catch(() => undefined);

  tabs = new TabManager(
    {
      changed: layout, // layout() also pushes the state
      navigated: (t) => tracker.navigate(t.id, t.view.webContents.getURL()),
      titled: (t) => tracker.title(t.id, t.view.webContents.getTitle()),
      focused: (t) => focusTab(t),
      clicked: (t) => tracker.click(t.id),
      closed: (id) => tracker.tabClosed(id),
      openTab: (url) => {
        const t = tabs.create(url);
        attachTab(t);
        focusTab(t);
      },
      deepLink: (url) => {
        const l = parseDeepLink(url);
        if (l) void handleDeepLink(l);
      },
    },
    devTools,
  );

  harden();
  wireDownloads();

  win.on("resize", () => {
    layout();
    push();
  });
  // Save where you were before the tabs are destroyed.
  win.on("close", (e) => {
    // The office PC keeps sharing its folders from the tray when the window is closed.
    if (officeServerStatus().on && !quitting) {
      e.preventDefault();
      win?.hide();
      tray?.displayBalloon?.({ title: "Still sharing office files", content: "The Workspace app keeps running by the clock. Quit it from there." });
      return;
    }
    saveSessionNow();
    closing = true;
  });
  win.on("focus", () => tracker.appFocus());
  win.on("blur", () => tracker.appBlur());
  win.on("closed", () => {
    win = null;
    app.quit();
  });

  ui.webContents.once("did-finish-load", () => {
    layout();
    win?.maximize();
    win?.show();
    push();
    if (SMOKE_DIR) void smoke(SMOKE_DIR);
  });
  layout();
}

// The installer registers dfworkspace:// (package.json "protocols"); this
// keeps it pointing at the installed exe. Dev runs register only on request,
// so a bare electron.exe is never left as the handler.
if (app.isPackaged) app.setAsDefaultProtocolClient(PROTOCOL);
else if (process.env.DFW_DEV_PROTOCOL === "1" && !SMOKE_DIR) {
  app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1] ?? ".")]);
}

app.on("second-instance", (_e, argv, _cwd, extra) => {
  const cli = cliFromExtra(extra) ?? parseCliRequest(argv);
  if (cli) {
    void runCli(cli);
    return;
  }
  const l = deepLinkFromArgv(argv);
  if (l) void handleDeepLink(l);
  else if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(() => {
  queue = new DurableQueue<Segment>(path.join(app.getPath("userData"), "activity"));
  tracker = new Tracker({ emit: record });
  loadPairing();

  wireIpc();
  wireOfficeClientIpc();
  wireOfficeServerIpc();
  clearOpenedCopies();
  createWindow();
  // Reopen last time's tabs and job (not in smoke runs; a job link wins over the saved job).
  if (SMOKE_DIR) sessionRestored = true;
  else restoreSession(!pendingLink?.jobId);

  enableAutoStartOnce();
  tray = new Tray(ICON_ON());
  tray.on("click", () => (win?.show(), win?.focus()));
  updateTray();

  watchIdle();
  scheduleSync();
  watchClock();

  if (pendingLink && (currentPairing() || !pendingLink.jobId)) {
    const l = pendingLink;
    pendingLink = null;
    void handleDeepLink(l);
  }

  // Signed self-updates from the CRM (installed Windows builds only; Macs
  // download the new version from the CRM's Workspace page).
  if (!SMOKE_DIR && process.platform === "win32") {
    updater = new Updater({ ready: offerUpdate });
    updater.start();
    installCliShim();
  }
  onOfficeServerChange(() => {
    updateTray();
    officeServerChanged();
  });
  if (!SMOKE_DIR && currentPairing()) resumeOfficeServer();
  appReady = true;
  for (const c of [...(startCli ? [startCli] : []), ...pendingCli.splice(0)]) void runCli(c);
});

// Quit: close the open segment, try one last sync (max 5 s), then exit.
app.on("before-quit", (e) => {
  if (quitting) return;
  quitting = true;
  e.preventDefault();
  if (syncTimer) clearTimeout(syncTimer);
  if (idleTimer) clearInterval(idleTimer);
  if (clockTimer) clearInterval(clockTimer);
  try {
    tracker?.flush();
  } catch {
    /* still quit */
  }
  // Save the downloads list now rather than in half a second.
  if (downloadsSaveTimer) {
    clearTimeout(downloadsSaveTimer);
    try {
      fs.writeFileSync(downloadsFile(), serializeDownloads(downloads));
    } catch {
      /* still quit */
    }
  }
  updater?.stop();
  stopOfficeServerForQuit();
  clearOpenedCopies();
  const done = () => {
    queue?.close();
    // "Later" on an update: install it now that the app is closing.
    updater?.launchInstaller(false);
    app.exit(0);
  };
  Promise.race([sync(), new Promise((r) => setTimeout(r, 5000))]).finally(done);
});

app.on("window-all-closed", () => app.quit());

async function smoke(dir: string): Promise<void> {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  await wait(6000);
  openQuick("gst");
  await wait(12000);
  const shots: Array<[string, Electron.WebContents | undefined]> = [
    ["ui", ui?.webContents],
    ["crm", crm?.webContents],
    ["tab", tabs.active?.view.webContents],
  ];
  win?.setAlwaysOnTop(true);
  win?.focus();
  await wait(1500);
  for (const [name, wc] of shots) {
    try {
      if (wc) fs.writeFileSync(path.join(dir, `${name}.png`), (await wc.capturePage()).toPNG());
    } catch (e) {
      console.log(`[smoke] capture ${name} failed: ${(e as Error).message}`);
    }
  }
  // Downloads panel open, as a second picture of the app's own UI.
  try {
    await ui?.webContents.executeJavaScript(
      'document.getElementById("overlay").hidden = true; document.getElementById("dl-button").click()',
    );
    await wait(800);
    if (ui) fs.writeFileSync(path.join(dir, "ui-downloads.png"), (await ui.webContents.capturePage()).toPNG());
  } catch (e) {
    console.log(`[smoke] downloads capture failed: ${(e as Error).message}`);
  }
  win?.setAlwaysOnTop(false);
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(snapshot(), null, 2));
  app.quit();
}
