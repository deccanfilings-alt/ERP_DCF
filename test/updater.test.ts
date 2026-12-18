import { createHash, generateKeyPairSync, sign } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ temp: "", manifest: null as unknown, files: {} as Record<string, Buffer>, spawned: [] as string[][] }));

vi.mock("electron", () => ({
  app: { isPackaged: true, getVersion: () => "0.1.8", getPath: () => env.temp },
}));
vi.mock("../src/main/crm", () => ({ fetchUpdateManifest: async () => env.manifest }));
vi.mock("node:child_process", () => ({
  spawn: (file: string, args: string[]) => {
    env.spawned.push([file, ...args]);
    return { unref: () => undefined };
  },
}));

// The real key isn't available in tests: sign with a test key and check against it.
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
vi.mock("../src/shared/update", async (orig) => {
  const real = await orig<typeof import("../src/shared/update")>();
  return { ...real, isSignedUpdate: (m: Parameters<typeof real.isSignedUpdate>[0]) => real.isSignedUpdate(m, publicKey.export({ type: "spki", format: "pem" }).toString()) };
});

import { updateMessage } from "../src/shared/update";
import { Updater } from "../src/main/updater";

const exe = Buffer.from("MZ-pretend-installer-0.1.9");
const parts = [exe.subarray(0, 10), exe.subarray(10)];

function publish(over: Record<string, unknown> = {}, key = privateKey) {
  const m = {
    version: "0.1.9",
    name: "DF-Workspace-Setup-0.1.9.exe",
    size: exe.length,
    sha256: createHash("sha256").update(exe).digest("hex"),
    parts: parts.map((p, i) => ({ url: `https://signed/part${i + 1}`, size: p.length })),
    ...over,
  } as Record<string, unknown>;
  m.signature = sign(null, Buffer.from(updateMessage(m as never)), key).toString("base64");
  env.manifest = m;
  env.files = { "https://signed/part1": parts[0], "https://signed/part2": parts[1] };
}

beforeEach(() => {
  env.temp = fs.mkdtempSync(path.join(os.tmpdir(), "dfw-upd-"));
  env.spawned = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const body = env.files[url];
    return body ? new Response(new Uint8Array(body)) : new Response("nope", { status: 404 });
  });
});
afterEach(() => fs.rmSync(env.temp, { recursive: true, force: true }));

const installer = () => path.join(env.temp, "dfw-update", "DF-Workspace-Setup-0.1.9.exe");

describe("Updater", () => {
  it("downloads a signed newer version, checks it, and offers it once", async () => {
    publish();
    const ready = vi.fn();
    const u = new Updater({ ready });
    await u.check();
    expect(ready).toHaveBeenCalledWith("0.1.9");
    expect(fs.readFileSync(installer())).toEqual(exe);
    expect(u.pendingVersion).toBe("0.1.9");
    await u.check(); // already waiting: no second download or prompt
    expect(ready).toHaveBeenCalledTimes(1);
  });

  it("installs silently; restart now reopens the app, and it only starts once", async () => {
    publish();
    const u = new Updater({ ready: () => undefined });
    await u.check();
    expect(u.launchInstaller(true)).toBe(true);
    expect(u.launchInstaller(false)).toBe(false);
    expect(env.spawned).toEqual([[installer(), "/S", "--force-run"]]);
  });

  it("ignores the same or older versions", async () => {
    publish({ version: "0.1.8", name: "DF-Workspace-Setup-0.1.8.exe" });
    const ready = vi.fn();
    await new Updater({ ready }).check();
    expect(ready).not.toHaveBeenCalled();
  });

  it("refuses an update signed by any other key", async () => {
    publish({}, generateKeyPairSync("ed25519").privateKey);
    const ready = vi.fn();
    const u = new Updater({ ready });
    await u.check();
    expect(ready).not.toHaveBeenCalled();
    expect(u.launchInstaller(true)).toBe(false);
  });

  it("throws away a download that doesn't match what was signed", async () => {
    publish();
    env.files["https://signed/part2"] = Buffer.from("-tampered-!!!!!!");
    const ready = vi.fn();
    await new Updater({ ready }).check();
    expect(ready).not.toHaveBeenCalled();
    expect(fs.existsSync(installer())).toBe(false);
    expect(fs.readdirSync(path.join(env.temp, "dfw-update"))).toEqual([]);
  });

  it("does nothing when not paired or nothing is published", async () => {
    env.manifest = null;
    const ready = vi.fn();
    await new Updater({ ready }).check();
    expect(ready).not.toHaveBeenCalled();
  });

  it("says what each check found (0.1.14, for the tray and dfw)", async () => {
    env.manifest = null;
    expect(await new Updater({ ready: () => undefined }).check()).toEqual({ state: "up-to-date", latest: null });
    publish({ version: "0.1.8", name: "DF-Workspace-Setup-0.1.8.exe" });
    expect(await new Updater({ ready: () => undefined }).check()).toEqual({ state: "up-to-date", latest: "0.1.8" });
    publish({}, generateKeyPairSync("ed25519").privateKey);
    expect(await new Updater({ ready: () => undefined }).check()).toEqual({ state: "not-signed", version: "0.1.9" });
    publish();
    const u = new Updater({ ready: () => undefined });
    expect(await u.check()).toEqual({ state: "ready", version: "0.1.9" });
    expect(await u.check()).toEqual({ state: "ready", version: "0.1.9" });
    expect(u.lastCheck?.latest).toBe("0.1.9");
  });

  it("shares a check already under way, and can skip the prompt", async () => {
    publish();
    const ready = vi.fn();
    const u = new Updater({ ready });
    const a = u.check({ announce: false });
    const b = u.check();
    expect(u.busyNow).toBe(true);
    expect(await a).toEqual(await b);
    expect(ready).not.toHaveBeenCalled();
    expect(u.busyNow).toBe(false);
    expect(u.pendingVersion).toBe("0.1.9");
  });

  it("peek tells the newest version without downloading", async () => {
    publish();
    const u = new Updater({ ready: () => undefined });
    expect(await u.peek()).toEqual({ state: "up-to-date", latest: "0.1.9" });
    expect(u.lastCheck?.latest).toBe("0.1.9");
    expect(u.pendingVersion).toBeNull();
    expect(fs.existsSync(installer())).toBe(false);
  });

  it("reports a failed check without throwing", async () => {
    publish();
    vi.stubGlobal("fetch", async () => {
      throw new Error("offline");
    });
    const r = await new Updater({ ready: () => undefined }).check();
    expect(r).toEqual({ state: "error", error: expect.any(String) });
  });
});
