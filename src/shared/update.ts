import { createPublicKey, verify } from "node:crypto";

/**
 * Self-update checks (pure, no I/O). The CRM's /api/workspace/app-update
 * says what the newest installer is; the app installs it only if:
 *  - it's newer than what's running,
 *  - the Ed25519 signature over updateMessage() checks out against the
 *    public key built into the app (the private key never leaves the
 *    publisher's PC), and
 *  - the downloaded file's size and sha256 match what was signed.
 * So neither the CRM nor the storage bucket can make a PC install anything
 * the signing key didn't sign.
 */

/** The public half of the update signing key. */
export const UPDATE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAUtJA1jwotDwnRgYpstPG5DysfCkzCVZ1FQbTVG43DfQ=
-----END PUBLIC KEY-----
`;

export interface UpdateManifest {
  version: string;
  name: string;
  size: number;
  sha256: string;
  signature: string;
  parts: Array<{ url: string; size: number }>;
}

/** KEEP IN SYNC with the CRM's updateMessage() (src/lib/workspace/installer.ts). */
export function updateMessage(m: Pick<UpdateManifest, "name" | "version" | "size" | "sha256">): string {
  return ["DFW-UPDATE/1", m.name, m.version, String(m.size), m.sha256].join("\n");
}

/** -1, 0 or 1 for "x.y.z" versions. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

const MAX_SIZE = 600 * 1024 * 1024;

/** Checks the shape of the CRM's answer; null if anything is off. */
export function parseManifest(j: unknown): UpdateManifest | null {
  if (!j || typeof j !== "object") return null;
  const o = j as Record<string, unknown>;
  if (typeof o.version !== "string" || !/^\d+\.\d+\.\d+$/.test(o.version)) return null;
  if (typeof o.name !== "string" || o.name !== `DF-Workspace-Setup-${o.version}.exe`) return null;
  if (typeof o.size !== "number" || !Number.isSafeInteger(o.size) || o.size <= 0 || o.size > MAX_SIZE) return null;
  if (typeof o.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(o.sha256)) return null;
  if (typeof o.signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(o.signature)) return null;
  if (!Array.isArray(o.parts) || o.parts.length === 0 || o.parts.length > 50) return null;
  const parts: UpdateManifest["parts"] = [];
  for (const p of o.parts) {
    const r = p as Record<string, unknown>;
    if (typeof r?.url !== "string" || !r.url.startsWith("https://")) return null;
    if (typeof r.size !== "number" || !Number.isSafeInteger(r.size) || r.size <= 0) return null;
    parts.push({ url: r.url, size: r.size });
  }
  if (parts.reduce((a, p) => a + p.size, 0) !== o.size) return null;
  return { version: o.version, name: o.name, size: o.size, sha256: o.sha256, signature: o.signature, parts };
}

/** True if the update was signed by the update key. */
export function isSignedUpdate(m: UpdateManifest, publicKeyPem: string = UPDATE_PUBLIC_KEY): boolean {
  try {
    return verify(null, Buffer.from(updateMessage(m)), createPublicKey(publicKeyPem), Buffer.from(m.signature, "base64"));
  } catch {
    return false;
  }
}
