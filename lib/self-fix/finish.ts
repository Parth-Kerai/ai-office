import { createHash } from "node:crypto";
import { loadJobFiles } from "../agents/team";
import { addEvent, getFlow, getJob, setFlow, type DB, type JobFlowState } from "../db";
import { withSecret } from "../handover/check";
import { testTablesOf, testTablesUsed } from "../handover/tables";
import { getBackup, ready, saveBackup } from "../hana/store";
import { n8nBaseUrl } from "../key-checks";
import { loadCatalog } from "../knowledge";
import { N8nError, isLive, pushAndVerify, type N8nClient, type N8nWorkflow, type N8nWorkflowInput } from "../n8n-client";
import { keepRealLogins, versionOf } from "../n8n-jobs";
import { writeJobFile } from "../project-files";
import type { Build, Qa } from "../schemas/team";
import { validateWorkflows } from "../validator";

/**
 * The finish line (the owner's request of 2026-11-15, point 4). Once every
 * test passes, the tested build goes into the job's REAL workflow in n8n,
 * and the owner gets a short go-live list.
 *
 * The owner's safety rules, kept here:
 *  - Nothing is ever switched on or published by the office. A workflow that
 *    is switched off stays off.
 *  - A real workflow that is switched on, or that was changed in n8n since
 *    the office last saved it, is NOT changed without the owner's explicit
 *    yes (`approve`). Without it the finish only says what it would change.
 *  - Before any change to a real workflow a backup is saved; "Roll back"
 *    puts it back.
 *  - A real workflow is only created when the owner asks for it (`create`).
 *  - Only the build the tests passed on is applied: a build that changed
 *    since is refused.
 */

export class FinishError extends Error {}

type Flow = JobFlowState;
export type Finish = NonNullable<Flow["finish"]>;

/** A short fingerprint of a build: the tests passed on exactly this. */
export function buildHash(build: Pick<Build, "workflow" | "errorWorkflow">): string {
  return createHash("sha256").update(JSON.stringify({ w: build.workflow, e: build.errorWorkflow ?? null })).digest("hex").slice(0, 16);
}

type Node = { name?: unknown; type?: unknown; parameters?: Record<string, unknown> };
const names = (wf: { nodes?: unknown[] }) => ((wf.nodes ?? []) as Node[]).map((n) => String(n.name ?? ""));
const webhookPaths = (wf: { nodes?: unknown[] }) =>
  ((wf.nodes ?? []) as Node[]).filter((n) => n.type === "n8n-nodes-base.webhook").map((n) => ({ step: String(n.name ?? ""), path: String(n.parameters?.path ?? "") }));

/** What applying the build would change in the workflow that is in n8n now, in plain sentences. */
export function describeChange(current: Pick<N8nWorkflow, "nodes" | "name">, next: N8nWorkflowInput): string[] {
  const out: string[] = [];
  const had = names(current);
  const has = names(next);
  const added = has.filter((n) => !had.includes(n));
  const removed = had.filter((n) => !has.includes(n));
  const settingsOf = (wf: { nodes?: unknown[] }, name: string) => JSON.stringify(((wf.nodes ?? []) as Node[]).find((n) => n.name === name)?.parameters ?? {});
  const edited = has.filter((n) => had.includes(n) && settingsOf(current, n) !== settingsOf(next, n));
  if (added.length) out.push(`Steps added: ${added.join(", ")}.`);
  if (removed.length) out.push(`Steps removed: ${removed.join(", ")}.`);
  if (edited.length) out.push(`Steps whose settings change: ${edited.join(", ")}.`);
  for (const now of webhookPaths(next)) {
    const before = webhookPaths(current).find((w) => w.step === now.step) ?? webhookPaths(current)[0];
    if (before && before.path !== now.path) out.push(`The webhook's address changes from /webhook/${before.path} to /webhook/${now.path}: whatever calls it must be given the new address, or its calls will no longer arrive.`);
  }
  if (!out.length) out.push("Nothing differs: the workflow in n8n already matches the tested build.");
  return out;
}

/** The owner's go-live list: what is left to do, in order. No AI. */
export function goLiveList(o: {
  build: Build; qa: Qa | null; flow: Flow; url: string | null; errorUrl: string | null; applied: boolean; wasLive: boolean; withoutLogin: string[];
}): string[] {
  const list: string[] = [];
  const h = o.flow.handover;
  if (o.url) list.push(`Open the workflow in n8n and look for a red warning on any step: ${o.url}`);
  for (const item of h?.owner ?? []) list.push(item);
  if (o.withoutLogin.length) list.push(`Choose a saved login in ${o.withoutLogin.length === 1 ? "the step" : "the steps"} ${o.withoutLogin.map((s) => `"${s}"`).join(", ")} (double-click the step, "Credential to connect with").`);
  for (const a of h?.addresses ?? []) {
    list.push(
      `Paste this address into the app that calls the workflow (step "${a.step}", ${a.method}): ${a.url}` +
        (a.secret?.sentAs === "query" ? " The part after the question mark is this job's secret: keep it private." : a.secret?.sentAs === "header" ? ` The caller must also send the header "${a.secret.name}" with this job's secret.` : ""),
    );
  }
  if (o.build.errorWorkflow) {
    list.push(o.errorUrl
      ? `The error workflow is saved too and set as this workflow's Error Workflow: ${o.errorUrl}. Check that its step has a login, so you are told when something fails.`
      : `Set the workflow's Error Workflow in n8n (workflow settings) to "${o.build.errorWorkflow.name}".`);
  }
  list.push(o.wasLive
    ? "The workflow is switched on: the tested version is live now. Watch the next real run in n8n under Executions."
    : 'Switch it on yourself when you are ready: in n8n, open the workflow and turn on "Active" (or "Publish"). The office never does this.');
  const main = o.qa?.testCases.find((t) => t.kind === "happy_path");
  list.push(
    main
      ? `Do one real test yourself: ${main.title}. ${main.steps.join(" ")} You should see: ${main.expected} Then look at the run in n8n under Executions.`
      : "Do one real test yourself: make the thing happen once for real, and look at the run in n8n under Executions.",
  );
  const notTested = o.flow.selfFix?.notTested ?? [];
  if (notTested.length) list.push(`Not covered by the office's tests, so watch these in your real test: ${notTested.join(" ")}`);
  if (o.flow.testSetup?.allowWrites) list.push('The office\'s tests left records marked "[TEST]" in the real place. Remove them when you no longer need them.');
  // The owner's rule of 2026-12-08: every "[TEST]" table the office made is listed, so old ones can be deleted by hand. The office never deletes one.
  const testTables = testTablesOf(o.flow);
  // A table the office made for its tests that a workflow uses now may hold real data: never "delete it".
  for (const t of testTablesUsed(o.flow)) {
    list.push(`The data table "${t.name}" was made for the office's tests, but it is now used by ${t.by.join(", ")}. It may hold real data: the office no longer empties it or tests with it. Do not delete it while that workflow needs it.`);
  }
  if (testTables.length) {
    const one = testTables.length === 1;
    list.push(
      `The office's tests used ${one ? "a data table" : "data tables"} of their own in your n8n, never a real one: ${testTables.map((n) => `"${n}"`).join(", ")}. ` +
        `The office never deletes a table. When you no longer test this job, delete ${one ? "it" : "them"} yourself (n8n: the "Data tables" tab of your project).`,
    );
  }
  list.push("The security review, the guides and the proposal were written before the last fixes. Read them once against the workflow before you hand them over.");
  return list;
}

function save(db: DB, jobId: string, finish: Finish, clientSlug: string, workflowName: string): Finish {
  const flow = getFlow(db, jobId);
  flow.finish = finish;
  setFlow(db, jobId, flow);
  const title = finish.status === "applied" ? "Go-live list" : finish.status === "needs_approval" ? "Go-live list (the real workflow has NOT been changed yet)" : finish.status === "rolled_back" ? "Go-live list (rolled back)" : "Go-live list (no real workflow in n8n yet)";
  try {
    writeJobFile(clientSlug, jobId, "go-live.md", [
      `# ${title}: ${workflowName}`, "",
      ...(finish.reasons.length ? ["## Why nothing was changed", ...finish.reasons.map((r) => `- ${r}`), ""] : []),
      ...(finish.changes.length ? [finish.status === "applied" ? "## What was changed in n8n" : "## What applying would change", ...finish.changes.map((c) => `- ${c}`), ""] : []),
      "## What you do", ...finish.list.map((s, i) => `${i + 1}. ${s}`), "",
    ].join("\n"));
  } catch {
    /* the list stays on the job */
  }
  return finish;
}

/**
 * Puts the tested build into the job's real workflow.
 *  - `approve`: the owner said yes to changing a workflow that is switched on or was changed in n8n by hand.
 *  - `create`: the owner asked for the real workflow to be created (the job was never pushed).
 * Without either, a case that needs the owner changes nothing and says why.
 */
export async function finishJob(db: DB, jobId: string, client: N8nClient, opts: { approve?: boolean; create?: boolean } = {}): Promise<Finish> {
  const job = getJob(db, jobId);
  if (!job) throw new FinishError("Job not found.");
  if (job.status !== "done") throw new FinishError("Only a finished job can go to the finish line.");
  const files = loadJobFiles(db, jobId);
  const flow = getFlow(db, jobId);
  if (!files.build) throw new FinishError("Kai hasn't built a workflow for this job yet.");
  const sf = flow.selfFix;
  if (sf?.status !== "passed") throw new FinishError('The tests have not all passed yet. Press "Test and fix" first.');
  if (!sf.passedBuild) throw new FinishError('These tests passed before the office kept a record of which build they passed on. Press "Test and fix" once more, so that what goes to n8n is what was tested.');
  if (sf.passedBuild !== buildHash(files.build)) throw new FinishError('The build changed after the tests passed. Press "Test and fix" again, so that what goes to n8n is what was tested.');
  const report = validateWorkflows({ workflow: files.build.workflow, errorWorkflow: files.build.errorWorkflow }, loadCatalog());
  if (!report.ok) throw new FinishError(`The workflow fails the automatic checks, so it was not sent to n8n: ${report.checks.filter((c) => !c.passed).map((c) => c.label).join("; ")}`);

  const saved = await client.listCredentials();
  const build = withSecret(files.build, flow.webhookSecret);
  const main = keepRealLogins(build.workflow as N8nWorkflowInput, saved);
  const error = build.errorWorkflow ? keepRealLogins(build.errorWorkflow as N8nWorkflowInput, saved) : null;
  const withoutLogin = [...main.without, ...(error?.without ?? []).map((s) => `${s} (error workflow)`)];
  const at = new Date().toISOString();

  const read = async (id: string | null | undefined): Promise<N8nWorkflow | null> => {
    if (!id) return null;
    try {
      const wf = await client.getWorkflow(id);
      return wf.isArchived ? null : wf;
    } catch (err) {
      if (err instanceof N8nError && err.status === 404) return null;
      throw err;
    }
  };
  const currentMain = await read(flow.n8n?.workflowId);
  const currentError = error ? await read(flow.n8n?.errorWorkflowId) : null;
  const list = (url: string | null, errorUrl: string | null, applied: boolean, wasLive: boolean) =>
    goLiveList({ build: files.build!, qa: files.qa, flow, url, errorUrl, applied, wasLive, withoutLogin });

  // ---- no real workflow in n8n yet: it is only created when the owner asks ----
  if (!currentMain) {
    if (!opts.create) {
      return save(db, jobId, {
        status: "not_pushed", at, workflowId: null, url: null, created: false, wasLive: false, backups: [], changes: [],
        reasons: ["This job has no real workflow in your n8n yet. Create it (switched off) when you are ready."],
        list: list(null, null, false, false),
      }, files.clientSlug, build.workflow.name);
    }
    const madeError = error ? (currentError ? null : await pushAndVerify(client, error.workflow)) : null;
    const errorId = currentError?.id ?? madeError?.id ?? null;
    if (errorId) main.workflow.settings = { ...(main.workflow.settings ?? {}), errorWorkflow: errorId };
    const made = await pushAndVerify(client, main.workflow);
    const errorUrl = errorId ? client.workflowUrl(errorId) : null;
    const next = getFlow(db, jobId);
    // The workflow pushed before is gone from n8n's list (deleted or archived): it stays on the job's record as one the office made.
    if (next.n8n) (next.earlierPushes ??= []).push({ workflowId: next.n8n.workflowId, errorWorkflowId: next.n8n.errorWorkflowId, pushedAt: next.n8n.pushedAt });
    next.n8n = { workflowId: made.id, url: made.url, errorWorkflowId: errorId, errorUrl, verified: made.verified, pushedAt: at, versionId: await versionOf(client, made.id), errorVersionId: await versionOf(client, errorId) };
    setFlow(db, jobId, next);
    addEvent(db, jobId, "kai", "finish", `Created the real workflow in n8n, switched off: ${made.url}`);
    return save(db, jobId, {
      status: "applied", at, workflowId: made.id, url: made.url, created: true, wasLive: false, backups: [], reasons: [],
      changes: ["The real workflow was created in n8n, switched off, with your saved logins on its steps."], list: list(made.url, errorUrl, true, false),
    }, files.clientSlug, build.workflow.name);
  }

  // ---- a real workflow is there: is it safe to change without asking? ----
  const live = isLive(currentMain);
  const reasons: string[] = [];
  if (live) reasons.push(`The workflow "${currentMain.name}" is switched on in n8n. Applying puts the tested version live at once.`);
  if (!flow.n8n?.versionId || currentMain.versionId !== flow.n8n.versionId) {
    reasons.push(`The workflow "${currentMain.name}" was changed in n8n after the office saved it${flow.n8n?.versionId ? "" : " (or the office has no record of how it left it)"}. Applying replaces those changes with the tested build.`);
  }
  if (currentError && error) {
    if (isLive(currentError)) reasons.push(`The error workflow "${currentError.name}" is switched on in n8n.`);
    if (!flow.n8n?.errorVersionId || currentError.versionId !== flow.n8n.errorVersionId) reasons.push(`The error workflow "${currentError.name}" was changed in n8n after the office saved it.`);
  }
  const changes = describeChange(currentMain, main.workflow);
  const url = client.workflowUrl(currentMain.id);
  if (reasons.length && !opts.approve) {
    return save(db, jobId, {
      status: "needs_approval", at, workflowId: currentMain.id, url, created: false, wasLive: live, backups: [], reasons, changes,
      list: list(url, currentError ? client.workflowUrl(currentError.id) : null, false, live),
    }, files.clientSlug, build.workflow.name);
  }

  // ---- apply: a backup first, then the same workflow is saved with the tested build. Never switched on. ----
  const backups: Finish["backups"] = [];
  let errorId = currentError?.id ?? null;
  if (error) {
    if (currentError) {
      backups.push({ workflowId: currentError.id, backupId: saveBackup(ready(db), `job:${jobId}`, currentError.id, currentError) });
      await client.updateWorkflow(currentError.id, { ...currentError, name: error.workflow.name, nodes: error.workflow.nodes, connections: error.workflow.connections, settings: { ...(currentError.settings ?? {}), ...(error.workflow.settings ?? {}) } }, { publishIfActive: isLive(currentError) });
    } else {
      errorId = (await pushAndVerify(client, error.workflow)).id;
    }
  }
  backups.push({ workflowId: currentMain.id, backupId: saveBackup(ready(db), `job:${jobId}`, currentMain.id, currentMain) });
  await client.updateWorkflow(
    currentMain.id,
    { ...currentMain, name: main.workflow.name, nodes: main.workflow.nodes, connections: main.workflow.connections, settings: { ...(currentMain.settings ?? {}), ...(main.workflow.settings ?? {}), ...(errorId ? { errorWorkflow: errorId } : {}) } },
    // A workflow that was already published gets the tested version live (the owner approved exactly that). One that is off stays off.
    { publishIfActive: live },
  );
  const back = await client.getWorkflow(currentMain.id);
  const wanted = names(main.workflow).sort().join("|");
  if (names(back).sort().join("|") !== wanted) throw new FinishError(`n8n saved the workflow, but the copy read back has different steps. A backup was kept: press "Roll back" to put the old workflow back.`);
  if (!live && isLive(back)) throw new FinishError("n8n reports the workflow as switched on after the change. This should never happen: switch it off in n8n, and roll back.");
  const errorUrl = errorId ? client.workflowUrl(errorId) : null;
  const next = getFlow(db, jobId);
  next.n8n = { workflowId: currentMain.id, url, errorWorkflowId: errorId, errorUrl, verified: true, pushedAt: at, versionId: back.versionId ?? null, errorVersionId: await versionOf(client, errorId) };
  setFlow(db, jobId, next);
  addEvent(db, jobId, "kai", "finish", `Put the tested build into the real workflow in n8n (${live ? "it is switched on: the tested version is live" : "still switched off"}), after a backup: ${url}`);
  return save(db, jobId, { status: "applied", at, workflowId: currentMain.id, url, created: false, wasLive: live, backups, reasons: [], changes, list: list(url, errorUrl, true, live) }, files.clientSlug, build.workflow.name);
}

/** Puts the workflow(s) back as they were before the finish changed them. */
export async function rollbackFinish(db: DB, jobId: string, client: N8nClient): Promise<Finish> {
  const flow = getFlow(db, jobId);
  const finish = flow.finish;
  if (!finish || finish.status !== "applied" || finish.backups.length === 0) throw new FinishError(finish?.created ? "The finish created this workflow, so there is nothing older to put back. Delete it in n8n if you do not want it." : "There is nothing to roll back.");
  const files = loadJobFiles(db, jobId);
  for (const b of [...finish.backups].reverse()) {
    const backup = getBackup<N8nWorkflow>(ready(db), b.backupId);
    if (!backup) throw new FinishError("The backup could not be found.");
    const current = await client.getWorkflow(b.workflowId);
    await client.updateWorkflow(b.workflowId, { ...backup.workflow, id: b.workflowId }, { publishIfActive: isLive(current) });
  }
  const next = getFlow(db, jobId);
  if (next.n8n) next.n8n = { ...next.n8n, versionId: await versionOf(client, next.n8n.workflowId), errorVersionId: await versionOf(client, next.n8n.errorWorkflowId) };
  setFlow(db, jobId, next);
  addEvent(db, jobId, "kai", "finish", "Rolled back: the real workflow in n8n is as it was before the finish.");
  return save(db, jobId, { ...finish, status: "rolled_back", at: new Date().toISOString(), backups: [], reasons: ["The change was rolled back: the workflow in n8n is as it was before."], list: [`Open the workflow in n8n to see it is as before: ${finish.url ?? n8nBaseUrl()}`] }, files.clientSlug, files.build?.workflow.name ?? "");
}
