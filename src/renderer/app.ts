// The app's own UI (job bar, tabs, address bar, dialogs). Classic script:
// no imports, talks to main only through window.ws (preload), named `bridge` here.

interface TabInfo { id: number; url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; zoom: number }
interface Job { id: string; service_name: string; website_order_id: string; client_name: string | null; stage: string; due_date: string | null; mine: boolean }
interface DownloadRow { id: number; name: string; state: string; received: number; total: number }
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
  showDownloads: boolean;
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

  // Downloads
  const dl = $("downloads");
  dl.hidden = !s.showDownloads;
  dl.replaceChildren(
    ...s.downloads.map((d) => {
      const row = el("div", { class: "dl" });
      const pct = d.total > 0 ? ` ${Math.round((100 * d.received) / d.total)}%` : "";
      row.appendChild(el("span", { class: "n", title: d.name }, d.name));
      row.appendChild(el("span", { class: "muted" }, d.state === "completed" ? "done" : d.state === "progressing" ? `…${pct}` : d.state));
      if (d.state === "completed") {
        const open = el("button", { type: "button" }, "Open");
        open.addEventListener("click", () => void bridge.invoke("download:open", { id: d.id }));
        row.appendChild(open);
      }
      const folder = el("button", { type: "button" }, "Open folder");
      folder.addEventListener("click", () => void bridge.invoke("download:open-folder", { id: d.id }));
      row.appendChild(folder);
      return row;
    }),
    (() => {
      const close = el("button", { type: "button", title: "Hide downloads" }, "×");
      close.addEventListener("click", () => void bridge.invoke("layout:downloads", { show: false }));
      return close;
    })(),
  );
}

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
