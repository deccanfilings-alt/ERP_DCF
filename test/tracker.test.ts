import { beforeEach, describe, expect, it } from "vitest";

import { Tracker, type Segment } from "../src/shared/tracker";

let t = 0;
let out: Segment[] = [];
let n = 0;
let tr: Tracker;
const T0 = Date.parse("2026-12-04T04:00:00Z");
const at = (sec: number) => (t = T0 + sec * 1000);

const GST = { id: 1, url: "https://services.gst.gov.in/returns?pan=ABCDE1234F", title: "GSTR-3B ABCDE1234F" };
const YT = { id: 2, url: "https://www.youtube.com/watch?v=x", title: "Song" };

beforeEach(() => {
  out = [];
  n = 0;
  at(0);
  tr = new Tracker({ emit: (s) => out.push(s), now: () => t, uuid: () => `id-${++n}` });
});

describe("Tracker", () => {
  it("a new tab's start page (no address yet) records nothing; the page it opens does", () => {
    tr.setJob("job-1");
    tr.focusTab({ id: 3, url: "", title: "New tab" });
    at(120);
    tr.flush();
    expect(out).toEqual([]);
    tr.focusTab({ id: 3, url: "", title: "New tab" });
    at(130);
    tr.navigate(3, GST.url);
    at(190);
    tr.flush();
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ domain: "services.gst.gov.in", active_seconds: 60, job_id: "job-1" });
  });

  it("records a portal visit with masked path and title, no query string", () => {
    tr.setJob("job-1");
    tr.focusTab(GST);
    at(90);
    tr.flush();
    expect(out).toEqual([
      {
        id: "id-1",
        job_id: "job-1",
        action_item_id: null,
        contact_id: null,
        domain: "services.gst.gov.in",
        path: "/returns",
        title: "GSTR-3B [PAN]",
        category: "portal",
        started_at: "2026-12-04T04:00:00.000Z",
        ended_at: "2026-12-04T04:01:30.000Z",
        active_seconds: 90,
        idle_seconds: 0,
        clicks: 0,
      },
    ]);
  });

  it("carries the task and client picked (0.1.11) and closes the segment when they change", () => {
    tr.setWork({ job_id: "job-1", action_item_id: "task-1", contact_id: "client-1" });
    tr.focusTab(GST);
    at(20);
    tr.setWork({ job_id: null, action_item_id: null, contact_id: "client-2" });
    at(30);
    tr.flush();
    expect(out.map((s) => [s.job_id, s.action_item_id, s.contact_id, s.active_seconds])).toEqual([
      ["job-1", "task-1", "client-1", 20],
      [null, null, "client-2", 10],
    ]);
  });

  it("counts clicks in the focused portal tab: a number, nothing else", () => {
    tr.focusTab(GST);
    tr.click(1);
    tr.click(1);
    tr.click(2); // another tab: not counted
    at(30);
    tr.click(1);
    tr.flush();
    expect(out[0].clicks).toBe(3);
    // The segment carries no click detail beyond the count.
    expect(Object.keys(out[0]).sort()).toEqual(
      ["action_item_id", "active_seconds", "category", "clicks", "contact_id", "domain", "ended_at", "id", "idle_seconds", "job_id", "path", "started_at", "title"].sort(),
    );
  });

  it("starts each segment at 0 and splits clicks with the segment", () => {
    tr.focusTab(GST);
    tr.click(1);
    at(10);
    tr.focusTab(YT);
    tr.click(2);
    tr.click(2);
    at(20);
    tr.flush();
    expect(out.map((s) => s.clicks)).toEqual([1, 2]);
  });

  it("doesn't count in the CRM pane, on a break, or while idle", () => {
    tr.focusTab(null); // CRM pane
    tr.click(1);
    tr.focusTab(GST);
    tr.startBreak();
    tr.click(1);
    at(60);
    tr.endBreak();
    at(70);
    tr.idleStart(0);
    tr.click(1);
    at(400);
    tr.idleEnd();
    tr.flush();
    expect(out.every((s) => s.clicks === 0)).toBe(true);
  });

  it("keeps non-portal sites to the domain only", () => {
    tr.focusTab(YT);
    at(30);
    tr.flush();
    expect(out[0]).toMatchObject({ domain: "www.youtube.com", path: null, title: null, category: "non_work", active_seconds: 30 });
  });

  it("closes on tab change, other domain and job change, not on same-domain navigation", () => {
    tr.focusTab(GST);
    at(10);
    tr.navigate(1, "https://services.gst.gov.in/other/page");
    expect(out).toHaveLength(0);
    at(20);
    tr.navigate(1, "https://www.google.com/search?q=secret");
    expect(out).toHaveLength(1);
    at(30);
    tr.setJob("job-2");
    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({ domain: "www.google.com", job_id: null, active_seconds: 10 });
    at(40);
    tr.focusTab(YT);
    expect(out[2]).toMatchObject({ domain: "www.google.com", job_id: "job-2", active_seconds: 10 });
  });

  it("does not track the CRM pane", () => {
    tr.focusTab(GST);
    at(10);
    tr.focusTab(null); // CRM focused
    at(500);
    tr.flush();
    expect(out).toHaveLength(1);
    expect(out[0].active_seconds).toBe(10);
  });

  it("splits at 5 minutes", () => {
    tr.focusTab(GST);
    at(299);
    tr.tick();
    expect(out).toHaveLength(0);
    at(300);
    tr.tick();
    expect(out).toHaveLength(1);
    at(400);
    tr.flush();
    expect(out.map((s) => s.active_seconds)).toEqual([300, 100]);
  });

  it("short alt-tab keeps counting; long blur ends the segment when focus left", () => {
    tr.focusTab(GST);
    at(10);
    tr.appBlur();
    at(40);
    tr.tick();
    tr.appFocus();
    expect(out).toHaveLength(0);
    at(50);
    tr.appBlur();
    at(200);
    tr.tick();
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ active_seconds: 50, ended_at: "2026-12-04T04:00:50.000Z" });
    at(300);
    tr.appFocus();
    at(310);
    tr.flush();
    expect(out[1]).toMatchObject({ started_at: "2026-12-04T04:05:00.000Z", active_seconds: 10 });
  });

  it("counts system idle as idle, including the 5 minutes before idle was noticed", () => {
    tr.focusTab(GST);
    at(600);
    tr.idleStart(300);
    expect(out[0]).toMatchObject({ active_seconds: 300, idle_seconds: 300 });
    at(900);
    tr.idleEnd();
    expect(out[1]).toMatchObject({ active_seconds: 0, idle_seconds: 300 });
    at(960);
    tr.flush();
    expect(out[2]).toMatchObject({ active_seconds: 60, idle_seconds: 0 });
  });

  it("private break logs the duration only and pauses tracking", () => {
    tr.setJob("job-1");
    tr.focusTab(GST);
    at(60);
    tr.startBreak();
    at(660);
    tr.navigate(1, "https://www.youtube.com/"); // ignored during the break
    tr.endBreak();
    at(720);
    tr.flush();
    expect(out[0]).toMatchObject({ domain: "services.gst.gov.in", active_seconds: 60 });
    expect(out[1]).toMatchObject({ category: "break", domain: "break", job_id: null, path: null, title: null, active_seconds: 600 });
    expect(out[2]).toMatchObject({ domain: "www.youtube.com", active_seconds: 60 });
  });

  it("ignores non-web pages and closed tabs", () => {
    tr.focusTab({ id: 3, url: "about:blank", title: "" });
    at(100);
    tr.navigate(3, "file:///C:/x.pdf");
    at(200);
    tr.flush();
    expect(out).toHaveLength(0);
    tr.focusTab(GST);
    at(210);
    tr.tabClosed(1);
    at(400);
    tr.flush();
    expect(out).toHaveLength(1);
    expect(out[0].active_seconds).toBe(10);
  });

  it("logs Open in Chrome as an external event with no title", () => {
    tr.setJob("job-1");
    tr.externalOpen("https://www.mca.gov.in/mcafoportal/login.do?user=x");
    expect(out[0]).toMatchObject({ category: "external", domain: "www.mca.gov.in", path: "/mcafoportal/login.do", title: null, job_id: "job-1", active_seconds: 0 });
  });

  it("updates the title of the open segment", () => {
    tr.focusTab(GST);
    tr.title(1, "Payment 9876543210");
    at(5);
    tr.flush();
    expect(out[0].title).toBe("Payment [PHONE]");
  });
});

describe("clocked out in the CRM (linked break)", () => {
  it("tracks nothing and logs nothing while off shift", () => {
    tr.focusTab(GST);
    at(60);
    tr.setOffShift(true);
    expect(out).toHaveLength(1); // the minute before clock-out
    at(600);
    tr.tick();
    tr.setOffShift(true);
    expect(tr.peek()).toBeNull();
    tr.setOffShift(false);
    at(660);
    tr.flush();
    expect(out).toHaveLength(2);
    expect(out[1].active_seconds).toBe(60);
    expect(out.some((s) => s.category === "break")).toBe(false);
  });
});
