/**
 * Linked break: the app's break and the CRM clock move together
 * (CRM docs/workspace.md, "Linked break").
 *
 *   - Break in the app  -> the CRM records a break on the shift.
 *   - Break in the CRM  -> the app pauses tracking too.
 *   - Resume in either  -> both resume.
 *   - Clocked out in the CRM today -> the app tracks nothing until clock-in.
 *   - Not clocked in    -> the app's break is a private break only, as before.
 *
 * The CRM clock is the truth. The app asks for it every 30 s and after each
 * change, and feeds it to update(). This class only decides; main.ts does
 * the work (tracker, CRM calls). Locking or sleeping the PC never changes
 * the CRM: only the person's button presses do.
 */

export type ClockStatus = "none" | "active" | "paused";

export interface Clock {
  status: ClockStatus;
  clocked_out_today: boolean;
}

export type BreakAction = "start_break" | "resume";

export interface Step {
  /** Start or end the app's break. */
  tracker?: "start" | "end";
  /** Tell the CRM. */
  send?: BreakAction;
}

export function toClock(v: unknown): Clock | null {
  const o = v as { status?: unknown; clocked_out_today?: unknown } | null;
  if (!o || !["none", "active", "paused"].includes(o.status as string)) return null;
  return { status: o.status as ClockStatus, clocked_out_today: o.clocked_out_today === true };
}

export class ShiftLink {
  /** A change the CRM still has to hear about (kept until it does, e.g. offline). */
  pending: BreakAction | null = null;
  /** The last clock the CRM gave, or null if never heard. */
  clock: Clock | null = null;
  /** The app's current break is also a break in the CRM. */
  private linked = false;

  /** The person pressed the app's break button (appOnBreak = before the press). */
  press(appOnBreak: boolean): Step {
    if (!appOnBreak) {
      this.linked = false;
      // Not clocked in: a private break only. Unknown clock: try, update() sorts it out.
      this.pending = this.clock?.status === "none" ? null : "start_break";
      return this.pending ? { tracker: "start", send: this.pending } : { tracker: "start" };
    }
    if (this.pending === "start_break") this.pending = null; // the CRM never had it
    else if (this.linked) this.pending = "resume";
    this.linked = false;
    return this.pending ? { tracker: "end", send: this.pending } : { tracker: "end" };
  }

  /** The CRM's clock, from a check or from the answer to a change. */
  update(clock: Clock, appOnBreak: boolean): Step {
    this.clock = clock;
    if (this.pending === "start_break") {
      if (clock.status === "active") return appOnBreak ? { send: "start_break" } : ((this.pending = null), {});
      this.pending = null;
      if (clock.status === "paused" && appOnBreak) this.linked = true;
      return {};
    }
    if (this.pending === "resume") {
      if (clock.status === "paused" && !appOnBreak) return { send: "resume" };
      this.pending = null;
      if (clock.status === "paused") this.linked = true;
      return {};
    }
    if (clock.status === "paused") {
      this.linked = true;
      return appOnBreak ? {} : { tracker: "start" };
    }
    // Working or clocked out in the CRM: end a break that was linked to it.
    if (appOnBreak && this.linked) {
      this.linked = false;
      return { tracker: "end" };
    }
    return {};
  }

  /** The CRM said no to a change (e.g. not clocked in): drop it. */
  refused(): void {
    this.pending = null;
  }

  /** Clocked out in the CRM earlier today: don't track. */
  get offShift(): boolean {
    return this.clock?.status === "none" && this.clock.clocked_out_today;
  }
}
