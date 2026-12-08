import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { afterSend, breakSegment, enqueue, normalizeCode, OTHER_URL, workOnlyUrl } from "../src/extension/core";
import { Tracker, type Segment } from "../src/shared/tracker";

describe("workOnlyUrl (option a: work sites only)", () => {
  it("keeps portals, Google work apps and the CRM", () => {
    for (const u of [
      "https://services.gst.gov.in/returns?pan=ABCDE1234F",
      "https://mail.google.com/mail/u/0/#inbox",
      "https://drive.google.com/drive/folders/x",
      "https://docs.google.com/spreadsheets/d/x",
      "https://crm.deccanfilings.com/jobs",
    ]) expect(workOnlyUrl(u)).toBe(u);
  });

  it("turns every other site into 'other'", () => {
    for (const u of ["https://www.youtube.com/watch?v=x", "https://news.example.org/a", "http://192.168.1.1/"]) {
      expect(workOnlyUrl(u)).toBe(OTHER_URL);
    }
  });

  it("leaves Chrome's own pages alone (the tracker ignores them)", () => {
    expect(workOnlyUrl("chrome://newtab/")).toBe("chrome://newtab/");
  });
});

const seg = (id: string): Segment => breakSegment(id, 0, 5000)!;

describe("queue", () => {
  it("keeps the first copy of an id and drops what the CRM answered", () => {
    let q = enqueue([], seg("a"));
    q = enqueue(q, { ...seg("a"), active_seconds: 1 });
    q = enqueue(q, seg("b"));
    q = enqueue(q, seg("c"));
    expect(q.map((s) => [s.id, s.active_seconds])).toEqual([["a", 5], ["b", 5], ["c", 5]]);
    expect(afterSend(q, ["a"], [{ id: "c" }, { id: null }]).map((s) => s.id)).toEqual(["b"]);
  });

  it("pairing codes", () => {
    expect(normalizeCode(" abcd efgh ")).toBe("ABCD-EFGH");
    expect(normalizeCode("ABCD-EFG0")).toBeNull();
  });
});

describe("Tracker.peek", () => {
  it("shows the open segment without closing it, with the id it will be sent with", () => {
    let t = 0;
    const out: Segment[] = [];
    let n = 0;
    const tr = new Tracker({ emit: (s) => out.push(s), now: () => t, uuid: () => `id-${++n}` });
    tr.focusTab({ id: 1, url: "https://mail.google.com/mail/u/0", title: "Inbox (3) - me@x.com" });
    t = 40_000;
    expect(tr.peek()).toMatchObject({ id: "id-1", domain: "mail.google.com", active_seconds: 40, title: null });
    expect(out).toEqual([]);
    t = 70_000;
    tr.flush();
    expect(out[0]).toMatchObject({ id: "id-1", active_seconds: 70 });
  });
});

// ---- background.ts against a fake Chrome ------------------------------------

type Listener = (...a: unknown[]) => unknown;
const ev = () => {
  const ls: Listener[] = [];
  return { addListener: (l: Listener) => ls.push(l), fire: (...a: unknown[]) => ls.forEach((l) => l(...a)) };
};

function fakeChrome(start: { url: string }) {
  const store: Record<string, unknown> = {};
  const c = {
    store,
    win: { id: 1, focused: true, incognito: false },
    tab: { id: 10, url: start.url, title: "t" },
    storage: {
      local: {
        get: async (keys: string[]) => Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, structuredClone(store[k])])),
        set: async (v: Record<string, unknown>) => Object.assign(store, structuredClone(v)),
        remove: async (keys: string[]) => keys.forEach((k) => delete store[k]),
      },
    },
    tabs: {
      onActivated: ev(),
      onUpdated: ev(),
      onRemoved: ev(),
      query: async () => [c.tab],
    },
    windows: { onFocusChanged: ev(), getLastFocused: async () => c.win },
    idle: { setDetectionInterval: () => undefined, onStateChanged: ev(), queryState: async () => "active" },
    alarms: { create: () => undefined, onAlarm: ev() },
    action: { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined, setTitle: async () => undefined },
    runtime: { onMessage: ev() },
  };
  return c;
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
};

describe("background worker", () => {
  let chromeFake: ReturnType<typeof fakeChrome>;
  let posts: Array<{ url: string; body: { segments?: Segment[] } & Record<string, unknown> }>;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-08T10:00:00Z") });
    posts = [];
    vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      posts.push({ url, body });
      if (url.endsWith("/devices")) return new Response(JSON.stringify({ token: "dfw_x", user: { name: "Asha" } }), { status: 201 });
      return new Response(JSON.stringify({ accepted: body.segments.map((s: Segment) => s.id), rejected: [] }));
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function load(url: string, paired = true) {
    chromeFake = fakeChrome({ url });
    if (paired) chromeFake.store.token = "dfw_x";
    vi.stubGlobal("chrome", chromeFake);
    await import("../src/extension/background");
    await flush();
  }
  const message = (msg: unknown) =>
    new Promise<Record<string, unknown>>((resolve) => chromeFake.runtime.onMessage.fire(msg, {}, resolve));
  const advance = async (ms: number) => {
    vi.setSystemTime(Date.now() + ms);
    chromeFake.alarms.onAlarm.fire({ name: "tick" });
    await flush();
  };
  const sent = () => posts.filter((p) => p.url.endsWith("/activity")).flatMap((p) => p.body.segments ?? []);

  it("logs Gmail by name and YouTube only as 'other', and sends them to the CRM", async () => {
    await load("https://mail.google.com/mail/u/0/#inbox");
    await advance(60_000);
    chromeFake.tab = { id: 11, url: "https://www.youtube.com/watch?v=x", title: "Song" };
    chromeFake.tabs.onActivated.fire({ tabId: 11 });
    await flush();
    await advance(60_000);
    await advance(5 * 60_000); // past the 5-minute cap, then sent
    const s = sent();
    expect(s[0]).toMatchObject({ domain: "mail.google.com", category: "work", active_seconds: 60, title: null, path: null });
    expect(s[1]).toMatchObject({ domain: "other", category: "other", title: null, path: null });
    expect(JSON.stringify(posts)).not.toContain("youtube");
    expect(chromeFake.store.queue).toEqual([]);
  });

  it("logs nothing before pairing; pairs as a Chrome device", async () => {
    await load("https://mail.google.com/", false);
    await advance(6 * 60_000);
    expect(sent()).toEqual([]);
    const r = await message({ type: "pair", code: "abcd-efgh" });
    expect(r).toEqual({ ok: true });
    expect(posts[0].body).toMatchObject({ code: "ABCD-EFGH", kind: "chrome" });
    expect(chromeFake.store.token).toBe("dfw_x");
  });

  it("stops while another program has focus (after the 60 s grace)", async () => {
    await load("https://mail.google.com/");
    await advance(30_000);
    chromeFake.win = { ...chromeFake.win, focused: false };
    chromeFake.windows.onFocusChanged.fire(-1);
    await flush();
    await advance(10 * 60_000);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].active_seconds).toBe(30);
  });

  it("a private break logs only its length", async () => {
    await load("https://mail.google.com/");
    await advance(20_000);
    expect(await message({ type: "break", on: true })).toMatchObject({ onBreak: true });
    await advance(10 * 60_000);
    await message({ type: "break", on: false });
    await advance(60_000);
    const s = sent();
    expect(s.map((x) => x.category)).toEqual(["work", "break"]);
    expect(s[1]).toMatchObject({ domain: "break", active_seconds: 600 });
  });

  it("sends the saved part of a segment if Chrome stopped the worker", async () => {
    await load("https://mail.google.com/");
    await advance(45_000); // snapshot saved at 45 s; then the worker is stopped
    const store = structuredClone(chromeFake.store);
    vi.resetModules();
    chromeFake = fakeChrome({ url: "https://mail.google.com/" });
    Object.assign(chromeFake.store, store);
    vi.stubGlobal("chrome", chromeFake);
    await import("../src/extension/background");
    await flush();
    await advance(60_000);
    expect(sent()[0]).toMatchObject({ domain: "mail.google.com", active_seconds: 45 });
  });
});
