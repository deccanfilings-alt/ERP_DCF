// The app's own UI (top bar, tabs, address bar, start page, dialogs). Classic
// script: no imports, talks to main only through window.ws (preload), named
// `bridge` here.

interface TabInfo { id: number; url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; zoom: number; blank: boolean }
type WorkKind = "job" | "task" | "client";
/** A job, task or client (main checks it again: shared/work.ts). */
interface Work { kind: WorkKind; id: string; title: string; detail: string; client_name: string | null; due_date: string | null; website_order_id: string | null; mine: boolean }
interface DownloadRow { id: number; name: string; folder: string; state: string; received: number; total: number; at: string; missing: boolean }
interface AppState {
  crmUrl: string;
  paired: boolean;
  userName: string | null;
  work: Work | null;
  onBreak: boolean;
  /** Clocked out in the CRM: nothing is tracked until clock-in. */
  offShift: boolean;
  /** Clocked in on the CRM: the break button also pauses the CRM clock. */
  clockOn: boolean;
  tabs: TabInfo[];
  activeTabId: number | null;
  quick: Array<{ key: string; label: string; url: string }>;
  splitRatio: number;
  crmCollapsed: boolean;
  /** Pane positions main used for the web views (DIPs). */
  panes: { crmW: number; rightX: number };
  pending: number;
  lastSync: { at: string; ok: boolean; message: string } | null;
  downloads: DownloadRow[];
  downloadSummary: { active: number; percent: number | null };
  downloadsRoot: string;
  version: string;
}
interface WsApi {
  invoke(channel: string, arg?: Record<string, unknown>): Promise<unknown>;
  onState(cb: (s: AppState) => void): void;
  onCommand?(cb: (name: string) => void): void;
}

const bridge = (window as unknown as { ws: WsApi }).ws;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const SPLITTER_W = 6;
let state: AppState | null = null;
let jobSince = Date.now();
let lastJobId: string | null = null;
let addressEditing = false;

function el(tag: string, attrs: Record<string, string> = {}, text?: string): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

function fmt(ms: number): string {
  const m = Math.floor(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}

// ---------------------------------------------------------------
// Icons (inline SVG, 24px grid, stroke style). Static strings only.
// ---------------------------------------------------------------
const ICONS: Record<string, string> = {
  "arrow-left": '<path d="M19 12H5M12 19l-7-7 7-7"/>',
  "arrow-right": '<path d="M5 12h14M12 5l7 7-7 7"/>',
  reload: '<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>',
  stop: '<path d="M18 6 6 18M6 6l12 12"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  "zoom-in": '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M11 8v6M8 11h6"/>',
  "zoom-out": '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M8 11h6"/>',
  printer: '<path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M6 14h12v7H6z"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5"/><path d="M5 20h14"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  "sidebar-open": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M13 10l2 2-2 2"/>',
  "chevron-down": '<path d="m6 9 6 6 6-6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  coffee: '<path d="M17 8h1a3 3 0 0 1 0 6h-1"/><path d="M3 8h14v6a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5z"/><path d="M7 2v2M11 2v2M15 2v2"/>',
  play: '<path d="M7 4v16l13-8z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  warn: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/>',
  task: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8 12 3 3 5-6"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
};

function icon(name: string, size = 16): SVGSVGElement {
  const tpl = document.createElement("template");
  tpl.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ""}</svg>`;
  return tpl.content.firstElementChild as SVGSVGElement;
}

function setIcon(target: HTMLElement, name: string, size = 16): void {
  if (target.dataset.drawn === name) return;
  target.dataset.drawn = name;
  target.replaceChildren(icon(name, size));
}

for (const node of Array.from(document.querySelectorAll<HTMLElement>("[data-icon]"))) {
  // Buttons that also hold text or a badge keep it; the icon goes first.
  const name = node.dataset.icon!;
  if (node.childElementCount === 0 && !node.textContent?.trim()) setIcon(node, name);
}

// ---------------------------------------------------------------
// Portals: names and colours for tabs, the address bar and the start page
// ---------------------------------------------------------------
interface Portal { key: string; name: string; short: string; mini: string; color: string; desc: string; hosts: string[] }
const PORTALS: Portal[] = [
  { key: "gst", name: "GST Portal", short: "GST", mini: "G", color: "#0f766e", desc: "Returns, registration, notices", hosts: ["gst.gov.in"] },
  { key: "incometax", name: "Income Tax", short: "IT", mini: "IT", color: "#1d4ed8", desc: "e-Filing, ITR-V, refunds", hosts: ["incometax.gov.in"] },
  { key: "mca", name: "MCA21", short: "MCA", mini: "M", color: "#7c3aed", desc: "Company filings, DSC sign", hosts: ["mca.gov.in"] },
  { key: "traces", name: "TRACES", short: "TDS", mini: "T", color: "#c2410c", desc: "TDS statements, Form 16", hosts: ["tdscpc.gov.in"] },
  { key: "google", name: "Google", short: "G", mini: "G", color: "#475569", desc: "Search the web", hosts: ["google.com", "google.co.in"] },
];

function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

function portalFor(url: string): Portal | null {
  const h = hostOf(url);
  if (!h) return null;
  return PORTALS.find((p) => p.hosts.some((d) => h === d || h.endsWith(`.${d}`))) ?? null;
}

/** 16px badge for a tab: spinner while loading, portal colour, else a globe. */
function favicon(t: { url: string; loading: boolean; blank?: boolean }): HTMLElement {
  if (t.loading && !t.blank) return el("span", { class: "fav spin" });
  const p = portalFor(t.url);
  if (p) {
    const b = el("span", { class: "fav" }, p.mini);
    b.style.background = p.color;
    return b;
  }
  const g = el("span", { class: "fav globe" });
  g.appendChild(icon(t.blank ? "search" : "globe", 14));
  return g;
}

function initials(name: string | null): string {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

const KIND_NAME: Record<WorkKind, string> = { job: "Job", task: "Task", client: "Client" };
const KIND_ICON: Record<WorkKind, string> = { job: "briefcase", task: "task", client: "user" };

function workTitle(w: Work): string {
  return w.kind === "client" ? w.title : [w.title, w.client_name].filter(Boolean).join(" · ");
}

// ---------------------------------------------------------------
// Render
// ---------------------------------------------------------------
function render(s: AppState, dragRatio?: number): void {
  state = s;
  renderTopBar(s);

  // Panes
  const crmW =
    dragRatio !== undefined ? Math.round((window.innerWidth - SPLITTER_W) * dragRatio) : s.crmCollapsed ? 0 : s.panes.crmW;
  $("left").style.width = `${crmW}px`;
  $("left").style.display = s.crmCollapsed ? "none" : "";
  $("splitter").style.left = `${crmW}px`;
  $("splitter").style.display = s.crmCollapsed ? "none" : "";
  $("right").style.left = s.crmCollapsed ? "0" : `${crmW + SPLITTER_W}px`;
  setIcon($("crm-toggle"), s.crmCollapsed ? "sidebar-open" : "sidebar");
  $("crm-toggle").title = s.crmCollapsed ? "Show the CRM" : "Hide the CRM";

  renderQuick(s);
  renderTabs(s);

  const active = s.tabs.find((t) => t.id === s.activeTabId) ?? null;
  const onPage = !!active && !active.blank;

  // Address bar
  const addr = $<HTMLInputElement>("address");
  if (!addressEditing) addr.value = onPage ? active.url : "";
  renderSiteBadge(onPage ? active : null);
  ($("back") as HTMLButtonElement).disabled = !active?.canGoBack;
  ($("forward") as HTMLButtonElement).disabled = !active?.canGoForward;
  const loading = onPage && active.loading;
  setIcon($("reload"), loading ? "stop" : "reload");
  $("reload").title = loading ? "Stop" : "Reload (F5)";
  $("loadbar").hidden = !loading;
  const zoomPct = Math.round(100 * Math.pow(1.2, active?.zoom ?? 0));
  const zoomChip = $("zoom-reset");
  zoomChip.hidden = !onPage || zoomPct === 100;
  zoomChip.textContent = `${zoomPct}%`;
  for (const id of ["reload", "zoom-in", "zoom-out", "print", "external", "find-open"]) {
    ($(id) as HTMLButtonElement).disabled = !onPage;
  }
  if (!onPage && !$("find-box").hidden) closeFind();

  // Start page
  $("tab-empty").style.display = onPage ? "none" : "";
  if (!onPage) renderStart(s);

  renderDownloads(s);
}

function renderTopBar(s: AppState): void {
  const label = $("job-label");
  if (s.work) {
    label.textContent = `${s.work.kind === "job" ? "" : `${KIND_NAME[s.work.kind]}: `}${workTitle(s.work)}`;
    label.className = "job";
    $("job-change").title = `${KIND_NAME[s.work.kind]} · ${[workTitle(s.work), s.work.detail].filter(Boolean).join(" · ")}\nClick to change`;
  } else {
    label.textContent = "Nothing picked";
    label.className = "job none";
    $("job-change").title = "Pick the job, task or client you're working on";
  }
  $("job-dot").className = `dot${s.work ? " on" : ""}`;
  if ((s.work?.id ?? null) !== lastJobId) {
    lastJobId = s.work?.id ?? null;
    jobSince = Date.now();
  }
  $("job-none").hidden = !s.work;

  const tracking = $("tracking");
  const paused = s.onBreak || s.offShift;
  tracking.className = paused ? "pill paused" : "pill on";
  tracking.querySelector(".pill-text")!.textContent = s.onBreak ? "On a break" : s.offShift ? "Clocked out" : "Tracking on";
  tracking.title = s.offShift ? "You clocked out in the CRM. Tracking starts again when you clock in." : "";
  const br = $("break");
  br.title = s.clockOn
    ? "Pause tracking and your CRM clock together. Only the length of the break is logged."
    : "Pause tracking. Only the length of the break is logged.";
  br.classList.toggle("on", s.onBreak);
  br.querySelector(".break-text")!.textContent = s.onBreak ? "End break" : "Take a break";
  setIcon(br.querySelector<HTMLElement>("[data-icon]")!, s.onBreak ? "play" : "coffee", 15);

  const avatar = $("account-avatar");
  avatar.className = `avatar${s.paired ? "" : " unpaired"}`;
  if (s.paired) {
    delete avatar.dataset.drawn;
    avatar.textContent = initials(s.userName);
  } else setIcon(avatar, "lock", 13);
  $("account-name").textContent = s.paired ? (s.userName ?? "Paired") : "Pair with CRM";

  const sync = $("sync");
  const offline = s.paired && !!s.lastSync && !s.lastSync.ok;
  sync.className = `sync${!s.paired ? " unpaired" : offline ? " offline" : s.pending > 0 ? " pending" : ""}`;
  sync.querySelector(".sync-text")!.textContent = !s.paired
    ? "Not paired"
    : offline
      ? `Offline · ${s.pending} waiting`
      : s.pending > 0
        ? `${s.pending} to send`
        : "Synced";
  sync.title = !s.paired
    ? "Not paired: time is kept on this PC until you pair"
    : s.lastSync
      ? `${s.lastSync.ok ? "Last sync" : "Last error"}: ${s.lastSync.message} (${new Date(s.lastSync.at).toLocaleTimeString()})`
      : "";
}

function renderQuick(s: AppState): void {
  const quick = $("quick");
  if (quick.childElementCount) return;
  for (const q of s.quick) {
    if (q.key === "google") continue; // the address bar already searches Google
    const p = PORTALS.find((x) => x.key === q.key);
    const b = el("button", { type: "button", class: "qchip", title: `Open ${p?.name ?? q.label} (${q.url})` });
    b.appendChild(favicon({ url: q.url, loading: false }));
    b.appendChild(document.createTextNode(q.label));
    b.addEventListener("click", () => void bridge.invoke("tab:quick", { key: q.key }));
    quick.appendChild(b);
  }
}

function renderTabs(s: AppState): void {
  $("tabs").replaceChildren(
    ...s.tabs.map((t) => {
      const title = t.blank ? "New tab" : t.title;
      const d = el("div", { class: `tab${t.id === s.activeTabId ? " active" : ""}`, title, role: "tab" });
      d.appendChild(favicon(t));
      d.appendChild(el("span", { class: "t" }, title));
      const x = el("button", { class: "x icon-btn", type: "button", title: "Close tab (Ctrl+W)" });
      x.appendChild(icon("x", 12));
      x.addEventListener("click", (e) => {
        e.stopPropagation();
        void bridge.invoke("tab:close", { id: t.id });
      });
      d.appendChild(x);
      d.addEventListener("click", () => void bridge.invoke("tab:activate", { id: t.id }));
      d.addEventListener("auxclick", (e) => {
        if (e.button === 1) void bridge.invoke("tab:close", { id: t.id });
      });
      return d;
    }),
  );
}

function renderSiteBadge(t: TabInfo | null): void {
  const badge = $("site-badge");
  if (!t || addressEditing) {
    badge.replaceChildren(icon("search", 15));
    return;
  }
  const parts: Node[] = [];
  const secure = t.url.startsWith("https:");
  const lock = el("span", { class: secure ? "lock" : "warn", title: secure ? "Secure connection" : "Not secure" });
  lock.appendChild(icon(secure ? "lock" : "warn", 14));
  parts.push(lock);
  const p = portalFor(t.url);
  if (p) {
    const chip = el("span", { class: "portal" });
    const dot = el("span", { class: "fav" }, p.mini);
    dot.style.background = p.color;
    chip.append(dot, document.createTextNode(p.name));
    parts.push(chip);
  }
  badge.replaceChildren(...parts);
}

let tilesDrawn = false;
function renderStart(s: AppState): void {
  $("start-hello").textContent = s.userName ? `${greeting()}, ${s.userName.split(/\s+/)[0]}` : greeting();

  // The job card
  const card = $("start-job");
  card.className = `start-job${s.work ? "" : " none"}`;
  const ic = el("span", { class: "ic" });
  ic.appendChild(icon(s.work ? KIND_ICON[s.work.kind] : "clock", 18));
  const txt = el("div", { class: "txt" });
  if (s.work) {
    txt.append(
      el("div", { class: "t1" }, `Working on ${workTitle(s.work)}`),
      el("div", { class: "t2" }, [KIND_NAME[s.work.kind], s.work.detail, s.work.due_date ? `due ${s.work.due_date}` : ""].filter(Boolean).join(" · ")),
    );
  } else {
    txt.append(
      el("div", { class: "t1" }, "Nothing picked"),
      el("div", { class: "t2" }, "Pick the job, task or client you're working on, so portal time counts towards it."),
    );
  }
  const pick = el("button", { type: "button", class: s.work ? "" : "primary" }, s.work ? "Change" : "Pick what you're on");
  pick.addEventListener("click", openJobPicker);
  card.replaceChildren(ic, txt, pick);

  // Portal tiles (once)
  if (!tilesDrawn) {
    tilesDrawn = true;
    $("start-portals").replaceChildren(
      // Google isn't a tile: the search box above does that.
      ...s.quick.filter((q) => q.key !== "google").map((q) => {
        const p = PORTALS.find((x) => x.key === q.key);
        const b = el("button", { type: "button", class: "tile", title: q.url });
        const f = el("span", { class: "fav" }, p?.short ?? q.label.slice(0, 2));
        f.style.background = p?.color ?? "#64748b";
        b.append(f, el("span", { class: "name" }, p?.name ?? q.label), el("span", { class: "desc" }, p?.desc ?? ""));
        b.addEventListener("click", () => void bridge.invoke("tab:quick", { key: q.key }));
        return b;
      }),
    );
  }

  // Recent downloads (finished ones, newest first)
  const recent = s.downloads.filter((d) => d.state === "completed" && !d.missing).slice(0, 4);
  $("start-dl-wrap").hidden = recent.length === 0;
  $("start-downloads").replaceChildren(
    ...recent.map((d) => {
      const li = el("li");
      const ic2 = el("span", { class: "ic" });
      ic2.appendChild(icon("file", 16));
      const open = el("button", { type: "button", class: "secondary" }, "Open");
      open.addEventListener("click", () => void bridge.invoke("download:open", { id: d.id }));
      const folder = el("button", { type: "button", class: "secondary" }, "Folder");
      folder.addEventListener("click", () => void bridge.invoke("download:open-folder", { id: d.id }));
      li.append(ic2, el("span", { class: "n", title: d.name }, d.name), el("span", { class: "m", title: d.folder }, `${place(d, s.downloadsRoot)} · ${when(d.at)}`), open, folder);
      return li;
    }),
  );
}

// ---------------------------------------------------------------
// Downloads button + panel
// ---------------------------------------------------------------
let dlOpen = false;
let lastActive = 0;
let doneFlashUntil = 0;

function bytes(n: number): string {
  if (!(n > 0)) return "0 B";
  const u = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : v.toFixed(1).replace(/\.0$/, "")} ${u[i]}`;
}

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { day: "numeric", month: "short" });
}

/** "Client / Order - Service", from the folder under the downloads root (C:\DF Workspace). */
function place(d: DownloadRow, root: string): string {
  const rel = d.folder.startsWith(root) ? d.folder.slice(root.length).replace(/^[\\/]+/, "") : d.folder;
  return rel.split(/[\\/]/).filter(Boolean).join(" / ") || "DF Workspace";
}

function renderDownloads(s: AppState): void {
  // Button: progress while running, green for a few seconds when one finishes.
  const sum = s.downloadSummary;
  if (sum.active < lastActive) doneFlashUntil = Date.now() + 6000;
  lastActive = sum.active;
  const btn = $("dl-button");
  const badge = $("dl-badge");
  btn.classList.toggle("busy", sum.active > 0);
  btn.classList.toggle("done", sum.active === 0 && Date.now() < doneFlashUntil);
  if (sum.active > 0) {
    badge.hidden = false;
    badge.textContent = sum.percent !== null ? `${sum.percent}%` : String(sum.active);
    btn.title = `Downloading ${sum.active} file${sum.active === 1 ? "" : "s"}${sum.percent !== null ? `, ${sum.percent}%` : ""}`;
  } else if (Date.now() < doneFlashUntil) {
    badge.hidden = false;
    badge.textContent = "✓";
    btn.title = "Download finished. Click to see it.";
  } else {
    badge.hidden = true;
    btn.title = "Downloads";
  }

  if (!dlOpen) return;
  $("dl-empty").hidden = s.downloads.length > 0;
  ($("dl-clear") as HTMLButtonElement).disabled = !s.downloads.some((d) => d.state !== "progressing");
  $("dl-list").replaceChildren(
    ...s.downloads.map((d) => {
      const li = el("li");
      li.appendChild(el("span", { class: `n${d.missing ? " missing" : ""}`, title: d.name }, d.name));
      const acts = el("span", { class: "acts" });
      const button = (label: string, channel: string, title: string, cls = "") => {
        const b = el("button", { type: "button", title, class: cls }, label);
        b.addEventListener("click", () => void bridge.invoke(channel, { id: d.id }));
        acts.appendChild(b);
      };
      let meta: string;
      let bad = false;
      if (d.state === "progressing") {
        const pct = d.total > 0 ? Math.floor((100 * d.received) / d.total) : null;
        meta = d.total > 0 ? `${bytes(d.received)} of ${bytes(d.total)} (${pct}%)` : `${bytes(d.received)} so far`;
        button("Cancel", "download:cancel", "Stop this download", "secondary");
      } else if (d.state === "completed" && d.missing) {
        meta = "Moved or deleted";
        bad = true;
        button("Folder", "download:open-folder", "Open the folder it was saved in", "secondary");
      } else if (d.state === "completed") {
        meta = `${bytes(d.total || d.received)} · ${when(d.at)}`;
        button("Open", "download:open", "Open the file");
        button("Show in folder", "download:open-folder", "Show the file in its folder", "secondary");
      } else {
        meta = d.state === "cancelled" ? "Cancelled" : "Failed: download again from the portal";
        bad = d.state !== "cancelled";
      }
      li.appendChild(acts);
      li.appendChild(el("span", { class: `meta${bad ? " bad" : ""}` }, meta));
      li.appendChild(el("span", { class: "meta", title: d.folder }, place(d, s.downloadsRoot)));
      if (d.state === "progressing" && d.total > 0) {
        const bar = el("span", { class: "bar" });
        const fill = el("i");
        fill.style.width = `${Math.floor((100 * d.received) / d.total)}%`;
        bar.appendChild(fill);
        li.appendChild(bar);
      }
      return li;
    }),
  );
}

function setDownloadsOpen(open: boolean): void {
  if (open === dlOpen) return;
  dlOpen = open;
  $("dl-panel").hidden = !open;
  $("dl-backdrop").hidden = !open;
  $("dl-button").setAttribute("aria-expanded", String(open));
  // The portal page is drawn on top of this UI, so hide it while the panel is open (the CRM stays).
  void bridge.invoke("layout:overlay", { open, keepCrm: true });
  if (open && state) renderDownloads(state);
}

$("dl-button").addEventListener("click", () => setDownloadsOpen(!dlOpen));
$("dl-backdrop").addEventListener("click", () => setDownloadsOpen(false));
$("dl-close").addEventListener("click", () => setDownloadsOpen(false));
$("dl-root").addEventListener("click", () => void bridge.invoke("download:open-root"));
$("dl-clear").addEventListener("click", () => void bridge.invoke("download:clear"));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && dlOpen) setDownloadsOpen(false);
});
// Clear the green tick once its few seconds are up.
setInterval(() => {
  if (state && doneFlashUntil && Date.now() > doneFlashUntil) {
    doneFlashUntil = 0;
    renderDownloads(state);
  }
}, 1000);

// Job timer
const timerEl = $("job-timer");
const timerText = el("span");
function tickTimer(): void {
  if (!state?.work) {
    timerEl.replaceChildren();
    return;
  }
  if (!timerEl.childElementCount) timerEl.append(icon("clock", 13), timerText);
  timerText.textContent = fmt(Date.now() - jobSince);
}
setInterval(tickTimer, 1000);

// ---------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------
/** keepCrm: the dialog covers only the portal side, so the CRM stays usable (pairing). */
function openDialog(id: string, keepCrm = false): void {
  void bridge.invoke("layout:overlay", { open: true, keepCrm });
  const ov = $("overlay");
  ov.style.left = keepCrm && state && !state.crmCollapsed ? `${state.panes.rightX}px` : "0";
  ov.style.top = keepCrm ? "44px" : "0";
  ov.hidden = false;
  for (const d of Array.from(document.querySelectorAll<HTMLElement>(".dialog"))) d.hidden = d.id !== id;
}
function closeDialog(): void {
  $("overlay").hidden = true;
  void bridge.invoke("layout:overlay", { open: false });
}
for (const b of Array.from(document.querySelectorAll("[data-close]"))) b.addEventListener("click", closeDialog);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("overlay").hidden) closeDialog();
});

$("pair-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const code = $<HTMLInputElement>("pair-code").value;
  $("pair-error").textContent = "";
  try {
    await bridge.invoke("pair", { code });
    $<HTMLInputElement>("pair-code").value = "";
    closeDialog();
  } catch (err) {
    $("pair-error").textContent = String((err as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
  }
});

$("account").addEventListener("click", () => {
  if (!state?.paired) return openDialog("pair-dialog", true);
  $("account-info").textContent = `Paired as ${state.userName ?? "unknown"} with ${state.crmUrl}. App version ${state.version}.`;
  openDialog("account-dialog");
});
$("unpair").addEventListener("click", async () => {
  await bridge.invoke("unpair");
  closeDialog();
});

const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// The picker: Jobs | Tasks | Clients (0.1.11).
let searchTimer: number | undefined;
let pickKind: WorkKind = "job";
let loadSeq = 0;
const PICK_TEXT: Record<WorkKind, { search: string; all: string; none: string; noneMine: string }> = {
  job: { search: "Search service, order or client", all: "All open jobs (not only mine)", none: "No open jobs.", noneMine: "No open jobs assigned to you. Tick “All open jobs”." },
  task: { search: "Search task or client", all: "All open tasks (not only mine)", none: "No open tasks.", noneMine: "No open tasks assigned to you. Tick “All open tasks”." },
  client: { search: "Search name, company or phone", all: "All clients (not only the ones I handle)", none: "No clients match.", noneMine: "No clients handled by you. Search, or tick “All clients”." },
};

async function loadJobs(): Promise<void> {
  const seq = ++loadSeq;
  const kind = pickKind;
  const q = $<HTMLInputElement>("job-search").value.trim();
  const all = $<HTMLInputElement>("job-all").checked;
  // Clients can be thousands: the CRM searches them. Jobs and tasks are
  // filtered here, as you type.
  const res = (await bridge.invoke("jobs:list", { kind, scope: all ? "all" : "mine", q: kind === "client" ? q : "" })) as { items?: Work[]; error?: string };
  if (seq !== loadSeq) return; // a newer search is on its way
  $("job-error").textContent = res.error ?? "";
  const needle = kind === "client" ? "" : q.toLowerCase();
  const items = (res.items ?? []).filter(
    (w) => !needle || [w.title, w.detail, w.client_name ?? ""].some((v) => v.toLowerCase().includes(needle)),
  );
  const today = todayKey();
  const text = PICK_TEXT[kind];
  $("job-list").replaceChildren(
    ...(items.length === 0
      ? [el("li", { class: "empty" }, res.error ? "" : all || q ? text.none : text.noneMine)]
      : items.map((w) => {
          const li = el("li", { class: `job-row${state?.work?.kind === w.kind && state.work.id === w.id ? " current" : ""}` });
          const main = el("div", { class: "jr-main" });
          main.append(el("div", { class: "jr-title" }, workTitle(w)), el("div", { class: "meta" }, w.detail));
          li.append(main);
          if (w.due_date) li.append(el("span", { class: `due${w.due_date < today ? " late" : ""}` }, `due ${w.due_date}`));
          li.addEventListener("click", async () => {
            await bridge.invoke("job:set", { work: w as unknown as Record<string, unknown> });
            closeDialog();
          });
          return li;
        })),
  );
}

function setPickKind(kind: WorkKind): void {
  pickKind = kind;
  document.querySelectorAll<HTMLButtonElement>(".pick-kinds [data-kind]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.kind === kind)));
  $<HTMLInputElement>("job-search").placeholder = PICK_TEXT[kind].search;
  $("job-all-label").textContent = PICK_TEXT[kind].all;
  $("job-list").replaceChildren();
  void loadJobs();
}
document.querySelectorAll<HTMLButtonElement>(".pick-kinds [data-kind]").forEach((b) =>
  b.addEventListener("click", () => setPickKind(b.dataset.kind as WorkKind)),
);
function openJobPicker(): void {
  if (!state?.paired) return openDialog("pair-dialog", true);
  openDialog("job-dialog");
  $<HTMLInputElement>("job-search").focus();
  // Open on the kind you're working on (jobs if nothing).
  setPickKind(state?.work?.kind ?? pickKind);
}
$("job-change").addEventListener("click", openJobPicker);
$("job-search").addEventListener("input", () => {
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => void loadJobs(), 200);
});
$("job-all").addEventListener("change", () => void loadJobs());
$("job-none").addEventListener("click", () => void bridge.invoke("job:set", { work: null }));

// ---------------------------------------------------------------
// Toolbar
// ---------------------------------------------------------------
const activeId = () => state?.activeTabId ?? null;
const activeTab = () => state?.tabs.find((x) => x.id === activeId()) ?? null;
$("break").addEventListener("click", () => void bridge.invoke("break:toggle"));
$("office").addEventListener("click", () => void bridge.invoke("office:open"));
$("tab-new").addEventListener("click", () => void bridge.invoke("tab:new"));
$("back").addEventListener("click", () => void bridge.invoke("tab:back", { id: activeId() }));
$("forward").addEventListener("click", () => void bridge.invoke("tab:forward", { id: activeId() }));
$("reload").addEventListener("click", () => {
  void bridge.invoke(activeTab()?.loading ? "tab:stop" : "tab:reload", { id: activeId() });
});
$("zoom-in").addEventListener("click", () => void bridge.invoke("tab:zoom", { id: activeId(), delta: 1 }));
$("zoom-out").addEventListener("click", () => void bridge.invoke("tab:zoom", { id: activeId(), delta: -1 }));
$("zoom-reset").addEventListener("click", () => void bridge.invoke("tab:zoom", { id: activeId(), delta: 0 }));
$("print").addEventListener("click", () => void bridge.invoke("tab:print", { id: activeId() }));
$("external").addEventListener("click", () => void bridge.invoke("tab:external", { id: activeId() }));
$("crm-home").addEventListener("click", () => void bridge.invoke("crm:home"));
$("crm-toggle").addEventListener("click", () => void bridge.invoke("layout:collapse", { collapsed: !state?.crmCollapsed }));

/** Go somewhere: in the start page's tab when there is one, else a new tab. */
function go(input: string): void {
  const text = input.trim();
  if (!text) return;
  const t = activeTab();
  if (t) void bridge.invoke("tab:navigate", { id: t.id, input: text });
  else void bridge.invoke("tab:new", { url: text });
}

const address = $<HTMLInputElement>("address");
address.addEventListener("focus", () => {
  addressEditing = true;
  address.select();
  renderSiteBadge(null);
});
address.addEventListener("blur", () => {
  addressEditing = false;
  if (state) render(state);
});
address.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    address.blur();
  }
});
$("address-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = address.value;
  addressEditing = false;
  address.blur();
  go(input);
});

$("start-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>("start-input");
  go(input.value);
  input.value = "";
});

// Find in page
const find = $<HTMLInputElement>("find");
function openFind(): void {
  if (!activeTab() || activeTab()?.blank) return;
  $("find-box").hidden = false;
  $("find-open").hidden = true;
  find.focus();
  find.select();
}
function closeFind(): void {
  $("find-box").hidden = true;
  $("find-open").hidden = false;
  if (find.value) void bridge.invoke("tab:find", { id: activeId(), text: "" });
  find.value = "";
}
$("find-open").addEventListener("click", openFind);
$("find-close").addEventListener("click", closeFind);
find.addEventListener("input", () => void bridge.invoke("tab:find", { id: activeId(), text: find.value }));
find.addEventListener("keydown", (e) => {
  if (e.key === "Enter") void bridge.invoke("tab:find", { id: activeId(), text: find.value, next: true, forward: !e.shiftKey });
  if (e.key === "Escape") closeFind();
});

// Shortcuts handled in main that need this UI (Ctrl+L, Ctrl+F).
bridge.onCommand?.((name) => {
  if (name === "find") return openFind();
  const t = activeTab();
  if (!t || t.blank) $<HTMLInputElement>("start-input").focus();
  else address.focus();
});

// Splitter: the web views are hidden while dragging so the mouse stays here.
const splitter = $("splitter");
splitter.addEventListener("mousedown", (e) => {
  e.preventDefault();
  void bridge.invoke("layout:overlay", { open: true });
  const move = (ev: MouseEvent) => {
    const r = Math.min(0.85, Math.max(0.15, ev.clientX / window.innerWidth));
    if (state) render(state, r);
  };
  const up = (ev: MouseEvent) => {
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
    const r = Math.min(0.85, Math.max(0.15, ev.clientX / window.innerWidth));
    void bridge.invoke("layout:split", { ratio: r }).then(() => bridge.invoke("layout:overlay", { open: false }));
  };
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", up);
});
splitter.addEventListener("dblclick", () => void bridge.invoke("layout:collapse", { collapsed: true }));
window.addEventListener("resize", () => state && render(state));

// ---------------------------------------------------------------
bridge.onState((s) => render(s));
void bridge.invoke("state:get").then((s) => {
  render(s as AppState);
  tickTimer();
  if (!(s as AppState).paired) openDialog("pair-dialog", true);
});
