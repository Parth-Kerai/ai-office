import type { ModelStreamer } from "../agents/llm";
import { runAgent, type AgentSpec, type OfficeEvent, type RunResult } from "../agents/runner";
import { FINALIZE, SPECS, buildInput, loadJobFiles, type InputExtra } from "../agents/team";
import { addEvent, closeStaleRuns, getFlow, getJob, insertRun, setFlow, type DB, type JobFlowState } from "../db";
import { MAX_HANDOVER_PASSES, itemsForKai, ownerList, withSecret, type HandoverTools } from "../handover/check";
import { describesStep, hasDefinition, cutDefinition, isShown, parseDefinition, variantOfNode } from "../handover/definition";
import { checkEveryStep, closeCheck, gatherKaiFacts, handoverTools, withOwnLists } from "../handover/run";
import { prepareTestTables, resetTestTables, setUpTables, tableStopText, testTableIds, testTablesOf, testTablesUsed } from "../handover/setup";
import { addLessonOnce, lessonsFor, relatedLessons, ready, type LessonRow } from "../hana/store";
import { loadCatalog } from "../knowledge";
import { kindsOfNotChecked, noteCantDo, noteNew, syncCantDoFile, type CantDoKind } from "../cant-do";
import { investigateStep, investigationBlock, investigationLines, ownerStepsFromFacts, type Investigation } from "../investigate";
import { pushAndVerify, type N8nClient, type N8nExecution, type N8nWorkflowInput } from "../n8n-client";
import { pinShapes, startTestRun, testWithPins, type N8nMcp } from "../n8n-mcp";
import { holdJob, isRunning, publish as publishToJob, writeJobLog } from "../orchestrator";
import { testTablesMd } from "../save-words";
import { DiagnosisSchema, qaPassed, type Build, type Diagnosis } from "../schemas/team";
import {
  CLEAR_PARAM, RUN_MARK, SETUP_PREFIX, autoTrigger, buildExpectations, chatMessage, formFields, freshRunTag, handTest, judgeExecution, makeTestCopy, markTestPayload, readsOnly, stepRole, triggerItems,
  unsafeNodes, waitsForPerson, webhookRequest, withFreshIds,
  type TestChannel, type TestResult, type TestSheet, type TestTableTwin, type TriggerKind,
} from "../test-run";
import { validateWorkflows } from "../validator";
import { evidenceText, explainRun, traceToCause, type RunEvidence } from "./explain";
import { buildHash } from "./finish";
import { putBack, snapshot, type Snapshot } from "./proven";

/**
 * The self-fix loop (the owner's request of 2026-11-15). For a finished job:
 *
 *   Kai's check of every step against the owner's n8n as it is now  ->
 *   make (or update in place) the job's [TEST] copy  ->  run each test in n8n,
 *   started by the office itself, for any kind of trigger (a web request, a
 *   filled-in form, a chat message, a schedule, or sample data standing in
 *   for an app's trigger)  ->  a test fails or stops early: Rosa opens
 *   the real run and says why  ->  Kai fixes the ORIGINAL build  ->  the same
 *   [TEST] copy is updated in place  ->  that test runs again.
 *
 * At most MAX_FIX_TRIES fixes per test. The loop stops at once, with the
 * exact clicks, when only the owner can fix it (a sign-in, an account or
 * workspace choice, a password, a payment, permissions). It has its own cost
 * limit, inside the job's cap. Running a test costs nothing; reading a failed
 * run (Rosa) and fixing the build (Kai) do.
 *
 * It is a tool beside the pipeline: the job stays "done". It never touches a
 * workflow whose name does not start with [TEST], never switches anything
 * on, and never pushes the real workflow.
 *
 * n8n's own data tables (the owner's yes of 2026-12-08): the copy's Data
 * Table steps use the job's own "[TEST]" tables, which the office makes and
 * empties at the start of every pass (lib/handover/setup.ts). A test never
 * reads or writes a real table, and the office never deletes a table.
 */

export const MAX_FIX_TRIES = 3;
/** The loop's own cost limit per job, in US dollars (the owner's number). */
export const SELF_FIX_LIMIT_USD = 1.5;
/** What "Add to the testing limit" adds each time, in US dollars. */
export const SELF_FIX_STEP_USD = 1;
/** Below this much left of the limit there is not enough for one more fix, and the card offers to add to it. */
export const SELF_FIX_LOW_USD = 0.25;

/** This job's testing limit: the loop's own limit plus what the owner added. */
export const loopLimit = (flow: Pick<JobFlowState, "selfFixExtraUsd">): number => Number((SELF_FIX_LIMIT_USD + (flow.selfFixExtraUsd ?? 0)).toFixed(2));

/**
 * The owner adds to this job's testing limit (the loop's US$1.50 is counted over all its goes, so a job that needed
 * several fixes would otherwise be paused for good). It only moves the loop's own limit: the job's cost cap still
 * applies, and nothing is spent by this.
 */
export function raiseLoopLimit(db: DB, jobId: string): number {
  const flow = getFlow(db, jobId);
  flow.selfFixExtraUsd = Number(((flow.selfFixExtraUsd ?? 0) + SELF_FIX_STEP_USD).toFixed(2));
  const limit = loopLimit(flow);
  if (flow.selfFix) flow.selfFix = { ...flow.selfFix, limitUsd: limit };
  setFlow(db, jobId, flow);
  addEvent(db, jobId, "owner", "selffix", `Added US$${SELF_FIX_STEP_USD.toFixed(2)} to this job's testing limit: it is now US$${limit.toFixed(2)} (inside the job's cost cap).`);
  return limit;
}

/** How long the loop waits before starting a test again when n8n says "too many requests": twice, then it gives up. */
export const RATE_LIMIT_WAITS_MS = [20_000, 45_000];
/** Tests started in one go of the loop, at most (a run is free, but a loop must end). */
const MAX_RUNS = 40;

export class SelfFixError extends Error {}

export interface SelfFixDeps {
  client: N8nClient;
  /** n8n's MCP access: starts the runs. */
  mcp: Pick<N8nMcp, "callTool">;
  ownerEmail: string;
  /** null: no test sheet. */
  sheet?: TestSheet | null;
  limitUsd?: number;
  sleep?: (ms: number) => Promise<void>;
  /** How often a run's result is looked for before the test counts as not finished. */
  waitTries?: number;
  /** The line to n8n for Kai's check and for the questions (default: from .env). */
  tools?: HandoverTools | null;
}

type Flow = JobFlowState;
type SelfFix = NonNullable<Flow["selfFix"]>;
type Node = Build["workflow"]["nodes"][number];
const patch = (db: DB, jobId: string, fn: (f: Flow) => void): Flow => {
  const f = getFlow(db, jobId);
  fn(f);
  setFlow(db, jobId, f);
  return f;
};
const appOf = (type: string) => {
  const last = type.split(".").pop() ?? type;
  return last.charAt(0).toUpperCase() + last.slice(1);
};

// ---------- asked once per job ----------

/**
 * What the owner must decide before the office tests this job by itself:
 * which steps would write into a real place, and where message steps could
 * send instead. Reads the real list of channels through the step's own login.
 * Saved on the job, so the questions are asked once.
 */
export async function prepareAsk(db: DB, jobId: string, tools: HandoverTools | null = handoverTools()): Promise<NonNullable<Flow["testAsk"]>> {
  const build = loadJobFiles(db, jobId).build;
  if (!build) throw new SelfFixError("Kai hasn't built a workflow for this job yet.");
  const nodes = build.workflow.nodes.filter((n) => n.type !== "n8n-nodes-base.stickyNote" && n.disabled !== true);
  const real = (n: Node) => Object.entries(n.credentials ?? {}).find(([, c]) => c.id && !/^REPLACE/i.test(c.id));
  const writes = nodes
    .filter((n) => stepRole(n) === "other" && real(n) && !readsOnly(n))
    .map((n) => ({ step: n.name, app: appOf(n.type) }));

  const messages: NonNullable<Flow["testAsk"]>["messages"] = [];
  for (const type of [...new Set(nodes.filter((n) => stepRole(n) === "message").map((n) => n.type))]) {
    const steps = nodes.filter((n) => n.type === type);
    const first = steps[0];
    const login = real(first);
    const entry = { nodeType: type, app: appOf(type), steps: steps.map((n) => n.name), param: null as string | null, login: login?.[1].name ?? null, choices: [] as Array<{ name: string; value: string }>, mode: "id" };
    messages.push(entry);
    if (!tools || !login) continue;
    try {
      const v = variantOfNode(first);
      const text = await tools.nodeDefinitions([{ nodeId: v.type, resource: v.resource, operation: v.operation, mode: v.mode, version: v.version }]);
      if (!hasDefinition(text, type)) continue;
      const def = parseDefinition(cutDefinition(text, type));
      if (!describesStep(def, first.parameters)) continue;
      // The step's one chooser that says where the message goes.
      const choosers = def.lookups.filter((l) => !l.path.includes(".") && l.kind === "listSearch" && isShown(l.show, first.parameters) === true);
      if (choosers.length !== 1) continue;
      entry.choices = await tools.lookup({
        nodeType: type, version: first.typeVersion, methodName: choosers[0].method, methodType: "listSearch",
        credentialType: login[0], credentialId: String(login[1].id), currentNodeParameters: first.parameters,
      });
      entry.param = choosers[0].path;
      entry.mode = choosers[0].modes.includes("id") ? "id" : "list";
    } catch {
      /* the step stays off in tests, and the report says so */
    }
  }
  const ask = { askedAt: new Date().toISOString(), writes, messages };
  patch(db, jobId, (f) => { f.testAsk = ask; });
  return ask;
}

/** Does the job still wait for the owner's answers? (Nothing to ask counts as answered.) */
export function needsAnswers(flow: Flow): boolean {
  if (flow.testSetup) return false;
  const ask = flow.testAsk;
  return !ask || ask.writes.length > 0 || ask.messages.length > 0;
}

/** The owner's answers. `channels`: per kind of message step, the value chosen from the real list, or null to leave those steps off. */
export function answerAsk(db: DB, jobId: string, answer: { allowWrites: boolean; channels: Record<string, string | null> }): NonNullable<Flow["testSetup"]> {
  const ask = getFlow(db, jobId).testAsk;
  if (!ask) throw new SelfFixError("Nothing was asked yet for this job.");
  const testChannels: TestChannel[] = [];
  for (const m of ask.messages) {
    const chosen = answer.channels[m.nodeType];
    if (!chosen || !m.param) continue;
    const choice = m.choices.find((c) => c.value === chosen);
    if (!choice) throw new SelfFixError(`"${chosen}" is not in the list read from ${m.app}. Choose one from the list.`);
    testChannels.push({ nodeType: m.nodeType, param: m.param, label: choice.name, value: { __rl: true, mode: m.mode, value: choice.value, cachedResultName: choice.name } });
  }
  const setup = { answeredAt: new Date().toISOString(), allowWrites: answer.allowWrites === true, testChannels };
  patch(db, jobId, (f) => { f.testSetup = setup; });
  addEvent(db, jobId, "owner", "answer", `Tests for this job: test records in the real place ${setup.allowWrites ? "allowed" : "not allowed"}; test channel ${testChannels.length ? testChannels.map((c) => `"${c.label}"`).join(", ") : "none (message steps stay off)"}.`);
  return setup;
}

// ---------- sample data with the same IDs on every run ----------

/** A setting's name that says "this identifies one thing": id, uid, bookingId, order_number, reference... (any app). */
const ID_KEY = /^(id|uid|uuid|guid|ref|reference|number|ID|UID)$|[_-](id|uid|uuid|guid|ref|reference|number|no)$|(Id|ID|Uid|UID|Uuid|Guid|Ref|Reference|Number)$/;

/** IDs in Rosa's sample data that would be the same on every run (no {{RUN}} in them). Told from the field's name. */
export function fixedIds(payloads: Array<{ fileName: string; payload: unknown }>): Array<{ file: string; path: string; value: string }> {
  const out: Array<{ file: string; path: string; value: string }> = [];
  const walk = (file: string, v: unknown, path: string, key: string) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(file, x, `${path}[${i}]`, key));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(file, x, path ? `${path}.${k}` : k, k);
    else if (typeof v === "string" && v.trim() && ID_KEY.test(key) && !v.includes(RUN_MARK) && !v.includes("@")) out.push({ file, path, value: v });
  };
  for (const p of payloads) walk(p.fileName, p.payload, "", "");
  return out;
}

// ---------- only the owner can fix it: known without asking an AI ----------

/** Errors a builder cannot fix by changing the workflow. Returns the exact clicks, or null. */
export function ownerOnly(e: RunEvidence): string[] | null {
  const step = e.step ? `the step "${e.step}"` : "a step";
  const login = e.login ? `"${e.login}"` : "the login that step uses";
  if (e.category === "credentials") {
    return [
      `${step.charAt(0).toUpperCase()}${step.slice(1)} could not sign in. n8n said: ${e.error}`,
      `In n8n: left menu "Credentials", open ${login}, and sign in again (or paste a fresh key), then Save.`,
      `Check that it is connected to the right account or workspace: the one this workflow should work in.`,
      `Then press "Test and fix" again.`,
    ];
  }
  if (e.category === "access") {
    return [
      `${step.charAt(0).toUpperCase()}${step.slice(1)} signed in, but is not allowed to use that item. n8n said: ${e.error}`,
      `In the app itself: share that item (the channel, page, database, sheet or folder) with the account behind the login ${login}, or add the app to it.`,
      `If the item is right but the account is not: in n8n, "Credentials", open ${login}, and check which account or workspace it is connected to.`,
      `Then press "Test and fix" again.`,
    ];
  }
  if (e.category === "quota") {
    return [
      `${step.charAt(0).toUpperCase()}${step.slice(1)} was refused because a usage limit was reached. n8n said: ${e.error}`,
      `In the app's own account page: check the plan, the billing and the usage limits, and add credit or wait until the limit resets.`,
      `Then press "Test and fix" again.`,
    ];
  }
  return null;
}

/** What the office remembers from each kind of "only the owner can fix this", written for any app. */
const OWNER_ONLY_LESSONS: Partial<Record<string, { problem: string; cause: string; fix: string }>> = {
  credentials: {
    problem: "A step could not sign in to its app during a test run.",
    cause: "The saved login is missing, expired, or connected to another account. No change to the workflow can fix a login.",
    fix: 'Stop and tell the owner: in n8n, "Credentials", open the login the step uses, sign in again (or paste a fresh key), and check it is connected to the right account or workspace. Then test again.',
  },
  access: {
    problem: "A step signed in to its app, but was not allowed to use the item it works on.",
    cause: "The item (a channel, page, database, sheet or folder) is not shared with the account behind the saved login, or the app was not added to it.",
    fix: "Stop and tell the owner: share the item with the account behind the login (or add the app to it) in the app itself. If the item is right but the account is not, check which account or workspace the login is connected to.",
  },
  quota: {
    problem: "A step was refused by its app because a usage limit was reached.",
    cause: "The plan's quota, the rate limit or the account's credit ran out. The workflow is not at fault.",
    fix: "Stop and tell the owner: check the plan, the billing and the usage limits in the app's own account page, and add credit or wait until the limit resets.",
  },
};

// ---------- Rosa reads the run ----------

const DIAGNOSIS_SPEC: AgentSpec<Diagnosis> = {
  id: "rosa", toolName: "submit_diagnosis", toolDescription: "Submit why the real test run did not pass, and who can fix it.",
  schema: DiagnosisSchema, effort: "medium", maxTokens: 6_000,
};

/** How a test was started, said to Rosa when she reads a failed run. */
const HOW_STARTED: Record<TriggerKind, string> = {
  webhook: "The office sent the sample data to the webhook, as the real caller would.",
  form: "The office filled in the form with the sample data and sent it.",
  chat: "The office sent the sample data as one chat message.",
  manual: "The office started the workflow directly, with no data.",
  schedule: "The office started the workflow directly, as if its time had come. It was given no data.",
  app:
    "The trigger did not really fire: the sample data stood in for it, as what the trigger step hands on. Every step after it ran for real. " +
    "If the sample data is not shaped like what that trigger really hands on, the cause is the sample data (test_data), not the workflow.",
};

const lessonLines = (lessons: LessonRow[]) =>
  lessons.map((l) => `- When: ${l.problem}\n  Cause: ${l.cause}\n  What to do: ${l.fix}`).join("\n");

function lessonsAbout(db: DB, e: RunEvidence): LessonRow[] {
  try {
    const about = { category: e.category, node_type: e.stepType };
    const seen = new Set<string>();
    return [...lessonsFor(ready(db), about, 3), ...relatedLessons(db, about, 3)].filter((l) => !seen.has(l.id) && !!seen.add(l.id) && l.cause && !/^Not diagnosed/i.test(l.cause));
  } catch {
    return [];
  }
}

function diagnosisInput(db: DB, jobId: string, e: RunEvidence, payload: unknown, tryNo: number, earlier: SelfFix["tries"], inv: Investigation | null = null): string {
  const f = loadJobFiles(db, jobId);
  const flow = getFlow(db, jobId);
  const tr = flow.testRun;
  const lessons = lessonsAbout(db, e);
  const before = earlier.filter((t) => t.test === e.test && t.cause);
  const block = (title: string, body: string) => `## ${title}\n${body}`;
  return [
    `Job: ${f.jobTitle} (client: ${f.clientName}). A real test run in n8n did not pass. Read the evidence and say why. Fix try ${tryNo} of ${MAX_FIX_TRIES} for this test.`,
    block(`The test "${e.test}"`, `Sample data sent (personal details masked):\n\`\`\`json\n${JSON.stringify(payload ?? null, null, 1).slice(0, 3000)}\n\`\`\``),
    tr?.start ? block("How this test was started", HOW_STARTED[tr.start]) : "",
    block("What the pass/fail rules said", e.verdict),
    block(`The evidence from run ${e.executionId ?? "(no run)"}`, `${evidenceText(e)}\n\nSteps that ran, in order: ${e.nodesRun.join(" -> ") || "(none)"}\nSteps the test needed that never ran: ${e.notRun.join(", ") || "(none)"}`),
    e.settings ? block(`Settings of "${e.step}"`, "```json\n" + JSON.stringify(e.settings, null, 1) + "\n```") : "",
    // The investigation: n8n's definition of the step and the real data in the connected app, read just now. Rosa builds her cause on these.
    inv ? block("What the office checked at this step (build your cause on these facts; never guess past them)", investigationBlock(inv, "explainer")) : "",
    block("workflow.json (the build this test copy was made from)", "```json\n" + JSON.stringify(f.build?.workflow ?? null, null, 1) + "\n```"),
    tr ? block("What the [TEST] copy changes", [...tr.changes, ...(tr.switchedOff?.length ? [`Switched off for safety (a test cannot require them): ${tr.switchedOff.join(", ")}`] : [])].map((c) => `- ${c}`).join("\n") || "- Nothing.") : "",
    flow.handover?.owner?.length ? block('Already on the owner\'s "You must do this" list (values nobody was told)', flow.handover.owner.map((o) => `- ${o}`).join("\n")) : "",
    before.length ? block("Already tried for this test", before.map((t) => `- Run ${t.run}: ${t.cause}${t.fix ? ` Fix made: ${t.fix}` : ""}`).join("\n")) : "",
    lessons.length ? block("Lessons from similar problems solved before (check these first)", lessonLines(lessons)) : "",
  ].filter(Boolean).join("\n\n");
}

const HEADLINE: Record<SelfFix["status"], string> = {
  running: "Still running", passed: "All tests pass", needs_owner: "Needs you", stopped: "Stopped: not passed", paused: "Paused", failed: "Stopped",
};

/** One go of the loop as a page to read: how it ended, every run, each cause and fix, and what is left for the owner. */
export function selfFixReportMd(s: SelfFix): string {
  return [
    `# Test and fix: ${HEADLINE[s.status]}`, "",
    s.summary, "",
    ...(s.ownerSteps.length && s.status !== "passed" ? ["## What you must do", ...s.ownerSteps.map((x, i) => `${i + 1}. ${x}`), ""] : []),
    "## Every run, in order",
    ...(s.tries.length
      ? s.tries.flatMap((t) => [
          `- **${t.status === "pass" ? "PASS" : t.status === "fail" ? "FAIL" : "NOT RUN"}** ${t.test}, run ${t.run}${t.executionId ? ` (n8n run ${t.executionId})` : ""}${t.status === "pass" ? "" : `: ${t.message}`}`,
          ...(t.checked?.length ? ["  - What was checked:", ...t.checked.map((c) => `    - ${c}`)] : []),
          ...(t.cause ? [`  - Cause${t.step ? ` (at "${t.step}")` : ""}: ${t.cause}`] : []),
          ...(t.fix ? [`  - ${t.fixBy === "kai" ? "Kai's fix" : "Result"}: ${t.fix}`] : []),
        ])
      : ["- No test was run."]),
    "",
    ...(s.notTested.length ? ["## Not tested", ...s.notTested.map((x) => `- ${x}`), ""] : []),
    // The owner's rule: every [TEST] table the office made is shown in the job's report, so old ones can be deleted by hand.
    ...testTablesMd(s.testTables?.names, s.testTables?.used),
    ...(s.testTables?.notes.length ? ["## What went wrong with a test table", ...s.testTables.notes.map((x) => `- ${x}`), ""] : []),
    ...(s.cantDo?.length ? ['## What the office could not do in this go (counted on its "Can\'t do yet" list)', ...s.cantDo.map((x) => `- ${x}`), "The suggested upgrade for each is in docs/PROGRESS.md, under \"Can't do yet\".", ""] : []),
    `Cost of testing and fixing on this job so far: $${s.spentUsd.toFixed(2)} of its $${s.limitUsd.toFixed(2)} limit.`, "",
  ].join("\n");
}

// ---------- a go that was cut off ----------

/**
 * A go that says "running" while nothing is running was cut off: the app was
 * stopped (or the computer slept) in the middle of it. Which jobs are being
 * worked on is only held in memory, so after a restart nobody would ever end
 * that go, and "Test and fix" would stay on "Working…" for good. This ends it
 * as "stopped", closes the runs it left open, and says so. Returns true when
 * it did. Running a test is free and nothing is lost: the owner starts again.
 */
export function recoverInterruptedGo(db: DB, jobId: string): boolean {
  const flow = getFlow(db, jobId);
  if (flow.selfFix?.status !== "running" || isRunning(jobId)) return false;
  const message = "The app was stopped while the tests were running, so this go did not finish. Nothing was lost: press “Test and fix” again.";
  flow.selfFix = { ...flow.selfFix, status: "stopped", finishedAt: new Date().toISOString(), now: message, summary: message };
  setFlow(db, jobId, flow);
  closeStaleRuns(db, jobId);
  addEvent(db, jobId, "rosa", "selffix", message);
  return true;
}

// ---------- the loop ----------

export async function runSelfFix(db: DB, jobId: string, streamer: ModelStreamer, deps: SelfFixDeps): Promise<SelfFix> {
  const job = getJob(db, jobId);
  if (!job) throw new SelfFixError("Job not found.");
  if (job.status !== "done") throw new SelfFixError("The office tests and fixes by itself once a job is finished. This job is still with the team.");
  const first = loadJobFiles(db, jobId);
  if (!first.build || !first.qa) throw new SelfFixError("This job has no build and test plan yet.");
  const trigger = autoTrigger(first.build.workflow as N8nWorkflowInput); // any kind of trigger; throws only when there is none
  /** Triggers that are given data: their tests are Rosa's sample data. A Manual or Schedule trigger is one plain run. */
  const withData = trigger.kind !== "manual" && trigger.kind !== "schedule";
  if (needsAnswers(getFlow(db, jobId))) throw new SelfFixError("Answer the two questions about tests for this job first.");
  const release = holdJob(jobId);
  if (!release) throw new SelfFixError("The team is still working on this job.");

  // With n8n's own lists (its data tables) added, so the check and the investigation can read them too.
  const tools = withOwnLists(deps.tools === undefined ? handoverTools() : deps.tools);
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const limit = deps.limitUsd ?? loopLimit(getFlow(db, jobId));
  const sheet = deps.sheet ?? undefined;
  const pub = (e: OfficeEvent) => publishToJob(jobId, e);
  const costStart = job.cost_usd;
  const spentBefore = getFlow(db, jobId).selfFix?.spentUsd ?? 0;
  const spent = () => Number((spentBefore + (getJob(db, jobId)!.cost_usd - costStart)).toFixed(6));

  const state: SelfFix = {
    status: "running", startedAt: new Date().toISOString(), finishedAt: null, spentUsd: spentBefore, limitUsd: limit,
    now: "Getting the [TEST] copy ready…", tries: [], ownerSteps: [], notTested: [], summary: "",
  };
  const save = () => {
    state.spentUsd = spent();
    patch(db, jobId, (f) => { f.selfFix = structuredClone(state); });
  };
  /** What went wrong with one of the job's test tables in this go (not made, not emptied): said in the report. */
  const tableNotes = new Set<string>();
  /** What this go could not do. Each limit is counted once per go on the office's "Can't do yet" list (lib/cant-do.ts). */
  const met = new Set<string>();
  const cant = (kind: CantDoKind, withType?: string | null) => {
    if (met.has(kind)) return;
    met.add(kind);
    const title = noteCantDo(db, kind, withType);
    if (title) (state.cantDo ??= []).push(title);
  };
  /** A check's "could not be checked" lines, counted by what they are about. */
  const cantFromNotChecked = (lines: string[], withType?: string | null) => {
    for (const kind of kindsOfNotChecked(lines)) cant(kind, kind === "rate_limited" ? null : withType);
  };
  const say = (agentId: "rosa" | "kai", status: "thinking" | "done" | "error" | "waiting", message: string) => {
    state.now = message;
    save();
    addEvent(db, jobId, agentId, "selffix", message);
    pub({ type: "agent", agentId, status, message: `${agentId === "rosa" ? "Rosa" : "Kai"}: ${message}` });
  };
  const end = (status: SelfFix["status"], summary: string, agent: "rosa" | "kai" = "rosa"): SelfFix => {
    state.status = status;
    state.summary = summary;
    state.finishedAt = new Date().toISOString();
    try {
      // Every "[TEST]" table the office made for this job, for the report: the owner deletes old ones by hand.
      const names = testTablesOf(getFlow(db, jobId));
      // One that another workflow uses now is listed apart, with "do not delete".
      const used = testTablesUsed(getFlow(db, jobId));
      if (names.length || used.length || tableNotes.size) state.testTables = { names, notes: [...tableNotes], ...(used.length ? { used } : {}) };
    } catch {
      /* the list is on the job's record either way */
    }
    say(agent, status === "passed" ? "done" : status === "running" ? "thinking" : "waiting", summary);
    // Each go leaves one report with Rosa: her desk shows how it ended, and her panel (2D and 3D) shows what was tried.
    // It carries her test plan only when the go passed, so her newest finished output stays the test plan.
    try {
      const qa = status === "passed" ? loadJobFiles(db, jobId).qa : null;
      insertRun(db, {
        job_id: jobId, agent_id: "rosa", status: status === "passed" ? "done" : status === "failed" ? "error" : "waiting",
        summary: summary.slice(0, 600), output_md: selfFixReportMd(state), output_json: qa ? JSON.stringify(qa, null, 2) : null,
        error: status === "failed" ? summary : null, finished_at: state.finishedAt,
      });
    } catch {
      /* the record of the go is on the job's state either way */
    }
    return state;
  };
  const over = () => (spent() >= limit ? `The loop reached its own cost limit for this job ($${spent().toFixed(2)} of $${limit.toFixed(2)}).` : null);
  addEvent(db, jobId, "owner", "selffix", "Asked the office to test and fix this job by itself.");

  try {
    const setup = getFlow(db, jobId).testSetup ?? { allowWrites: false, testChannels: [] as TestChannel[], answeredAt: "" };
    const channels = setup.testChannels as TestChannel[];
    const kai = async (doing: string, extra: InputExtra) =>
      (await runAgent({
        db, jobId, streamer, publish: pub, doing, spec: SPECS.kai as never, allowQuestion: false, evenWhenDone: true,
        input: buildInput(db, "kai", loadJobFiles(db, jobId), { ...extra, facts: await gatherKaiFacts(first.architecture, tools, { db, jobId }) }),
        finalize: ((b: never) => FINALIZE.kai(loadJobFiles(db, jobId), b)) as never,
      })) as RunResult<unknown>;

    // A workflow that stops and waits for a person cannot be run to its end by n8n itself: said plainly, with one hand test.
    const waits = waitsForPerson(first.build.workflow as N8nWorkflowInput);
    if (waits) {
      state.notTested = [`The whole workflow was not tested by the office: ${waits}.`];
      state.ownerSteps = handTest(first.build.workflow.name, trigger.kind, trigger.node.name);
      cant("waits_for_person", String(trigger.node.type ?? ""));
      return end("needs_owner", `The office cannot test this workflow by itself: ${waits}, and n8n cannot answer for a person. Nothing was run. One test to do by hand is on your list.`);
    }

    // Kai's check of every step, against the owner's n8n as it is now: what was created or renamed since the build is
    // found before any test runs. It is free; Kai is only asked (paid) when the check found something it did not find last time.
    /** Kai changed the build before any test ran, because his check found something against the real n8n. Said in the summary: it is a fix too. */
    let correctedBeforeTests = false;
    /**
     * The data tables the build declares are made where they do not exist yet (the owner's yes of 2026-12-08), before
     * the check that fills in their IDs. What could not be made is the owner's to do, and no test can run without it.
     */
    const tablesReady = async (): Promise<string[]> => {
      const made = await setUpTables(db, jobId, deps.client);
      for (const note of made.notes) say("kai", "thinking", note);
      return made.problems;
    };
    if (tools) {
      say("kai", "thinking", "Checking every step against your n8n before the tests…");
      const hashBefore = buildHash(loadJobFiles(db, jobId).build!);
      for (let pass = 0; ; pass++) {
        const known = JSON.stringify(getFlow(db, jobId).handover?.owner ?? null);
        const notReady = await tablesReady();
        if (notReady.length) {
          state.ownerSteps = notReady;
          return end("needs_owner", `The data tables this workflow needs are not ready in your n8n, so no test was run: ${notReady.length} thing${notReady.length === 1 ? "" : "s"} only you can do.`, "kai");
        }
        const { report, runId } = await checkEveryStep(db, jobId, pub, tools);
        cantFromNotChecked(report.notChecked);
        const news = pass > 0 || report.changed.length > 0 || JSON.stringify(ownerList(report)) !== known;
        const fill = itemsForKai(report).length > 0 && news && pass < MAX_HANDOVER_PASSES && !over();
        closeCheck(db, jobId, runId, report, !fill, pub);
        if (!fill) break;
        correctedBeforeTests = true;
        const stopped = await kai(`Filling in what the check found (pass ${pass + 1})`, { handover: report });
        if (stopped.kind !== "output") return end(stopped.kind === "paused" ? "paused" : "failed", stopped.kind === "question" ? stopped.question : stopped.message, "kai");
      }
      const now = loadJobFiles(db, jobId).build!;
      if (buildHash(now) !== hashBefore) {
        const validation = validateWorkflows({ workflow: now.workflow, errorWorkflow: now.errorWorkflow }, loadCatalog());
        if (!validation.ok) {
          const bad = validation.checks.filter((c) => !c.passed).map((c) => c.label).join("; ");
          state.ownerSteps = [`After Kai's check the build did not pass the office's automatic checks (${bad}), so it was not sent to n8n. Rebuild the job, or give Kai an instruction.`];
          return end("failed", `The build did not pass the automatic checks after Kai's check: ${bad}`, "kai");
        }
      }
    }

    /** Makes the [TEST] copy from the job's newest build: a new one the first time, the same one updated in place afterwards. */
    let credentials: Awaited<ReturnType<N8nClient["listCredentials"]>> = [];
    /** The job's own test tables: the copy's Data Table steps use these, never a real table. */
    let twins: TestTableTwin[] = [];
    const uniqueOf = (old: Flow["testRun"]) => (old?.auto && old.webhookPath ? old.webhookPath.replace(/^ai-office-test-/, "") : jobId.replace(/-/g, "").slice(0, 12));
    /** The [TEST] copy of the job's newest build. `clear`: the copy itself says "clear old test rows first" (triggers that cannot carry that note). */
    const buildCopy = (clear: boolean) => {
      const flow = getFlow(db, jobId);
      const build = withSecret(loadJobFiles(db, jobId).build!, flow.webhookSecret);
      return makeTestCopy(build.workflow as N8nWorkflowInput, deps.ownerEmail, uniqueOf(flow.testRun), { sheet, credentials, tables: twins, auto: { allowWrites: setup.allowWrites, testChannels: channels, clearNow: clear } });
    };
    const syncCopy = async () => {
      const flow = getFlow(db, jobId);
      credentials = await deps.client.listCredentials();
      // One test table for each table the build declares: found on the job's own list, or made now.
      const testTables = await prepareTestTables(db, jobId, deps.client);
      twins = testTables.twins;
      for (const note of testTables.notes) say("rosa", "thinking", note);
      for (const problem of testTables.problems) tableNotes.add(problem);
      const old = flow.testRun;
      const copy = buildCopy(false);
      let id = old?.auto ? old.workflowId : null;
      if (old && !old.auto) {
        // An older [TEST] copy made for testing by hand is replaced (only ever a switched-off workflow named [TEST]).
        try {
          await deps.client.deleteTestWorkflow(old.workflowId);
        } catch {
          /* it stays in n8n; the owner can remove it */
        }
      }
      if (id) {
        try {
          await deps.client.updateTestWorkflow(id, copy.workflow);
        } catch {
          id = null; // it is gone from n8n, or no longer a [TEST] copy: a fresh one is made
        }
      }
      let url = id ? deps.client.workflowUrl(id) : "";
      if (!id) {
        const pushed = await pushAndVerify(deps.client, copy.workflow);
        id = pushed.id;
        url = pushed.url;
      }
      state.notTested = copy.changes.filter((c) => c.includes("switched off for the test"));
      // Each step left off is something the office cannot test yet: counted by why it was left off.
      for (const line of state.notTested) {
        const off = (loadJobFiles(db, jobId).build!.workflow.nodes as Node[]).find((n) => n.name === /^"([^"]+)":/.exec(line)?.[1]);
        if (!off) continue;
        if (/runs another workflow or a command/.test(line)) cant("sub_workflow_off", off.type);
        else if (/test records were not allowed/.test(line)) cant("write_step_off", off.type);
        else if (/could message real people or change another system/.test(line)) cant(stepRole(off) === "http_write" ? "http_write_off" : "message_step_off", off.type);
        else if (/uses a real login|AI step's memory/.test(line)) cant("other_login_off", off.type);
        else if (/data table/.test(line)) cant("table_step_off", off.type);
        else if (/extra trigger switched off/.test(line)) cant("other_entry_off", off.type);
      }
      // A faked trigger is not a tested trigger: said plainly, with the one test only the owner can do.
      if (copy.start === "app") cant("app_trigger_faked", String(trigger.node.type ?? ""));
      if (copy.start === "app") {
        state.notTested.push(`The trigger "${trigger.node.name}" itself was not tested: sample data stood in for it, because the office cannot make the app fire. Test it once by hand: ${handTest(first.build!.workflow.name, "app", trigger.node.name).join(" ")}`);
      }
      patch(db, jobId, (fl) => {
        fl.testRun = {
          workflowId: id!, url, trigger: copy.trigger, start: copy.start, webhookPath: copy.webhookPath, httpMethod: copy.httpMethod, changes: copy.changes, todo: copy.todo,
          createdAt: new Date().toISOString(), results: old?.auto ? old.results : {}, auto: true, switchedOff: copy.switchedOff,
          tables: twins.map((t) => ({ id: t.id, name: t.name })),
        };
      });
      return { id: id!, copy };
    };

    say("rosa", "thinking", "Getting the [TEST] copy ready in n8n (switched off, never the real workflow)…");
    let { id: copyId, copy } = await syncCopy();
    if (copy.todo.length) {
      state.ownerSteps = copy.todo;
      return end("needs_owner", `The [TEST] copy cannot run by itself yet: ${copy.todo.length} thing${copy.todo.length === 1 ? "" : "s"} only you can do.`);
    }
    // What no test of this go can cover, known before the first one runs.
    if (first.build.errorWorkflow) cant("error_workflow_not_run");
    if (!withData) cant("single_run_only", String(trigger.node.type ?? ""));
    else {
      const noData = first.qa.testCases.filter((c) => !c.payloadFile);
      if (noData.some((c) => c.kind === "error_case")) cant("error_path_not_run");
      if (noData.some((c) => c.kind !== "error_case")) cant("test_without_data");
    }

    /**
     * The tests of one pass, in exactly Rosa's order: her order is what lets a test build on an earlier one (a
     * cancellation after the booking it cancels). Every pass gets IDs the real place has never seen (a fresh value
     * where Rosa wrote {{RUN}}), the same for all tests of the pass.
     */
    const tests = (): Array<{ name: string; payload: unknown }> => {
      if (trigger.kind === "manual") return [{ name: "manual-run", payload: null }];
      if (trigger.kind === "schedule") return [{ name: "scheduled-run", payload: null }];
      const tag = freshRunTag();
      return loadJobFiles(db, jobId).qa!.payloads.map((p) => ({ name: p.fileName, payload: withFreshIds(markTestPayload(p.payload), tag) }));
    };
    /** Does the copy carry the "clear old test rows" note itself (see makeTestCopy)? Only when it has the test sheet's helper steps. */
    const clearByCopy = () => withData && trigger.kind !== "webhook" && copy.workflow.nodes.some((n) => String(n.name).startsWith(SETUP_PREFIX));
    /** Tests that prove the workflow's main purpose. One that does not reach its end can never count as passed. */
    const mainTests = new Set<string>();
    const setAside = new Set<string>();
    let rewrites = 0;

    /** Starts one test in n8n by itself, waits for the run, and judges it. */
    const runOnce = async (t: { name: string; payload: unknown }, firstOfPass: boolean): Promise<{ result: TestResult; ex: N8nExecution | null; mustRun: string[] }> => {
      const now = new Date().toISOString();
      const f = loadJobFiles(db, jobId);
      const flow = getFlow(db, jobId);
      const off = flow.testRun?.switchedOff ?? [];
      const live = await deps.client.getWorkflow(copyId);
      // A Data Table step may only be on when it uses one of the job's own test tables that this copy was given.
      const ownTables = testTableIds(flow);
      const unsafe = unsafeNodes(live, deps.ownerEmail, { sheet, mustStayOff: off, testChannels: channels, testTables: twins.map((x) => x.id).filter((id) => ownTables.includes(id)) });
      if (unsafe.length) throw new SelfFixError(`Test not started, because the [TEST] workflow in n8n could reach someone other than you or change real data:\n- ${unsafe.join("\n- ")}`);
      // The job's test tables are emptied once, at the start of a pass (like the test sheet): later tests of the pass build on what earlier ones wrote.
      // Nothing is emptied, and no test starts, when one of them is used by anything but this job's own switched-off test copy.
      if (firstOfPass && twins.length) {
        const reset = await resetTestTables(db, jobId, deps.client, twins);
        if (reset.stops.length) throw new SelfFixError(`Test not started. ${tableStopText(reset.stops, 'Press "Test and fix" again: the copy gets test tables of its own.')}`);
        for (const problem of reset.problems) tableNotes.add(problem);
      }

      const expect = t.payload === null ? undefined : buildExpectations(f.build!.workflow as N8nWorkflowInput, t.name, t.payload, f.qa?.testCases ?? [], sheet);
      if (expect?.happyPath) mainTests.add(t.name);
      if (expect) {
        // A step left off for safety cannot be required: it is reported as "not tested" instead.
        expect.mustRun = expect.mustRun.filter((n) => !off.includes(n));
        expect.rowNodes = expect.rowNodes.filter((n) => !off.includes(n));
      }
      const secret = (flow.handover?.addresses ?? []).find((a) => a.secret)?.secret ?? null;
      let webhook: { method: string; body: Record<string, unknown>; query?: Record<string, string>; headers?: Record<string, string> } | undefined;
      if (t.payload !== null && trigger.kind === "webhook") {
        const sent = webhookRequest(t.payload);
        // The test sheet is cleared once, at the start of a pass: later tests of the pass build on what earlier ones wrote.
        const query = { ...sent.query, ...(firstOfPass ? { [CLEAR_PARAM]: "1" } : {}), ...(secret?.sentAs === "query" && flow.webhookSecret ? { [secret.name]: flow.webhookSecret } : {}) };
        const headers = secret?.sentAs === "header" && flow.webhookSecret ? { [secret.name]: flow.webhookSecret } : {};
        webhook = { method: flow.testRun?.httpMethod ?? "POST", body: (sent.body ?? {}) as Record<string, unknown>, query, headers };
      }
      const failed = (message: string): TestResult => ({ test: t.name, status: "not_run", message, executionId: null, failedNode: null, nodesRun: [], at: now });
      // A trigger that cannot carry the "clear old test rows" note: the copy itself says it, for the first test of a pass only.
      const flagged = firstOfPass && clearByCopy();
      let runId = "";
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            if (flagged) await deps.client.updateTestWorkflow(copyId, buildCopy(true).workflow);
            if (trigger.kind === "app") {
              // Sample data stands in for the trigger (n8n's test with pinned data); every step after it runs for real.
              const r = await testWithPins(deps.mcp, deps.client, copyId, { triggerNodeName: trigger.node.name, pinData: { [trigger.node.name]: triggerItems(t.payload) } });
              if (!r.runId) throw new Error("n8n ran the test but did not say which run it is.");
              runId = r.runId;
            } else {
              runId = await startTestRun(deps.mcp, deps.client, copyId, {
                triggerNodeName: trigger.node.name,
                ...(trigger.kind === "webhook" ? { webhook } : trigger.kind === "form" ? { form: formFields(t.payload) } : trigger.kind === "chat" ? { chat: chatMessage(t.payload) } : {}),
              });
            }
            break;
          } catch (err) {
            // n8n refuses for a while when it is asked too often (seen in the drill of 2026-11-15). Nothing was started:
            // wait and start the same test again, instead of ending the go.
            const busy = /\b429\b|rate.?limit|too many requests/i.test(err instanceof Error ? err.message : String(err));
            if (!busy || attempt >= RATE_LIMIT_WAITS_MS.length) throw err;
            cant("rate_limited");
            say("rosa", "thinking", `n8n says "too many requests". Waiting ${Math.round(RATE_LIMIT_WAITS_MS[attempt] / 1000)} seconds, then starting "${t.name}" again…`);
            await sleep(RATE_LIMIT_WAITS_MS[attempt]);
          }
        }
      } catch (err) {
        return { result: failed(`n8n did not start the run: ${err instanceof Error ? err.message : String(err)}`), ex: null, mustRun: expect?.mustRun ?? [] };
      } finally {
        if (flagged) {
          try {
            await deps.client.updateTestWorkflow(copyId, buildCopy(false).workflow);
          } catch {
            /* the next pass sets it again; a later test of this pass would only clear the test tab once more */
          }
        }
      }
      let ex: N8nExecution | null = null;
      for (let i = 0; i < (deps.waitTries ?? 60); i++) {
        try {
          const got = await deps.client.getExecution(runId);
          if (got.status && !["running", "new", "waiting"].includes(got.status)) {
            ex = got;
            break;
          }
        } catch {
          /* the run may not be saved yet */
        }
        await sleep(2_000);
      }
      if (!ex) return { result: { ...failed(`Run ${runId} had not finished after two minutes. Open the [TEST] workflow in n8n and look under "Executions".`), executionId: runId }, ex: null, mustRun: expect?.mustRun ?? [] };
      return { result: judgeExecution(t.name, ex, now, expect), ex, mustRun: expect?.mustRun ?? [] };
    };

    /** What a piece of sample data must be for this workflow's trigger, said to Rosa. For an app's trigger: with the shape n8n knows, when it knows one. */
    let ruleText: string | null = null;
    const sampleRule = async (): Promise<string> => {
      if (ruleText) return ruleText;
      const name = trigger.node.name;
      if (trigger.kind === "form") {
        const values = (trigger.node.parameters?.formFields as { values?: Array<{ fieldLabel?: unknown }> } | undefined)?.values ?? [];
        const labels = values.map((v) => String(v.fieldLabel ?? "")).filter(Boolean);
        ruleText = `This workflow starts with the form "${name}". Every payload is one filled-in form: a JSON object whose keys are exactly the form's field labels${labels.length ? ` (${labels.map((l) => `"${l}"`).join(", ")})` : ""}.`;
      } else if (trigger.kind === "chat") {
        ruleText = `This workflow starts with the chat "${name}". Every payload is one message a person would type: { "chatInput": "<the message>" }.`;
      } else if (trigger.kind === "app") {
        let shape = "";
        try {
          const shapes = (await pinShapes(deps.mcp, deps.client, copyId)) as { nodeSchemasToGenerate?: Record<string, unknown> } | undefined;
          const s = shapes?.nodeSchemasToGenerate?.[name];
          if (s) shape = ` n8n says what that step hands on looks like this: ${JSON.stringify(s).slice(0, 3000)}`;
        } catch {
          /* no shape from n8n: Rosa writes it from the step's definition and what the workflow reads */
        }
        ruleText =
          `This workflow starts with the trigger "${name}" (${trigger.node.type}). The office cannot make the app fire, so each payload stands in for it: ` +
          `write every payload as ONE item exactly as that trigger step hands it on to the next step, with every field the workflow's expressions read from it.${shape}`;
      } else {
        ruleText = "Every payload is exactly the JSON the caller posts to the webhook.";
      }
      return ruleText;
    };

    /** Rosa writes her test cases and sample data again (her ordinary review, told why). Returns the loop's end when that stops it. */
    const rosaRewrites = async (why: NonNullable<InputExtra["dataRewrite"]>): Promise<SelfFix | null> => {
      const noMoneyForData = over();
      if (noMoneyForData) return end("paused", `${noMoneyForData} The tests' sample data does not fit, and Rosa has not written it again: ${why.cause}`);
      rewrites++;
      const again = (await runAgent({
        db, jobId, streamer, publish: pub, doing: "Writing the sample data again", spec: SPECS.rosa as never, allowQuestion: false, evenWhenDone: true,
        input: buildInput(db, "rosa", loadJobFiles(db, jobId), { qaRound: 1, dataRewrite: why }),
        finalize: ((q: never) => FINALIZE.rosa(loadJobFiles(db, jobId), q, 1)) as never,
      })) as RunResult<unknown>;
      if (again.kind !== "output") return end(again.kind === "paused" ? "paused" : "failed", again.kind === "question" ? again.question : again.message);
      const qa = loadJobFiles(db, jobId).qa!;
      if (!qaPassed(qa)) {
        state.ownerSteps = qa.issues.filter((i) => i.severity !== "minor").map((i) => `${i.nodeName ? `"${i.nodeName}": ` : ""}${i.problem} Fix: ${i.fix}`);
        return end("stopped", `While writing the sample data again, Rosa found ${state.ownerSteps.length} problem${state.ownerSteps.length === 1 ? "" : "s"} in the build. Rebuild the job so Kai fixes ${state.ownerSteps.length === 1 ? "it" : "them"}.`);
      }
      return null;
    };

    // Sample data written before the "fresh IDs" rule has the same IDs on every run. Rosa writes it again, once per job,
    // before the first test: otherwise the second run of a "new" thing is an old thing to the real place.
    if (withData && !getFlow(db, jobId).freshIdsChecked) {
      const fixed = fixedIds(loadJobFiles(db, jobId).qa!.payloads);
      patch(db, jobId, (f) => { f.freshIdsChecked = true; });
      if (fixed.length) {
        say("rosa", "thinking", "The tests' sample data has the same IDs on every run. Writing it again with fresh IDs…");
        const stoppedBy = await rosaRewrites({
          test: fixed[0].file,
          cause: `These values in your sample data are the same on every run, so a real place that keeps earlier test records sees a "new" thing as an old one: ${fixed.slice(0, 8).map((x) => `${x.file}: ${x.path} = "${x.value}"`).join("; ")}.`,
          dataFix: "Every ID of a new thing must contain {{RUN}}, and tests that belong together must share that ID.",
        });
        if (stoppedBy) return stoppedBy;
      }
    }

    // Sample data must be what this kind of trigger is given. Rosa writes it again once (told exactly what the trigger
    // takes) when there is none, or when a piece of it is not a form's fields, a chat message, or a trigger's item.
    const unfit = (): string | null => {
      const all = tests();
      if (all.length === 0) return "There is no sample data for the tests";
      const bad = all.filter((x) =>
        trigger.kind === "form" ? Object.keys(formFields(x.payload)).length === 0
        : trigger.kind === "chat" ? chatMessage(x.payload).trim() === ""
        : trigger.kind === "app" ? triggerItems(x.payload).length === 0
        : false);
      return bad.length ? `The sample data ${bad.map((x) => `"${x.name}"`).join(", ")} is not what this trigger is given` : null;
    };
    if (withData && unfit()) {
      const why = unfit()!;
      say("rosa", "thinking", `${why}. Writing the tests' sample data for this kind of trigger…`);
      const stoppedBy = await rosaRewrites({ test: tests()[0]?.name ?? "the main test", cause: `${why}. ${await sampleRule()}`, dataFix: await sampleRule() });
      if (stoppedBy) return stoppedBy;
      const still = unfit();
      if (still) {
        state.ownerSteps = [`${still}, even after Rosa wrote it again.`, ...handTest(first.build!.workflow.name, trigger.kind, trigger.node.name)];
        return end("stopped", `Not passed: ${still}, so no test could be started. One test to do by hand is on your list.`);
      }
    }

    const fixes = new Map<string, number>();
    /** The job's build as it was before the first fix of each test: what it goes back to when those fixes turn out not to work. */
    const beforeFixes = new Map<string, Snapshot>();
    /** Puts the build back as it was before the fixes of one test. The test plan stays: Rosa may have written the sample data again since. */
    const backToBefore = (test: string, why: string): boolean => {
      const before = beforeFixes.get(test);
      try {
        return before ? putBack(db, jobId, { ...before, qa: null }, why) : false;
      } catch {
        return false;
      }
    };
    const pending: Array<{ evidence: RunEvidence; diagnosis: Diagnosis; test: string }> = [];
    let runs = 0;
    let index = 0;
    let list = tests();
    if (list.length === 0) return end("stopped", "Rosa wrote no sample data for this job, so there is nothing to run.");

    while (index < list.length) {
      const t = list[index];
      if (runs >= MAX_RUNS) return end("stopped", `Stopped after ${MAX_RUNS} test runs without getting every test to pass.`);
      runs++;
      const runNo = state.tries.filter((x) => x.test === t.name).length + 1;
      say("rosa", "thinking", `Running the test "${t.name}" in n8n${runNo > 1 ? ` (run ${runNo})` : ""}…`);
      const { result, ex, mustRun } = await runOnce(t, index === 0);
      patch(db, jobId, (f) => { if (f.testRun) f.testRun.results[t.name] = result; });
      const entry: SelfFix["tries"][number] = { test: t.name, run: runNo, status: result.status, message: result.message, executionId: result.executionId, at: result.at };
      state.tries.push(entry);
      addEvent(db, jobId, "rosa", result.status === "pass" ? "test_pass" : "test_fail", `Test "${t.name}": ${result.status.toUpperCase()}. ${result.message}`);

      if (result.status === "pass") {
        if (result.message.includes("Only errors are checked")) cant("only_errors_checked");
        // A fix that made this test pass is worth remembering, for any app.
        for (const p of pending.splice(0).filter((x) => x.test === t.name)) {
          try {
            addLessonOnce(ready(db), {
              signature: `${p.evidence.category}|${p.evidence.stepType ?? "-"}`, problem: p.diagnosis.lesson.problem, cause: p.diagnosis.lesson.cause, fix: p.diagnosis.lesson.fix,
              how_fixed: "fixed_by_office", workflow_name: first.build!.workflow.name, client_name: first.clientName,
            });
          } catch {
            /* a lesson that could not be saved must not stop the loop */
          }
        }
        save();
        index++;
        continue;
      }

      // ---- it did not pass: what does the real run show? ----
      const f = loadJobFiles(db, jobId);
      // A real run carries the job's own secret (the test sent it). It is taken out before anyone, or any AI, is shown the evidence.
      const jobsSecret = getFlow(db, jobId).webhookSecret;
      const withoutSecret = <T,>(v: T): T => (jobsSecret ? (JSON.parse(JSON.stringify(v).split(jobsSecret).join("(this job's secret)")) as T) : v);
      const evidence: RunEvidence = ex
        // Where the run ended is not always where it went wrong: the evidence is moved to the first cause upstream.
        ? withoutSecret(traceToCause(copy.workflow, ex, explainRun(f.build!.workflow as N8nWorkflowInput, ex, result, mustRun)))
        : { test: t.name, verdict: result.message, executionId: result.executionId, step: null, stepType: null, kind: "not_run", error: null, category: "unknown", received: null, compared: [], settings: null, login: null, notRun: [], nodesRun: [] };
      entry.step = evidence.step;
      entry.evidence = evidenceText(evidence);

      if (!ex) {
        state.ownerSteps = [result.message, `Open the [TEST] workflow in n8n (${getFlow(db, jobId).testRun?.url ?? ""}) and check that it opens without a warning, then press "Test and fix" again.`];
        cant("run_not_read", String(trigger.node.type ?? ""));
        return end("stopped", `The test "${t.name}" could not be run: ${result.message}`);
      }
      // ---- the investigation (free, read-only): the step as it ran, n8n's definition of it, and the real data in the
      // connected app through the step's own login. Nobody is asked for a cause before these facts are on the table.
      let inv: Investigation | null = null;
      if (evidence.step) {
        say("rosa", "thinking", `"${t.name}" did not pass at "${evidence.step}". Checking that step against n8n's definition and the real data in the app…`);
        try {
          inv = withoutSecret(await investigateStep({ workflow: copy.workflow, original: f.build!.workflow as N8nWorkflowInput, step: evidence.step, execution: ex }, tools));
          entry.checked = [`The step checked: "${evidence.step}" (where the test failed${evidence.endedAt ? `, traced back from "${evidence.endedAt}"` : ""}).`, ...investigationLines(inv).slice(0, 14)];
          cantFromNotChecked(inv.notChecked, evidence.stepType);
        } catch {
          /* the run's own evidence is still there */
        }
      }
      const fixed = ownerOnly(evidence);
      if (fixed) {
        // What the login can really see says more than a general hint.
        const seen = inv?.findings.find((x) => x.missing)?.missing;
        if (seen) fixed.splice(1, 0, `Through the login "${seen.login}" the office can see ${seen.sees.length ? seen.sees.slice(0, 8).map((n) => `"${n}"`).join(", ") + (seen.sees.length > 8 ? `, and ${seen.sees.length - 8} more` : "") : "nothing"}. "${seen.name}" is not among them.`);
        entry.fixBy = "owner";
        entry.cause = fixed[0];
        state.ownerSteps = fixed;
        // Kept as a lesson too: the next time this kind of step fails this way, nobody tries to "fix" the workflow.
        const about = OWNER_ONLY_LESSONS[evidence.category];
        if (about) {
          try {
            addLessonOnce(ready(db), { signature: `${evidence.category}|${evidence.stepType ?? "-"}`, ...about, how_fixed: "taught", workflow_name: first.build!.workflow.name, client_name: first.clientName });
          } catch {
            /* not worth stopping for */
          }
        }
        return end("needs_owner", `The test "${t.name}" needs you: ${fixed[0]}`);
      }
      // The app said "not found" or "not allowed", and what the step points at is not among what its login can see. Kai's
      // own check already had the real list, so no change to the build settles it: a wrong account or workspace, or not shared.
      const ownTestPlace = sheet ? { id: sheet.id, setting: "TEST_SHEET_ID" } : null;
      const byFacts = getFlow(db, jobId).handover?.live === true ? ownerStepsFromFacts(evidence, inv, ownTestPlace) : null;
      /** The office's own test place is missing: that teaches nothing about workflows. */
      const aboutTestPlace = !!ownTestPlace && !!inv?.findings.some((x) => x.missing?.value === ownTestPlace.id);
      if (byFacts) {
        entry.fixBy = "owner";
        entry.cause = `${byFacts[0]} ${byFacts[1]}`;
        state.ownerSteps = byFacts;
        try {
          if (!aboutTestPlace) addLessonOnce(ready(db), {
            signature: `wrong_resource|${evidence.stepType ?? "-"}`, how_fixed: "taught", workflow_name: first.build!.workflow.name, client_name: first.clientName,
            problem: 'A step failed with "not found" or "not allowed" for the thing it points at, although the name in the build is the one the job asks for.',
            cause: "The thing is not among what the step's saved login can see: the login is connected to a different account or workspace, or the thing was not shared with it. No change to the workflow fixes that.",
            fix: "Read the real list through the step's login. If the thing is not in it, stop and tell the owner: check which account or workspace the login is connected to, or share the thing with it. Do not rename it in the workflow.",
          });
        } catch {
          /* not worth stopping for */
        }
        return end("needs_owner", `The test "${t.name}" needs you: ${entry.cause}`);
      }
      const done = fixes.get(t.name) ?? 0;
      if (done >= MAX_FIX_TRIES) {
        state.ownerSteps = [`The test "${t.name}" still does not pass after ${MAX_FIX_TRIES} fixes. The last run shows: ${evidenceText(evidence).split("\n")[0]}`, `Open the [TEST] workflow in n8n and look at run ${result.executionId} under "Executions", or give Kai your own instruction and rebuild.`];
        cant("fixes_exhausted", evidence.stepType);
        // Three attempts that did not work are not left as the job's build: Push and the package would carry them.
        const restored = backToBefore(t.name, `${MAX_FIX_TRIES} fixes for the test "${t.name}" did not make it pass, so the workflow is back as it was before them.`);
        if (restored) state.ownerSteps.push("The workflow in the office is back as it was before those fixes, so nothing unproven is pushed or packaged. The three attempts are in Kai's history.");
        return end("stopped", `Stopped: "${t.name}" still fails after ${MAX_FIX_TRIES} fixes.${restored ? " The workflow is back as it was before them." : ""} Everything that was tried is listed below.`);
      }
      const noMoney = over();
      if (noMoney) return end("paused", `${noMoney} The test "${t.name}" still fails: ${result.message}`);

      say("rosa", "thinking", `"${t.name}" did not pass. Reading run ${result.executionId} to find the real cause…`);
      const rosa = (await runAgent({
        db, jobId, streamer, publish: pub, doing: `Reading the failed run of "${t.name}"`,
        spec: DIAGNOSIS_SPEC, allowQuestion: false, evenWhenDone: true,
        input: diagnosisInput(db, jobId, evidence, t.payload, done + 1, state.tries, inv),
        // Rosa's newest output stays her test plan: the diagnosis is shown as text and kept in the loop's record.
        finalize: (d) => ({
          summary: `"${t.name}" failed at ${d.step ? `"${d.step}"` : "the workflow"}: ${d.cause}`.slice(0, 600),
          md: `# Why the test "${t.name}" did not pass (run ${result.executionId})\n\n${d.cause}\n\n**Who can fix it:** ${d.fixBy === "kai" ? "Kai" : d.fixBy === "owner" ? "you" : "nobody needs to: the sample data does not fit"}\n\n${d.fixForKai ? `**Fix for Kai:** ${d.fixForKai}\n\n` : ""}${d.ownerSteps.length ? `**What you must do:**\n${d.ownerSteps.map((s, i) => `${i + 1}. ${s}`).join("\n")}\n\n` : ""}${d.basedOn.length ? `**The facts this rests on:**\n${d.basedOn.map((b) => `- ${b}`).join("\n")}\n\n` : ""}## What the run showed\n${evidenceText(evidence)}\n${inv ? `\n## What the office checked at this step\n${investigationLines(inv).map((l) => `- ${l}`).join("\n") || "- Nothing more than the run."}\n` : ""}`,
          json: loadJobFiles(db, jobId).qa,
        }),
      })) as RunResult<Diagnosis>;
      if (rosa.kind !== "output") return end(rosa.kind === "paused" ? "paused" : "failed", rosa.kind === "question" ? rosa.question : rosa.message);
      const d = rosa.data;
      entry.cause = d.cause;
      entry.fixBy = d.fixBy;
      if (d.step) entry.step = d.step;
      // Something no rule of the office covers yet, in Rosa's own general words: onto the "Can't do yet" list.
      if (d.cannotYet) {
        const title = noteNew(db, d.cannotYet, evidence.stepType);
        if (title && !state.cantDo?.includes(title)) (state.cantDo ??= []).push(title);
      }

      if (d.fixBy === "owner") {
        state.ownerSteps = d.ownerSteps.length ? d.ownerSteps : [d.cause];
        try {
          addLessonOnce(ready(db), { signature: `${evidence.category}|${evidence.stepType ?? "-"}`, problem: d.lesson.problem, cause: d.lesson.cause, fix: d.lesson.fix, how_fixed: "taught", workflow_name: first.build!.workflow.name, client_name: first.clientName });
        } catch {
          /* not worth stopping for */
        }
        return end("needs_owner", `The test "${t.name}" needs you: ${d.cause}`);
      }
      if (d.fixBy === "test_data") {
        // The workflow is right and the sample data does not fit. That is never a pass: Rosa writes the data again
        // (once per go), and every test runs again with it.
        if (rewrites < 1) {
          say("rosa", "thinking", `The sample data of "${t.name}" does not fit a real run. Writing the tests' sample data again…`);
          const stoppedBy = await rosaRewrites({ test: t.name, cause: d.cause, dataFix: [d.dataFix, trigger.kind === "webhook" ? "" : await sampleRule()].filter(Boolean).join(" ") });
          if (stoppedBy) return stoppedBy;
          entry.fix = "Rosa wrote the tests' sample data again, with IDs that are fresh on every run.";
          mainTests.clear();
          setAside.clear();
          list = tests();
          index = 0;
          continue;
        }
        if (mainTests.has(t.name)) {
          state.ownerSteps = [
            `The main test "${t.name}" could not be run to its end, even with sample data written again. Rosa's reading of run ${result.executionId}: ${d.cause}`,
            d.dataFix ? `What the test needs: ${d.dataFix}` : "Look at that run in the [TEST] workflow in n8n, under Executions.",
            `Until this test reaches its end, the workflow's main purpose is not proven. Fix what stands in its way (for example leftover test records in the real place), then press "Test and fix" again.`,
          ];
          cant("test_data_unfit", evidence.stepType);
          return end("stopped", `Not passed: the main test "${t.name}" did not reach its end. ${d.cause}`);
        }
        entry.fix = "Nothing was changed: the workflow is right, the sample data of this test does not fit it.";
        setAside.add(t.name);
        cant("test_data_unfit", evidence.stepType);
        state.notTested.push(`The test "${t.name}" was set aside (not passed): ${d.cause}`);
        save();
        index++;
        continue;
      }

      // ---- Kai fixes the original build ----
      const noMoneyForKai = over();
      if (noMoneyForKai) return end("paused", `${noMoneyForKai} Rosa found the cause of "${t.name}", but Kai has not fixed it: ${d.cause}`);
      if (done === 0 && !beforeFixes.has(t.name)) {
        const now = snapshot(db, jobId);
        if (now) beforeFixes.set(t.name, now);
      }
      fixes.set(t.name, done + 1);
      const repair: InputExtra["repair"] = {
        // Kai gets the same facts as Rosa, with the real lists and the step's definition: he never has to guess a name or a setting.
        test: t.name, tryNo: done + 1, cause: d.cause, instruction: d.fixForKai || d.cause,
        evidence: [evidenceText(evidence), inv ? investigationBlock(inv, "builder") : ""].filter(Boolean).join("\n\n"),
        lessons: lessonLines(lessonsAbout(db, evidence)),
      };
      let stopped = await kai(`Fixing the build for "${t.name}" (fix ${done + 1} of ${MAX_FIX_TRIES})`, { repair });
      // Kai's own check of every step, as after any build of his. A table his fix declares is made first.
      for (let pass = 0; stopped.kind === "output"; pass++) {
        const notReady = tools ? await tablesReady() : [];
        if (notReady.length) {
          state.ownerSteps = notReady;
          return end("needs_owner", `Kai fixed the build, but the data tables it needs are not ready in your n8n: ${notReady.length} thing${notReady.length === 1 ? "" : "s"} only you can do.`, "kai");
        }
        const { report, runId } = await checkEveryStep(db, jobId, pub, tools);
        const fill = itemsForKai(report).length > 0 && pass < MAX_HANDOVER_PASSES;
        closeCheck(db, jobId, runId, report, !fill, pub);
        if (!fill) break;
        stopped = await kai(`Filling in what the check found (pass ${pass + 1})`, { handover: report });
      }
      if (stopped.kind !== "output") return end(stopped.kind === "paused" ? "paused" : "failed", stopped.kind === "question" ? stopped.question : stopped.message, "kai");
      const after = loadJobFiles(db, jobId).build!;
      const validation = validateWorkflows({ workflow: after.workflow, errorWorkflow: after.errorWorkflow }, loadCatalog());
      if (!validation.ok) {
        const bad = validation.checks.filter((c) => !c.passed).map((c) => c.label).join("; ");
        const restored = backToBefore(t.name, `Kai's fix for the test "${t.name}" did not pass the automatic checks, so the workflow is back as it was before it.`);
        state.ownerSteps = [`Kai's fix did not pass the office's automatic checks (${bad}), so it was not sent to n8n.${restored ? " The workflow in the office is back as it was before that fix." : ""} Give Kai an instruction with “Fix or change this job”, or press “Test and fix” again.`];
        return end("failed", `Kai's fix for "${t.name}" did not pass the automatic checks: ${bad}`, "kai");
      }
      entry.fix = after.summary;
      // The lesson belongs to the kind of step where the cause was (Rosa names it), not to the step where the test failed.
      const causeType = d.step ? (f.build!.workflow.nodes as Node[]).find((x) => x.name === d.step)?.type : undefined;
      pending.push({ evidence: causeType ? { ...evidence, stepType: causeType } : evidence, diagnosis: d, test: t.name });

      say("kai", "thinking", "The build is fixed. Updating the same [TEST] copy in n8n…");
      ({ id: copyId, copy } = await syncCopy());
      if (copy.todo.length) {
        state.ownerSteps = copy.todo;
        return end("needs_owner", `After Kai's fix the [TEST] copy needs you: ${copy.todo[0]}`);
      }
      // The fixed build must pass every test again, starting with the first; runs are free.
      mainTests.clear();
      setAside.clear();
      list = tests();
      index = 0;
    }

    // Passed means: every test of the last pass ran, and every main test reached its end in it.
    const lastPass = new Map<string, SelfFix["tries"][number]>();
    for (const x of state.tries) if (list.some((t) => t.name === x.test)) lastPass.set(x.test, x);
    const passedNow = list.filter((t) => lastPass.get(t.name)?.status === "pass").map((t) => t.name);
    const mainOpen = [...mainTests].filter((name) => !passedNow.includes(name));
    if (withData && mainTests.size === 0) {
      state.ownerSteps = ["Rosa's test plan has no main test (a happy path with sample data), so nothing proves the workflow's main purpose. Rebuild the job so she writes one."];
      return end("stopped", "Not passed: there is no main test to prove the workflow's main purpose.");
    }
    if (mainOpen.length) {
      state.ownerSteps = [`The main test${mainOpen.length === 1 ? "" : "s"} ${mainOpen.map((m) => `"${m}"`).join(", ")} did not reach the end.`];
      return end("stopped", `Not passed: the main test "${mainOpen[0]}" did not reach its end.`);
    }
    const fixCount = [...fixes.values()].reduce((a, b) => a + b, 0);
    const offCount = state.notTested.filter((x) => x.includes("switched off for the test")).length;
    // The finish line only applies the build these tests passed on.
    state.passedBuild = buildHash(loadJobFiles(db, jobId).build!);
    return end(
      "passed",
      (setAside.size === 0 ? `All ${passedNow.length} test${passedNow.length === 1 ? "" : "s"} pass in n8n` : `${passedNow.length} of ${list.length} tests pass in n8n, the main test among them`) +
        `${fixCount ? ` after ${fixCount} fix${fixCount === 1 ? "" : "es"} by Kai` : correctedBeforeTests ? " without a fix after a failed test" : " without a single fix"}.` +
        (correctedBeforeTests ? " Before the tests, Kai corrected what his check of every step found against your n8n." : "") +
        (setAside.size ? ` ${setAside.size} test${setAside.size === 1 ? " was" : "s were"} set aside because the sample data does not fit (listed below).` : "") +
        (offCount > 0 ? ` ${offCount} step${offCount === 1 ? " was" : "s were"} left off for safety and not tested (listed below).` : "") +
        (trigger.kind === "app" ? ` The trigger "${trigger.node.name}" was faked with sample data, so it is not tested: one test to do by hand is listed below.` : ""),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    state.ownerSteps = state.ownerSteps.length ? state.ownerSteps : [message];
    cant("unexpected_stop");
    return end("failed", `The loop stopped: ${message}`);
  } finally {
    release();
    writeJobLog(db, jobId);
    // The list in docs/PROGRESS.md is brought up to date with what this go met (only its own marked section; never fails).
    if (met.size > 0 || state.cantDo?.length) syncCantDoFile(db);
    pub({ type: "job", message: state.summary || "Test and fix stopped." });
  }
}
