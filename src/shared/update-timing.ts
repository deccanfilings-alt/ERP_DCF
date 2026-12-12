/**
 * When a downloaded, verified update installs itself (0.1.13+).
 *
 * Never while someone is working at the PC. Only when they are away (idle
 * 10 min or the screen is locked) AND one of:
 *   - on break in the CRM clock (the app comes back on break),
 *   - clocked out today, or not clocked in at all,
 *   - night in India (9 pm to 7 am),
 *   - the update has waited more than a day (portals log out after ~15 min
 *     idle anyway, and the app reopens its tabs and job).
 * "Restart now" and closing the app still install it straight away.
 */

import type { Clock } from "./shift-link";

export const AWAY_AFTER_S = 10 * 60;
export const OVERDUE_AFTER_MS = 24 * 60 * 60 * 1000;
const NIGHT_FROM_HOUR = 21;
const NIGHT_UNTIL_HOUR = 7;

export interface InstallMoment {
  /** Seconds since the last keyboard or mouse input. */
  idleSeconds: number;
  locked: boolean;
  /** The CRM clock, or null if not heard (offline, older CRM, not paired). */
  clock: Clock | null;
  /** Hour of day in India, 0-23. */
  hourIST: number;
  /** How long the verified update has been ready. */
  waitingMs: number;
}

export type InstallReason = "on-break" | "off-shift" | "night" | "waited-a-day";

/** Why it may install now, or null to wait. */
export function autoInstallReason(m: InstallMoment): InstallReason | null {
  const away = m.locked || m.idleSeconds >= AWAY_AFTER_S;
  if (!away) return null;
  if (m.clock?.status === "paused") return "on-break";
  if (m.clock && (m.clock.clocked_out_today || m.clock.status === "none")) return "off-shift";
  if (m.hourIST >= NIGHT_FROM_HOUR || m.hourIST < NIGHT_UNTIL_HOUR) return "night";
  if (m.waitingMs >= OVERDUE_AFTER_MS) return "waited-a-day";
  return null;
}

/** Hour of day in India for a time. */
export function hourInIndia(now: Date): number {
  const h = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" }).format(now);
  return Number(h) % 24;
}
