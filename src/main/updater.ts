import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { app } from "electron";

import { compareVersions, isSignedUpdate, parseManifest, type UpdateManifest } from "../shared/update";
import { fetchUpdateManifest } from "./crm";

/**
 * Self-update: ask the CRM for the newest installer, download it in the
 * background, check the signature, size and sha256, then offer
 * "Restart now / Later". "Later" installs it when the app is next closed, or
 * by itself when the person is away at a safe moment (shared/update-timing.ts).
 * The installer runs silently (/S) for the signed-in Windows user, so no
 * admin prompt (per-user install, from 0.1.8).
 */

const FIRST_CHECK_MS = 60_000;
const EVERY_MS = 60 * 60 * 1000;
const PART_TIMEOUT_MS = 10 * 60 * 1000;

export interface UpdaterEvents {
  /** A verified installer is downloaded and ready to install. */
  ready(version: string): void;
}

export class Updater {
  private busy = false;
  private readyFile: string | null = null;
  private readyVersion: string | null = null;
  private readyAt = 0;
  private launched = false;
  private timers: NodeJS.Timeout[] = [];

  constructor(private readonly events: UpdaterEvents) {}

  get pendingVersion(): string | null {
    return this.readyVersion;
  }

  /** How long the verified update has been waiting (0 if none). */
  waitingMs(now = Date.now()): number {
    return this.readyFile ? now - this.readyAt : 0;
  }

  start(): void {
    if (!app.isPackaged) return;
    this.timers.push(setTimeout(() => void this.check(), FIRST_CHECK_MS));
    const every = setInterval(() => void this.check(), EVERY_MS);
    every.unref();
    this.timers.push(every);
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  /** One check; never throws. */
  async check(): Promise<void> {
    if (this.busy || this.readyFile) return;
    this.busy = true;
    try {
      const m = parseManifest(await fetchUpdateManifest());
      if (!m || compareVersions(m.version, app.getVersion()) <= 0) return;
      if (!isSignedUpdate(m)) {
        console.warn(`[update] ${m.version} is not signed by the update key; ignoring it.`);
        return;
      }
      const file = await this.download(m);
      this.readyFile = file;
      this.readyVersion = m.version;
      this.readyAt = Date.now();
      this.events.ready(m.version);
    } catch (e) {
      console.warn("[update]", e instanceof Error ? e.message : e);
    } finally {
      this.busy = false;
    }
  }

  private async download(m: UpdateManifest): Promise<string> {
    const dir = path.join(app.getPath("temp"), "dfw-update");
    fs.mkdirSync(dir, { recursive: true });
    // Old downloads from earlier versions aren't needed any more.
    for (const f of fs.readdirSync(dir)) if (f !== m.name) fs.rmSync(path.join(dir, f), { force: true });

    const final = path.join(dir, m.name);
    if (fs.existsSync(final) && (await sha256File(final)) === m.sha256) return final;

    const partial = `${final}.partial`;
    const out = fs.createWriteStream(partial);
    const hash = createHash("sha256");
    let total = 0;
    try {
      for (const part of m.parts) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), PART_TIMEOUT_MS);
        try {
          const res = await fetch(part.url, { signal: ctrl.signal });
          if (!res.ok || !res.body) throw new Error(`download failed (HTTP ${res.status})`);
          let got = 0;
          for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
            got += chunk.length;
            total += chunk.length;
            if (total > m.size) throw new Error("download is bigger than expected");
            hash.update(chunk);
            if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
          }
          if (got !== part.size) throw new Error("a part of the download is the wrong size");
        } finally {
          clearTimeout(timer);
        }
      }
      await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    } catch (e) {
      out.destroy();
      fs.rmSync(partial, { force: true });
      throw e;
    }
    if (total !== m.size || hash.digest("hex") !== m.sha256) {
      fs.rmSync(partial, { force: true });
      throw new Error("the download doesn't match the signed checksum");
    }
    fs.renameSync(partial, final);
    return final;
  }

  /**
   * Starts the verified installer silently. With restart, the app opens again
   * afterwards (--force-run). Returns false if there's nothing to install.
   */
  launchInstaller(restart: boolean): boolean {
    if (!this.readyFile || this.launched || !fs.existsSync(this.readyFile)) return false;
    this.launched = true;
    try {
      const child = spawn(this.readyFile, restart ? ["/S", "--force-run"] : ["/S"], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.unref();
      return true;
    } catch (e) {
      console.warn("[update] could not start the installer:", e instanceof Error ? e.message : e);
      this.launched = false;
      return false;
    }
  }
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}
