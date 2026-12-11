/**
 * The last session (open tabs + the job, task or client you were on), so closing the app
 * or a restart doesn't lose your place. Pure functions; main.ts does the
 * file reading and writing (userData\session.json, this PC only).
 *
 * Only the address without its ?query and #fragment is kept: those can
 * hold one-time tokens and search terms, and portals ask you to log in
 * again on a fresh start anyway (their logins are kept separately).
 */

export const MAX_SAVED_TABS = 12;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ["job", "task", "client"] as const;

/** What you were working on (0.1.11). */
export interface SavedWork {
  kind: (typeof KINDS)[number];
  id: string;
}

export interface SavedSession {
  v: 1;
  tabs: string[];
  /** Index into tabs of the tab in front, or -1. */
  active: number;
  /** Kept for 0.1.10 and older: set only when working on a job. */
  jobId: string | null;
  /** 0.1.11+: job, task or client. */
  work: SavedWork | null;
  savedAt: string;
}

function savedWork(v: unknown): SavedWork | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const kind = KINDS.find((k) => k === o.kind);
  return kind && typeof o.id === "string" && UUID_RE.test(o.id) ? { kind, id: o.id.toLowerCase() } : null;
}

/** An address worth reopening: http(s) only, without ?query or #fragment. */
export function sessionUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  u.search = "";
  u.hash = "";
  u.username = "";
  u.password = "";
  const s = u.toString();
  return s.length <= 500 ? s : `${u.origin}/`;
}

export function makeSession(urls: readonly string[], activeIndex: number, work: SavedWork | null, now = new Date()): SavedSession {
  const tabs: string[] = [];
  let active = -1;
  urls.forEach((raw, i) => {
    if (tabs.length >= MAX_SAVED_TABS) return;
    const u = sessionUrl(raw);
    if (!u) return;
    if (i === activeIndex) active = tabs.length;
    tabs.push(u);
  });
  const w = savedWork(work);
  return { v: 1, tabs, active, jobId: w?.kind === "job" ? w.id : null, work: w, savedAt: now.toISOString() };
}

/** Reads a saved session; anything unexpected gives null (start empty). */
export function parseSession(text: string): SavedSession | null {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return null;
  }
  if (!j || typeof j !== "object") return null;
  const o = j as Record<string, unknown>;
  if (o.v !== 1 || !Array.isArray(o.tabs)) return null;
  const tabs = o.tabs
    .filter((t): t is string => typeof t === "string")
    .map(sessionUrl)
    .filter((t): t is string => !!t)
    .slice(0, MAX_SAVED_TABS);
  const active = typeof o.active === "number" && Number.isInteger(o.active) && o.active >= 0 && o.active < tabs.length ? o.active : tabs.length - 1;
  const jobId = typeof o.jobId === "string" && UUID_RE.test(o.jobId) ? o.jobId.toLowerCase() : null;
  // A session saved by 0.1.10 or older has only jobId.
  const work = savedWork(o.work) ?? (jobId ? { kind: "job" as const, id: jobId } : null);
  return { v: 1, tabs, active, jobId: work?.kind === "job" ? work.id : null, work, savedAt: typeof o.savedAt === "string" ? o.savedAt : "" };
}
