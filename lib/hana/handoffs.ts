import { randomUUID } from "node:crypto";
import type { ModelStreamer } from "../agents/llm";
import { runMayaTurn } from "../agents/maya";
import { addEvent, createDraftJob, createJob, getClient, getJob, listMessages, updateJob, type DB } from "../db";
import { linkOf, officeBuilds, type BuildLink, type IssueContext } from "./builds";
import type { StoredDiagnosis } from "./diagnose";
import type { DiffLine } from "./fix";
import { getIssue, ready, type IssueRow } from "./store";

/**
 * Hana does not do everyone's job. Some problems belong to another agent:
 *   - the workflow needs a different design      -> Lena (architecture) and Kai (rebuild)
 *   - a saved login (credential) is the problem  -> Omar (security)
 *   - a fix changed how a client's workflow works -> Priya (that client's guides)
 * A handoff is a written task for that agent, shown in their panel. It costs
 * nothing (no AI) and changes nothing in n8n.
 */

export type HandoffAgent = "lena" | "kai" | "omar" | "priya";
export type HandoffKind = "redesign" | "rebuild" | "credential_review" | "update_guides";

export interface PlannedHandoff {
  to: HandoffAgent;
  kind: HandoffKind;
  title: string;
  note: string;
}

export interface HandoffRow extends PlannedHandoff {
  id: string; issue_id: string; client_id: string | null; client_name: string | null; job_id: string | null;
  workflow_name: string; status: "open" | "done"; created_at: string; done_at: string | null;
  /** The job that "Start redesign job" created from this task (null: not started). */
  new_job_id?: string | null;
}

const parse = <T>(json: string | null): T | null => {
  if (!json) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
};

const whose = (issue: IssueRow, link: BuildLink | null) =>
  link ? `"${issue.workflow_name}" (client: ${link.clientName}, job: ${link.jobTitle})` : `"${issue.workflow_name}" (not built by the office)`;

/** Who should get work for this issue, as it stands now. Pure. */
export function planHandoffs(issue: IssueRow, link: BuildLink | null): PlannedHandoff[] {
  const diagnosis = parse<StoredDiagnosis>(issue.diagnosis_json);
  const ctx = parse<IssueContext>(issue.context_json);
  const out: PlannedHandoff[] = [];
  const where = whose(issue, link);
  const step = issue.node ? `, step "${issue.node}"` : "";

  if (issue.status === "open") {
    // Saved logins are a security matter: Omar's.
    if (issue.category === "credentials" || diagnosis?.causeCategory === "credentials") {
      const logins = (ctx?.credentials ?? []).map((c) => `${c.name} (${c.type})`);
      out.push({
        to: "omar", kind: "credential_review",
        title: `Saved login problem in ${issue.workflow_name}`,
        note: [
          `Workflow ${where}${step}.`,
          `What happened: ${issue.message}`,
          diagnosis ? `Hana's diagnosis: ${diagnosis.cause}` : "",
          logins.length ? `Saved login on that step: ${logins.join(", ")}.` : "",
          ctx?.sharedWith?.length ? `The same saved login is used by: ${ctx.sharedWith.join(", ")}. Expect the same failure there.` : "",
          "To do: 1. In n8n, open Credentials and reconnect this login (the owner signs in; nobody types a password or key into a workflow or a chat). 2. Check the account still has the permission this step needs. 3. Run the workflow once, then press \"Did it work?\" on Hana's card.",
          "Hana never creates or changes a saved login.",
        ].filter(Boolean).join("\n"),
      });
    }
    // A fix that is not a setting change means the design is wrong: Lena, then Kai.
    if (diagnosis?.needsRedesign) {
      const brief = diagnosis.redesignBrief?.trim() || diagnosis.fixSummary;
      out.push({
        to: "lena", kind: "redesign",
        title: `Redesign needed: ${issue.workflow_name}`,
        note: [
          `Workflow ${where}${step}.`,
          `Why a setting change is not enough: ${diagnosis.whyNotAutoFix ?? diagnosis.cause}`,
          `What needs to change: ${brief}`,
          ctx?.ai ? `The failing step is the ${ctx.ai.part} of the AI step "${ctx.ai.agent}".` : "",
          link ? "To do: update the architecture for this job, then Kai rebuilds. Start it as a new job for this client so the build goes through Rosa's tests and Omar's review." : "To do: decide whether to rebuild this workflow as a new job.",
        ].filter(Boolean).join("\n"),
      });
      out.push({
        to: "kai", kind: "rebuild",
        title: `Rebuild after redesign: ${issue.workflow_name}`,
        note: [
          `Workflow ${where}${step}.`,
          `What needs to change: ${brief}`,
          "To do: wait for Lena's updated architecture, then rebuild the affected part. The live workflow is not edited by hand.",
        ].join("\n"),
      });
    }
  }

  // A fix that changed a client's workflow: their guides may now be wrong. Priya's.
  // (Not for a job's [TEST] copy: the guides describe the delivered workflow, not the test copy.)
  if (issue.status === "resolved" && link && link.part !== "test_copy" && (issue.resolved_how === "fixed_by_hana" || issue.resolved_how === "taught")) {
    const diff = parse<{ diff?: DiffLine[] }>(issue.fix_json)?.diff ?? [];
    const changed = issue.resolved_how === "fixed_by_hana" && diff.length
      ? diff.map((d) => (d.path === "switchedOn" ? `- "${d.nodeName}": switched back on (it was switched off)` : `- "${d.nodeName}": ${d.path.replace(/^parameters\./, "")} changed from ${JSON.stringify(d.before)} to ${JSON.stringify(d.after)}`)).join("\n")
      : `- ${diagnosis?.fixSummary ?? "The owner fixed it by hand in n8n."}`;
    out.push({
      to: "priya", kind: "update_guides",
      title: `Update ${link.clientName}'s guides: ${issue.workflow_name}`,
      note: [
        `Workflow ${where}.`,
        `The problem was: ${issue.message}`,
        `What changed (${issue.resolved_how === "fixed_by_hana" ? "applied by Hana after the owner approved" : "done by the owner"}):`,
        changed,
        `To do: check setup-guide.md and handover.md in projects/${link.clientSlug}/${link.jobId}/ and update anything that describes the old setting.`,
      ].join("\n"),
    });
  }
  return out;
}

/**
 * Creates the handoffs an issue needs (each only once) and closes Omar's
 * review when the problem is gone. Safe to call as often as you like.
 */
export function routeIssue(db: DB, issueId: string, builds: Map<string, BuildLink> = officeBuilds(db)): HandoffRow[] {
  const issue = getIssue(db, issueId);
  if (!issue) return [];
  // Blue cards are advice: nobody is handed a task for them.
  if (issue.severity === "blue") return [];
  const link = linkOf(builds, issue);
  const now = new Date().toISOString();
  const created: HandoffRow[] = [];
  for (const h of planHandoffs(issue, link)) {
    const row: HandoffRow = {
      ...h, id: randomUUID(), issue_id: issue.id, client_id: link?.clientId ?? null, client_name: link?.clientName ?? null, job_id: link?.jobId ?? null,
      workflow_name: issue.workflow_name, status: "open", created_at: now, done_at: null,
    };
    const res = db
      .prepare(
        `INSERT OR IGNORE INTO hana_handoffs (id, issue_id, to_agent, kind, title, note, client_id, client_name, job_id, workflow_name, status, created_at, done_at)
         VALUES (@id, @issue_id, @to, @kind, @title, @note, @client_id, @client_name, @job_id, @workflow_name, @status, @created_at, @done_at)`,
      )
      .run(row);
    if (res.changes) created.push(row);
    // Keep an open task's text current (a diagnosis may have arrived since it was written).
    else db.prepare("UPDATE hana_handoffs SET title = ?, note = ? WHERE issue_id = ? AND to_agent = ? AND kind = ? AND status = 'open'").run(h.title, h.note, issue.id, h.to, h.kind);
  }
  if (issue.status !== "open") {
    db.prepare("UPDATE hana_handoffs SET status = 'done', done_at = ? WHERE issue_id = ? AND kind = 'credential_review' AND status = 'open'").run(now, issue.id);
  }
  return created;
}

const SELECT = "SELECT id, issue_id, to_agent AS \"to\", kind, title, note, client_id, client_name, job_id, workflow_name, status, created_at, done_at, new_job_id FROM hana_handoffs";

export function listHandoffs(db: DB, q: { status?: "open" | "done"; to?: string; issueId?: string; jobId?: string } = {}): HandoffRow[] {
  const where: string[] = [];
  const args: string[] = [];
  if (q.status) { where.push("status = ?"); args.push(q.status); }
  if (q.to) { where.push("to_agent = ?"); args.push(q.to); }
  if (q.issueId) { where.push("issue_id = ?"); args.push(q.issueId); }
  if (q.jobId) { where.push("job_id = ?"); args.push(q.jobId); }
  return ready(db).prepare(`${SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT 200`).all(...args) as HandoffRow[];
}

export function setHandoffDone(db: DB, id: string, done: boolean): boolean {
  return db.prepare("UPDATE hana_handoffs SET status = ?, done_at = ? WHERE id = ?").run(done ? "done" : "open", done ? new Date().toISOString() : null, id).changes > 0;
}

// ---------- "Start redesign job" ----------

export class HandoffError extends Error {}

export interface RedesignJob {
  jobId: string;
  title: string;
  clientName: string | null;
  /** true when the job already existed (the button was pressed before). */
  existed: boolean;
  /** What to tell Maya in the new job's chat. Nothing is sent for the owner. */
  brief: string;
}

/**
 * Turns a redesign handoff (Lena's or Kai's task) into a new job. That is all
 * it does: one new job in the intake stage, for the same client (or a new
 * client when the office did not build the workflow). No agent is started, no
 * AI is used, nothing changes in n8n. The owner opens the job and talks to
 * Maya as for any other job, so the rebuild passes every normal step.
 */
export function startRedesignJob(db: DB, handoffId: string): RedesignJob {
  const row = ready(db).prepare(`${SELECT} WHERE id = ?`).get(handoffId) as HandoffRow | undefined;
  if (!row) throw new HandoffError("Task not found.");
  if (row.kind !== "redesign" && row.kind !== "rebuild") throw new HandoffError("Only a redesign task can be started as a new job.");
  // Lena's and Kai's tasks for one problem are one redesign: they share the job.
  const pair = db.prepare(`${SELECT} WHERE issue_id = ? AND kind IN ('redesign', 'rebuild')`).all(row.issue_id) as HandoffRow[];
  const lena = pair.find((h) => h.kind === "redesign") ?? row;
  const brief = [
    `This is a redesign of a workflow that is already running in n8n: "${row.workflow_name}"${row.client_name ? ` (client: ${row.client_name})` : ""}.`,
    "Hana, who watches the running workflows, found a problem that a setting change cannot fix. Her notes:",
    lena.note,
    "Please take this as the starting point for the brief and ask me what else you need.",
  ].join("\n\n");

  const started = pair.map((h) => h.new_job_id).find((id) => id && getJob(db, id));
  if (started) {
    const job = getJob(db, started)!;
    return { jobId: job.id, title: job.title, clientName: getClient(db, job.client_id)?.name ?? null, existed: true, brief };
  }
  const title = `Redesign: ${row.workflow_name}`.slice(0, 120);
  const job = db.transaction(() => {
    const client = row.client_id ? getClient(db, row.client_id) : undefined;
    // A workflow the office did not build has no client yet: Maya names it from the brief, as for any new job.
    const created = client ? createJob(db, client.id, title) : createDraftJob(db).job;
    if (!client) updateJob(db, created.id, { title });
    db.prepare("UPDATE hana_handoffs SET new_job_id = ? WHERE issue_id = ? AND kind IN ('redesign', 'rebuild')").run(created.id, row.issue_id);
    addEvent(db, created.id, "hana", "redesign", `Job started from Hana's redesign task for "${row.workflow_name}".`);
    return getJob(db, created.id)!;
  })();
  return { jobId: job.id, title: job.title, clientName: getClient(db, job.client_id)?.name ?? null, existed: false, brief };
}

export interface RedesignStart extends RedesignJob {
  /** true when the brief is in the new job's chat and Maya has answered it. */
  briefSent: boolean;
  /** Why the brief could not be sent (the job exists; the owner can paste the brief), or null. */
  note: string | null;
}

/**
 * "Start redesign job" as the buttons use it: creates the job, then gives the
 * brief to Maya in that job's chat, as the owner's first message. That is one
 * ordinary Maya turn through her own engine (a cent or two, charged to the
 * new job, under its cost cap): she answers with her questions or a brief,
 * and from there the owner carries on as with any job. Nothing else is started.
 *
 * The brief is sent once: only while the new job's chat is still empty.
 */
export async function startRedesignJobWithBrief(db: DB, handoffId: string, streamer: ModelStreamer): Promise<RedesignStart> {
  const job = startRedesignJob(db, handoffId);
  if (listMessages(db, job.jobId, "maya").length > 0) return { ...job, briefSent: true, note: null };
  let problem: string | null = null;
  let answered = false;
  await runMayaTurn({
    db, jobId: job.jobId, text: job.brief, streamer,
    emit: (e) => {
      if (e.type === "error") problem = e.message;
      if (e.type === "questions" || e.type === "brief") answered = true;
    },
  });
  // Maya may have renamed the job or its client from the brief.
  const now = getJob(db, job.jobId);
  return {
    ...job,
    title: now?.title ?? job.title,
    clientName: now ? (getClient(db, now.client_id)?.name ?? job.clientName) : job.clientName,
    briefSent: answered && !problem,
    note: problem ? `The job was created, but the brief could not be given to Maya: ${problem} Open the job and paste the brief into the chat.` : null,
  };
}
