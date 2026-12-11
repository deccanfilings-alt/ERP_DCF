import { categorize, DEFAULT_RULES, type CategoryRules } from "../shared/privacy";
import type { Segment } from "../shared/tracker";

/**
 * The Chrome extension's pure logic (no chrome.* calls), so it is unit-tested.
 * background.ts wires it to Chrome.
 *
 * Scope (sv, 8 Dec 2026, "option a"): only portal and work sites are logged
 * by name (Gmail, Drive, Docs, the government portals, the CRM …). Every
 * other site becomes "other", with no name, path or title. No clicks, no
 * page contents, nothing injected into pages. The CRM applies the same
 * rule again for Chrome devices.
 */

export const CRM_URL = "https://crm.deccanfilings.com";
/** Stands in for any site that isn't a portal or work site. */
export const OTHER_URL = "https://other/";
/** Most segments kept while offline (a few weeks of work). */
export const MAX_QUEUE = 5000;
export const BATCH = 500;

/** Portal and work sites keep their address (the tracker strips it further); anything else becomes "other". */
export function workOnlyUrl(url: string, rules: CategoryRules = DEFAULT_RULES): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url; // not a web page: the tracker ignores it
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return url;
  const category = categorize(u.hostname.toLowerCase().replace(/\.$/, ""), rules);
  return category === "portal" || category === "work" ? url : OTHER_URL;
}

/** Add a segment; an id already queued keeps its first copy (as the CRM does). */
export function enqueue(queue: readonly Segment[], s: Segment): Segment[] {
  if (queue.some((q) => q.id === s.id)) return [...queue];
  return [...queue, s].slice(-MAX_QUEUE);
}

/** Drop what the CRM accepted or rejected (a rejected segment would be rejected again). */
export function afterSend(
  queue: readonly Segment[],
  accepted: readonly string[],
  rejected: ReadonlyArray<{ id: string | null }>,
): Segment[] {
  const done = new Set<string>(accepted);
  for (const r of rejected) if (r.id) done.add(r.id);
  return queue.filter((s) => !done.has(s.id));
}

/** A private break: its length only. */
export function breakSegment(id: string, start: number, end: number): Segment | null {
  if (end - start < 1000) return null;
  return {
    id,
    job_id: null,
    action_item_id: null,
    contact_id: null,
    domain: "break",
    path: null,
    title: null,
    category: "break",
    started_at: new Date(start).toISOString(),
    ended_at: new Date(end).toISOString(),
    active_seconds: Math.round((end - start) / 1000),
    idle_seconds: 0,
    clicks: 0,
  };
}

/** Pairing codes look like ABCD-EFGH (no 0/O, 1/I/L). */
export function normalizeCode(input: string): string | null {
  const s = input.toUpperCase().replace(/[\s-]/g, "");
  return /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4)}` : null;
}
