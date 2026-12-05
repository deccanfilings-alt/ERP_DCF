// The app's own UI (job bar, tabs, address bar, dialogs). Classic script:
// no imports, talks to main only through window.ws (preload), named `bridge` here.

interface TabInfo { id: number; url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; zoom: number }
interface Job { id: string; service_name: string; website_order_id: string; client_name: string | null; stage: string; due_date: string | null; mine: boolean }
interface DownloadRow { id: number; name: string; folder: string; state: string; received: number; total: number; at: string; missing: boolean }
interface AppState {
  crmUrl: string;
  paired: boolean;
  userName: string | null;
  job: Job | null;
  onBreak: boolean;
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
// Render
// ---------------------------------------------------------------
function render(s: AppState, dragRatio?: number): void {
  state = s;

  // Job bar
  const label = $("job-label");
  if (s.job) {
    label.textContent = [s.job.website_order_id, s.job.service_name, s.job.client_name].filter(Boolean).join(" · ");
    label.className = "job";
  } else {
    label.textContent = "No job selected";
    label.className = "job none";
  }
  if ((s.job?.id ?? null) !== lastJobId) {
    lastJobId = s.job?.id ?? null;
    jobSince = Date.now();
  }
  ($("job-none") as HTMLButtonElement).disabled = !s.job;
  $("tracking").textContent = s.onBreak ? "Private break" : "Tracking ON";
  $("tracking").className = s.onBreak ? "pill paused" : "pill on";
  $("break").textContent = s.onBreak ? "End break" : "Private break";
  $("account").textContent = s.paired ? (s.userName ?? "Paired") : "Pair with CRM";
  $("sync").textContent = !s.paired
    ? "Not paired: time is kept on this PC"
    : s.lastSync && !s.lastSync.ok
      ? `Offline, ${s.pending} waiting`
      : s.pending > 0
        ? `${s.pending} to send`
        : "Synced";
  $("sync").title = s.lastSync ? `${s.lastSync.ok ? "Last sync" : "Last error"}: ${s.lastSync.message} (${new Date(s.lastSync.at).toLocaleTimeString()})` : "";

  // Panes
  const crmW =
    dragRatio !== undefined ? Math.round((window.innerWidth - SPLITTER_W) * dragRatio) : s.crmCollapsed ? 0 : s.panes.crmW;
  $("left").style.width = `${crmW}px`;
  $("left").style.display = s.crmCollapsed ? "none" : "";
  $("splitter").style.left = `${crmW}px`;
  $("splitter").style.display = s.crmCollapsed ? "none" : "";
  $("right").style.left = s.crmCollapsed ? "0" : `${crmW + SPLITTER_W}px`;
  $("crm-toggle").textContent = s.crmCollapsed ? "⟩" : "⟨";

  // Quick buttons (once)
  const quick = $("quick");
  if (!quick.childElementCount) {
    for (const q of s.quick) {
      const b = el("button", { type: "button", title: q.url }, q.label);
      b.addEventListener("click", () => void bridge.invoke("tab:quick", { key: q.key }));
      quick.appendChild(b);
    }
  }

  // Tabs
  const tabsEl = $("tabs");
  tabsEl.replaceChildren(
    ...s.tabs.map((t) => {
      const d = el("div", { class: `tab${t.id === s.activeTabId ? " active" : ""}`, title: t.title });
      d.appendChild(el("span", { class: "t" }, `${t.loading ? "⏳ " : ""}${t.title}`));
      const x = el("button", { class: "x", type: "button", title: "Close tab" }, "×");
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
  const active = s.tabs.find((t) => t.id === s.activeTabId) ?? null;
  $("tab-empty").style.display = active ? "none" : "";
  const addr = $<HTMLInputElement>("address");
  if (!addressEditing) addr.value = active?.url && active.url !== "about:blank" ? active.url : "";
  ($("back") as HTMLButtonElement).disabled = !active?.canGoBack;
  ($("forward") as HTMLButtonElement).disabled = !active?.canGoForward;
  $("reload").textContent = active?.loading ? "✕" : "⟳";
  $("zoom-reset").textContent = `${Math.round(100 * Math.pow(1.2, active?.zoom ?? 0))}%`;
  for (const id of ["reload", "zoom-in", "zoom-out", "zoom-reset", "print", "external", "find"]) {
    ($(id) as HTMLButtonElement | HTMLInputElement).disabled = !active;
  }

  renderDownloads(s);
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

setInterval(() => {
  $("job-timer").textContent = state?.job ? `⏱ ${fmt(Date.now() - jobSince)}` : "";
}, 1000);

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

let searchTimer: number | undefined;
async function loadJobs(): Promise<void> {
  const q = $<HTMLInputElement>("job-search").value.trim();
  const all = $<HTMLInputElement>("job-all").checked;
  const res = (await bridge.invoke("jobs:list", { scope: all ? "all" : "mine", q: "" })) as { jobs?: Job[]; error?: string };
  $("job-error").textContent = res.error ?? "";
  const needle = q.toLowerCase();
  const jobs = (res.jobs ?? []).filter(
    (j) => !needle || [j.service_name, j.website_order_id, j.client_name ?? ""].some((v) => v.toLowerCase().includes(needle)),
  );
  const list = $("job-list");
  list.replaceChildren(
    ...(jobs.length === 0
      ? [el("li", { class: "muted" }, res.error ? "" : all ? "No open jobs." : "No open jobs assigned to you. Tick “All open jobs”.")]
      : jobs.map((j) => {
          const li = el("li");
          li.appendChild(el("div", {}, `${j.website_order_id} · ${j.service_name}`));
          li.appendChild(el("div", { class: "meta" }, [j.client_name ?? "No client", j.stage.replace(/_/g, " "), j.due_date ? `due ${j.due_date}` : ""].filter(Boolean).join(" · ")));
          li.addEventListener("click", async () => {
            await bridge.invoke("job:set", { job: j as unknown as Record<string, unknown> });
            closeDialog();
          });
          return li;
        })),
  );
}
$("job-change").addEventListener("click", () => {
  if (!state?.paired) return openDialog("pair-dialog", true);
  openDialog("job-dialog");
  $<HTMLInputElement>("job-search").focus();
  void loadJobs();
});
$("job-search").addEventListener("input", () => {
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => void loadJobs(), 200);
});
$("job-all").addEventListener("change", () => void loadJobs());
$("job-none").addEventListener("click", () => void bridge.invoke("job:set", { job: null }));

// ---------------------------------------------------------------
// Toolbar
// ---------------------------------------------------------------
const activeId = () => state?.activeTabId ?? null;
$("break").addEventListener("click", () => void bridge.invoke("break:toggle"));
$("tab-new").addEventListener("click", () => void bridge.invoke("tab:new"));
$("back").addEventListener("click", () => void bridge.invoke("tab:back", { id: activeId() }));
$("forward").addEventListener("click", () => void bridge.invoke("tab:forward", { id: activeId() }));
$("reload").addEventListener("click", () => {
  const t = state?.tabs.find((x) => x.id === activeId());
  void bridge.invoke(t?.loading ? "tab:stop" : "tab:reload", { id: activeId() });
});
$("zoom-in").addEventListener("click", () => void bridge.invoke("tab:zoom", { id: activeId(), delta: 1 }));
$("zoom-out").addEventListener("click", () => void bridge.invoke("tab:zoom", { id: activeId(), delta: -1 }));
$("zoom-reset").addEventListener("click", () => void bridge.invoke("tab:zoom", { id: activeId(), delta: 0 }));
$("print").addEventListener("click", () => void bridge.invoke("tab:print", { id: activeId() }));
$("external").addEventListener("click", () => void bridge.invoke("tab:external", { id: activeId() }));
$("crm-home").addEventListener("click", () => void bridge.invoke("crm:home"));
$("crm-toggle").addEventListener("click", () => void bridge.invoke("layout:collapse", { collapsed: !state?.crmCollapsed }));

const address = $<HTMLInputElement>("address");
address.addEventListener("focus", () => {
  addressEditing = true;
  address.select();
});
address.addEventListener("blur", () => (addressEditing = false));
$("address-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = address.value;
  addressEditing = false;
  address.blur();
  if (activeId() === null) void bridge.invoke("tab:new", { url: input });
  else void bridge.invoke("tab:navigate", { id: activeId(), input });
});

const find = $<HTMLInputElement>("find");
find.addEventListener("input", () => void bridge.invoke("tab:find", { id: activeId(), text: find.value }));
find.addEventListener("keydown", (e) => {
  if (e.key === "Enter") void bridge.invoke("tab:find", { id: activeId(), text: find.value, next: true, forward: !e.shiftKey });
  if (e.key === "Escape") {
    find.value = "";
    void bridge.invoke("tab:find", { id: activeId(), text: "" });
  }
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
  if (!(s as AppState).paired) openDialog("pair-dialog", true);
});
