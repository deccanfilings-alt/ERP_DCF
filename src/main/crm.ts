import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { app, safeStorage } from "electron";

import type { JobInfo } from "../shared/links";
import type { DurableQueue } from "../shared/queue";
import type { Segment } from "../shared/tracker";
import { toClock, type BreakAction, type Clock } from "../shared/shift-link";
import { jobToWork, toWorkItem, type WorkItem, type WorkKind } from "../shared/work";

/**
 * Talking to the CRM: pairing, the device token (kept encrypted with
 * Windows DPAPI via safeStorage), the job list, and sending activity.
 */

export const CRM_URL = (process.env.DFW_CRM_URL || "https://crm.deccanfilings.com").replace(/\/+$/, "");
const BATCH = 500;
const TIMEOUT_MS = 20_000;

interface Saved {
  token_enc: string;
  device_id: string;
  user_id: string;
  user_name: string | null;
  crm_url: string;
}

export interface Pairing {
  deviceId: string;
  userId: string;
  userName: string | null;
}

export interface WorkspaceJob extends JobInfo {
  stage: string;
  due_date: string | null;
  mine: boolean;
}

const devicePath = () => path.join(app.getPath("userData"), "device.json");

let token: string | null = null;
let pairing: Pairing | null = null;

export function loadPairing(): Pairing | null {
  try {
    const s = JSON.parse(fs.readFileSync(devicePath(), "utf8")) as Saved;
    if (s.crm_url !== CRM_URL || !safeStorage.isEncryptionAvailable()) return null;
    token = safeStorage.decryptString(Buffer.from(s.token_enc, "base64"));
    pairing = { deviceId: s.device_id, userId: s.user_id, userName: s.user_name };
    return pairing;
  } catch {
    return null;
  }
}

export function currentPairing(): Pairing | null {
  return pairing;
}

export function forgetPairing(): void {
  token = null;
  pairing = null;
  fs.rmSync(devicePath(), { force: true });
}

async function call(pathAndQuery: string, init: RequestInit = {}, timeoutMs = TIMEOUT_MS): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(CRM_URL + pathAndQuery, {
      ...init,
      signal: ctrl.signal,
      headers: {
        "content-type": "application/json",
        // The CRM records this PC's app version (Workspace page). Only sent with the device token.
        ...(token ? { authorization: `Bearer ${token}`, "x-dfw-version": app.getVersion() } : {}),
        ...(init.headers ?? {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function errorOf(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return body?.error || `${fallback} (HTTP ${res.status})`;
}

/** Exchange the one-time code from the CRM for a device token. */
export async function pair(code: string): Promise<Pairing> {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows can't protect the device key on this PC (DPAPI unavailable).");
  const res = await call("/api/workspace/devices", {
    method: "POST",
    body: JSON.stringify({ code, device_name: os.hostname().slice(0, 100) }),
  });
  if (!res.ok) throw new Error(await errorOf(res, "Pairing failed"));
  const body = (await res.json()) as { token: string; device_id: string; user: { id: string; name: string | null } };
  const saved: Saved = {
    token_enc: safeStorage.encryptString(body.token).toString("base64"),
    device_id: body.device_id,
    user_id: body.user.id,
    user_name: body.user.name,
    crm_url: CRM_URL,
  };
  fs.mkdirSync(path.dirname(devicePath()), { recursive: true });
  fs.writeFileSync(devicePath(), JSON.stringify(saved), { mode: 0o600 });
  token = body.token;
  pairing = { deviceId: body.device_id, userId: body.user.id, userName: body.user.name };
  return pairing;
}

export class UnpairedError extends Error {}

/** Office files (src/main/office-*.ts): a CRM request with this PC's device token. */
export async function officeCall(pathAndQuery: string, init: RequestInit = {}, timeoutMs = TIMEOUT_MS): Promise<Response> {
  if (!token) throw new UnpairedError("Not paired");
  return call(pathAndQuery, init, timeoutMs);
}

/** The CRM's newest signed installer (raw; check it with parseManifest), or null if none / not paired. */
export async function fetchUpdateManifest(): Promise<unknown | null> {
  if (!token) return null;
  const res = await call("/api/workspace/app-update");
  if (res.status === 404 || res.status === 401) return null;
  if (!res.ok) throw new Error(await errorOf(res, "Update check failed"));
  return res.json();
}

export async function listJobs(opts: { scope?: "mine" | "all"; q?: string; id?: string }): Promise<WorkspaceJob[]> {
  if (!token) throw new UnpairedError("Not paired");
  const p = new URLSearchParams();
  if (opts.id) p.set("id", opts.id);
  if (opts.scope) p.set("scope", opts.scope);
  if (opts.q) p.set("q", opts.q);
  const res = await call(`/api/workspace/jobs?${p}`);
  if (res.status === 401) throw new UnpairedError(await errorOf(res, "Not paired"));
  if (!res.ok) throw new Error(await errorOf(res, "Could not load jobs"));
  return ((await res.json()) as { jobs: WorkspaceJob[] }).jobs;
}

/**
 * Jobs, tasks or clients for the picker (CRM GET /api/workspace/work).
 * A CRM without that route (404) still gives jobs, through /api/workspace/jobs.
 */
export async function listWork(kind: WorkKind, opts: { scope?: "mine" | "all"; q?: string; id?: string }): Promise<WorkItem[]> {
  if (!token) throw new UnpairedError("Not paired");
  const p = new URLSearchParams({ kind });
  if (opts.id) p.set("id", opts.id);
  if (opts.scope) p.set("scope", opts.scope);
  if (opts.q) p.set("q", opts.q);
  const res = await call(`/api/workspace/work?${p}`);
  if (res.status === 401) throw new UnpairedError(await errorOf(res, "Not paired"));
  if (res.status === 404 && kind === "job") {
    const jobs = await listJobs(opts);
    return jobs.map(jobToWork).filter((w): w is WorkItem => !!w);
  }
  if (res.status === 404) throw new Error("The CRM doesn't list tasks and clients yet.");
  if (!res.ok) throw new Error(await errorOf(res, "Could not load the list"));
  const body = (await res.json()) as { items?: unknown[] };
  return (body.items ?? []).map(toWorkItem).filter((w): w is WorkItem => !!w);
}

export type SyncResult = { sent: number; dropped: number } | { error: string; unpaired?: boolean };

/** Send what's queued, oldest first, up to `maxBatches` calls. */
export async function syncOnce(queue: DurableQueue<Segment>, maxBatches = 10): Promise<SyncResult> {
  if (!token) return { error: "Not paired", unpaired: true };
  let sent = 0;
  let dropped = 0;
  for (let i = 0; i < maxBatches && queue.size > 0; i++) {
    const batch = queue.peek(BATCH);
    let res: Response;
    try {
      res = await call("/api/workspace/activity", { method: "POST", body: JSON.stringify({ segments: batch }) });
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
    if (res.status === 401) return { error: await errorOf(res, "Not paired"), unpaired: true };
    if (!res.ok) return { error: await errorOf(res, "Sync failed") };
    const body = (await res.json()) as { accepted: string[]; rejected: Array<{ id: string | null; error: string }> };
    // Refused segments would be refused forever: drop them (counts only are logged).
    const refused = body.rejected.map((r) => r.id).filter((id): id is string => !!id);
    queue.remove([...body.accepted, ...refused]);
    sent += body.accepted.length;
    dropped += refused.length;
    if (body.accepted.length + refused.length === 0) break; // nothing moved: avoid a loop
  }
  return { sent, dropped };
}

// ---------------------------------------------------------------
// Linked break (CRM /api/workspace/shift): see shared/shift-link.ts.
// ---------------------------------------------------------------
export type ClockResult =
  | { clock: Clock }
  /** The CRM said no (e.g. not clocked in); `clock` is its current state when given. */
  | { refused: string; clock: Clock | null }
  /** This CRM has no linked break yet (older CRM, or migration not run). */
  | { unsupported: true }
  | { error: string; unpaired?: boolean };

async function clockFrom(res: Response): Promise<ClockResult> {
  if (res.status === 401) return { error: await errorOf(res, "Not paired"), unpaired: true };
  if (res.status === 404 || res.status === 503) return { unsupported: true };
  const body = (await res.json().catch(() => null)) as ({ error?: string } & Record<string, unknown>) | null;
  if (res.status === 409) return { refused: body?.error || "Not possible right now", clock: toClock(body) };
  const clock = res.ok ? toClock(body) : null;
  return clock ? { clock } : { error: body?.error || `Clock check failed (HTTP ${res.status})` };
}

/** The person's CRM clock. */
export async function getClock(): Promise<ClockResult> {
  if (!token) return { error: "Not paired", unpaired: true };
  try {
    return await clockFrom(await call("/api/workspace/shift"));
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Start or end the break on the person's CRM shift. */
export async function changeBreak(action: BreakAction): Promise<ClockResult> {
  if (!token) return { error: "Not paired", unpaired: true };
  try {
    return await clockFrom(await call("/api/workspace/shift", { method: "POST", body: JSON.stringify({ action }) }));
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
