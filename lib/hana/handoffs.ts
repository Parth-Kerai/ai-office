import { randomUUID } from "node:crypto";
import type { DB } from "../db";
import { linkOf, officeBuilds, type BuildLink, type IssueContext } from "./builds";
import type { StoredDiagnosis } from "./diagnose";
import type { DiffLine } from "./fix";
import { getIssue, type IssueRow } from "./store";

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
  if (issue.status === "resolved" && link && (issue.resolved_how === "fixed_by_hana" || issue.resolved_how === "taught")) {
    const diff = parse<{ diff?: DiffLine[] }>(issue.fix_json)?.diff ?? [];
    const changed = issue.resolved_how === "fixed_by_hana" && diff.length
      ? diff.map((d) => `- "${d.nodeName}": ${d.path.replace(/^parameters\./, "")} changed from ${JSON.stringify(d.before)} to ${JSON.stringify(d.after)}`).join("\n")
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

const SELECT = "SELECT id, issue_id, to_agent AS \"to\", kind, title, note, client_id, client_name, job_id, workflow_name, status, created_at, done_at FROM hana_handoffs";

export function listHandoffs(db: DB, q: { status?: "open" | "done"; to?: string; issueId?: string; jobId?: string } = {}): HandoffRow[] {
  const where: string[] = [];
  const args: string[] = [];
  if (q.status) { where.push("status = ?"); args.push(q.status); }
  if (q.to) { where.push("to_agent = ?"); args.push(q.to); }
  if (q.issueId) { where.push("issue_id = ?"); args.push(q.issueId); }
  if (q.jobId) { where.push("job_id = ?"); args.push(q.jobId); }
  return db.prepare(`${SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT 200`).all(...args) as HandoffRow[];
}

export function setHandoffDone(db: DB, id: string, done: boolean): boolean {
  return db.prepare("UPDATE hana_handoffs SET status = ?, done_at = ? WHERE id = ?").run(done ? "done" : "open", done ? new Date().toISOString() : null, id).changes > 0;
}
