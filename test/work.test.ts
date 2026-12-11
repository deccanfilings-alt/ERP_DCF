import { describe, expect, it } from "vitest";
import { jobToWork, toWorkItem, workIds, workLabel } from "../src/shared/work";
import { workFolderParts } from "../src/shared/links";

const ID = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";

describe("work items", () => {
  it("checks what comes from the CRM or the UI", () => {
    expect(toWorkItem(null)).toBeNull();
    expect(toWorkItem({ kind: "deal", id: ID })).toBeNull();
    expect(toWorkItem({ kind: "task", id: "nope" })).toBeNull();
    const t = toWorkItem({ kind: "task", id: ID.toUpperCase(), title: "  Collect statements ", job_id: JOB, contact_id: "bad", due_date: "2026-12-12x" });
    expect(t).toMatchObject({ kind: "task", id: ID, title: "Collect statements", job_id: JOB, contact_id: null, due_date: null, mine: false });
  });

  it("sends the right ids for each kind", () => {
    expect(workIds(null)).toEqual({ job_id: null, action_item_id: null, contact_id: null });
    expect(workIds(toWorkItem({ kind: "job", id: JOB, contact_id: CLIENT }))).toEqual({ job_id: JOB, action_item_id: null, contact_id: CLIENT });
    expect(workIds(toWorkItem({ kind: "task", id: ID, job_id: JOB, contact_id: CLIENT }))).toEqual({ job_id: JOB, action_item_id: ID, contact_id: CLIENT });
    expect(workIds(toWorkItem({ kind: "client", id: CLIENT, job_id: JOB }))).toEqual({ job_id: null, action_item_id: null, contact_id: CLIENT });
  });

  it("labels and download folders", () => {
    const job = jobToWork({ id: JOB, service_name: "GSTR-3B", website_order_id: "DCF-1", client_name: "ABC Traders", stage: "preparing" })!;
    expect(job).toMatchObject({ kind: "job", detail: "DCF-1 · preparing", website_order_id: "DCF-1" });
    expect(workLabel(job)).toBe("GSTR-3B · ABC Traders");
    // Jobs keep the folders they had before 0.1.11.
    expect(workFolderParts(job)).toEqual(["ABC Traders", "DCF-1 - GSTR-3B"]);
    const task = toWorkItem({ kind: "task", id: ID, title: "Collect: statements", client_name: "Ravi Foods" })!;
    expect(workFolderParts(task)).toEqual(["Ravi Foods", "Task - Collect statements"]);
    expect(workFolderParts(toWorkItem({ kind: "client", id: CLIENT, title: "Ravi Foods" }))).toEqual(["Ravi Foods"]);
    expect(workFolderParts(null)).toEqual(["Unsorted"]);
  });
});
