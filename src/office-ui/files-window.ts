// The laptop's "Office files" window: connects straight to the office PC
// (WebRTC data channel; the CRM only passes the connection details) and
// browses, searches, opens, saves and uploads in the folders shared with
// this person. Protocol: src/shared/office-protocol.ts.
import { bridge, gathered, warmUp } from "./bridge";
import {
  CHUNK,
  WINDOW,
  decodeFrame,
  encodeFrame,
  formatSize,
  type Entry,
  type FolderInfo,
} from "../shared/office-protocol";

// ---- page bits ----------------------------------------------------------------

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const k of kids) e.append(k);
  return e;
}

function setStatus(text: string, kind: "ok" | "wait" | "bad"): void {
  const s = $("status");
  s.textContent = text;
  s.className = `status ${kind}`;
}

function showMessage(text: string, action?: { label: string; run: () => void }): void {
  const m = $("message");
  m.replaceChildren(el("p", { textContent: text }));
  if (action) m.append(el("button", { className: "primary", textContent: action.label, onclick: action.run }));
  m.hidden = false;
  $("browser").hidden = true;
  $("host").hidden = true;
}

function hideMessage(): void {
  $("message").hidden = true;
  $("host").hidden = true;
  $("browser").hidden = false;
}

// ---- this PC as the office server (owners) ------------------------------------------

interface HostStatus {
  supported?: boolean;
  on: boolean;
  online: boolean;
  folders: { id: string; name: string; path: string }[];
  connected: { userName: string; deviceName: string }[];
  error: string | null;
}

let hostShown = false;

function showHost(st: HostStatus, problem?: string): void {
  hostShown = true;
  $("message").hidden = true;
  $("browser").hidden = true;
  const h = $("host");
  h.hidden = false;
  const busy = (b: HTMLButtonElement, run: () => Promise<{ ok: boolean; error?: string; status: HostStatus }>) => async () => {
    b.disabled = true;
    const r = await run();
    showHost(r.status, r.ok ? undefined : r.error);
  };
  if (!st.on) {
    const go = el("button", { className: "primary", textContent: "Share this PC's folders" });
    go.onclick = busy(go, () => bridge.invoke("office:host-start"));
    h.replaceChildren(
      el("h2", { textContent: "Make this PC the office server" }),
      el("p", {
        textContent:
          "Staff then open the folders you choose from home, through Office files in the Workspace app, only on laptops you approve in the CRM. " +
          "Nothing can be deleted or renamed from outside, and every open, download and upload is logged.",
      }),
      el("p", { textContent: "Do this on the office PC that has the files (not on your own laptop). Keep that PC on (Windows: never sleep) and the Workspace app running." }),
      ...(problem || st.error ? [el("p", { className: "err", textContent: problem || st.error || "" })] : []),
      el("div", { className: "row" }, go),
    );
    setStatus("Not sharing", "wait");
    return;
  }
  const add = el("button", { className: "primary", textContent: "+ Add a shared folder…" });
  add.onclick = busy(add, () => bridge.invoke("office:host-add"));
  const stop = el("button", { textContent: "Stop sharing" });
  stop.onclick = busy(stop, () => bridge.invoke("office:host-stop"));
  h.replaceChildren(
    el("h2", { textContent: "This PC is the office server" }),
    el(
      "p",
      {},
      el("span", { className: st.online ? "online" : "offline", textContent: st.online ? "● Online: staff can connect" : `● Offline: ${st.error || "connecting to the CRM…"}` }),
    ),
    el("p", {
      textContent: st.connected.length ? `Connected now: ${st.connected.map((c) => `${c.userName} (${c.deviceName})`).join(", ")}` : "Nobody connected right now.",
    }),
    st.folders.length
      ? el(
          "ul",
          {},
          ...st.folders.map((f) => {
            const rm = el("button", { textContent: "Stop sharing this" });
            rm.onclick = busy(rm, () => bridge.invoke("office:host-remove", { id: f.id }));
            return el("li", {}, el("span", { textContent: "📁" }), el("b", { textContent: f.name }), el("span", { className: "fpath", textContent: f.path }), rm);
          }),
        )
      : el("p", { className: "err", textContent: "No folders shared yet: add one." }),
    ...(problem ? [el("p", { className: "err", textContent: problem })] : []),
    el("div", { className: "row" }, add, stop),
    el("p", {
      className: "muted",
      textContent: "Next, in the CRM → Office files: tick who sees each folder, and approve staff laptops. You can close this window: sharing carries on from the icon by the clock.",
    }),
  );
  setStatus(st.online ? "Sharing" : "Offline", st.online ? "ok" : "bad");
}

bridge.on("office:host-changed", (st) => {
  if (hostShown) showHost(st as HostStatus);
});

const when = (ms: number) => new Date(ms).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });

// ---- state ------------------------------------------------------------------------

interface Status {
  unpaired?: boolean;
  error?: string;
  ready?: boolean;
  me?: { name: string; role: string; approved: boolean; can_host?: boolean };
  server?: { name: string; online: boolean } | null;
  is_server?: boolean;
  folders?: FolderInfo[];
  ice?: RTCIceServer[];
}

let pc: RTCPeerConnection | null = null;
let dc: RTCDataChannel | null = null;
let sessionId: string | null = null;
let keepTimer: number | null = null;
let folders: FolderInfo[] = [];
let folder: FolderInfo | null = null;
let segs: string[] = [];
let searching = false;

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: number };
const pending = new Map<number, Pending>();
let nextId = 1;

function rpc<T = Record<string, unknown>>(op: string, args: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<T> {
  if (!dc || dc.readyState !== "open") return Promise.reject(new Error("Not connected to the office PC."));
  const id = nextId++;
  const p = new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(new Error("The office PC took too long to answer."));
    }, timeoutMs);
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
  });
  dc.send(JSON.stringify({ t: "req", id, op, ...args }));
  return p;
}

/** Send an upload chunk and wait for the office PC's "ok". */
function sendChunk(upload: number, offset: number, data: Uint8Array): Promise<unknown> {
  if (!dc || dc.readyState !== "open") return Promise.reject(new Error("Not connected to the office PC."));
  const id = nextId++;
  const p = new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(new Error("The office PC took too long to answer."));
    }, 60_000);
    pending.set(id, { resolve, reject, timer });
  });
  dc.send(encodeFrame(id, upload, offset, data) as Uint8Array<ArrayBuffer>);
  return p;
}

function settle(id: number, fn: (p: Pending) => void): void {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  clearTimeout(p.timer);
  fn(p);
}

function onMessage(m: MessageEvent): void {
  if (typeof m.data !== "string") {
    const f = decodeFrame(m.data as ArrayBuffer);
    if (f) settle(f.id, (p) => p.resolve(f));
    return;
  }
  let msg: { t?: string; id?: number; ok?: boolean; error?: string; folders?: FolderInfo[]; reason?: string };
  try {
    msg = JSON.parse(m.data);
  } catch {
    return;
  }
  if (msg.t === "res" && typeof msg.id === "number") {
    settle(msg.id, (p) => (msg.ok ? p.resolve(msg) : p.reject(new Error(msg.error || "Couldn't do that."))));
  } else if (msg.t === "folders" && Array.isArray(msg.folders)) {
    setFolders(msg.folders);
  } else if (msg.t === "bye") {
    disconnect(msg.reason || "The office PC ended the connection.");
  }
}

// ---- connecting ---------------------------------------------------------------------

async function start(): Promise<void> {
  disconnect(null);
  hostShown = false;
  setStatus("Checking…", "wait");
  showMessage("Checking with the CRM…");
  const s = await bridge.invoke<Status>("office:status");
  const host = await bridge.invoke<HostStatus>("office:host-status");
  // This PC shares (or was sharing): its own panel.
  if (host.on || s.is_server) return showHost(host);
  if (s.unpaired) return void (setStatus("Not paired", "bad"), showMessage("Pair this app with the CRM first: click your name at the top right → Pair."));
  if (s.ready === false) return void (setStatus("Not set up", "bad"), showMessage("Office files aren't set up in the CRM yet (it needs a database update). Ask the admin."));
  if (s.error) return void (setStatus("Offline", "bad"), showMessage(s.error, { label: "Try again", run: () => void start() }));
  if (!s.me?.approved) {
    setStatus("Not approved", "bad");
    return showMessage("This laptop isn't approved for office files yet. Ask an owner or Team Leader to approve it in the CRM: Office files → Laptops.", { label: "Check again", run: () => void start() });
  }
  if (!s.server) {
    // An owner on the PC with the files: offer to share from here.
    if (s.me?.can_host && host.supported !== false) return showHost(host);
    return void (setStatus("No office PC", "bad"), showMessage("No office PC is sharing folders yet. Ask an owner."));
  }
  if (!s.server.online) {
    setStatus("Office PC offline", "bad");
    return showMessage("The office PC is off, asleep, or not connected to the internet right now.", { label: "Try again", run: () => void start() });
  }
  if (!s.folders?.length) return void (setStatus("No folders", "bad"), showMessage("No office folders are shared with you yet. Ask an owner."));
  $("server-name").textContent = s.server.name;
  await connect(s.ice ?? []);
}

async function connect(ice: RTCIceServer[]): Promise<void> {
  setStatus("Connecting…", "wait");
  showMessage("Connecting to the office PC…");
  const conn = new RTCPeerConnection({ iceServers: ice });
  pc = conn;
  const channel = conn.createDataChannel("files", { ordered: true });
  channel.binaryType = "arraybuffer";
  dc = channel;
  channel.onmessage = onMessage;
  channel.onclose = () => {
    if (dc === channel) disconnect("The connection to the office PC was lost.");
  };
  conn.onconnectionstatechange = () => {
    if (pc === conn && conn.connectionState === "failed") disconnect("Couldn't reach the office PC (the network may be blocking it).");
  };
  try {
    const routes = gathered(conn);
    await conn.setLocalDescription(await conn.createOffer());
    await routes;
    const r = await bridge.invoke<{ id?: string; answer?: string; error?: string }>("office:connect", { offer: conn.localDescription?.sdp });
    if (!r.answer || !r.id) throw new Error(r.error || "Couldn't connect.");
    sessionId = r.id;
    await conn.setRemoteDescription({ type: "answer", sdp: r.answer });
    await new Promise<void>((resolve, reject) => {
      if (channel.readyState === "open") return resolve();
      const t = window.setTimeout(() => reject(new Error("Couldn't reach the office PC (the network may be blocking it).")), 25_000);
      channel.addEventListener("open", () => (clearTimeout(t), resolve()), { once: true });
    });
  } catch (e) {
    disconnect(e instanceof Error ? e.message : String(e));
    return;
  }
  setStatus("Connected", "ok");
  hideMessage();
  keepTimer = window.setInterval(async () => {
    if (!sessionId) return;
    const k = await bridge.invoke<{ ended?: boolean }>("office:keep", { id: sessionId });
    if (k.ended) disconnect("Your access to office files ended.");
  }, 4 * 60_000);
}

function disconnect(reason: string | null): void {
  if (keepTimer) clearInterval(keepTimer);
  keepTimer = null;
  const id = sessionId;
  sessionId = null;
  const c = pc;
  const d = dc;
  pc = null;
  dc = null;
  try {
    d?.close();
    c?.close();
  } catch {
    /* already closed */
  }
  for (const [pid] of pending) settle(pid, (p) => p.reject(new Error("Disconnected")));
  if (id) void bridge.invoke("office:end", { id });
  if (reason) {
    setStatus("Disconnected", "bad");
    showMessage(reason, { label: "Reconnect", run: () => void start() });
  }
}

window.addEventListener("beforeunload", () => disconnect(null));

// ---- folders and files --------------------------------------------------------------

function setFolders(list: FolderInfo[]): void {
  folders = list;
  const nav = $("folders");
  nav.replaceChildren(
    ...list.map((f) =>
      el(
        "button",
        {
          className: `folder${folder?.id === f.id ? " active" : ""}`,
          title: f.view_only ? `${f.name} (view only)` : f.name,
          onclick: () => void openFolder(f, []),
        },
        el("span", { className: "ico", textContent: "📁" }),
        el("span", { className: "fname", textContent: f.name }),
        ...(f.view_only ? [el("span", { className: "tag", textContent: "view only" })] : []),
      ),
    ),
  );
  if (folder && !list.some((f) => f.id === folder!.id)) {
    folder = null;
    $("list").replaceChildren();
    $("crumbs").replaceChildren();
    $("note").textContent = "That folder isn't shared with you any more.";
  }
  if (!folder && list[0]) void openFolder(list[0], []);
}

async function openFolder(f: FolderInfo, path: string[]): Promise<void> {
  folder = f;
  segs = path;
  searching = false;
  ($("search") as HTMLInputElement).value = "";
  setFolders(folders);
  renderCrumbs();
  ($("upload") as HTMLButtonElement).disabled = f.view_only;
  $("upload").title = f.view_only ? "This folder is view only" : "Upload files into this folder";
  $("note").textContent = f.view_only ? "View only: files open on this laptop, but can't be saved as a copy or uploaded to." : "";
  const list = $("list");
  list.replaceChildren(el("tr", {}, el("td", { colSpan: 4, className: "muted", textContent: "Loading…" })));
  try {
    const r = await rpc<{ entries: Entry[]; more: boolean }>("list", { folder: f.id, path: path.join("/") });
    if (folder !== f || segs !== path) return;
    renderEntries(r.entries.map((e) => ({ ...e, path: [...path, e.name].join("/") })));
    if (r.more) $("note").textContent = "This folder has more than 5,000 items: only the first 5,000 are shown. Use search.";
  } catch (e) {
    list.replaceChildren(el("tr", {}, el("td", { colSpan: 4, className: "error", textContent: (e as Error).message })));
  }
}

function renderCrumbs(): void {
  if (!folder) return;
  const f = folder;
  const parts: Node[] = [el("button", { className: "crumb", textContent: f.name, onclick: () => void openFolder(f, []) })];
  segs.forEach((s, i) => {
    parts.push(el("span", { className: "sep", textContent: "›" }));
    parts.push(el("button", { className: "crumb", textContent: s, onclick: () => void openFolder(f, segs.slice(0, i + 1)) }));
  });
  $("crumbs").replaceChildren(...parts);
}

type Row = Entry & { path: string };

function renderEntries(rows: Row[], withPath = false): void {
  const list = $("list");
  if (!rows.length) {
    list.replaceChildren(el("tr", {}, el("td", { colSpan: 4, className: "muted", textContent: searching ? "Nothing found." : "This folder is empty." })));
    return;
  }
  const f = folder!;
  list.replaceChildren(
    ...rows.map((r) => {
      const actions = el("td", { className: "actions" });
      if (!r.dir) {
        actions.append(el("button", { textContent: "Open", onclick: (ev: MouseEvent) => (ev.stopPropagation(), void transfer(f, r, "open")) }));
        if (!f.view_only) actions.append(el("button", { textContent: "Save a copy", onclick: (ev: MouseEvent) => (ev.stopPropagation(), void transfer(f, r, "download")) }));
      }
      const name = el("td", { className: "name" }, el("span", { className: "ico", textContent: r.dir ? "📁" : icon(r.name) }), el("span", { textContent: r.name }));
      if (withPath) {
        const parent = r.path.split("/").slice(0, -1).join(" › ");
        if (parent) name.append(el("span", { className: "path", textContent: parent }));
      }
      const tr = el(
        "tr",
        {
          className: r.dir ? "dir" : "file",
          title: r.dir ? "Double-click to open the folder" : "Double-click to open",
          ondblclick: () => (r.dir ? void openFolder(f, r.path.split("/")) : void transfer(f, r, "open")),
        },
        name,
        el("td", { className: "muted", textContent: r.mtime ? when(r.mtime) : "" }),
        el("td", { className: "muted size", textContent: r.dir ? "" : formatSize(r.size) }),
        actions,
      );
      return tr;
    }),
  );
}

function icon(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return "📕";
  if (["xls", "xlsx", "xlsm", "csv"].includes(ext)) return "📗";
  if (["doc", "docx"].includes(ext)) return "📘";
  if (["jpg", "jpeg", "png", "gif", "webp"].includes(ext)) return "🖼️";
  if (["zip", "rar", "7z"].includes(ext)) return "🗜️";
  return "📄";
}

async function search(): Promise<void> {
  const q = ($("search") as HTMLInputElement).value.trim();
  if (!folder) return;
  if (!q) return void openFolder(folder, segs);
  if (q.length < 2) return;
  const f = folder;
  searching = true;
  $("list").replaceChildren(el("tr", {}, el("td", { colSpan: 4, className: "muted", textContent: `Searching ${segs.length ? segs.at(-1) : f.name}…` })));
  try {
    const r = await rpc<{ results: Row[]; partial: boolean }>("search", { folder: f.id, path: segs.join("/"), q }, 30_000);
    if (folder !== f || !searching) return;
    renderEntries(r.results, true);
    $("note").textContent = r.partial ? "Showing the first matches. Type more of the name to narrow it down." : `${r.results.length} found`;
  } catch (e) {
    $("list").replaceChildren(el("tr", {}, el("td", { colSpan: 4, className: "error", textContent: (e as Error).message })));
  }
}

// ---- transfers ------------------------------------------------------------------------

function transferRow(label: string) {
  const bar = el("div", { className: "bar" }, el("div", { className: "fill" }));
  const text = el("span", { className: "ttext", textContent: label });
  const extra = el("span", { className: "textra" });
  const row = el("div", { className: "transfer" }, text, bar, extra);
  $("transfers").prepend(row);
  $("transfers").hidden = false;
  return {
    progress(done: number, total: number) {
      (bar.firstChild as HTMLElement).style.width = `${total ? Math.round((done / total) * 100) : 100}%`;
      extra.textContent = `${formatSize(done)} of ${formatSize(total)}`;
    },
    finish(msg: string, link?: { label: string; run: () => void }) {
      row.classList.add("done");
      extra.replaceChildren(msg);
      if (link) extra.append(" ", el("button", { className: "link", textContent: link.label, onclick: link.run }));
      setTimeout(() => row.remove(), 60_000);
    },
    fail(msg: string) {
      row.classList.add("failed");
      extra.textContent = msg;
    },
  };
}

async function transfer(f: FolderInfo, r: Row, mode: "open" | "download"): Promise<void> {
  let handle: number | null = null;
  let save: number | null = null;
  const ui = transferRow(`${mode === "open" ? "Opening" : "Saving"} ${r.name}`);
  try {
    const o = await rpc<{ handle: number; size: number; name: string }>("open", { folder: f.id, path: r.path, purpose: mode });
    handle = o.handle;
    const s = await bridge.invoke<{ handle?: number; cancelled?: boolean }>("office:save-start", { name: o.name, size: o.size, mode, viewOnly: f.view_only });
    if (s.cancelled || !s.handle) {
      ui.fail("Cancelled");
      return;
    }
    save = s.handle;
    let next = 0;
    let done = 0;
    await new Promise<void>((resolve, reject) => {
      let inflight = 0;
      let failed = false;
      const pump = () => {
        if (failed) return;
        if (done >= o.size) return resolve();
        while (inflight < WINDOW && next < o.size) {
          const offset = next;
          next += CHUNK;
          inflight++;
          rpc<{ offset: number; data: Uint8Array }>("read", { handle: o.handle, offset, length: CHUNK })
            .then(async (fr) => {
              await bridge.invoke("office:save-chunk", { handle: save, offset: fr.offset, data: fr.data.slice() });
              done += fr.data.byteLength;
              inflight--;
              ui.progress(done, o.size);
              pump();
            })
            .catch((e) => {
              failed = true;
              reject(e);
            });
        }
      };
      pump();
    });
    await rpc("close", { handle: o.handle }).catch(() => undefined);
    handle = null;
    const end = await bridge.invoke<{ ok: boolean; path?: string | null; error?: string }>("office:save-end", { handle: save, ok: true });
    save = null;
    if (!end.ok) throw new Error(end.error || "Couldn't save it.");
    if (mode === "open") ui.finish("Opened")
    else ui.finish("Saved", end.path ? { label: "Show in folder", run: () => void bridge.invoke("office:show", { file: end.path }) } : undefined);
  } catch (e) {
    ui.fail((e as Error).message);
    if (handle !== null) await rpc("close", { handle }).catch(() => undefined);
    if (save !== null) await bridge.invoke("office:save-end", { handle: save, ok: false }).catch(() => undefined);
  }
}

async function upload(): Promise<void> {
  if (!folder || folder.view_only) return;
  const f = folder;
  const path = segs.slice();
  const { files } = await bridge.invoke<{ files: { token: string; name: string; size: number }[] }>("office:pick-upload");
  for (const file of files) {
    const ui = transferRow(`Uploading ${file.name}`);
    let id: number | null = null;
    try {
      const p = await rpc<{ upload: number }>("put", { folder: f.id, path: path.join("/"), name: file.name, size: file.size });
      id = p.upload;
      let next = 0;
      let done = 0;
      await new Promise<void>((resolve, reject) => {
        let inflight = 0;
        let failed = false;
        const pump = () => {
          if (failed) return;
          if (done >= file.size) return resolve();
          while (inflight < WINDOW / 2 && next < file.size) {
            const offset = next;
            next += CHUNK;
            inflight++;
            bridge
              .invoke<Uint8Array>("office:read-upload", { token: file.token, offset })
              .then((data) => sendChunk(p.upload, offset, data).then(() => data.byteLength))
              .then((n) => {
                done += n;
                inflight--;
                ui.progress(done, file.size);
                pump();
              })
              .catch((e) => {
                failed = true;
                reject(e);
              });
          }
        };
        pump();
      });
      const end = await rpc<{ name: string }>("put-end", { upload: p.upload });
      id = null;
      ui.finish(end.name === file.name ? "Uploaded" : `Uploaded as "${end.name}" (a file with that name was already there)`);
    } catch (e) {
      ui.fail((e as Error).message);
      if (id !== null) await rpc("put-cancel", { upload: id }).catch(() => undefined);
    } finally {
      void bridge.invoke("office:done-upload", { token: file.token });
    }
  }
  if (folder === f && segs.join("/") === path.join("/")) void openFolder(f, path);
}

// ---- wiring -----------------------------------------------------------------------------

$("refresh").addEventListener("click", () => {
  if (!dc) return warmUp();
void start();
  if (folder) void openFolder(folder, segs);
});
$("upload").addEventListener("click", () => void upload());
$("search").addEventListener("keydown", (e) => {
  if (e.key === "Enter") void search();
  if (e.key === "Escape" && folder) {
    ($("search") as HTMLInputElement).value = "";
    void openFolder(folder, segs);
  }
});
$("search-go").addEventListener("click", () => void search());
$("up").addEventListener("click", () => {
  if (folder && segs.length) void openFolder(folder, segs.slice(0, -1));
});

void start();
