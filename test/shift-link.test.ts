import { describe, expect, it } from "vitest";

import { ShiftLink, toClock, type Clock } from "../src/shared/shift-link";

const working: Clock = { status: "active", clocked_out_today: false };
const onBreak: Clock = { status: "paused", clocked_out_today: false };
const notIn: Clock = { status: "none", clocked_out_today: false };
const out: Clock = { status: "none", clocked_out_today: true };

describe("linked break", () => {
  it("break in the app goes to the CRM, and resume too", () => {
    const l = new ShiftLink();
    l.update(working, false);
    expect(l.press(false)).toEqual({ tracker: "start", send: "start_break" });
    expect(l.update(onBreak, true)).toEqual({}); // the CRM's answer
    expect(l.pending).toBeNull();
    expect(l.press(true)).toEqual({ tracker: "end", send: "resume" });
    expect(l.update(working, false)).toEqual({});
    expect(l.pending).toBeNull();
  });

  it("break in the CRM pauses the app; resume in the CRM ends it", () => {
    const l = new ShiftLink();
    expect(l.update(working, false)).toEqual({});
    expect(l.update(onBreak, false)).toEqual({ tracker: "start" });
    expect(l.update(onBreak, true)).toEqual({});
    expect(l.update(working, true)).toEqual({ tracker: "end" });
  });

  it("break in the app, resume in the CRM: the app resumes", () => {
    const l = new ShiftLink();
    l.update(working, false);
    l.press(false);
    l.update(onBreak, true);
    expect(l.update(working, true)).toEqual({ tracker: "end" });
  });

  it("clocking out in the CRM ends the break and stops tracking", () => {
    const l = new ShiftLink();
    l.update(onBreak, false);
    expect(l.update(out, true)).toEqual({ tracker: "end" });
    expect(l.offShift).toBe(true);
    expect(l.update(working, false)).toEqual({});
    expect(l.offShift).toBe(false);
  });

  it("not clocked in: a private break, never sent, never ended by the CRM", () => {
    const l = new ShiftLink();
    l.update(notIn, false);
    expect(l.press(false)).toEqual({ tracker: "start" });
    expect(l.update(notIn, true)).toEqual({});
    expect(l.update(working, true)).toEqual({}); // clocked in meanwhile: the private break stays
    expect(l.offShift).toBe(false);
  });

  it("offline: the change waits and is sent on the next check", () => {
    const l = new ShiftLink();
    expect(l.press(false)).toEqual({ tracker: "start", send: "start_break" }); // clock never heard
    expect(l.update(working, true)).toEqual({ send: "start_break" }); // still not applied: send again
    expect(l.update(onBreak, true)).toEqual({});
    expect(l.press(true)).toEqual({ tracker: "end", send: "resume" });
    expect(l.update(onBreak, false)).toEqual({ send: "resume" }); // must not restart the app break
    expect(l.update(working, false)).toEqual({});
  });

  it("break started and ended while offline: nothing to send", () => {
    const l = new ShiftLink();
    l.update(working, false);
    l.press(false);
    expect(l.press(true)).toEqual({ tracker: "end" });
    expect(l.update(working, false)).toEqual({});
  });

  it("PC slept during a CRM break: the app goes back on break, nothing sent", () => {
    const l = new ShiftLink();
    l.update(onBreak, false); // app starts its break
    // sleep ends the app's break locally (tracker.flush), no button press
    expect(l.update(onBreak, false)).toEqual({ tracker: "start" });
  });

  it("the CRM refused (e.g. clocked out meanwhile): dropped", () => {
    const l = new ShiftLink();
    l.update(working, false);
    l.press(false);
    l.refused();
    expect(l.pending).toBeNull();
  });

  it("reads the CRM's answer safely", () => {
    expect(toClock({ status: "paused", clocked_out_today: false, break_started_at: "x" })).toEqual(onBreak);
    expect(toClock({ status: "weird" })).toBeNull();
    expect(toClock(null)).toBeNull();
  });
});
