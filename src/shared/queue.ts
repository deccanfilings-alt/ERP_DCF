import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Durable local queue for activity segments (docs/workspace.md §3 "local
 * store"). Append-only journal with fsync on every write, so a crash or
 * power cut loses nothing that was recorded; entries are removed only
 * after the CRM confirms them.
 *
 *   pending.jsonl   {"t":"add","s":{...segment}}  or  {"t":"done","ids":[...]}
 *
 * On start the journal is replayed (a torn last line from a crash is
 * skipped) and compacted to just the pending segments: written to a temp
 * file, fsynced, then renamed over the journal (atomic on NTFS).
 *
 * Plain files instead of SQLite: no native module to rebuild for each
 * Electron version, and the data is a simple FIFO.
 */

export interface Queued {
  id: string;
}

export class DurableQueue<T extends Queued> {
  private readonly file: string;
  private readonly items = new Map<string, T>();
  private fd: number | null = null;
  private appendsSinceCompact = 0;

  constructor(dir: string, name = "pending.jsonl") {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, name);
    this.load();
    this.compact();
  }

  get size(): number {
    return this.items.size;
  }

  /** Oldest first. */
  peek(max: number): T[] {
    const out: T[] = [];
    for (const v of this.items.values()) {
      if (out.length >= max) break;
      out.push(v);
    }
    return out;
  }

  add(item: T): void {
    if (this.items.has(item.id)) return;
    this.write({ t: "add", s: item });
    this.items.set(item.id, item);
  }

  /** Forget items the server has confirmed (or permanently refused). */
  remove(ids: string[]): void {
    const known = ids.filter((id) => this.items.has(id));
    if (known.length === 0) return;
    this.write({ t: "done", ids: known });
    for (const id of known) this.items.delete(id);
    if (++this.appendsSinceCompact >= 50 || this.items.size === 0) this.compact();
  }

  close(): void {
    if (this.fd !== null) {
      fs.closeSync(this.fd);
      this.fd = null;
    }
  }

  private load(): void {
    if (!fs.existsSync(this.file)) return;
    const text = fs.readFileSync(this.file, "utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let rec: { t?: string; s?: T; ids?: string[] };
      try {
        rec = JSON.parse(line);
      } catch {
        continue; // torn write from a crash
      }
      if (rec.t === "add" && rec.s && typeof rec.s.id === "string") this.items.set(rec.s.id, rec.s);
      else if (rec.t === "done" && Array.isArray(rec.ids)) for (const id of rec.ids) this.items.delete(id);
    }
  }

  private write(rec: unknown): void {
    if (this.fd === null) this.fd = fs.openSync(this.file, "a");
    fs.writeSync(this.fd, JSON.stringify(rec) + "\n");
    fs.fsyncSync(this.fd);
  }

  private compact(): void {
    this.close();
    const tmp = this.file + ".tmp";
    const fd = fs.openSync(tmp, "w");
    for (const s of this.items.values()) fs.writeSync(fd, JSON.stringify({ t: "add", s }) + "\n");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fs.renameSync(tmp, this.file);
    this.appendsSinceCompact = 0;
  }
}
