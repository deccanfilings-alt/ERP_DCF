import type { WorkItem } from "./work";

/**
 * Deep links, quick buttons and download folders. Pure functions.
 */

export const QUICK_BUTTONS = [
  { key: "gst", label: "GST", url: "https://services.gst.gov.in" },
  { key: "incometax", label: "Income Tax", url: "https://eportal.incometax.gov.in" },
  { key: "mca", label: "MCA", url: "https://www.mca.gov.in" },
  { key: "traces", label: "TRACES", url: "https://www.tdscpc.gov.in" },
  { key: "google", label: "Google", url: "https://www.google.com" },
] as const;

export type QuickKey = (typeof QUICK_BUTTONS)[number]["key"];

export const PROTOCOL = "dfworkspace";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DeepLink {
  /** null for dfworkspace://open: just bring the app up (keep the current job). */
  jobId: string | null;
  portal: QuickKey | null;
}

/**
 * dfworkspace://job/<uuid>?portal=gst  -> that job, optionally a portal tab
 * dfworkspace://open?portal=gst        -> the app, optionally a portal tab
 * Anything else is ignored.
 */
export function parseDeepLink(raw: string): DeepLink | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== `${PROTOCOL}:`) return null;
  // "dfworkspace://job/<id>": host "job", path "/<id>".
  const parts = [u.hostname, ...u.pathname.split("/")].filter(Boolean);
  const p = u.searchParams.get("portal");
  const portal = (QUICK_BUTTONS.find((b) => b.key === p)?.key ?? null) as QuickKey | null;
  if (parts.length === 1 && parts[0].toLowerCase() === "open") return { jobId: null, portal };
  if (parts.length !== 2 || parts[0].toLowerCase() !== "job" || !UUID_RE.test(parts[1])) return null;
  return { jobId: parts[1].toLowerCase(), portal };
}

/** The deep link among command-line args (Windows passes it as an argument). */
export function deepLinkFromArgv(argv: readonly string[]): DeepLink | null {
  for (const a of argv) {
    if (a.toLowerCase().startsWith(`${PROTOCOL}:`)) {
      const d = parseDeepLink(a);
      if (d) return d;
    }
  }
  return null;
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** A safe Windows folder / file name part. */
export function safeName(s: string, fallback = "Unnamed"): string {
  let out = s
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 80)
    .trim();
  if (!out || RESERVED.test(out)) out = fallback;
  return out;
}

export interface JobInfo {
  id: string;
  service_name: string;
  website_order_id: string;
  client_name: string | null;
}

/**
 * Where downloads go: the first folder that can be used. The app tries
 * C:\DF Workspace first (outside OneDrive), then Documents\DF Workspace.
 * If none can be used, the last one is returned anyway.
 */
export function pickDownloadsRoot(candidates: readonly string[], usable: (dir: string) => boolean): string {
  for (const dir of candidates) if (usable(dir)) return dir;
  return candidates[candidates.length - 1];
}

/**
 * Folder parts under C:\DF Workspace for a download:
 * [<Client>, <Order - Service>] with an active job, else ["Unsorted"].
 */
export function downloadFolderParts(job: JobInfo | null): string[] {
  if (!job) return ["Unsorted"];
  return [safeName(job.client_name ?? "", "No client"), safeName(`${job.website_order_id} - ${job.service_name}`, job.id)];
}

/**
 * Download folders for what you're working on (0.1.11). Jobs keep the
 * same folders as before; a task goes under its client in "Task - <title>";
 * a client gets its own folder.
 */
export function workFolderParts(w: WorkItem | null): string[] {
  if (!w) return ["Unsorted"];
  if (w.kind === "job") {
    return downloadFolderParts({ id: w.id, service_name: w.title, website_order_id: w.website_order_id ?? "Job", client_name: w.client_name });
  }
  if (w.kind === "client") return [safeName(w.title, "No client")];
  return [safeName(w.client_name ?? "", "No client"), safeName(`Task - ${w.title}`, w.id)];
}

/** "report.pdf" -> "report (2).pdf" until `exists` says it's free. */
export function uniqueFileName(name: string, exists: (n: string) => boolean): string {
  const clean = safeName(name, "download");
  if (!exists(clean)) return clean;
  const dot = clean.lastIndexOf(".");
  const base = dot > 0 ? clean.slice(0, dot) : clean;
  const ext = dot > 0 ? clean.slice(dot) : "";
  for (let i = 2; i < 1000; i++) {
    const n = `${base} (${i})${ext}`;
    if (!exists(n)) return n;
  }
  return `${base} (${Date.now()})${ext}`;
}

/** Only web pages may load in the portal pane. */
export function isWebUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/** What the address bar typed means: a URL, or a Google search. */
export function addressToUrl(input: string): string {
  const t = input.trim();
  if (!t) return "about:blank";
  if (/^https?:\/\//i.test(t)) return t;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(t)) return `http://${t}`;
  if (/^[^\s]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(t)) return `https://${t}`;
  return `https://www.google.com/search?q=${encodeURIComponent(t)}`;
}

/** Chrome's user agent without the "Electron/x" and app tokens (some portals check). */
export function chromeUserAgent(chromeVersion: string): string {
  const major = chromeVersion.split(".")[0] || "140";
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}
