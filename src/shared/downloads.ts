/**
 * Downloads list: what the downloads button and panel show. Pure functions;
 * main.ts keeps the live list and saves it to userData\downloads.json so it
 * survives a restart (file names and folders on this PC only, never sent).
 */

export type DownloadState = "progressing" | "completed" | "cancelled" | "interrupted";

export interface DownloadRow {
  id: number;
  name: string;
  folder: string;
  file: string;
  state: DownloadState;
  received: number;
  total: number;
  /** When it started (ISO). */
  at: string;
}

export const MAX_DOWNLOADS = 100;

const STATES = new Set<DownloadState>(["progressing", "completed", "cancelled", "interrupted"]);

/** Reads a saved list. Anything still "progressing" was cut off by a restart. */
export function parseDownloads(text: string): DownloadRow[] {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(j)) return [];
  const out: DownloadRow[] = [];
  for (const r of j) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    if (typeof o.name !== "string" || typeof o.file !== "string" || typeof o.folder !== "string") continue;
    const state = STATES.has(o.state as DownloadState) ? (o.state as DownloadState) : "interrupted";
    out.push({
      id: 0,
      name: o.name.slice(0, 260),
      folder: o.folder,
      file: o.file,
      state: state === "progressing" ? "interrupted" : state,
      received: typeof o.received === "number" && o.received >= 0 ? o.received : 0,
      total: typeof o.total === "number" && o.total >= 0 ? o.total : 0,
      at: typeof o.at === "string" ? o.at : "",
    });
  }
  return out.slice(-MAX_DOWNLOADS);
}

/** What goes into downloads.json (no ids; they're per run). */
export function serializeDownloads(rows: readonly DownloadRow[]): string {
  return JSON.stringify(rows.slice(-MAX_DOWNLOADS).map(({ id: _id, ...r }) => r));
}

export interface DownloadSummary {
  /** Downloads still running. */
  active: number;
  /** Overall percent of the running ones, or null if sizes are unknown. */
  percent: number | null;
}

export function summarize(rows: readonly Pick<DownloadRow, "state" | "received" | "total">[]): DownloadSummary {
  const running = rows.filter((r) => r.state === "progressing");
  const total = running.reduce((a, r) => a + r.total, 0);
  const got = running.reduce((a, r) => a + Math.min(r.received, r.total), 0);
  const sizesKnown = running.length > 0 && running.every((r) => r.total > 0);
  return { active: running.length, percent: sizesKnown ? Math.floor((100 * got) / total) : null };
}

/** 0 -> "0 B", 1536 -> "1.5 KB", 2_400_000 -> "2.3 MB". */
export function formatBytes(n: number): string {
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
