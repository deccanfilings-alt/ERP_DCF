import { cleanTitle, cleanUrl, DEFAULT_RULES, type Category, type CategoryRules } from "./privacy";
import { NO_WORK, type WorkIds } from "./work";

/**
 * Turns browser events into activity segments (docs/workspace.md §3).
 *
 * One segment = time in one portal-pane tab on one site for one piece of
 * work (job, task or client; 0.1.11).
 * A segment closes on: tab change, a different domain, work change, idle
 * start, app blur longer than 60 s, private break, or every 5 minutes.
 * The CRM pane is never tracked: focusing it closes the segment.
 *
 * Everything that leaves this class has been through the privacy rules
 * (domain + masked path for portals only, masked title for portals only).
 * Clicks are a plain count of mouse-button presses in the focused portal
 * tab while a segment is active: never where, never what.
 * Pure logic with an injectable clock, so it is unit-tested.
 */

export interface Segment {
  id: string;
  job_id: string | null;
  /** The task being worked on (0.1.11). */
  action_item_id: string | null;
  /** The client: picked, or the job's / task's (the CRM fills it in if missing). */
  contact_id: string | null;
  domain: string;
  path: string | null;
  title: string | null;
  category: Category | "break" | "external";
  started_at: string;
  ended_at: string;
  active_seconds: number;
  idle_seconds: number;
  /** Mouse-button presses in the tab during the segment (count only). */
  clicks: number;
}

export interface TrackerOptions {
  emit: (s: Segment) => void;
  now?: () => number;
  uuid?: () => string;
  rules?: CategoryRules;
  capMs?: number;
  blurGraceMs?: number;
}

interface Open {
  id: string;
  kind: "active" | "idle";
  key: string;
  domain: string;
  path: string | null;
  title: string | null;
  category: Category;
  work: WorkIds;
  start: number;
  clicks: number;
}

export class Tracker {
  private readonly emit: (s: Segment) => void;
  private readonly now: () => number;
  private readonly uuid: () => string;
  private readonly rules: CategoryRules;
  private readonly capMs: number;
  private readonly graceMs: number;

  private work: WorkIds = NO_WORK;
  private tab: { id: number; url: string; title: string } | null = null;
  private appFocused = true;
  private blurAt: number | null = null;
  private idle = false;
  private breakStart: number | null = null;
  private offShift = false;
  private open: Open | null = null;

  constructor(o: TrackerOptions) {
    this.emit = o.emit;
    this.now = o.now ?? Date.now;
    this.uuid = o.uuid ?? (() => crypto.randomUUID());
    this.rules = o.rules ?? DEFAULT_RULES;
    this.capMs = o.capMs ?? 5 * 60_000;
    this.graceMs = o.blurGraceMs ?? 60_000;
  }

  get onBreak(): boolean {
    return this.breakStart !== null;
  }

  /** Clocked out in the CRM: nothing is tracked and nothing is logged. */
  get isOffShift(): boolean {
    return this.offShift;
  }

  setOffShift(off: boolean): void {
    if (off === this.offShift) return;
    this.offShift = off;
    this.reconcile();
  }

  get activeJob(): string | null {
    return this.work.job_id;
  }

  /** "Working on" job only (older callers); null = none. */
  setJob(jobId: string | null): void {
    this.setWork({ ...NO_WORK, job_id: jobId });
  }

  /** "Working on" job / task / client; all null = none (still counted as general time). */
  setWork(ids: WorkIds): void {
    this.work = { job_id: ids.job_id ?? null, action_item_id: ids.action_item_id ?? null, contact_id: ids.contact_id ?? null };
    this.reconcile();
  }

  /** The portal tab in focus, or null when the CRM pane (or nothing) has focus. */
  focusTab(tab: { id: number; url: string; title: string } | null): void {
    this.tab = tab ? { ...tab } : null;
    this.reconcile();
  }

  navigate(tabId: number, url: string): void {
    if (this.tab?.id !== tabId) return;
    this.tab.url = url;
    this.reconcile();
  }

  title(tabId: number, title: string): void {
    if (this.tab?.id !== tabId) return;
    this.tab.title = title;
    if (this.open) this.open.title = cleanTitle(title, this.open.category);
  }

  /**
   * A mouse button was pressed in a portal tab. Counted only for the tab in
   * focus, while a segment is open and active (not idle, not on a break).
   */
  click(tabId: number): void {
    if (this.tab?.id !== tabId || !this.open || this.open.kind !== "active") return;
    this.open.clicks++;
  }

  /** A tab was closed: if it was the focused one, its time ends now. */
  tabClosed(tabId: number): void {
    if (this.tab?.id === tabId) this.focusTab(null);
  }

  appBlur(): void {
    if (!this.appFocused) return;
    this.appFocused = false;
    this.blurAt = this.now();
  }

  appFocus(): void {
    if (this.appFocused) return;
    this.expireBlur();
    this.appFocused = true;
    this.blurAt = null;
    this.reconcile();
  }

  /** System idle for `idleSeconds` (≥ 5 min): those seconds were idle, not active. */
  idleStart(idleSeconds: number): void {
    if (this.idle) return;
    const t = this.now();
    if (this.open && this.open.kind === "active") this.close(t, Math.max(0, idleSeconds) * 1000);
    this.idle = true;
    this.reconcile();
  }

  idleEnd(): void {
    if (!this.idle) return;
    this.idle = false;
    this.reconcile();
  }

  /** Private break: nothing is tracked; only the break's duration is logged. */
  startBreak(): void {
    if (this.breakStart !== null) return;
    this.close(this.now());
    this.breakStart = this.now();
  }

  endBreak(): void {
    if (this.breakStart === null) return;
    const start = this.breakStart;
    const end = this.now();
    this.breakStart = null;
    if (end - start >= 1000) {
      this.emit({
        id: this.uuid(),
        ...NO_WORK,
        domain: "break",
        path: null,
        title: null,
        category: "break",
        started_at: new Date(start).toISOString(),
        ended_at: new Date(end).toISOString(),
        active_seconds: Math.round((end - start) / 1000),
        idle_seconds: 0,
        clicks: 0,
      });
    }
    this.reconcile();
  }

  /** "Open in Chrome": logged as a zero-length external event (domain only). */
  externalOpen(url: string): void {
    const c = cleanUrl(url, this.rules);
    if (!c) return;
    const at = new Date(this.now()).toISOString();
    this.emit({
      id: this.uuid(),
      ...this.work,
      domain: c.domain,
      path: c.path,
      title: null,
      category: "external",
      started_at: at,
      ended_at: at,
      active_seconds: 0,
      idle_seconds: 0,
      clicks: 0,
    });
  }

  /** Call every few seconds: applies the 5-minute cap and the blur limit. */
  tick(): void {
    this.expireBlur();
    if (this.open && this.now() - this.open.start >= this.capMs) {
      this.close(this.now());
      this.reconcile();
    }
  }

  /** Close whatever is open (quit, sleep, lock). */
  flush(): void {
    if (this.breakStart !== null) this.endBreak();
    this.expireBlur();
    this.close(this.now());
  }

  // ---------------------------------------------------------------

  /** Blurred for longer than the grace period: the segment ended when focus left. */
  private expireBlur(): void {
    if (this.blurAt !== null && this.now() - this.blurAt > this.graceMs && this.open) {
      this.close(this.blurAt);
    }
  }

  private wanted(): Omit<Open, "id" | "start" | "clicks"> | null {
    if (this.breakStart !== null || this.offShift || !this.tab) return null;
    if (!this.appFocused && (this.blurAt === null || this.now() - this.blurAt > this.graceMs)) return null;
    const c = cleanUrl(this.tab.url, this.rules);
    if (!c) return null;
    const kind = this.idle ? "idle" : "active";
    return {
      kind,
      key: `${kind}|${c.domain}|${this.work.job_id ?? ""}|${this.work.action_item_id ?? ""}|${this.work.contact_id ?? ""}`,
      domain: c.domain,
      path: c.path,
      title: cleanTitle(this.tab.title, c.category),
      category: c.category,
      work: this.work,
    };
  }

  private reconcile(): void {
    const w = this.wanted();
    if (this.open && w && this.open.key === w.key) {
      // Same site, same work: keep the segment, take the newer title.
      if (w.title) this.open.title = w.title;
      return;
    }
    const t = this.now();
    this.close(t);
    if (w) this.open = { ...w, id: this.uuid(), start: t, clicks: 0 };
  }

  /**
   * The open segment as if it ended now, without ending it (same id it will
   * be sent with). The Chrome extension saves this every few seconds, so
   * the time isn't lost if Chrome stops its background worker.
   */
  peek(): Segment | null {
    return this.open ? this.toSegment(this.open, this.now()) : null;
  }

  /** End the open segment at `at`; `idleTailMs` of its end was really idle. */
  private close(at: number, idleTailMs = 0): void {
    const o = this.open;
    this.open = null;
    if (!o) return;
    const s = this.toSegment(o, at, idleTailMs);
    if (s) this.emit(s);
  }

  private toSegment(o: Open, at: number, idleTailMs = 0): Segment | null {
    const end = Math.max(at, o.start);
    const spanMs = end - o.start;
    if (spanMs < 1000) return null;
    const span = Math.round(spanMs / 1000);
    let active = 0;
    let idle = 0;
    if (o.kind === "idle") idle = span;
    else {
      idle = Math.min(span, Math.round(idleTailMs / 1000));
      active = span - idle;
    }
    return {
      id: o.id,
      ...o.work,
      domain: o.domain,
      path: o.path,
      title: o.title,
      category: o.category,
      started_at: new Date(o.start).toISOString(),
      ended_at: new Date(end).toISOString(),
      active_seconds: active,
      idle_seconds: idle,
      clicks: o.clicks,
    };
  }
}
