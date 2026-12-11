/**
 * What you're "working on" (0.1.11): a job, a task or a client, from the
 * CRM's GET /api/workspace/work. Time is sent with the job, task and client
 * ids, so the CRM adds it up per job, per task and per client.
 * Pure helpers, unit-tested.
 */

export type WorkKind = "job" | "task" | "client";
export const WORK_KINDS: readonly WorkKind[] = ["job", "task", "client"];

export interface WorkItem {
  kind: WorkKind;
  id: string;
  title: string;
  detail: string;
  client_name: string | null;
  contact_id: string | null;
  job_id: string | null;
  due_date: string | null;
  website_order_id: string | null;
  mine: boolean;
}

/** What goes into each activity segment. */
export interface WorkIds {
  job_id: string | null;
  action_item_id: string | null;
  contact_id: string | null;
}

export const NO_WORK: WorkIds = { job_id: null, action_item_id: null, contact_id: null };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v: unknown): string | null => (typeof v === "string" && UUID_RE.test(v) ? v.toLowerCase() : null);
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** A work item from the CRM or the UI, checked; null if it isn't one. */
export function toWorkItem(raw: unknown): WorkItem | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const kind = WORK_KINDS.find((k) => k === o.kind);
  const id = uuid(o.id);
  if (!kind || !id) return null;
  const due = typeof o.due_date === "string" ? o.due_date.trim() : "";
  return {
    kind,
    id,
    title: text(o.title, 300) ?? (kind === "job" ? "Job" : kind === "task" ? "Task" : "Client"),
    detail: text(o.detail, 300) ?? "",
    client_name: text(o.client_name, 200),
    contact_id: kind === "client" ? id : uuid(o.contact_id),
    job_id: kind === "job" ? id : kind === "task" ? uuid(o.job_id) : null,
    due_date: due && /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null,
    website_order_id: kind === "job" ? text(o.website_order_id, 64) : null,
    mine: o.mine === true,
  };
}

/** An older CRM's job (GET /api/workspace/jobs) as a work item. */
export function jobToWork(j: {
  id: string;
  service_name: string;
  website_order_id: string;
  client_name: string | null;
  stage?: string;
  due_date?: string | null;
  mine?: boolean;
}): WorkItem | null {
  return toWorkItem({
    kind: "job",
    id: j.id,
    title: j.service_name,
    detail: [j.website_order_id, j.stage?.replace(/_/g, " ")].filter(Boolean).join(" · "),
    client_name: j.client_name,
    due_date: j.due_date ?? null,
    website_order_id: j.website_order_id,
    mine: !!j.mine,
  });
}

export function workIds(w: WorkItem | null): WorkIds {
  if (!w) return NO_WORK;
  return {
    job_id: w.kind === "job" ? w.id : w.job_id,
    action_item_id: w.kind === "task" ? w.id : null,
    contact_id: w.kind === "client" ? w.id : w.contact_id,
  };
}

/** "GSTR-3B · ABC Traders", "Collect statements · Ravi Foods", "Ravi Foods". */
export function workLabel(w: WorkItem): string {
  if (w.kind === "client") return w.title;
  return [w.title, w.client_name].filter(Boolean).join(" · ");
}

export const KIND_NAME: Record<WorkKind, string> = { job: "Job", task: "Task", client: "Client" };
