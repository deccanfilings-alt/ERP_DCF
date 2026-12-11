import { describe, expect, it } from "vitest";

import { MAX_SAVED_TABS, makeSession, parseSession, sessionUrl } from "../src/shared/session";

const JOB = "11111111-1111-4111-8111-111111111111";

describe("sessionUrl", () => {
  it("keeps http(s) addresses without query, fragment or credentials", () => {
    expect(sessionUrl("https://services.gst.gov.in/services/auth/fowelcome?token=abc#x")).toBe("https://services.gst.gov.in/services/auth/fowelcome");
    expect(sessionUrl("https://user:pw@example.com/a")).toBe("https://example.com/a");
  });
  it("drops everything else", () => {
    for (const bad of ["about:blank", "file:///C:/x.pdf", "javascript:alert(1)", "dfworkspace://job/x", "not a url", ""]) {
      expect(sessionUrl(bad)).toBeNull();
    }
  });
});

describe("makeSession / parseSession", () => {
  it("round-trips tabs, the tab in front and the job", () => {
    const s = makeSession(["https://www.mca.gov.in/x?y=1", "about:blank", "https://eportal.incometax.gov.in/iec/foservices/"], 2, { kind: "job", id: JOB });
    expect(s.tabs).toEqual(["https://www.mca.gov.in/x", "https://eportal.incometax.gov.in/iec/foservices/"]);
    expect(s.active).toBe(1); // index shifts after about:blank is dropped
    expect(parseSession(JSON.stringify(s))).toMatchObject({ tabs: s.tabs, active: 1, jobId: JOB, work: { kind: "job", id: JOB } });
  });
  it("remembers a task or client (0.1.11); jobId stays empty for older apps", () => {
    const s = makeSession(["https://a.com/"], 0, { kind: "task", id: JOB });
    expect(s).toMatchObject({ jobId: null, work: { kind: "task", id: JOB } });
    expect(parseSession(JSON.stringify(s))).toMatchObject({ jobId: null, work: { kind: "task", id: JOB } });
    expect(makeSession([], -1, { kind: "deal" as "job", id: JOB }).work).toBeNull();
  });
  it("reads a session saved by 0.1.10 (jobId only) as a job", () => {
    expect(parseSession(JSON.stringify({ v: 1, tabs: [], active: -1, jobId: JOB }))).toMatchObject({ work: { kind: "job", id: JOB } });
  });
  it("caps the number of tabs", () => {
    const urls = Array.from({ length: 30 }, (_, i) => `https://example.com/${i}`);
    expect(makeSession(urls, 0, null).tabs).toHaveLength(MAX_SAVED_TABS);
  });
  it("rejects junk and bad values instead of crashing", () => {
    expect(parseSession("{")).toBeNull();
    expect(parseSession("null")).toBeNull();
    expect(parseSession(JSON.stringify({ v: 2, tabs: [] }))).toBeNull();
    const p = parseSession(JSON.stringify({ v: 1, tabs: ["https://a.com/", 5, "ftp://x"], active: 9, jobId: "nope" }));
    expect(p).toMatchObject({ tabs: ["https://a.com/"], active: 0, jobId: null });
  });
});
