// Office files: what the laptop and the office PC say to each other over
// their direct connection (a WebRTC data channel), and the safety rules the
// office PC applies to every path. Pure: no Electron, no file system.
//
// Text messages are JSON:
//   laptop -> office PC  { t: "req", id, op, ...args }
//   office PC -> laptop  { t: "res", id, ok: true, ...result } | { t: "res", id, ok: false, error }
//                        { t: "folders", folders }  (who may see what changed)
//                        { t: "bye", reason }        (access was cut)
// Binary messages carry file bytes: a 16-byte header (request id, handle,
// offset) and then the bytes. Reads are pulled by the laptop a few chunks at
// a time, and uploads wait for an "ok" per chunk, so neither side floods.

export const CHUNK = 64 * 1024;
/** Chunks in flight at once, each way. */
export const WINDOW = 16;
export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024; // 1 GB
export const MAX_LIST = 5000;
export const MAX_SEARCH_RESULTS = 200;

export type Op = "list" | "search" | "open" | "read" | "close" | "put" | "put-end" | "put-cancel";

export interface FolderInfo {
  id: string;
  name: string;
  view_only: boolean;
}

export interface Entry {
  name: string;
  dir: boolean;
  size: number;
  mtime: number;
}

export interface Req {
  t: "req";
  id: number;
  op: Op;
  [k: string]: unknown;
}

export type Res = { t: "res"; id: number; ok: true; [k: string]: unknown } | { t: "res"; id: number; ok: false; error: string };

// ---- binary frames --------------------------------------------------------

const HEADER = 16;

export function encodeFrame(id: number, handle: number, offset: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(HEADER + data.byteLength);
  const v = new DataView(out.buffer);
  v.setUint32(0, id >>> 0);
  v.setUint32(4, handle >>> 0);
  v.setFloat64(8, offset);
  out.set(data, HEADER);
  return out;
}

export function decodeFrame(buf: ArrayBuffer | Uint8Array): { id: number; handle: number; offset: number; data: Uint8Array } | null {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8.byteLength < HEADER) return null;
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  return { id: v.getUint32(0), handle: v.getUint32(4), offset: v.getFloat64(8), data: u8.subarray(HEADER) };
}

export function parseReq(text: string): Req | null {
  try {
    const m = JSON.parse(text) as Partial<Req>;
    if (m?.t !== "req" || typeof m.id !== "number" || typeof m.op !== "string") return null;
    return m as Req;
  } catch {
    return null;
  }
}

// ---- paths ----------------------------------------------------------------

const BAD_CHARS = /[<>:"|?*\u0000-\u001f]/;
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * A path inside a shared folder, from the laptop, as clean segments:
 * forward or back slashes, no "..", no drive letters, no ":" (which would
 * reach Windows alternate data streams), no reserved device names.
 * "" is the folder itself. null = refused.
 */
export function cleanRelPath(input: unknown): string[] | null {
  if (typeof input !== "string" || input.length > 1000) return null;
  const parts = input.split(/[\\/]+/).filter((p) => p !== "" && p !== ".");
  for (const p of parts) {
    if (p === ".." || BAD_CHARS.test(p) || RESERVED.test(p) || /[. ]$/.test(p)) return null;
  }
  return parts;
}

/** A file name for an upload: one segment, cleaned. */
export function cleanFileName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const name = input.replace(/[\\/]/g, "_").trim().slice(0, 200);
  const parts = cleanRelPath(name);
  return parts && parts.length === 1 ? parts[0] : null;
}

/** Files people never need to see: hidden, Office lock files, our own partial uploads. */
export function isHiddenName(name: string): boolean {
  const n = name.toLowerCase();
  return n.startsWith(".") || n.startsWith("~$") || n === "desktop.ini" || n === "thumbs.db" || n.endsWith(".dfw-part") || n.startsWith("$");
}

/** "GST.pdf" taken -> "GST (2).pdf", then (3)... */
export function uniqueName(name: string, taken: (n: string) => boolean): string {
  if (!taken(name)) return name;
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 2; i < 1000; i++) {
    const n = `${base} (${i})${ext}`;
    if (!taken(n)) return n;
  }
  return `${base} (${Date.now()})${ext}`;
}

/** Is `child` (a resolved real path) inside `root`? Case-insensitive, Windows-style. */
export function isInside(root: string, child: string): boolean {
  const norm = (p: string) => p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  const r = norm(root);
  const c = norm(child);
  return c === r || c.startsWith(`${r}\\`);
}

export function sortEntries(list: Entry[]): Entry[] {
  return [...list].sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) : a.dir ? -1 : 1));
}

/** Search: every word must appear in the name. */
export function matchesSearch(name: string, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const n = name.toLowerCase();
  return words.length > 0 && words.every((w) => n.includes(w));
}

/** What a folder allows: open always; saving a copy and uploading only when not view-only. */
export function allowed(folder: FolderInfo | undefined, what: "open" | "download" | "upload" | "browse"): boolean {
  if (!folder) return false;
  if (what === "download" || what === "upload") return !folder.view_only;
  return true;
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
