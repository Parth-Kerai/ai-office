/**
 * Hana's panel in the 3D office (Phase C, step 3): the words on her cards and which cards a filter shows.
 * These are the 2D office's own labels and rules (`components/HanaPanel.tsx`), written as pure functions
 * so they can be tested. They decide what is shown. What Hana does is decided by the office, as before.
 */

export type HanaTone = "red" | "amber" | "blue";

/** What kind of problem a card is about. */
export const KIND_LABEL: Record<string, string> = {
  failed: "Failed run", node_error: "Hidden step error", silent: "Not running", no_output: "No output", broken_link: "Broken link",
  disabled_step: "Step switched off", credential: "Saved login", placeholder: "Not filled in", no_error_workflow: "No error workflow",
  webhook: "Webhook", schedule: "Schedule", ai_http: "AI by HTTP Request", stuck: "Stuck or waiting", slow: "Slow run", no_outcome: "Nothing happened", empty_reply: "Empty AI reply",
};
export const ROLE_LABEL: Record<string, string> = { sub_workflow: "Sub-workflow", error_workflow: "Error workflow" };
export const HANDOFF_LABEL: Record<string, string> = { redesign: "redesign", rebuild: "rebuild", credential_review: "saved-login review", update_guides: "update the guides" };
export const TONE_LABEL: Record<HanaTone, string> = { red: "severity: high", amber: "severity: medium", blue: "advice" };
export const LIGHT_LABEL: Record<string, string> = { green: "All good", amber: "Warning", red: "Failure" };

export const kindLabel = (kind: string): string => KIND_LABEL[kind] ?? kind;
export const toneOf = (severity: string): HanaTone => (severity === "red" ? "red" : severity === "blue" ? "blue" : "amber");

/** Why a card is closed, in plain words. */
export function closedLabel(resolvedHow: string | null, status: string): string {
  switch (resolvedHow) {
    case "fixed_by_hana": return "fixed by Hana";
    case "taught": return "fixed by you";
    case "ignored": return "known / ignored";
    case "merged": return "now part of another card";
    case "removed": return "workflow no longer in n8n";
    case "recovered": return "closed by itself";
    default: return resolvedHow ?? status;
  }
}

// ---------- filters ----------

/** The filter value for the workflows the office did not build. */
export const OTHER_CLIENT = "__other__";

interface Filterable {
  client: { id: string } | null;
  job: { id: string } | null;
}

/** One client (or the workflows the office did not build), then one of that client's jobs. Empty: everything. */
export function matchesFilter(issue: Filterable, clientFilter: string, jobFilter: string): boolean {
  const clientOk = !clientFilter || (clientFilter === OTHER_CLIENT ? !issue.client : issue.client?.id === clientFilter);
  return clientOk && (!jobFilter || issue.job?.id === jobFilter);
}

// ---------- lines on a card ----------

/** Whose workflow it is. */
export function ownerLine(issue: { client: { name: string } | null; job: { title: string; part?: string } | null }): string {
  if (!issue.client) return "Not built by the office";
  return `${issue.client.name} · ${issue.job?.title ?? ""}${issue.job?.part === "error_workflow" ? " (its error workflow)" : ""}`;
}

/** Which step, and where the run really ended when that is somewhere else. Null when the card names no step. */
export function stepLine(issue: { node: string | null; context: { endedAt?: string | null; service?: string | null } | null }): string | null {
  if (!issue.node) return null;
  const ended = issue.context?.endedAt;
  const where = ended && ended !== issue.node ? `Real cause: ${issue.node} · the run ended at: ${ended}` : `Step: ${issue.node}`;
  return issue.context?.service ? `${where} · ${issue.context.service}` : where;
}

/** A changed value in a fix, as shown in the Before and After columns. */
export function diffCell(line: { path: string; before: unknown; after: unknown }, side: "before" | "after"): string {
  if (line.path === "switchedOn") return side === "before" ? "switched off" : "switched on";
  const v = side === "before" ? line.before : line.after;
  if (side === "before" && v === null) return "(not set)";
  return typeof v === "string" ? v : JSON.stringify(v);
}
/** Which setting a fix line changes. */
export const diffPath = (path: string): string => (path === "switchedOn" ? "switched on or off" : path.replace(/^parameters\./, ""));

const s = (n: number, one: string, many = one + "s") => (n === 1 ? one : many);

/** What "Check now" found, in one sentence. */
export function checkNote(r: {
  ok: boolean; error?: string; workflows?: number; liveWorkflows?: number; testWorkflows?: number; officeWorkflows?: number; clients?: number;
  created?: number; advice?: number; recovered?: number; behind?: number;
}): string {
  if (!r.ok) return `Check failed: ${r.error}`;
  const behind = r.behind ? ` ${r.behind} older failed ${s(r.behind, "run")} still to read: they are read at the next checks.` : "";
  return `Checked ${r.workflows} workflows (${r.liveWorkflows} switched on, ${r.testWorkflows ?? 0} [TEST] copies; ${r.officeWorkflows} built here for ${r.clients} ${s(r.clients ?? 0, "client")}): ${r.created} new ${s(r.created ?? 0, "problem")}, ${r.advice ?? 0} new advice, ${r.recovered} recovered.${behind}`;
}

/** Sam's one-line summary of what Hana has open. */
export function summaryLine(open: number, counts: { red: number; amber: number }): string {
  if (open === 0) return "No open problems.";
  return `${open} open ${s(open, "problem")}: ${counts.red} ${s(counts.red, "failure")}, ${counts.amber} ${s(counts.amber, "warning")}.`;
}
export function watchingLine(watching: { officeWorkflows: number; clients: number }): string {
  return `Watching ${watching.officeWorkflows} ${s(watching.officeWorkflows, "workflow")} built here for ${watching.clients} ${s(watching.clients, "client")}, plus the others in your n8n.`;
}

/** What is read aloud for one "Teach me" step. */
export function stepSpeech(step: { title: string; where: string; change: string; why: string }, index: number): string {
  return `Step ${index + 1}. ${step.title}. ${step.where}. ${step.change}. ${step.why}`;
}

/** The result of "Did it work?", in one sentence. */
export function recheckNote(recheck: { state: string; detail: string }): string {
  return recheck.state === "fixed" ? `✓ It worked. ${recheck.detail} Hana saved this as a lesson.` : recheck.detail;
}
