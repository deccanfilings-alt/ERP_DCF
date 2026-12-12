import { describe, expect, it } from "vitest";
import { AWAY_AFTER_S, OVERDUE_AFTER_MS, autoInstallReason, hourInIndia, type InstallMoment } from "../src/shared/update-timing";

const working = { status: "active", clocked_out_today: false } as const;
const base: InstallMoment = { idleSeconds: AWAY_AFTER_S, locked: false, clock: working, hourIST: 12, waitingMs: 0 };

describe("autoInstallReason", () => {
  it("never installs while the person is at the PC", () => {
    for (const clock of [working, { status: "paused", clocked_out_today: false } as const, { status: "none", clocked_out_today: true } as const, null]) {
      expect(autoInstallReason({ ...base, idleSeconds: 60, clock, hourIST: 23, waitingMs: OVERDUE_AFTER_MS * 3 })).toBeNull();
    }
  });

  it("waits during a working day while clocked in", () => {
    expect(autoInstallReason(base)).toBeNull();
    expect(autoInstallReason({ ...base, locked: true, idleSeconds: 0 })).toBeNull();
  });

  it("installs when away and on break, off shift, at night, or after a day", () => {
    expect(autoInstallReason({ ...base, clock: { status: "paused", clocked_out_today: false } })).toBe("on-break");
    expect(autoInstallReason({ ...base, clock: { status: "none", clocked_out_today: true } })).toBe("off-shift");
    expect(autoInstallReason({ ...base, clock: { status: "none", clocked_out_today: false } })).toBe("off-shift");
    expect(autoInstallReason({ ...base, hourIST: 21 })).toBe("night");
    expect(autoInstallReason({ ...base, hourIST: 6 })).toBe("night");
    expect(autoInstallReason({ ...base, hourIST: 7 })).toBeNull();
    expect(autoInstallReason({ ...base, waitingMs: OVERDUE_AFTER_MS })).toBe("waited-a-day");
    expect(autoInstallReason({ ...base, locked: true, idleSeconds: 0, clock: null, waitingMs: OVERDUE_AFTER_MS })).toBe("waited-a-day");
  });

  it("an unknown clock is not treated as off shift", () => {
    expect(autoInstallReason({ ...base, clock: null })).toBeNull();
  });
});

describe("hourInIndia", () => {
  it("uses India time", () => {
    expect(hourInIndia(new Date("2026-12-12T15:30:00Z"))).toBe(21);
    expect(hourInIndia(new Date("2026-12-12T18:29:00Z"))).toBe(23);
    expect(hourInIndia(new Date("2026-12-12T18:30:00Z"))).toBe(0);
  });
});
