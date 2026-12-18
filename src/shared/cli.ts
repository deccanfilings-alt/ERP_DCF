/**
 * The `dfw` terminal command (0.1.14): status, check, update.
 *
 * dfw.ps1 starts the app's exe with `--dfw-cmd=<command> --dfw-reply=<file>`.
 * If the app is already running, Windows hands those arguments to it
 * (second-instance) and the new copy exits; otherwise the app starts and
 * handles them once it's ready. The app writes its answer as JSON to the
 * reply file, which the script prints. The app does all the work, so every
 * update still goes through its own signature and checksum checks.
 *
 * The reply file must be a dfw-reply-*.json directly in the user's temp
 * folder: a command line can't make the app write anywhere else.
 */

import * as path from "node:path";

export type CliCommand = "status" | "check" | "update";

export interface CliRequest {
  cmd: CliCommand;
  reply: string;
}

export interface CliReply {
  ok: boolean;
  cmd: CliCommand;
  /** Version installed (the one running). */
  installed: string;
  /** Newest version the CRM has, when known. */
  latest: string | null;
  /** When the CRM was last asked (ISO), when known. */
  checkedAt: string | null;
  /** A downloaded, verified update waiting to be installed. */
  pending: string | null;
  /** A download is under way. */
  downloading: boolean;
  /** Paired with the CRM (updates need the pairing). */
  paired: boolean;
  /** One line for the person. */
  message: string;
}

const COMMANDS: readonly CliCommand[] = ["status", "check", "update"];
const REPLY_NAME = /^dfw-reply-[A-Za-z0-9-]{8,64}\.json$/;

/** The request in a command line, or null when it has none (or a bad one). */
export function parseCliRequest(argv: readonly string[]): CliRequest | null {
  let cmd: string | null = null;
  let reply: string | null = null;
  for (const a of argv) {
    if (a.startsWith("--dfw-cmd=")) cmd = a.slice("--dfw-cmd=".length).trim().toLowerCase();
    else if (a.startsWith("--dfw-reply=")) reply = a.slice("--dfw-reply=".length).trim();
  }
  if (!cmd || !reply || !(COMMANDS as readonly string[]).includes(cmd)) return null;
  return { cmd: cmd as CliCommand, reply };
}

/** True when `file` is a dfw-reply-*.json directly inside `tempDir`. */
export function isSafeReplyPath(file: string, tempDir: string, platform: NodeJS.Platform = process.platform): boolean {
  const p = platform === "win32" ? path.win32 : path.posix;
  if (!file || !p.isAbsolute(file)) return false;
  const dir = p.resolve(p.dirname(file));
  const want = p.resolve(tempDir);
  const same = platform === "win32" ? dir.toLowerCase() === want.toLowerCase() : dir === want;
  return same && REPLY_NAME.test(p.basename(file));
}

/** The dfw.cmd launcher put on PATH (the user's WindowsApps folder). */
export function shimContent(ps1Path: string): string {
  return `@echo off\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "${ps1Path}" %*\r\n`;
}
