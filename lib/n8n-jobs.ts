import { randomBytes } from "node:crypto";
import { loadJobFiles } from "./agents/team";
import { addEvent, getClient, getFlow, getJob, setFlow, type DB, type JobFlowState } from "./db";
import { withSecret } from "./handover/check";
import { cleanValue } from "./key-checks";
import { loadCatalog } from "./knowledge";
import { N8nError, pushAndVerify, type N8nClient, type N8nCredential, type N8nWorkflowInput } from "./n8n-client";
import { writeJobFile } from "./project-files";
import {
  CLEAR_PARAM, TestRunError, buildExpectations, freshRunTag, judgeExecution, latestExecutionSince, makeTestCopy, sendToTestWebhook, slowWebhookMessage, unsafeNodes, withFreshIds,
  type TestExpectations, type TestResult, type TestSheet,
} from "./test-run";
import { validateWorkflows } from "./validator";

export { N8nError, TestRunError };

function patch(db: DB, jobId: string, fn: (f: JobFlowState) => void): JobFlowState {
  const f = getFlow(db, jobId);
  fn(f);
  setFlow(db, jobId, f);
  return f;
}

function validatedBuild(db: DB, jobId: string) {
  const files = loadJobFiles(db, jobId);
  if (!files.build) throw new N8nError("Kai hasn't built a workflow for this job yet.");
  const report = validateWorkflows({ workflow: files.build.workflow, errorWorkflow: files.build.errorWorkflow }, loadCatalog());
  if (!report.ok) {
    const failed = report.checks.filter((c) => !c.passed).map((c) => c.label).join("; ");
    throw new N8nError(`The workflow fails the automatic checks, so it was not sent to n8n: ${failed}`);
  }
  // The stored build holds a stand-in where the job's own webhook secret goes: the real one is put in on the way to n8n.
  return { ...files, build: withSecret(files.build, getFlow(db, jobId).webhookSecret) };
}

/**
 * A workflow as it goes to n8n: a step keeps a login only when it is one of
 * the owner's real saved logins (same id and type). A stand-in login is
 * taken off, so the owner picks one in n8n. Returns the steps left without.
 */
export function keepRealLogins(wf: N8nWorkflowInput, saved: N8nCredential[]): { workflow: N8nWorkflowInput; without: string[] } {
  const copy = structuredClone(wf);
  const without: string[] = [];
  for (const n of copy.nodes as Array<{ name?: unknown; credentials?: Record<string, { id?: string; name?: string }> }>) {
    if (!n.credentials) continue;
    const real = Object.fromEntries(Object.entries(n.credentials).filter(([type, c]) => saved.some((k) => k.id === c?.id && k.type === type)));
    if (Object.keys(real).length) n.credentials = real;
    else {
      delete n.credentials;
      without.push(String(n.name ?? ""));
    }
  }
  return { workflow: copy, without };
}

/** n8n's version of a workflow right now (null if it cannot be read). */
export async function versionOf(client: N8nClient, id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  try {
    return (await client.getWorkflow(id)).versionId ?? null;
  } catch {
    return null;
  }
}

/**
 * "Push to my n8n": creates the validated workflow(s), reads them back to
 * confirm, and returns the links. Never activates anything. Steps keep the
 * owner's real saved logins the build carries (the owner's yes, 2026-11-15).
 */
export async function pushJobToN8n(db: DB, jobId: string, client: N8nClient) {
  const files = validatedBuild(db, jobId);
  const build = files.build!;

  let saved: N8nCredential[] = [];
  try {
    saved = await client.listCredentials();
  } catch {
    /* without the list no login can be confirmed as real: none is attached, as before */
  }
  let error: { id: string; url: string; verified: boolean } | null = null;
  if (build.errorWorkflow) error = await pushAndVerify(client, keepRealLogins(build.errorWorkflow as N8nWorkflowInput, saved).workflow);

  const main = keepRealLogins(build.workflow as N8nWorkflowInput, saved).workflow;
  if (error) main.settings = { ...(main.settings ?? {}), errorWorkflow: error.id };
  const pushed = await pushAndVerify(client, main);

  const state = {
    workflowId: pushed.id, url: pushed.url, errorWorkflowId: error?.id ?? null, errorUrl: error?.url ?? null,
    verified: pushed.verified && (error?.verified ?? true), pushedAt: new Date().toISOString(),
    versionId: await versionOf(client, pushed.id), errorVersionId: await versionOf(client, error?.id),
  };
  patch(db, jobId, (f) => {
    // "Push again" makes a second copy: the first one stays on the job's record, so the office still knows it made it.
    if (f.n8n) (f.earlierPushes ??= []).push({ workflowId: f.n8n.workflowId, errorWorkflowId: f.n8n.errorWorkflowId, pushedAt: f.n8n.pushedAt });
    f.n8n = state;
  });
  addEvent(db, jobId, "kai", "push", `Pushed to n8n (inactive): ${pushed.url}${error ? ` + error workflow ${error.url}` : ""}`);
  return { ...state, credentialsToConnect: build.credentialPlaceholders };
}

export function ownerTestEmail(env: Record<string, string | undefined> = process.env): string {
  const email = cleanValue(env.OWNER_TEST_EMAIL);
  if (!email) throw new TestRunError("OWNER_TEST_EMAIL is not set. Add your own email to .env (notepad .env), then restart the app. Test emails only ever go to that address.");
  return email;
}

/** "TEST bright-smile-dental 2cb9": one tab per job, so jobs never share a header row. */
export function testTabName(clientSlug: string, jobId: string): string {
  return `TEST ${clientSlug.slice(0, 60)} ${jobId.slice(0, 4)}`;
}

/** The owner's test spreadsheet (TEST_SHEET_ID in .env) and this job's own tab in it. Undefined if not set. */
export function testSheet(db: DB, jobId: string, env: Record<string, string | undefined> = process.env): TestSheet | undefined {
  const id = cleanValue(env.TEST_SHEET_ID);
  const job = getJob(db, jobId);
  if (!id || !job) return undefined;
  return { id, tab: testTabName(getClient(db, job.client_id)!.slug, jobId) };
}

/**
 * Uploads a fresh, ready-to-run [TEST] copy (inactive): test sheet set,
 * existing credentials attached, header-row helper added. The job's previous
 * [TEST] copy is deleted from n8n first (only ever a workflow named [TEST]).
 */
export async function createTestCopy(
  db: DB,
  jobId: string,
  client: N8nClient,
  ownerEmail: string,
  sheet: TestSheet | undefined = testSheet(db, jobId),
) {
  const files = validatedBuild(db, jobId);
  const notes: string[] = [];

  let credentials: N8nCredential[] = [];
  try {
    credentials = await client.listCredentials();
  } catch (err) {
    notes.push(`Could not read your credentials from n8n (${err instanceof Error ? err.message : "error"}), so none were attached.`);
  }
  const copy = makeTestCopy(files.build!.workflow as N8nWorkflowInput, ownerEmail, randomBytes(6).toString("hex"), { sheet, credentials });

  const previous = getFlow(db, jobId).testRun?.workflowId;
  if (previous) {
    try {
      if (await client.deleteTestWorkflow(previous)) {
        notes.push("The previous [TEST] copy was deleted from n8n.");
        addEvent(db, jobId, "rosa", "test", `Deleted the previous [TEST] copy from n8n (${previous}).`);
      }
    } catch (err) {
      notes.push(`The previous [TEST] copy was not deleted: ${err instanceof Error ? err.message : "error"}`);
    }
  }

  const pushed = await pushAndVerify(client, copy.workflow);
  const testRun: NonNullable<JobFlowState["testRun"]> = {
    workflowId: pushed.id, url: pushed.url, trigger: copy.trigger, webhookPath: copy.webhookPath, httpMethod: copy.httpMethod,
    changes: [...copy.changes, ...notes], todo: copy.todo, createdAt: new Date().toISOString(), results: {},
  };
  patch(db, jobId, (f) => { f.testRun = testRun; });
  addEvent(db, jobId, "rosa", "test", `Uploaded a fresh [TEST] copy to n8n (inactive): ${pushed.url}`);
  return testRun;
}

function saveResult(db: DB, jobId: string, result: TestResult): TestResult {
  const flow = patch(db, jobId, (f) => {
    if (f.testRun) f.testRun.results[result.test] = result;
  });
  addEvent(db, jobId, "rosa", result.status === "pass" ? "test_pass" : "test_fail", `Test "${result.test}": ${result.status.toUpperCase()}. ${result.message}`);
  const files = loadJobFiles(db, jobId);
  const rows = Object.entries(flow.testRun?.results ?? {});
  const md = [
    "# Test results (run in n8n)",
    "",
    `Test workflow: ${flow.testRun?.url ?? ""}`,
    "",
    "| Test | Result | Details | Execution |",
    "| --- | --- | --- | --- |",
    ...rows.map(([name, r]) => `| ${name} | ${r.status === "pass" ? "✅ PASS" : r.status === "fail" ? "❌ FAIL" : "⏳ not run"} | ${r.message.replace(/\|/g, "\\|").replace(/\n/g, " ")} | ${r.executionId ?? "-"} |`),
    "",
    "## Changes in the test copy",
    ...(flow.testRun?.changes.length ? flow.testRun.changes.map((c) => `- ${c}`) : ["- None needed."]),
    "",
  ].join("\n");
  try {
    writeJobFile(files.clientSlug, jobId, "test-results.md", md);
  } catch {
    /* results stay in the database */
  }
  return result;
}

/**
 * Runs one test. Webhook trigger: sends the named sample payload to the test
 * address, then reads the execution. Manual trigger: reads the newest run the
 * owner started in n8n. Refuses if the live test workflow could reach anyone
 * but the owner.
 */
export async function runTest(
  db: DB,
  jobId: string,
  client: N8nClient,
  ownerEmail: string,
  test: string,
  deps: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; tries?: number; /** null = no test sheet */ sheet?: TestSheet | null } = {},
): Promise<TestResult> {
  const flow = getFlow(db, jobId);
  const tr = flow.testRun;
  if (!tr) throw new TestRunError("Upload the [TEST] copy first.");

  const live = await client.getWorkflow(tr.workflowId);
  const sheet = deps.sheet === undefined ? testSheet(db, jobId) : (deps.sheet ?? undefined);
  // A copy the office made for testing by itself may have message steps pointed at the owner's test channel, and steps that must stay off.
  const unsafe = unsafeNodes(live, ownerEmail, { sheet, ...(tr.auto ? { mustStayOff: tr.switchedOff, testChannels: flow.testSetup?.testChannels } : {}) });
  if (unsafe.length) {
    throw new TestRunError(`Test not sent, because the [TEST] workflow in n8n could reach someone other than you:\n- ${unsafe.join("\n- ")}\nFix this in n8n, or upload a fresh [TEST] copy.`);
  }

  const now = new Date().toISOString();
  const files = loadJobFiles(db, jobId);
  let expect: TestExpectations | undefined;
  let slow = false;
  if (tr.trigger === "webhook") {
    const stored = (files.qa?.payloads ?? []).find((p) => p.fileName === test);
    if (!stored) throw new TestRunError(`No sample payload named "${test}".`);
    // Where Rosa wrote {{RUN}} in an ID, this send gets a fresh value (a test by hand is one send at a time).
    const payload = { ...stored, payload: withFreshIds(stored.payload, freshRunTag()) };
    // What a pass requires is worked out from the workflow Kai built (not the test copy).
    expect = buildExpectations(files.build!.workflow as N8nWorkflowInput, test, payload.payload, files.qa?.testCases ?? [], sheet);
    // Happy path starts from a clean test sheet, so the duplicate check can't interfere.
    const sent = await sendToTestWebhook(client.baseUrl, tr.webhookPath!, tr.httpMethod, payload.payload, deps.fetchImpl, expect.happyPath ? { [CLEAR_PARAM]: "1" } : {});
    // A slow answer is not a connection problem: the run may well be going, so its result is read like any other.
    slow = !sent.ok && sent.timedOut === true;
    if (!sent.ok && !slow) return saveResult(db, jobId, { test, status: "not_run", message: sent.message, executionId: null, failedNode: null, nodesRun: [], at: now });
  }

  const since = tr.trigger === "webhook" ? now : new Date(Date.now() - 10 * 60_000).toISOString();
  const ex = await latestExecutionSince(client, tr.workflowId, since, { sleep: deps.sleep, tries: deps.tries });
  if (!ex) {
    const message = slow
      ? slowWebhookMessage("Send")
      : tr.trigger === "webhook"
        // n8n listens for one test event per "Execute workflow" click, so Send alone would not be heard.
        ? 'n8n received the payload, but the run had not finished when I looked. Open the [TEST] workflow in n8n and look under "Executions" to see how it ended. To test again: click "Execute workflow" in n8n, then press Send.'
        : 'No run found in the last 10 minutes. Open the [TEST] workflow in n8n, click "Execute workflow", then press Check result.';
    return saveResult(db, jobId, { test, status: "not_run", message, executionId: null, failedNode: null, nodesRun: [], at: now });
  }
  return saveResult(db, jobId, judgeExecution(test, ex, now, expect));
}
