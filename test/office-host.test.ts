import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { HostSession, type LogLine } from "../src/main/office-host";
import { decodeFrame, encodeFrame } from "../src/shared/office-protocol";

let dir: string;
let clients: string;
let salaries: string;
let outside: string;
let sent: Array<string | Uint8Array>;
let logs: LogLine[];
let host: HostSession;
let nextId = 1;

const CLIENTS = "c0000000-0000-4000-8000-000000000001";
const SALARIES = "c0000000-0000-4000-8000-000000000002";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "dfw-office-"));
  clients = path.join(dir, "Clients");
  salaries = path.join(dir, "Salaries");
  outside = path.join(dir, "Private");
  for (const d of [clients, salaries, outside, path.join(clients, "ABC Traders")]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(clients, "ABC Traders", "GSTR-3B March.pdf"), "pdf-bytes");
  fs.writeFileSync(path.join(clients, "~$lock.xlsx"), "x");
  fs.writeFileSync(path.join(salaries, "Dec.xlsx"), "salary");
  fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
  sent = [];
  logs = [];
  host = new HostSession({
    roots: new Map([
      [CLIENTS, clients],
      [SALARIES, salaries],
    ]),
    folders: [
      { id: CLIENTS, name: "Clients", view_only: false },
      { id: SALARIES, name: "Salaries", view_only: true },
    ],
    send: (d) => sent.push(d),
    log: (l) => logs.push(l),
  });
});

afterEach(async () => {
  await host.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function ask(op: string, args: Record<string, unknown> = {}) {
  const id = nextId++;
  await host.onMessage(JSON.stringify({ t: "req", id, op, ...args }));
  const res = sent.filter((s): s is string => typeof s === "string").map((s) => JSON.parse(s)).find((m) => m.id === id);
  return res;
}

describe("office PC: answering a laptop", () => {
  it("lists a folder, folders first, hiding lock files", async () => {
    const r = await ask("list", { folder: CLIENTS, path: "" });
    expect(r.ok).toBe(true);
    expect(r.entries.map((e: { name: string }) => e.name)).toEqual(["ABC Traders"]);
    const sub = await ask("list", { folder: CLIENTS, path: "ABC Traders" });
    expect(sub.entries[0]).toMatchObject({ name: "GSTR-3B March.pdf", dir: false, size: 9 });
  });

  it("never leaves the shared folder", async () => {
    expect((await ask("list", { folder: CLIENTS, path: "../Private" })).ok).toBe(false);
    expect((await ask("open", { folder: CLIENTS, path: "..\\Private\\secret.txt" })).ok).toBe(false);
    expect((await ask("list", { folder: "c0000000-0000-4000-8000-000000000009", path: "" })).error).toMatch(/don't have/);
  });

  it("refuses a junction that points outside", async () => {
    fs.symlinkSync(outside, path.join(clients, "link"), "junction");
    const r = await ask("list", { folder: CLIENTS, path: "link" });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/outside/);
  });

  it("opens and reads a file, and logs it", async () => {
    const o = await ask("open", { folder: CLIENTS, path: "ABC Traders/GSTR-3B March.pdf", purpose: "download" });
    expect(o).toMatchObject({ ok: true, size: 9, name: "GSTR-3B March.pdf" });
    const id = nextId++;
    await host.onMessage(JSON.stringify({ t: "req", id, op: "read", handle: o.handle, offset: 4, length: 100 }));
    const frame = decodeFrame(sent.find((s): s is Uint8Array => typeof s !== "string")!)!;
    expect(frame.id).toBe(id);
    expect(Buffer.from(frame.data).toString()).toBe("bytes");
    expect(logs).toEqual([{ folder_id: CLIENTS, path: "ABC Traders/GSTR-3B March.pdf", action: "download", bytes: 9 }]);
  });

  it("view-only folders: open yes, save a copy or upload no", async () => {
    expect((await ask("open", { folder: SALARIES, path: "Dec.xlsx", purpose: "open" })).ok).toBe(true);
    expect((await ask("open", { folder: SALARIES, path: "Dec.xlsx", purpose: "download" })).error).toMatch(/view only/);
    expect((await ask("put", { folder: SALARIES, path: "", name: "x.pdf", size: 1 })).error).toMatch(/view only/);
  });

  it("uploads in chunks, never overwriting", async () => {
    fs.writeFileSync(path.join(clients, "ABC Traders", "new.txt"), "old");
    const p = await ask("put", { folder: CLIENTS, path: "ABC Traders", name: "new.txt", size: 10 });
    expect(p.ok).toBe(true);
    const c1 = nextId++;
    await host.onMessage(encodeFrame(c1, p.upload, 0, Buffer.from("hello")));
    const c2 = nextId++;
    await host.onMessage(encodeFrame(c2, p.upload, 5, Buffer.from("world")));
    const end = await ask("put-end", { upload: p.upload });
    expect(end).toMatchObject({ ok: true, name: "new (2).txt" });
    expect(fs.readFileSync(path.join(clients, "ABC Traders", "new (2).txt"), "utf8")).toBe("helloworld");
    expect(fs.readFileSync(path.join(clients, "ABC Traders", "new.txt"), "utf8")).toBe("old");
    expect(fs.readdirSync(path.join(clients, "ABC Traders")).some((n) => n.endsWith(".dfw-part"))).toBe(false);
    expect(logs.at(-1)).toEqual({ folder_id: CLIENTS, path: "ABC Traders/new (2).txt", action: "upload", bytes: 10 });
  });

  it("an upload that didn't arrive in full is thrown away", async () => {
    const p = await ask("put", { folder: CLIENTS, path: "", name: "half.pdf", size: 10 });
    await host.onMessage(encodeFrame(nextId++, p.upload, 0, Buffer.from("abc")));
    expect((await ask("put-end", { upload: p.upload })).ok).toBe(false);
    expect(fs.readdirSync(clients)).toEqual(["ABC Traders", "~$lock.xlsx"]);
  });

  it("searches by name across sub-folders", async () => {
    const r = await ask("search", { folder: CLIENTS, q: "gstr march" });
    expect(r.results.map((x: { path: string }) => x.path)).toEqual(["ABC Traders/GSTR-3B March.pdf"]);
  });

  it("folders taken away stop working at once", async () => {
    host.setFolders([{ id: SALARIES, name: "Salaries", view_only: true }]);
    expect((await ask("list", { folder: CLIENTS, path: "" })).ok).toBe(false);
  });
});
