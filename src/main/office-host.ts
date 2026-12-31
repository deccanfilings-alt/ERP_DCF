// Office files, office PC side: answers one laptop's requests (list, search,
// open + read, upload) inside the shared folders it may see. No Electron
// here, so it's tested against real folders (test/office-host.test.ts).
//
// Every path is cleaned (cleanRelPath), joined to the folder's own path on
// this PC, resolved to its real location (shortcuts / junctions followed)
// and refused unless it's still inside that folder. Nothing is ever deleted
// or renamed, except our own unfinished uploads (*.dfw-part).

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import {
  CHUNK,
  MAX_LIST,
  MAX_SEARCH_RESULTS,
  MAX_UPLOAD_BYTES,
  allowed,
  cleanFileName,
  cleanRelPath,
  decodeFrame,
  encodeFrame,
  isHiddenName,
  isInside,
  matchesSearch,
  parseReq,
  sortEntries,
  uniqueName,
  type Entry,
  type FolderInfo,
  type Req,
} from "../shared/office-protocol";

export interface LogLine {
  folder_id: string;
  path: string;
  action: "open" | "download" | "upload";
  bytes: number | null;
}

export interface HostOptions {
  /** Folder id -> its path on this PC. */
  roots: Map<string, string>;
  /** Folders this person may see now. */
  folders: FolderInfo[];
  send: (data: string | Uint8Array) => void;
  log: (line: LogLine) => void;
}

const SEARCH_VISITS = 20_000;
const SEARCH_MS = 8_000;

class Refused extends Error {}

export class HostSession {
  private folders = new Map<string, FolderInfo>();
  private reads = new Map<number, { fh: fs.FileHandle; size: number }>();
  private uploads = new Map<
    number,
    { fh: fs.FileHandle; part: string; dir: string; name: string; size: number; written: number; folderId: string; rel: string }
  >();
  private next = 1;
  private closed = false;

  constructor(private readonly o: HostOptions) {
    this.setFolders(o.folders);
  }

  setFolders(list: FolderInfo[]): void {
    this.folders = new Map(list.filter((f) => this.o.roots.has(f.id)).map((f) => [f.id, f]));
  }

  visibleFolders(): FolderInfo[] {
    return Array.from(this.folders.values());
  }

  async onMessage(data: string | Uint8Array | ArrayBuffer): Promise<void> {
    if (this.closed) return;
    if (typeof data !== "string") return this.onChunk(data);
    const req = parseReq(data);
    if (!req) return;
    try {
      const result = await this.handle(req);
      if (result !== undefined) this.reply(req.id, { ok: true, ...result });
    } catch (e) {
      this.reply(req.id, { ok: false, error: e instanceof Refused ? e.message : "Couldn't do that on the office PC." });
    }
  }

  /** The laptop went away: close files, throw away unfinished uploads. */
  async close(): Promise<void> {
    this.closed = true;
    for (const r of this.reads.values()) await r.fh.close().catch(() => undefined);
    for (const u of this.uploads.values()) {
      await u.fh.close().catch(() => undefined);
      await fs.rm(u.part, { force: true }).catch(() => undefined);
    }
    this.reads.clear();
    this.uploads.clear();
  }

  private reply(id: number, body: Record<string, unknown>): void {
    if (!this.closed) this.o.send(JSON.stringify({ t: "res", id, ...body }));
  }

  /** The real path of `rel` inside folder `folderId`, or Refused. */
  private async resolve(folderId: unknown, rel: unknown, what: "open" | "download" | "upload" | "browse") {
    const folder = typeof folderId === "string" ? this.folders.get(folderId) : undefined;
    if (!folder) throw new Refused("You don't have this folder.");
    if (!allowed(folder, what)) throw new Refused("This folder is view only.");
    const parts = cleanRelPath(rel);
    if (!parts) throw new Refused("That name isn't allowed.");
    const root = await fs.realpath(this.o.roots.get(folder.id)!).catch(() => null);
    if (!root) throw new Refused("This folder isn't on the office PC any more.");
    const real = await fs.realpath(path.join(root, ...parts)).catch(() => null);
    if (!real) throw new Refused("Not found. It may have been moved or renamed.");
    if (!isInside(root, real)) throw new Refused("That's outside the shared folder.");
    return { folder, root, real, rel: parts.join("/") };
  }

  private async handle(req: Req): Promise<Record<string, unknown> | undefined> {
    switch (req.op) {
      case "list": {
        const { real } = await this.resolve(req.folder, req.path ?? "", "browse");
        const items = await fs.readdir(real, { withFileTypes: true });
        const out: Entry[] = [];
        for (const d of items) {
          if (out.length >= MAX_LIST) break;
          if (isHiddenName(d.name)) continue;
          const st = await fs.stat(path.join(real, d.name)).catch(() => null);
          if (!st) continue;
          out.push({ name: d.name, dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs });
        }
        return { entries: sortEntries(out), more: items.length > MAX_LIST };
      }

      case "search": {
        const q = typeof req.q === "string" ? req.q.trim() : "";
        if (q.length < 2) throw new Refused("Type at least 2 letters.");
        const { real } = await this.resolve(req.folder, req.path ?? "", "browse");
        const results: Array<Entry & { path: string }> = [];
        const queue: Array<{ abs: string; rel: string }> = [{ abs: real, rel: typeof req.path === "string" ? (cleanRelPath(req.path) ?? []).join("/") : "" }];
        const until = Date.now() + SEARCH_MS;
        let visits = 0;
        let partial = false;
        while (queue.length) {
          if (Date.now() > until || visits > SEARCH_VISITS) {
            partial = true;
            break;
          }
          const { abs, rel } = queue.shift()!;
          const items = await fs.readdir(abs, { withFileTypes: true }).catch(() => []);
          for (const d of items) {
            visits++;
            if (isHiddenName(d.name)) continue;
            const childRel = rel ? `${rel}/${d.name}` : d.name;
            if (d.isDirectory()) queue.push({ abs: path.join(abs, d.name), rel: childRel });
            if (matchesSearch(d.name, q)) {
              const st = await fs.stat(path.join(abs, d.name)).catch(() => null);
              if (st) results.push({ name: d.name, path: childRel, dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs });
              if (results.length >= MAX_SEARCH_RESULTS) {
                partial = true;
                queue.length = 0;
                break;
              }
            }
          }
        }
        return { results, partial };
      }

      case "open": {
        const purpose = req.purpose === "download" ? "download" : "open";
        const r = await this.resolve(req.folder, req.path, purpose);
        const st = await fs.stat(r.real);
        if (!st.isFile()) throw new Refused("That's a folder.");
        const fh = await fs.open(r.real, "r");
        const handle = this.next++;
        this.reads.set(handle, { fh, size: st.size });
        this.o.log({ folder_id: r.folder.id, path: r.rel, action: purpose, bytes: st.size });
        return { handle, size: st.size, mtime: st.mtimeMs, name: path.basename(r.real) };
      }

      case "read": {
        const h = this.reads.get(Number(req.handle));
        if (!h) throw new Refused("That file was closed.");
        const offset = Math.max(0, Math.floor(Number(req.offset) || 0));
        const length = Math.min(CHUNK, Math.max(0, Math.floor(Number(req.length) || CHUNK)), Math.max(0, h.size - offset));
        const buf = Buffer.alloc(length);
        const { bytesRead } = length ? await h.fh.read(buf, 0, length, offset) : { bytesRead: 0 };
        this.o.send(encodeFrame(req.id, Number(req.handle), offset, buf.subarray(0, bytesRead)));
        return undefined; // the frame is the answer
      }

      case "close": {
        const h = this.reads.get(Number(req.handle));
        if (h) {
          this.reads.delete(Number(req.handle));
          await h.fh.close().catch(() => undefined);
        }
        return {};
      }

      case "put": {
        const size = Number(req.size);
        if (!Number.isFinite(size) || size < 0) throw new Refused("Bad file size.");
        if (size > MAX_UPLOAD_BYTES) throw new Refused("Files up to 1 GB can be uploaded.");
        const name = cleanFileName(req.name);
        if (!name || isHiddenName(name)) throw new Refused("That file name isn't allowed.");
        const r = await this.resolve(req.folder, req.path ?? "", "upload");
        const st = await fs.stat(r.real);
        if (!st.isDirectory()) throw new Refused("Uploads go into a folder.");
        const part = path.join(r.real, `${name}.${randomBytes(4).toString("hex")}.dfw-part`);
        const fh = await fs.open(part, "wx");
        const handle = this.next++;
        this.uploads.set(handle, { fh, part, dir: r.real, name, size, written: 0, folderId: r.folder.id, rel: r.rel });
        return { upload: handle };
      }

      case "put-end": {
        const u = this.uploads.get(Number(req.upload));
        if (!u) throw new Refused("That upload was stopped.");
        this.uploads.delete(Number(req.upload));
        await u.fh.close();
        if (u.written !== u.size) {
          await fs.rm(u.part, { force: true });
          throw new Refused("The upload didn't arrive in full. Try again.");
        }
        const taken = new Set((await fs.readdir(u.dir)).map((n) => n.toLowerCase()));
        const final = uniqueName(u.name, (n) => taken.has(n.toLowerCase()));
        await fs.rename(u.part, path.join(u.dir, final));
        const rel = u.rel ? `${u.rel}/${final}` : final;
        this.o.log({ folder_id: u.folderId, path: rel, action: "upload", bytes: u.size });
        return { name: final };
      }

      case "put-cancel": {
        const u = this.uploads.get(Number(req.upload));
        if (u) {
          this.uploads.delete(Number(req.upload));
          await u.fh.close().catch(() => undefined);
          await fs.rm(u.part, { force: true }).catch(() => undefined);
        }
        return {};
      }

      default:
        throw new Refused("Unknown request.");
    }
  }

  /** An upload chunk: [request id, upload, offset] + bytes. */
  private async onChunk(data: Uint8Array | ArrayBuffer): Promise<void> {
    const f = decodeFrame(data);
    if (!f) return;
    const u = this.uploads.get(f.handle);
    if (!u) return this.reply(f.id, { ok: false, error: "That upload was stopped." });
    if (f.offset < 0 || f.offset + f.data.byteLength > u.size || f.data.byteLength > CHUNK) {
      return this.reply(f.id, { ok: false, error: "Bad upload chunk." });
    }
    try {
      await u.fh.write(f.data, 0, f.data.byteLength, f.offset);
      u.written += f.data.byteLength;
      this.reply(f.id, { ok: true });
    } catch {
      this.reply(f.id, { ok: false, error: "Couldn't save on the office PC (disk full?)." });
    }
  }
}
