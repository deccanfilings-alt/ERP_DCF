// Deccan Filings Workspace for Chrome: background service worker.
//
// Logs time in the focused Chrome tab, like the desktop app's tracker, but
// only work sites by name (core.ts workOnlyUrl). Reads only the tab's address
// and title through chrome.tabs: nothing is injected into pages, and no
// clicks, keys or page contents are seen.
//
// Chrome stops this worker when it's quiet, so everything lives in
// chrome.storage.local: the token, the queue of segments to send, the
// private break, and a snapshot of the open segment (saved on every event
// and every 30 s) that is sent if the worker was stopped mid-segment.

import { Tracker, type Segment } from "../shared/tracker";
import { BATCH, CRM_URL, afterSend, breakSegment, enqueue, normalizeCode, workOnlyUrl } from "./core";

interface Stored {
  token?: string;
  user?: string;
  queue?: Segment[];
  open?: Segment | null;
  breakStart?: number | null;
  lastSync?: number;
  lastError?: string | null;
}

const get = <K extends keyof Stored>(...keys: K[]) => chrome.storage.local.get(keys) as Promise<Pick<Stored, K>>;
const set = (v: Stored) => chrome.storage.local.set(v);

// Storage updates run one at a time, so two events can't lose each other's segments.
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn, fn);
  chain = p.catch(() => undefined);
  return p;
}

const addSegment = (s: Segment) =>
  serial(async () => {
    const { token, queue } = await get("token", "queue");
    if (!token) return; // not paired: nothing is logged
    await set({ queue: enqueue(queue ?? [], s) });
  });

const tracker = new Tracker({ emit: (s) => void addSegment(s) });
let onBreak = false;

const saveSnapshot = () => serial(() => set({ open: tracker.peek() }));

async function badge() {
  const { token } = await get("token");
  const text = !token ? "OFF" : onBreak ? "||" : "";
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color: onBreak ? "#d97706" : "#b91c1c" });
  await chrome.action.setTitle({
    title: !token ? "Workspace: not paired" : onBreak ? "Workspace: private break" : "Workspace: tracking work sites",
  });
}

// --- what's in focus --------------------------------------------------

async function focusCurrent() {
  if (onBreak) return tracker.focusTab(null);
  const win = await chrome.windows.getLastFocused({ populate: false }).catch(() => null);
  if (!win || !win.focused || win.incognito) {
    tracker.appBlur();
    return;
  }
  tracker.appFocus();
  const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  tracker.focusTab(tab?.id !== undefined && tab.url ? { id: tab.id, url: workOnlyUrl(tab.url), title: tab.title ?? "" } : null);
}

async function event(fn: () => void | Promise<void>) {
  await ready;
  await fn();
  await saveSnapshot();
}

chrome.tabs.onActivated.addListener(() => void event(focusCurrent));
chrome.windows.onFocusChanged.addListener(() => void event(focusCurrent));
chrome.tabs.onRemoved.addListener((tabId) => void event(() => tracker.tabClosed(tabId)));
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (onBreak) return;
  if (info.url) void event(() => tracker.navigate(tabId, workOnlyUrl(info.url!)));
  if (info.title) void event(() => tracker.title(tabId, info.title!));
});

// Idle after 5 minutes without input; locked screen counts as idle straight away.
const IDLE_SECONDS = 300;
chrome.idle.setDetectionInterval(IDLE_SECONDS);
chrome.idle.onStateChanged.addListener((state) =>
  void event(() => {
    if (state === "active") tracker.idleEnd();
    else tracker.idleStart(state === "idle" ? IDLE_SECONDS : 0);
  }),
);

// --- every 30 s: 5-minute cap, snapshot, send ---------------------------

chrome.alarms.create("tick", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name !== "tick") return;
  void event(() => tracker.tick()).then(() => sync());
});

let syncing = false;
async function sync() {
  if (syncing) return;
  syncing = true;
  try {
    const { token, queue, lastSync } = await get("token", "queue", "lastSync");
    if (!token || !queue?.length || Date.now() - (lastSync ?? 0) < 55_000) return;
    const batch = queue.slice(0, BATCH);
    let res: Response;
    try {
      res = await fetch(`${CRM_URL}/api/workspace/activity`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ segments: batch }),
      });
    } catch {
      await set({ lastError: "Offline: will send when the CRM can be reached." });
      return;
    }
    if (res.status === 401) {
      // Revoked in the CRM: stop logging until paired again.
      await serial(async () => {
        await chrome.storage.local.remove(["token", "user"]);
        await set({ queue: [], open: null, lastError: "This browser was unpaired in the CRM." });
      });
      await badge();
      return;
    }
    if (!res.ok) {
      await set({ lastError: `The CRM answered ${res.status}. Will try again.` });
      return;
    }
    const out = (await res.json()) as { accepted?: string[]; rejected?: Array<{ id: string | null }> };
    await serial(async () => {
      const { queue: now } = await get("queue");
      await set({ queue: afterSend(now ?? [], out.accepted ?? [], out.rejected ?? []), lastSync: Date.now(), lastError: null });
    });
  } finally {
    syncing = false;
  }
}

// --- popup messages ------------------------------------------------------

type Msg = { type: "status" } | { type: "pair"; code: string } | { type: "break"; on: boolean };

async function pair(input: string) {
  const code = normalizeCode(input);
  if (!code) return { error: "Enter the 8-character code shown in the CRM." };
  const res = await fetch(`${CRM_URL}/api/workspace/devices`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, device_name: "Windows PC", kind: "chrome" }),
  }).catch(() => null);
  if (!res) return { error: "Couldn't reach the CRM. Check the internet connection." };
  const j = (await res.json().catch(() => ({}))) as { token?: string; user?: { name?: string | null }; error?: string };
  if (!res.ok || !j.token) return { error: j.error ?? `Pairing failed (${res.status}).` };
  await serial(() => set({ token: j.token, user: j.user?.name ?? "", queue: [], open: null, lastError: null, lastSync: 0 }));
  await focusCurrent();
  await badge();
  return { ok: true };
}

async function setBreak(on: boolean) {
  if (on === onBreak) return;
  if (on) {
    tracker.flush();
    onBreak = true;
    await set({ breakStart: Date.now() });
  } else {
    const { breakStart } = await get("breakStart");
    onBreak = false;
    await set({ breakStart: null });
    const s = breakStart ? breakSegment(crypto.randomUUID(), breakStart, Date.now()) : null;
    if (s) await addSegment(s);
    await focusCurrent();
  }
  await saveSnapshot();
  await badge();
}

chrome.runtime.onMessage.addListener((msg: Msg, _sender, reply) => {
  void (async () => {
    await ready;
    if (msg.type === "pair") return reply(await pair(msg.code));
    if (msg.type === "break") await setBreak(msg.on);
    const { token, user, queue, lastSync, lastError } = await get("token", "user", "queue", "lastSync", "lastError");
    reply({ paired: !!token, user: user ?? "", onBreak, pending: queue?.length ?? 0, lastSync: lastSync ?? 0, lastError: lastError ?? null });
  })();
  return true; // reply comes later
});

// --- start-up (also after Chrome stopped and restarted this worker) ---------

const ready = (async () => {
  const { open, breakStart } = await get("open", "breakStart");
  // The worker was stopped mid-segment: send what was last saved of it.
  if (open) await addSegment(open);
  await set({ open: null });
  onBreak = !!breakStart;
  const state = await chrome.idle.queryState(IDLE_SECONDS);
  if (state !== "active") tracker.idleStart(0);
  await focusCurrent();
  await badge();
})();
