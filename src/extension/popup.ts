// The toolbar popup: pair with the CRM, see that tracking is on, take a private break.

interface Status {
  paired: boolean;
  user: string;
  onBreak: boolean;
  pending: number;
  lastSync: number;
  lastError: string | null;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function ago(t: number): string {
  if (!t) return "not yet";
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 1 ? "just now" : m === 1 ? "1 minute ago" : `${m} minutes ago`;
}

function show(s: Status) {
  $("pair").hidden = s.paired;
  $("on").hidden = !s.paired;
  $("error").textContent = s.lastError ?? "";
  if (!s.paired) return;
  $("who").textContent = s.user ? `Paired as ${s.user}.` : "Paired.";
  $("state").textContent = s.onBreak ? "Private break: nothing is being logged." : "Tracking is ON for work sites.";
  $("state").className = s.onBreak ? "state break" : "state live";
  $<HTMLButtonElement>("break").textContent = s.onBreak ? "End private break" : "Private break";
  $("sync").textContent = `Last sent ${ago(s.lastSync)}${s.pending ? ` · ${s.pending} waiting` : ""}`;
}

async function send(msg: unknown): Promise<Status & { error?: string; ok?: boolean }> {
  return chrome.runtime.sendMessage(msg);
}

$("pair-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $<HTMLButtonElement>("pair-btn");
  btn.disabled = true;
  const r = await send({ type: "pair", code: $<HTMLInputElement>("code").value });
  btn.disabled = false;
  if (r.error) {
    $("error").textContent = r.error;
    return;
  }
  show(await send({ type: "status" }));
});

$("break").addEventListener("click", async () => {
  const now = await send({ type: "status" });
  show(await send({ type: "break", on: !now.onBreak }));
});

void send({ type: "status" }).then(show);
