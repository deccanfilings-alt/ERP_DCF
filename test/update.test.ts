import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";

import { UPDATE_PUBLIC_KEY, compareVersions, isSignedUpdate, parseManifest, updateMessage } from "../src/shared/update";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const TEST_KEY = publicKey.export({ type: "spki", format: "pem" }).toString();

const unsigned = {
  version: "0.1.9",
  name: "DF-Workspace-Setup-0.1.9.exe",
  size: 7,
  sha256: "c".repeat(64),
  parts: [
    { url: "https://x.supabase.co/storage/v1/object/sign/a.part01?token=t", size: 4 },
    { url: "https://x.supabase.co/storage/v1/object/sign/a.part02?token=t", size: 3 },
  ],
};
const signWith = (key: typeof privateKey, m: typeof unsigned) => sign(null, Buffer.from(updateMessage(m)), key).toString("base64");
const manifest = (over: Record<string, unknown> = {}) => ({ ...unsigned, signature: signWith(privateKey, unsigned), ...over });

describe("compareVersions", () => {
  it("orders x.y.z numerically", () => {
    expect(compareVersions("0.1.10", "0.1.9")).toBe(1);
    expect(compareVersions("0.1.8", "0.1.8")).toBe(0);
    expect(compareVersions("0.1.7", "0.2.0")).toBe(-1);
    expect(compareVersions("1.0.0", "0.9.9")).toBe(1);
  });
});

describe("parseManifest", () => {
  it("accepts a consistent answer", () => {
    expect(parseManifest(manifest())?.version).toBe("0.1.9");
  });
  it("refuses anything off", () => {
    expect(parseManifest(null)).toBeNull();
    expect(parseManifest(manifest({ name: "evil.exe" }))).toBeNull();
    expect(parseManifest(manifest({ name: "DF-Workspace-Setup-0.2.0.exe" }))).toBeNull(); // name/version mismatch
    expect(parseManifest(manifest({ size: 8 }))).toBeNull(); // parts don't add up
    expect(parseManifest(manifest({ signature: "x" }))).toBeNull();
    expect(parseManifest(manifest({ parts: [{ url: "http://plain/a", size: 7 }] }))).toBeNull(); // https only
    expect(parseManifest(manifest({ sha256: "nope" }))).toBeNull();
  });
});

describe("isSignedUpdate", () => {
  it("accepts only what the update key signed, unchanged", () => {
    const m = parseManifest(manifest())!;
    expect(isSignedUpdate(m, TEST_KEY)).toBe(true);
    expect(isSignedUpdate({ ...m, sha256: "d".repeat(64) }, TEST_KEY)).toBe(false); // swapped file
    expect(isSignedUpdate({ ...m, size: 8 }, TEST_KEY)).toBe(false);
    const other = generateKeyPairSync("ed25519").privateKey;
    expect(isSignedUpdate({ ...m, signature: signWith(other, unsigned) }, TEST_KEY)).toBe(false); // someone else's key
  });

  it("the built-in key refuses updates signed by any other key", () => {
    expect(isSignedUpdate(parseManifest(manifest())!)).toBe(false);
    expect(UPDATE_PUBLIC_KEY).toContain("BEGIN PUBLIC KEY");
  });

  it("signs the same text as the CRM's upload script", () => {
    expect(updateMessage(unsigned)).toBe(`DFW-UPDATE/1\nDF-Workspace-Setup-0.1.9.exe\n0.1.9\n7\n${"c".repeat(64)}`);
  });
});
