import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FinalMessage, ModelStreamer, StreamRequest } from "@/lib/agents/llm";
import { loadJobFiles } from "@/lib/agents/team";
import { listCantDo } from "@/lib/cant-do";
import { createClient, createJob, getFlow, getJob, insertRun, listRuns, openDb, setFlow, updateJob, type DB } from "@/lib/db";
import { GENERATED_SECRET_STANDIN, checkHandover, renderHandoverMd, webhookUrl, withSecret } from "@/lib/handover/check";
import { useHandoverTools } from "@/lib/handover/run";
import { N8nError, type N8nClient, type N8nExecution, type N8nWorkflow, type N8nWorkflowInput } from "@/lib/n8n-client";
import { FinishError, buildHash, describeChange, finishJob, rollbackFinish } from "@/lib/self-fix/finish";
import { buildTested } from "@/lib/self-fix/proven";
import { gateDecision, holdJob, isRunning, runPipeline } from "@/lib/orchestrator";
import type { Build } from "@/lib/schemas/team";
import { comparisonsOf, evidenceText, explainRun } from "@/lib/self-fix/explain";
import { MAX_FIX_TRIES, RATE_LIMIT_WAITS_MS, SELF_FIX_LIMIT_USD, SELF_FIX_STEP_USD, SelfFixError, loopLimit, raiseLoopLimit, recoverInterruptedGo, answerAsk, fixedIds, needsAnswers, ownerOnly, prepareAsk, runSelfFix, selfFixReportMd } from "@/lib/self-fix/loop";
import { makeTestCopy, markTestPayload, readsOnly, stepRole, unsafeNodes, type TestChannel } from "@/lib/test-run";
import { SAMPLE_ARCHITECTURE, SAMPLE_BRIEF, SAMPLE_DOCS, SAMPLE_PROPOSAL, SAMPLE_QA_PASS, SAMPLE_REQUIREMENTS, SAMPLE_SECURITY } from "./fixtures";
import { BROKEN_BUILD, LISTS as LISTS_FOR_CHECK, LOGINS, fakeN8n, fixedBuild } from "./handover-fixtures";

/**
 * The self-fix loop: the [TEST] copy with real logins, what the owner is
 * asked once, reading a real run, Rosa's diagnosis, Kai's fix, the same copy
 * updated in place, the limits, and "only you can fix this".
 */

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-selffix-"));
  process.env.PROJECTS_DIR = tmp;
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  delete process.env.PROJECTS_DIR;
});
afterEach(() => useHandoverTools(undefined));

const OWNER = "owner@example.com";
const STEPS = ["Booking Webhook", "Only Discovery Calls", "Create Lead Page", "Post New Lead"];
const QA = {
  ...SAMPLE_QA_PASS,
  testCases: [
    { id: "T1", title: "New booking", kind: "happy_path", payloadFile: "happy-path.json", mustRunNodes: STEPS, steps: ["Send the sample booking"], expected: "A lead page and a Slack post" },
    { id: "T2", title: "Notion down", kind: "error_case", payloadFile: null, mustRunNodes: [], steps: ["Disconnect Notion"], expected: "The team is told" },
  ],
  payloads: [{ fileName: "happy-path.json", description: "A new booking", payload: { type: "discovery-call", name: "Jordan Lee", email: "jordan@example.com" } }],
};
const SLACK_TEST: TestChannel = { nodeType: "n8n-nodes-base.slack", param: "channelId", label: "social", value: { __rl: true, mode: "id", value: "C222", cachedResultName: "social" } };

/** The build whose filter still compares with a stand-in: every booking stops there. */
const brokenFilter = () => fixedBuild();
/** The same build after Kai's fix: the filter compares with the real slug. */
function goodBuild() {
  const b = fixedBuild();
  (b.workflow.nodes[1].parameters as { conditions: { conditions: Array<{ rightValue: string }> } }).conditions.conditions[0].rightValue = "discovery-call";
  b.summary = "Changed the filter to compare the event type with discovery-call.";
  b.uncertain = [];
  return b;
}

// ---------- a stand-in for n8n: workflows in memory, runs made by a script ----------

type Outcome = Record<string, Record<string, unknown> | "nothing" | { error: string }>;
function run(id: string, outcome: Outcome, status = "success"): N8nExecution {
  const runData: Record<string, unknown[]> = {};
  let failed: { message: string; node: { name: string } } | undefined;
  for (const [name, o] of Object.entries(outcome)) {
    if (o === "nothing") runData[name] = [{ data: { main: [[]] } }];
    else if ("error" in o && typeof o.error === "string" && Object.keys(o).length === 1) {
      runData[name] = [{ error: { message: o.error } }];
      failed = { message: o.error, node: { name } };
    } else runData[name] = [{ data: { main: [[{ json: o }]] } }];
  }
  return { id, status: failed ? "error" : status, startedAt: new Date().toISOString(), data: { resultData: { ...(failed ? { error: failed } : {}), lastNodeExecuted: Object.keys(outcome).at(-1), runData } } } as N8nExecution;
}
const ALL_RAN: Outcome = { "Booking Webhook": { body: { type: "discovery-call" } }, "Only Discovery Calls": { body: { type: "discovery-call" } }, "Create Lead Page": { id: "page-1" }, "Post New Lead": { ok: true } };
const STOPS_AT_FILTER: Outcome = { "Booking Webhook": { body: { type: "discovery-call", name: "[TEST] Jordan Lee" } }, "Only Discovery Calls": "nothing" };

function fakeOffice(script: (n: number, wf: N8nWorkflow) => Outcome) {
  const workflows = new Map<string, N8nWorkflow>();
  const runs = new Map<string, N8nExecution>();
  const log = { created: [] as string[], updated: [] as string[], deleted: [] as string[], started: [] as Array<Record<string, unknown>>, realUpdates: [] as Array<{ id: string; publishIfActive: boolean }> };
  let ids = 0;
  const client = {
    baseUrl: "https://n8n.example.test",
    workflowUrl: (id: string) => `https://n8n.example.test/workflow/${id}`,
    listCredentials: async () => LOGINS,
    createWorkflow: async (wf: N8nWorkflowInput) => {
      const id = `t${++ids}`;
      workflows.set(id, { ...structuredClone(wf), id, active: false, activeVersionId: null, versionId: `v${id}` });
      log.created.push(id);
      return workflows.get(id)!;
    },
    getWorkflow: async (id: string) => {
      const wf = workflows.get(id);
      if (!wf) throw new N8nError("n8n could not find that (HTTP 404).", 404);
      return structuredClone(wf);
    },
    // The one function that changes a real workflow (the finish line, after a backup).
    updateWorkflow: async (id: string, wf: N8nWorkflow, opts: { publishIfActive: boolean }) => {
      const current = workflows.get(id);
      if (!current) throw new N8nError("n8n could not find that (HTTP 404).", 404);
      const saved = { ...structuredClone(wf), id, active: current.active, activeVersionId: current.activeVersionId, versionId: `v${++ids}` } as N8nWorkflow;
      workflows.set(id, saved);
      log.realUpdates.push({ id, publishIfActive: opts.publishIfActive });
      return saved;
    },
    updateTestWorkflow: async (id: string, wf: N8nWorkflowInput) => {
      const current = workflows.get(id);
      if (!current || !current.name.startsWith("[TEST]") || current.active) throw new Error("Refused to change");
      workflows.set(id, { ...structuredClone(wf), id, active: false, activeVersionId: null });
      log.updated.push(id);
      return workflows.get(id)!;
    },
    deleteTestWorkflow: async (id: string) => (log.deleted.push(id), workflows.delete(id)),
    getExecution: async (id: string) => runs.get(id)!,
  } as unknown as N8nClient;
  const mcp = {
    callTool: async (name: string, args: Record<string, unknown>) => {
      if (name !== "execute_workflow") throw new Error(`unexpected tool ${name}`);
      log.started.push(args);
      const id = String(100 + log.started.length);
      runs.set(id, run(id, script(log.started.length, workflows.get(String(args.workflowId))!)));
      return { executionId: id };
    },
  };
  return { client, mcp, workflows, log };
}

let n = 0;
function fakeModel(queues: Record<string, unknown[]>) {
  const requests: Array<StreamRequest & { tool: string }> = [];
  const streamer: ModelStreamer = {
    async stream(req) {
      const tool = req.tools[0]?.name ?? "chat";
      requests.push({ ...structuredClone({ ...req, signal: undefined }), tool });
      if (!queues[tool]?.length) throw new Error(`fake model: nothing queued for ${tool}`);
      return {
        id: `msg_${++n}`, type: "message", role: "assistant", model: req.model,
        content: [{ type: "tool_use", id: `toolu_${++n}`, name: tool, input: queues[tool].shift() }],
        stop_reason: "tool_use", stop_sequence: null,
        usage: { input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      } as unknown as FinalMessage;
    },
  };
  return { streamer, requests };
}
const diagnosis = (over: Record<string, unknown> = {}) => ({
  summary: "The filter compared the event type with a stand-in, so nothing passed.",
  step: "Only Discovery Calls",
  cause: 'The step "Only Discovery Calls" received the event type "discovery-call" and compared it with "REPLACE_WITH_EVENT_SLUG", so it let nothing through.',
  fixBy: "kai", fixForKai: 'In "Only Discovery Calls", compare the event type with "discovery-call".', ownerSteps: [],
  lesson: { problem: "A filter let nothing through although the data looked right.", cause: "It compared a field with a stand-in that was never filled in.", fix: "Check every comparison's right side for a stand-in before testing." },
  ...over,
});

/** A finished job with a build, a test plan, and the owner's answers about tests. */
function doneJob(db: DB, build: unknown = brokenFilter(), answered = true) {
  const client = createClient(db, `Loop Cafe ${++n}`);
  const job = createJob(db, client.id, SAMPLE_BRIEF.jobTitle);
  const add = (agent: string, json: unknown) => insertRun(db, { job_id: job.id, agent_id: agent, status: "done", output_json: JSON.stringify(json), finished_at: new Date().toISOString() });
  add("maya", SAMPLE_BRIEF);
  add("arjun", SAMPLE_REQUIREMENTS);
  add("lena", SAMPLE_ARCHITECTURE);
  add("kai", build);
  add("rosa", QA);
  updateJob(db, job.id, { stage: "done", status: "done" });
  if (answered) {
    const flow = getFlow(db, job.id);
    flow.testAsk = { askedAt: "x", writes: [], messages: [] };
    flow.testSetup = { answeredAt: "x", allowWrites: true, testChannels: [SLACK_TEST] };
    setFlow(db, job.id, flow);
  }
  return job;
}
const deps = (o: ReturnType<typeof fakeOffice>, extra: Record<string, unknown> = {}) => ({ client: o.client, mcp: o.mcp, ownerEmail: OWNER, sheet: null, tools: null, sleep: async () => {}, waitTries: 2, ...extra });

describe("reading a real run", () => {
  const wf = brokenFilter().workflow as unknown as N8nWorkflowInput;
  const failed = { test: "happy-path.json", status: "fail" as const, executionId: "101", failedNode: "Create Lead Page", nodesRun: ["Booking Webhook", "Only Discovery Calls"], message: 'No errors, but the happy path did not complete: "Create Lead Page" did not run.' };

  it("finds where the data stopped, what that step received, and each comparison with the value it really compared", () => {
    const hook = structuredClone(wf);
    (hook.nodes[1].parameters as { conditions: { conditions: Array<Record<string, unknown>> } }).conditions.conditions[0].leftValue = "={{ $json.body.type }}";
    const e = explainRun(hook, run("101", STOPS_AT_FILTER), failed, STEPS);
    expect(e.kind).toBe("stopped_early");
    expect(e.step).toBe("Only Discovery Calls");
    expect(e.stepType).toBe("n8n-nodes-base.filter");
    expect(e.notRun).toEqual(["Create Lead Page", "Post New Lead"]);
    expect(e.received).toEqual({ body: { type: "discovery-call", name: "[TEST] Jordan Lee" } });
    expect(e.compared).toEqual([{ left: "={{ $json.body.type }}", leftValue: "discovery-call", operator: "string equals", right: "REPLACE_WITH_EVENT_SLUG" }]);
    const text = evidenceText(e);
    expect(text).toContain('the data stopped at "Only Discovery Calls"');
    expect(text).toContain('(in this run: "discovery-call") [string equals] with "REPLACE_WITH_EVENT_SLUG"');
    expect(e.error).toBeNull();
  });

  it("gives the exact error, the step's login and the kind of error when a step failed", () => {
    const ex = run("102", { "Booking Webhook": { body: {} }, "Only Discovery Calls": { body: {} }, "Create Lead Page": { id: "p" }, "Post New Lead": { error: 'Slack error response: "channel_not_found"' } });
    const e = explainRun(wf, ex, { ...failed, failedNode: "Post New Lead", message: "Failed" }, STEPS);
    expect(e).toMatchObject({ kind: "error", step: "Post New Lead", category: "wrong_resource", login: "Slack account" });
    expect(e.error).toContain("channel_not_found");
    expect(e.received).toEqual({ id: "p" });
    expect(evidenceText(e)).toContain('signs in with the saved login "Slack account"');
  });

  it("masks personal details in what it shows", () => {
    const ex = run("103", { "Booking Webhook": { body: { email: "jordan.lee@gmail.com", phone: "+61 412 345 678" } }, "Only Discovery Calls": "nothing" });
    expect(JSON.stringify(explainRun(wf, ex, failed, STEPS).received)).not.toContain("jordan.lee@gmail.com");
  });

  it("reads comparisons inside a Switch's rules, and says when a value is not in the item", () => {
    const node = { name: "Route", type: "n8n-nodes-base.switch", parameters: { rules: { values: [{ conditions: { conditions: [{ leftValue: "={{ $json.event }}", rightValue: "CREATED", operator: { type: "string", operation: "equals" } }] } }] } } };
    expect(comparisonsOf(node, { other: 1 })).toEqual([{ left: "={{ $json.event }}", leftValue: "(not in the item)", operator: "string equals", right: "CREATED" }]);
    // An expression that is more than one field is shown as written, without a guessed value.
    const mixed = { name: "F", type: "n8n-nodes-base.filter", parameters: { conditions: { conditions: [{ leftValue: "={{ $json.a + $json.b }}", rightValue: 2, operator: { type: "number", operation: "gt" } }] } } };
    expect(comparisonsOf(mixed, { a: 1, b: 2 })[0]).not.toHaveProperty("leftValue");
  });
});

describe("only you can fix this", () => {
  const base = { test: "t", verdict: "", executionId: "1", step: "Post New Lead", stepType: "n8n-nodes-base.slack", kind: "error" as const, received: null, compared: [], settings: null, login: "Slack account", notRun: [], nodesRun: [] };
  it("knows a sign-in, a permission and a usage limit without asking an AI, and gives the clicks", () => {
    const signIn = ownerOnly({ ...base, error: "invalid_auth", category: "credentials" })!;
    expect(signIn.join(" ")).toContain('"Credentials", open "Slack account"');
    expect(signIn.join(" ")).toContain("right account or workspace");
    expect(ownerOnly({ ...base, error: "not_in_channel", category: "access" })!.join(" ")).toContain("share that item");
    expect(ownerOnly({ ...base, error: "429", category: "quota" })!.join(" ")).toContain("usage limit");
  });
  it("leaves everything else to Rosa", () => {
    expect(ownerOnly({ ...base, error: "channel_not_found", category: "wrong_resource" })).toBeNull();
    expect(ownerOnly({ ...base, error: null, category: "unknown", kind: "stopped_early" })).toBeNull();
  });
});

describe("the [TEST] copy the office runs by itself", () => {
  const wf = () => fixedBuild().workflow as unknown as N8nWorkflowInput;
  const node = (c: { workflow: N8nWorkflowInput }, name: string) => c.workflow.nodes.find((x) => x.name === name) as Record<string, any>;

  it("keeps the owner's real logins, lets the office start it, and points message steps at the test channel", () => {
    const c = makeTestCopy(wf(), OWNER, "abc", { credentials: LOGINS, auto: { allowWrites: true, testChannels: [SLACK_TEST] } });
    expect(c.workflow.name).toBe("[TEST] Sample: bookings to Notion and Slack");
    expect(c.workflow.settings).toMatchObject({ availableInMCP: true });
    expect(c.webhookPath).toBe("ai-office-test-abc");
    expect(node(c, "Create Lead Page").credentials).toEqual({ notionApi: { id: "cred-notion", name: "Notion account" } });
    expect(node(c, "Create Lead Page").disabled).toBeUndefined();
    expect(node(c, "Post New Lead").parameters.channelId).toEqual(SLACK_TEST.value);
    expect(node(c, "Post New Lead").disabled).toBeUndefined();
    expect(c.todo).toEqual([]);
    expect(c.switchedOff).toEqual([]);
    expect(c.changes.join(" ")).toContain('sends to your test channel "social"');
    expect(c.changes.join(" ")).toContain("writes into the real place (test data only, marked [TEST])");
    // Still safe to run, and only while the message step points at the test channel.
    expect(unsafeNodes(c.workflow, OWNER, { testChannels: [SLACK_TEST] })).toEqual([]);
    expect(unsafeNodes(c.workflow, OWNER)).toEqual(['"Post New Lead" (messaging node) is switched on.']);
    node(c, "Post New Lead").parameters.channelId = { __rl: true, mode: "name", value: "all-new-leads" };
    expect(unsafeNodes(c.workflow, OWNER, { testChannels: [SLACK_TEST] })).toEqual(['"Post New Lead" (messaging node) does not point at your test channel "social".']);
  });

  it("leaves steps off when the owner gave no test channel or did not allow test records", () => {
    const c = makeTestCopy(wf(), OWNER, "abc", { credentials: LOGINS, auto: { allowWrites: false, testChannels: [] } });
    expect(c.switchedOff.sort()).toEqual(["Create Lead Page", "Post New Lead"]);
    expect(node(c, "Create Lead Page").disabled).toBe(true);
    expect(c.changes.join(" ")).toContain("test records were not allowed for this job");
  });

  it("does not trust a login the owner's n8n does not have", () => {
    const b = wf();
    (b.nodes[2] as Record<string, unknown>).credentials = { notionApi: { id: "made-up", name: "Notion (client)" } };
    const c = makeTestCopy(b, OWNER, "abc", { credentials: LOGINS, auto: { allowWrites: true, testChannels: [SLACK_TEST] } });
    expect(node(c, "Create Lead Page").credentials).toBeUndefined();
    expect(c.todo.join(" ")).toContain("Create Lead Page");
  });

  it("is unchanged for testing by hand", () => {
    const c = makeTestCopy(wf(), OWNER, "abc", { credentials: LOGINS });
    expect((c.workflow.settings as Record<string, unknown>).availableInMCP).toBeUndefined();
    expect(node(c, "Post New Lead").disabled).toBe(true);
    expect(node(c, "Create Lead Page").credentials).toBeUndefined();
  });

  it("tells reading from writing by the operation's name, for any app", () => {
    for (const op of ["get", "getAll", "search", "read", "lookup", "list"]) expect(readsOnly({ parameters: { operation: op } }), op).toBe(true);
    for (const op of ["create", "update", "append", "delete", "post", "send", "upsert", ""]) expect(readsOnly({ parameters: { operation: op } }), op).toBe(false);
    expect(stepRole({ type: "n8n-nodes-base.slack", parameters: {} })).toBe("message");
    expect(stepRole({ type: "n8n-nodes-base.notion", parameters: { operation: "create" } })).toBe("other");
    expect(stepRole({ type: "n8n-nodes-base.httpRequest", parameters: { method: "POST" } })).toBe("http_write");
    expect(stepRole({ type: "n8n-nodes-base.googleSheets", parameters: {} })).toBe("sheet");
  });

  it("marks the person or company in sample data as a test, and nothing the workflow may compare", () => {
    const marked = markTestPayload({ triggerEvent: "BOOKING_CREATED", payload: { type: "discovery-call", title: "Discovery call", eventType: { name: "Discovery call" }, attendees: [{ name: "Jordan Lee", email: "jordan@example.com" }], responses: { company: "Acme" } }, name: "[TEST] Already" });
    expect(marked).toEqual({ triggerEvent: "BOOKING_CREATED", payload: { type: "discovery-call", title: "Discovery call", eventType: { name: "Discovery call" }, attendees: [{ name: "[TEST] Jordan Lee", email: "jordan@example.com" }], responses: { company: "[TEST] Acme" } }, name: "[TEST] Already" });
  });
});

describe("asked once per job", () => {
  it("finds the steps that would write and the real channels a message step could use instead", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, fixedBuild(), false);
    const n8n = fakeN8n();
    const ask = await prepareAsk(db, job.id, n8n.tools);
    expect(ask.writes).toEqual([{ step: "Create Lead Page", app: "Notion" }]);
    expect(ask.messages).toEqual([{ nodeType: "n8n-nodes-base.slack", app: "Slack", steps: ["Post New Lead"], param: "channelId", login: "Slack account", choices: [{ name: "all-new-leads", value: "C111" }, { name: "social", value: "C222" }], mode: "id" }]);
    expect(n8n.asked.lookups[0]).toMatchObject({ methodName: "getChannels", credentialId: "cred-slack" });
    expect(needsAnswers(getFlow(db, job.id))).toBe(true);

    await expect(runSelfFix(db, job.id, fakeModel({}).streamer, deps(fakeOffice(() => ALL_RAN)))).rejects.toThrow(/Answer the two questions/);

    expect(() => answerAsk(db, job.id, { allowWrites: true, channels: { "n8n-nodes-base.slack": "C999" } })).toThrow(/not in the list/);
    const setup = answerAsk(db, job.id, { allowWrites: true, channels: { "n8n-nodes-base.slack": "C222" } });
    expect(setup.testChannels).toEqual([SLACK_TEST]);
    expect(needsAnswers(getFlow(db, job.id))).toBe(false);
  });

  it("leaves message steps off when the owner names no channel or n8n cannot be asked, and asks nothing when there is nothing to ask", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, fixedBuild(), false);
    const ask = await prepareAsk(db, job.id, null);
    expect(ask.messages[0]).toMatchObject({ param: null, choices: [] });
    expect(answerAsk(db, job.id, { allowWrites: false, channels: { "n8n-nodes-base.slack": null } })).toMatchObject({ allowWrites: false, testChannels: [] });

    const plain = fixedBuild();
    plain.workflow.nodes = plain.workflow.nodes.filter((x) => !["Create Lead Page", "Post New Lead"].includes(x.name));
    plain.workflow.connections = { "Booking Webhook": plain.workflow.connections["Booking Webhook"] } as typeof plain.workflow.connections;
    const other = doneJob(db, plain, false);
    await prepareAsk(db, other.id, null);
    expect(needsAnswers(getFlow(db, other.id))).toBe(false);
  });
});

describe("the self-fix loop", () => {
  it("runs the tests by itself and is done without a single paid call when they pass", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    const office = fakeOffice(() => ALL_RAN);
    const m = fakeModel({});
    const state = await runSelfFix(db, job.id, m.streamer, deps(office));

    expect(state).toMatchObject({ status: "passed", spentUsd: 0, limitUsd: SELF_FIX_LIMIT_USD });
    expect(state.summary).toBe("All 1 test pass in n8n without a single fix.");
    expect(m.requests).toHaveLength(0);
    expect(office.log.created).toEqual(["t1"]);
    // The run was started by the office, as a manual run of the [TEST] copy, with the sample data marked as a test.
    expect(office.log.started[0]).toMatchObject({ workflowId: "t1", executionMode: "manual", triggerNodeName: "Booking Webhook" });
    expect((office.log.started[0].inputs as any).webhookData.body).toEqual({ type: "discovery-call", name: "[TEST] Jordan Lee", email: "jordan@example.com" });
    expect((office.log.started[0].inputs as any).webhookData.query).toEqual({ aiOfficeClear: "1" });
    expect(getFlow(db, job.id).testRun).toMatchObject({ workflowId: "t1", auto: true, results: { "happy-path.json": { status: "pass" } } });
    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });
    expect(isRunning(job.id)).toBe(false);
  });

  it("reads the failed run, has Kai fix the original build, updates the SAME copy in place and runs the test again", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db);
    // The copy lets the booking through once its filter compares with the real slug.
    const office = fakeOffice((_n, wf) => (JSON.stringify(wf.nodes).includes("REPLACE_WITH_EVENT_SLUG") ? STOPS_AT_FILTER : ALL_RAN));
    const m = fakeModel({ submit_diagnosis: [diagnosis()], submit_workflow: [goodBuild()] });
    const state = await runSelfFix(db, job.id, m.streamer, deps(office));

    expect(state.status).toBe("passed");
    expect(state.summary).toBe("All 1 test pass in n8n after 1 fix by Kai.");
    expect(state.tries.map((t) => `${t.run}:${t.status}`)).toEqual(["1:fail", "2:pass"]);
    expect(state.tries[0]).toMatchObject({ step: "Only Discovery Calls", fixBy: "kai", fix: "Changed the filter to compare the event type with discovery-call." });
    expect(state.tries[0].cause).toContain("REPLACE_WITH_EVENT_SLUG");
    expect(state.tries[0].evidence).toContain('the data stopped at "Only Discovery Calls"');

    // One copy, changed in place: never a second one, never a delete.
    expect(office.log).toMatchObject({ created: ["t1"], updated: ["t1"], deleted: [] });
    expect(JSON.stringify(office.workflows.get("t1")!.nodes)).toContain("discovery-call");
    expect(office.workflows.get("t1")!.name.startsWith("[TEST]")).toBe(true);

    // Rosa was given the evidence of the real run; Kai was given her finding and his previous build.
    expect(m.requests.map((r) => r.tool)).toEqual(["submit_diagnosis", "submit_workflow"]);
    const rosa = String(m.requests[0].messages[0].content);
    expect(rosa).toContain("The evidence from run 101");
    expect(rosa).toContain('the data stopped at "Only Discovery Calls"');
    expect(rosa).toContain("Steps the test needed that never ran: Create Lead Page, Post New Lead");
    expect(rosa).toContain("[TEST] Jordan Lee");
    const kai = String(m.requests[1].messages[0].content);
    expect(kai).toContain('A real test run in n8n did not pass (test "happy-path.json", fix 1)');
    expect(kai).toContain('In "Only Discovery Calls", compare the event type with "discovery-call".');
    expect(kai).toContain("your previous workflow.json");

    // The fix is in the job's build, Kai's own check ran on it, and Rosa's newest output is still her test plan.
    const files = loadJobFiles(db, job.id);
    expect(JSON.stringify(files.build!.workflow)).not.toContain("REPLACE_WITH_EVENT_SLUG");
    expect(files.qa!.payloads[0].fileName).toBe("happy-path.json");
    expect(listRuns(db, job.id).filter((r) => r.agent_id === "kai").map((r) => r.summary)).toContain("Checked all 4 steps (your n8n was not asked): Nothing is left for you.");
    // The cost is counted, and what was learned is kept for any app.
    expect(state.spentUsd).toBeCloseTo(0.014, 6);
    const lessons = db.prepare("SELECT * FROM hana_lessons").all() as Array<Record<string, string>>;
    expect(lessons).toHaveLength(1);
    expect(lessons[0]).toMatchObject({ how_fixed: "fixed_by_office", node_type: "n8n-nodes-base.filter", cause: "It compared a field with a stand-in that was never filled in." });
    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });
  });

  it("stops at once, without a paid call, when only the owner can fix it", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    const office = fakeOffice(() => ({ ...ALL_RAN, "Post New Lead": { error: "invalid_auth" } }));
    const m = fakeModel({});
    const state = await runSelfFix(db, job.id, m.streamer, deps(office));
    expect(state.status).toBe("needs_owner");
    expect(m.requests).toHaveLength(0);
    expect(state.ownerSteps.join(" ")).toContain('"Credentials", open "Slack account"');
    expect(state.tries[0]).toMatchObject({ fixBy: "owner", step: "Post New Lead" });
    expect(office.log.updated).toEqual([]);
  });

  it("stops with Rosa's exact clicks when she finds that a person must act, and Kai is not asked", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db);
    const office = fakeOffice(() => STOPS_AT_FILTER);
    const m = fakeModel({ submit_diagnosis: [diagnosis({ fixBy: "owner", fixForKai: "", ownerSteps: ['In n8n: open the workflow, double-click "Only Discovery Calls", and put your event slug in place of REPLACE_WITH_EVENT_SLUG.'] })] });
    const state = await runSelfFix(db, job.id, m.streamer, deps(office));
    expect(state.status).toBe("needs_owner");
    expect(state.ownerSteps).toEqual(['In n8n: open the workflow, double-click "Only Discovery Calls", and put your event slug in place of REPLACE_WITH_EVENT_SLUG.']);
    expect(m.requests.map((r) => r.tool)).toEqual(["submit_diagnosis"]);
    expect((db.prepare("SELECT how_fixed FROM hana_lessons").all() as Array<{ how_fixed: string }>)[0].how_fixed).toBe("taught");
  });

  it(`gives up on a test after ${MAX_FIX_TRIES} fixes and shows everything that was tried`, async () => {
    const db = openDb(":memory:");
    const job = doneJob(db);
    const office = fakeOffice(() => STOPS_AT_FILTER); // no fix helps
    const m = fakeModel({ submit_diagnosis: [diagnosis(), diagnosis(), diagnosis()], submit_workflow: [brokenFilter(), brokenFilter(), brokenFilter()] });
    const state = await runSelfFix(db, job.id, m.streamer, deps(office));
    expect(state.status).toBe("stopped");
    expect(state.summary).toContain(`still fails after ${MAX_FIX_TRIES} fixes`);
    expect(state.tries).toHaveLength(MAX_FIX_TRIES + 1);
    expect(state.tries.filter((t) => t.cause)).toHaveLength(MAX_FIX_TRIES);
    expect(m.requests.filter((r) => r.tool === "submit_workflow")).toHaveLength(MAX_FIX_TRIES);
    expect(office.log.created).toEqual(["t1"]);
    // Earlier tries are told to Rosa, so she does not repeat herself.
    expect(String(m.requests.filter((r) => r.tool === "submit_diagnosis")[1].messages[0].content)).toContain("Already tried for this test");
  });

  it("stops at its own cost limit, and remembers what it has spent on the job", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db);
    const office = fakeOffice(() => STOPS_AT_FILTER);
    const m = fakeModel({ submit_diagnosis: [diagnosis()] });
    const state = await runSelfFix(db, job.id, m.streamer, deps(office, { limitUsd: 0.005 }));
    expect(state.status).toBe("paused");
    expect(state.summary).toContain("reached its own cost limit");
    expect(state.summary).toContain("Kai has not fixed it");
    expect(m.requests.map((r) => r.tool)).toEqual(["submit_diagnosis"]);
    // A second go starts from what was already spent, and does not even ask Rosa.
    const again = await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office, { limitUsd: 0.005 }));
    expect(again).toMatchObject({ status: "paused", spentUsd: state.spentUsd });
  });

  // ---- sample data that does not fit a real run (found in the first real go, 2026-11-15) ----
  const usedId = diagnosis({ fixBy: "test_data", fixForKai: "", cause: 'The booking ID "test-uid-001" was already in the database, so the workflow rightly treated the booking as already recorded.', dataFix: "The booking ID must be one the database has never seen." });
  /** Rosa's test plan with fresh IDs, and a second test that builds on the first. */
  const QA_FRESH = {
    ...QA,
    testCases: [QA.testCases[0], { id: "T3", title: "Cancel it", kind: "edge_case", payloadFile: "cancelled.json", mustRunNodes: [], steps: ["Send the cancellation"], expected: "Status is Cancelled" }, QA.testCases[1]],
    payloads: [
      { fileName: "happy-path.json", description: "A new booking", payload: { type: "discovery-call", uid: "test-{{RUN}}-001", name: "[TEST] Jordan Lee" } },
      { fileName: "cancelled.json", description: "That booking is cancelled", payload: { type: "discovery-call", event: "CANCELLED", uid: "test-{{RUN}}-001", name: "[TEST] Jordan Lee" } },
    ],
  };
  const uidOf = (started: Record<string, unknown>) => String((started.inputs as any).webhookData.body.uid);
  /** The real place remembers every ID it was sent: a booking with a known ID is "already recorded" and stops early. */
  function officeThatRemembers(known: string[] = ["test-uid-001"]) {
    const seen = new Set(known);
    const office: ReturnType<typeof fakeOffice> = fakeOffice((count) => {
      const body = (office.log.started[count - 1].inputs as any).webhookData.body as { uid?: string; event?: string };
      if (body.event === "CANCELLED") return seen.has(String(body.uid)) ? ALL_RAN : STOPS_AT_FILTER;
      if (seen.has(String(body.uid))) return STOPS_AT_FILTER;
      seen.add(String(body.uid));
      return ALL_RAN;
    });
    return office;
  }
  const withUid = () => {
    const qa = structuredClone(QA);
    (qa.payloads[0].payload as Record<string, unknown>).uid = "test-uid-001";
    return qa;
  };

  it("has Rosa write old sample data again BEFORE the first test when its IDs are the same on every run (once per job)", async () => {
    expect(fixedIds([{ fileName: "a.json", payload: { payload: { uid: "test-uid-001", rescheduleUid: "x-1", booking_id: "b-9", orderNumber: "1001", attendees: [{ id: "p1", email: "a@example.com" }] }, paid: "yes", valid: "true", android: "x", eventTypeId: 12, fresh: { uid: "t-{{RUN}}-1" } } }]).map((f) => f.path))
      .toEqual(["payload.uid", "payload.rescheduleUid", "payload.booking_id", "payload.orderNumber", "payload.attendees[0].id"]);

    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    insertRun(db, { job_id: job.id, agent_id: "rosa", status: "done", output_json: JSON.stringify(withUid()), finished_at: new Date().toISOString() });
    const office = officeThatRemembers(); // "test-uid-001" is already in the real place
    const m = fakeModel({ submit_qa: [QA_FRESH] });
    const state = await runSelfFix(db, job.id, m.streamer, deps(office));
    expect(state.status).toBe("passed");
    expect(m.requests.map((r) => r.tool)).toEqual(["submit_qa"]); // no test had to fail first
    expect(String(m.requests[0].messages[0].content)).toContain('happy-path.json: uid = "test-uid-001"');
    expect(office.log.started.map(uidOf).every((id) => /^test-[a-z0-9]{8,}-001$/.test(id))).toBe(true);
    expect(getFlow(db, job.id).freshIdsChecked).toBe(true);
    // The next go does not ask her again.
    const next = fakeModel({});
    expect((await runSelfFix(db, job.id, next.streamer, deps(office))).status).toBe("passed");
    expect(next.requests).toHaveLength(0);
  });

  it("never counts a main test that did not reach its end: Rosa writes the sample data again with fresh IDs, and it runs again", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    insertRun(db, { job_id: job.id, agent_id: "rosa", status: "done", output_json: JSON.stringify(withUid()), finished_at: new Date().toISOString() });
    // The sample data was already looked at once for this job, so nothing is written again up front.
    const checked = getFlow(db, job.id);
    checked.freshIdsChecked = true;
    setFlow(db, job.id, checked);
    const office = officeThatRemembers();
    const m = fakeModel({ submit_diagnosis: [usedId], submit_qa: [QA_FRESH] });
    const state = await runSelfFix(db, job.id, m.streamer, deps(office));

    expect(state.status).toBe("passed");
    expect(state.summary).toBe("All 2 tests pass in n8n without a single fix.");
    expect(state.tries.map((t) => `${t.test}:${t.status}`)).toEqual(["happy-path.json:fail", "happy-path.json:pass", "cancelled.json:pass"]);
    expect(state.tries[0]).toMatchObject({ fixBy: "test_data", fix: "Rosa wrote the tests' sample data again, with IDs that are fresh on every run." });
    // Rosa was told why, and what the data must be instead. Kai was not asked: the build was right.
    expect(m.requests.map((r) => r.tool)).toEqual(["submit_diagnosis", "submit_qa"]);
    const rewrite = String(m.requests[1].messages[0].content);
    expect(rewrite).toContain("Your sample data did not fit a real run");
    expect(rewrite).toContain("The booking ID must be one the database has never seen.");
    expect(rewrite).toContain("{{RUN}}");
    // The IDs really sent: no marker left, fresh, and the same within one pass so the cancellation finds its booking.
    const sent = office.log.started.map(uidOf);
    expect(sent[0]).toBe("test-uid-001");
    expect(sent[1]).toMatch(/^test-[a-z0-9]{8,}-001$/);
    expect(sent[2]).toBe(sent[1]);
    expect(office.log.updated).toEqual([]);
    expect(loadJobFiles(db, job.id).qa!.payloads).toHaveLength(2);
  });

  it("runs the tests in exactly Rosa's order, so a main test can build on an earlier test that is not one (found in the third real go)", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    const ordered = {
      ...QA,
      testCases: [
        QA.testCases[0],
        { id: "T3", title: "Booking without a company", kind: "edge_case", payloadFile: "created-2.json", mustRunNodes: [], steps: ["Send it"], expected: "A page" },
        { id: "T4", title: "Cancel that booking", kind: "happy_path", payloadFile: "cancelled.json", mustRunNodes: STEPS, steps: ["Send it"], expected: "Cancelled" },
        QA.testCases[1],
      ],
      payloads: [
        { fileName: "happy-path.json", description: "A new booking", payload: { type: "discovery-call", uid: "test-{{RUN}}-001", name: "[TEST] Jordan Lee" } },
        { fileName: "created-2.json", description: "Another booking", payload: { type: "discovery-call", uid: "test-{{RUN}}-002", name: "[TEST] Sam Rivera" } },
        { fileName: "cancelled.json", description: "The second booking is cancelled", payload: { type: "discovery-call", event: "CANCELLED", uid: "test-{{RUN}}-002", name: "[TEST] Sam Rivera" } },
      ],
    };
    insertRun(db, { job_id: job.id, agent_id: "rosa", status: "done", output_json: JSON.stringify(ordered), finished_at: new Date().toISOString() });
    const office = officeThatRemembers([]);
    const state = await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office));
    expect(state.status).toBe("passed");
    expect(state.summary).toBe("All 3 tests pass in n8n without a single fix.");
    expect(state.tries.map((t) => t.test)).toEqual(["happy-path.json", "created-2.json", "cancelled.json"]);
    // The test sheet is cleared once, at the start of the pass, not before every main test.
    expect(office.log.started.map((s) => "aiOfficeClear" in (((s.inputs as any).webhookData.query ?? {}) as object))).toEqual([true, false, false]);
  });

  it("uses new IDs on every pass and on every go", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    insertRun(db, { job_id: job.id, agent_id: "rosa", status: "done", output_json: JSON.stringify(QA_FRESH), finished_at: new Date().toISOString() });
    const office = officeThatRemembers([]);
    const first = await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office));
    await new Promise((r) => setTimeout(r, 3));
    const second = await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office));
    expect([first.status, second.status]).toEqual(["passed", "passed"]);
    const sent = office.log.started.map(uidOf);
    expect(sent[0]).toBe(sent[1]); // one pass: the booking and its cancellation
    expect(sent[2]).toBe(sent[3]);
    expect(sent[2]).not.toBe(sent[0]); // the next go: IDs the real place has never seen
    expect(sent.join(" ")).not.toContain("{{RUN}}");
  });

  it("stops as NOT passed when the main test still cannot reach its end with new sample data", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    const office = fakeOffice(() => STOPS_AT_FILTER); // whatever is sent, the booking counts as already recorded
    const m = fakeModel({ submit_diagnosis: [usedId, usedId], submit_qa: [QA_FRESH] });
    const state = await runSelfFix(db, job.id, m.streamer, deps(office));
    expect(state.status).toBe("stopped");
    expect(state.summary).toContain('Not passed: the main test "happy-path.json" did not reach its end.');
    expect(state.ownerSteps.join(" ")).toContain("the workflow's main purpose is not proven");
    expect(m.requests.map((r) => r.tool)).toEqual(["submit_diagnosis", "submit_qa", "submit_diagnosis"]); // the data is written again once, not for ever
    expect(state.tries.filter((t) => t.status === "pass")).toEqual([]);
  });

  it("sets aside another test whose data still does not fit, says so, and passes only because the main test reached its end", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    insertRun(db, { job_id: job.id, agent_id: "rosa", status: "done", output_json: JSON.stringify(QA_FRESH), finished_at: new Date().toISOString() });
    // New bookings are recorded, but a cancellation never finds its booking.
    const office: ReturnType<typeof fakeOffice> = fakeOffice((count) => ((office.log.started[count - 1].inputs as any).webhookData.body.event === "CANCELLED" ? { "Booking Webhook": { body: {} }, "Only Discovery Calls": { error: "The cancellation has no matching booking" } } : ALL_RAN));
    const notMine = diagnosis({ fixBy: "test_data", fixForKai: "", step: "Only Discovery Calls", cause: "The cancellation names a booking that is not there." });
    const m = fakeModel({ submit_diagnosis: [notMine, notMine], submit_qa: [QA_FRESH] });
    const state = await runSelfFix(db, job.id, m.streamer, deps(office));
    expect(state.status).toBe("passed");
    expect(state.summary).toBe("1 of 2 tests pass in n8n, the main test among them without a single fix. 1 test was set aside because the sample data does not fit (listed below).");
    expect(state.notTested.join(" ")).toContain('The test "cancelled.json" was set aside (not passed)');
  });

  it("does not pass a job whose test plan has no main test", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    const noMain = { ...QA, testCases: [{ ...QA.testCases[0], kind: "edge_case" }, QA.testCases[1]], payloads: [{ ...QA.payloads[0], fileName: "edge.json" }] };
    noMain.testCases[0].payloadFile = "edge.json";
    insertRun(db, { job_id: job.id, agent_id: "rosa", status: "done", output_json: JSON.stringify(noMain), finished_at: new Date().toISOString() });
    const state = await runSelfFix(db, job.id, fakeModel({}).streamer, deps(fakeOffice(() => ALL_RAN)));
    expect(state.status).toBe("stopped");
    expect(state.summary).toBe("Not passed: there is no main test to prove the workflow's main purpose.");
  });

  it("does not require a step that was left off for safety, and lists it as not tested", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    const flow = getFlow(db, job.id);
    flow.testSetup = { answeredAt: "x", allowWrites: false, testChannels: [] };
    setFlow(db, job.id, flow);
    // With both steps off, only the webhook and the filter run.
    const office = fakeOffice(() => ({ "Booking Webhook": { body: { type: "discovery-call" } }, "Only Discovery Calls": { body: { type: "discovery-call" } } }));
    const state = await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office));
    expect(state.status).toBe("passed");
    expect(state.notTested).toHaveLength(2);
    expect(state.summary).toBe("All 1 test pass in n8n without a single fix. 2 steps were left off for safety and not tested (listed below).");
    expect(getFlow(db, job.id).testRun!.switchedOff!.sort()).toEqual(["Create Lead Page", "Post New Lead"]);
  });

  it("replaces a copy made for testing by hand, and refuses a job that is not finished", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    const flow = getFlow(db, job.id);
    flow.testRun = { workflowId: "old-manual", url: "u", trigger: "webhook", webhookPath: "ai-office-test-old", httpMethod: "POST", changes: [], createdAt: "x", results: {} };
    setFlow(db, job.id, flow);
    const office = fakeOffice(() => ALL_RAN);
    await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office));
    expect(office.log.deleted).toEqual(["old-manual"]);
    expect(getFlow(db, job.id).testRun!.workflowId).toBe("t1");

    updateJob(db, job.id, { stage: "build_qa", status: "active" });
    await expect(runSelfFix(db, job.id, fakeModel({}).streamer, deps(office))).rejects.toThrow(SelfFixError);
  });

  it("never starts a test when the copy in n8n could reach someone else", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    const office = fakeOffice(() => ALL_RAN);
    const update = office.client.getWorkflow;
    // Someone pointed the message step back at the real channel in n8n.
    office.client.getWorkflow = async (id: string) => {
      const wf = await update(id);
      (wf.nodes.find((x) => x.name === "Post New Lead") as any).parameters.channelId = { __rl: true, mode: "name", value: "all-new-leads" };
      return wf;
    };
    const state = await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office));
    expect(state.status).toBe("failed");
    expect(state.summary).toContain("could reach someone other than you");
    expect(office.log.started).toEqual([]);
  });
});

describe("a secret the workflow itself checks", () => {
  const withToken = () => {
    const b = goodBuild() as unknown as Build;
    (b.workflow.nodes[1].parameters as any).conditions.conditions.push({ id: "c2", leftValue: "={{ $json.query.token }}", rightValue: GENERATED_SECRET_STANDIN, operator: { type: "string", operation: "equals" } });
    b.generatedSecrets = [{ webhookNode: "Booking Webhook", sentAs: "query", name: "token" }];
    return b;
  };

  it("is made by the office, never left for the owner, and never part of the stored build", async () => {
    const without = await checkHandover(withToken(), null);
    expect(without.items.some((i) => i.owner.includes(GENERATED_SECRET_STANDIN))).toBe(true); // no secret yet: it would be the owner's

    const r = await checkHandover(withToken(), null, { secret: "s3cr3t-Value_1" });
    expect(r.items.filter((i) => i.kind === "unfilled")).toEqual([]);
    expect(JSON.stringify(r.build)).not.toContain("s3cr3t-Value_1");
    expect(r.changed[0]).toContain("A random secret was made for this job");
    expect(r.addresses).toEqual([{ step: "Booking Webhook", method: "POST", path: "bookings", secret: { sentAs: "query", name: "token" } }]);
    expect(webhookUrl(r.addresses[0], "https://n8n.example.test/", "s3cr3t-Value_1")).toBe("https://n8n.example.test/webhook/bookings?token=s3cr3t-Value_1");
    expect(renderHandoverMd(r, { baseUrl: "https://n8n.example.test", secret: "s3cr3t-Value_1" })).toContain("`https://n8n.example.test/webhook/bookings?token=s3cr3t-Value_1`");
    expect(renderHandoverMd(r)).not.toContain("s3cr3t-Value_1");
    // Only on its way out of the office does the workflow get the real value.
    expect(JSON.stringify(withSecret(r.build.workflow, "s3cr3t-Value_1"))).toContain('"rightValue":"s3cr3t-Value_1"');
    expect(withSecret(r.build, null)).toBe(r.build);
  });

  it("is made once per job, shown to the owner with the address, kept out of what any AI is sent, and sent with every test", async () => {
    const db = openDb(":memory:");
    const client = createClient(db, `Secret Cafe ${++n}`);
    const job = createJob(db, client.id, SAMPLE_BRIEF.jobTitle);
    insertRun(db, { job_id: job.id, agent_id: "maya", status: "done", output_json: JSON.stringify(SAMPLE_BRIEF), finished_at: new Date().toISOString() });
    updateJob(db, job.id, { stage: "requirements", status: "active" });
    useHandoverTools(null);
    const m = fakeModel({
      submit_requirements: [SAMPLE_REQUIREMENTS], submit_architecture: [SAMPLE_ARCHITECTURE], submit_workflow: [withToken()], submit_qa: [QA],
      submit_security: [SAMPLE_SECURITY], submit_docs: [SAMPLE_DOCS], submit_proposal: [SAMPLE_PROPOSAL],
    });
    await runPipeline(db, job.id, m.streamer);
    gateDecision(db, job.id, m.streamer, { action: "approve" });
    for (let i = 0; i < 600 && isRunning(job.id); i++) await new Promise((r) => setTimeout(r, 5));
    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });

    const flow = getFlow(db, job.id);
    const secret = flow.webhookSecret!;
    expect(secret).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(flow.handover!.addresses).toEqual([{ step: "Booking Webhook", method: "POST", url: `http://localhost:5678/webhook/bookings?token=${secret}`, secret: { sentAs: "query", name: "token" } }]);
    expect(flow.handover!.owner!.join(" ")).not.toContain(GENERATED_SECRET_STANDIN);
    // The owner sees the address with the secret; the file that goes to n8n has it; the stored build does not.
    const dir = path.join(tmp, client.slug, job.id);
    expect(fs.readFileSync(path.join(dir, "you-must-do-this.md"), "utf8")).toContain(`?token=${secret}`);
    expect(fs.readFileSync(path.join(dir, "workflow.json"), "utf8")).toContain(secret);
    expect(JSON.stringify(loadJobFiles(db, job.id).build)).not.toContain(secret);
    // No agent was sent the secret: Rosa, Omar and Priya read the build with the stand-in.
    expect(m.requests.some((r) => JSON.stringify(r.messages).includes(secret))).toBe(false);
    expect(String(m.requests.find((r) => r.tool === "submit_qa")!.messages[0].content)).toContain(GENERATED_SECRET_STANDIN);

    // The office's own test sends the secret the way the workflow expects it, and the copy in n8n holds the real value.
    const f2 = getFlow(db, job.id);
    f2.testAsk = { askedAt: "x", writes: [], messages: [] };
    f2.testSetup = { answeredAt: "x", allowWrites: true, testChannels: [SLACK_TEST] };
    setFlow(db, job.id, f2);
    const office = fakeOffice(() => ALL_RAN);
    const state = await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office));
    expect(state.status).toBe("passed");
    expect((office.log.started[0].inputs as any).webhookData.query).toEqual({ aiOfficeClear: "1", token: secret });
    expect(JSON.stringify(office.workflows.get("t1")!.nodes)).toContain(secret);
    // A later build of the same job keeps the same secret: an address already pasted keeps working.
    expect(getFlow(db, job.id).webhookSecret).toBe(secret);

    // A failed run carries the secret (the test sent it): it is taken out before Rosa, Kai or the record see the evidence.
    const failing = fakeOffice(() => ({ "Booking Webhook": { query: { token: secret }, body: { type: "discovery-call" } }, "Only Discovery Calls": "nothing" }));
    const debug = fakeModel({ submit_diagnosis: [diagnosis({ fixBy: "owner", fixForKai: "", ownerSteps: ["Do it."] })] });
    const stopped = await runSelfFix(db, job.id, debug.streamer, deps(failing));
    expect(stopped.status).toBe("needs_owner");
    expect(JSON.stringify(debug.requests)).not.toContain(secret);
    expect(JSON.stringify(debug.requests)).toContain("(this job's secret)");
    expect(JSON.stringify(stopped)).not.toContain(secret);
  });
});

describe("the finish line", () => {
  /** A finished job whose tests all passed in the office's own loop, and the stand-in for n8n they ran in. */
  async function passedJob(build: unknown = goodBuild()) {
    const db = openDb(":memory:");
    const job = doneJob(db, build);
    const office = fakeOffice(() => ALL_RAN);
    const state = await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office));
    expect(state.status).toBe("passed");
    return { db, job, office };
  }
  /** The job's real workflow as it sits in n8n: an older build the office pushed, or one the owner changed. */
  function realWorkflow(o: Awaited<ReturnType<typeof passedJob>>, opts: { active?: boolean; knownVersion?: boolean } = {}) {
    const old = brokenFilter().workflow as unknown as N8nWorkflow;
    o.office.workflows.set("real-1", { ...structuredClone(old), id: "real-1", active: opts.active === true, activeVersionId: opts.active ? "pub-1" : null, versionId: "v-old", staticData: { lastId: 7 }, settings: { executionOrder: "v1", timezone: "Australia/Sydney" } });
    const flow = getFlow(o.db, o.job.id);
    flow.n8n = { workflowId: "real-1", url: "https://n8n.example.test/workflow/real-1", errorWorkflowId: null, errorUrl: null, verified: true, pushedAt: "x", versionId: opts.knownVersion === false ? "v-older-still" : "v-old" };
    setFlow(o.db, o.job.id, flow);
  }
  const real = (o: Awaited<ReturnType<typeof passedJob>>) => o.office.workflows.get("real-1")!;

  it("only applies the build the tests passed on", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    const office = fakeOffice(() => ALL_RAN);
    await expect(finishJob(db, job.id, office.client)).rejects.toThrow(/tests have not all passed yet/);
    await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office));
    expect(getFlow(db, job.id).selfFix!.passedBuild).toBe(buildHash(goodBuild() as unknown as Build));
    // Kai builds again after the tests passed: what would go to n8n is no longer what was tested.
    const later = goodBuild();
    later.summary = "Changed something after the tests.";
    (later.workflow.nodes[3].parameters as Record<string, unknown>).text = "=Another text";
    insertRun(db, { job_id: job.id, agent_id: "kai", status: "done", output_json: JSON.stringify(later), finished_at: new Date().toISOString() });
    await expect(finishJob(db, job.id, office.client)).rejects.toThrow(/build changed after the tests passed/);
    expect(office.log.realUpdates).toEqual([]);
  });

  it("creates no real workflow by itself; when the owner asks, it is made switched off, with real logins, and the go-live list is written", async () => {
    const o = await passedJob();
    const waiting = await finishJob(o.db, o.job.id, o.office.client);
    expect(waiting.status).toBe("not_pushed");
    expect(o.office.log.created).toEqual(["t1"]); // only the [TEST] copy exists
    expect(getFlow(o.db, o.job.id).n8n).toBeUndefined();

    const done = await finishJob(o.db, o.job.id, o.office.client, { create: true });
    expect(done).toMatchObject({ status: "applied", created: true, wasLive: false, backups: [] });
    const made = o.office.workflows.get(done.workflowId!)!;
    expect(made.name).toBe("Sample: bookings to Notion and Slack"); // the real one, not a [TEST] copy
    expect(made.active).toBe(false);
    expect((made.nodes.find((x) => x.name === "Post New Lead") as any).credentials).toEqual({ slackOAuth2Api: { id: "cred-slack", name: "Slack account" } });
    // The real workflow posts to the real channel: the test channel is only ever in the [TEST] copy.
    expect((made.nodes.find((x) => x.name === "Post New Lead") as any).parameters.channelId).toEqual({ __rl: true, mode: "name", value: "all-new-leads" });
    expect(getFlow(o.db, o.job.id).n8n).toMatchObject({ workflowId: done.workflowId, versionId: made.versionId });

    const list = done.list.join("\n");
    expect(done.list[0]).toContain(`https://n8n.example.test/workflow/${done.workflowId}`);
    expect(list).toContain('Switch it on yourself when you are ready');
    expect(list).toContain("The office never does this.");
    expect(list).toContain("Do one real test yourself: New booking. Send the sample booking You should see: A lead page and a Slack post");
    expect(list).toContain('left records marked "[TEST]" in the real place');
    const dir = path.join(tmp, (await import("@/lib/agents/team")).loadJobFiles(o.db, o.job.id).clientSlug, o.job.id);
    expect(fs.readFileSync(path.join(dir, "go-live.md"), "utf8")).toContain("# Go-live list: Sample: bookings to Notion and Slack");
  });

  it("updates a real workflow that is switched off and untouched, after a backup, keeps it off, and can roll back", async () => {
    const o = await passedJob();
    realWorkflow(o);
    const done = await finishJob(o.db, o.job.id, o.office.client);
    expect(done).toMatchObject({ status: "applied", created: false, wasLive: false, workflowId: "real-1" });
    expect(o.office.log.realUpdates).toEqual([{ id: "real-1", publishIfActive: false }]);
    expect(real(o).active).toBe(false);
    expect(JSON.stringify(real(o).nodes)).toContain("discovery-call");
    expect(JSON.stringify(real(o).nodes)).not.toContain("REPLACE_WITH_EVENT_SLUG");
    // What n8n keeps beside the steps is not lost.
    expect(real(o).staticData).toEqual({ lastId: 7 });
    expect(real(o).settings).toMatchObject({ timezone: "Australia/Sydney", executionOrder: "v1" });
    expect(done.changes).toEqual(["Steps whose settings change: Only Discovery Calls."]);
    expect(done.backups).toHaveLength(1);
    expect(getFlow(o.db, o.job.id).n8n!.versionId).toBe(real(o).versionId);
    // The copy made for tests was never the real one, and no real workflow was created.
    expect(o.office.log.created).toEqual(["t1"]);

    const back = await rollbackFinish(o.db, o.job.id, o.office.client);
    expect(back.status).toBe("rolled_back");
    expect(JSON.stringify(real(o).nodes)).toContain("REPLACE_WITH_EVENT_SLUG");
    expect(real(o).active).toBe(false);
    expect(o.office.log.realUpdates).toEqual([{ id: "real-1", publishIfActive: false }, { id: "real-1", publishIfActive: false }]);
    await expect(rollbackFinish(o.db, o.job.id, o.office.client)).rejects.toThrow(FinishError);
  });

  it("does not touch a workflow that is switched on until the owner says yes", async () => {
    const o = await passedJob();
    realWorkflow(o, { active: true });
    const before = JSON.stringify(real(o));
    const asked = await finishJob(o.db, o.job.id, o.office.client);
    expect(asked.status).toBe("needs_approval");
    expect(asked.reasons.join(" ")).toContain("is switched on in n8n");
    expect(asked.changes).toEqual(["Steps whose settings change: Only Discovery Calls."]);
    expect(JSON.stringify(real(o))).toBe(before);
    expect(o.office.log.realUpdates).toEqual([]);
    expect(asked.backups).toEqual([]);

    const done = await finishJob(o.db, o.job.id, o.office.client, { approve: true });
    expect(done).toMatchObject({ status: "applied", wasLive: true });
    expect(o.office.log.realUpdates).toEqual([{ id: "real-1", publishIfActive: true }]);
    expect(done.backups).toHaveLength(1);
    expect(done.list.join(" ")).toContain("the tested version is live now");
    expect(done.list.join(" ")).not.toContain("Switch it on yourself");
  });

  it("does not overwrite what was changed in n8n by hand until the owner says yes, and warns when the webhook's address would change", async () => {
    const o = await passedJob();
    realWorkflow(o, { knownVersion: false });
    (real(o).nodes[0] as any).parameters.path = "the-address-the-owner-pasted-somewhere";
    const asked = await finishJob(o.db, o.job.id, o.office.client);
    expect(asked.status).toBe("needs_approval");
    expect(asked.reasons.join(" ")).toContain("was changed in n8n after the office saved it");
    expect(asked.changes.join(" ")).toContain("The webhook's address changes from /webhook/the-address-the-owner-pasted-somewhere to /webhook/bookings");
    expect(o.office.log.realUpdates).toEqual([]);

    // A job pushed before the office kept versions is treated the same way: it cannot know, so it asks.
    const flow = getFlow(o.db, o.job.id);
    delete flow.n8n!.versionId;
    setFlow(o.db, o.job.id, flow);
    expect((await finishJob(o.db, o.job.id, o.office.client)).reasons.join(" ")).toContain("the office has no record of how it left it");
  });

  it("puts the job's secret into the real workflow and the address into the go-live list, and leaves a step with a stand-in login for the owner", async () => {
    const b = goodBuild() as unknown as Build;
    (b.workflow.nodes[1].parameters as any).conditions.conditions.push({ id: "c2", leftValue: "={{ $json.query.token }}", rightValue: "REPLACE_WITH_GENERATED_SECRET", operator: { type: "string", operation: "equals" } });
    b.generatedSecrets = [{ webhookNode: "Booking Webhook", sentAs: "query", name: "token" }];
    (b.workflow.nodes[2] as any).credentials = { notionApi: { id: "REPLACE_ME", name: "Notion (client)" } };
    const db = openDb(":memory:");
    const job = doneJob(db, b);
    const flow = getFlow(db, job.id);
    flow.webhookSecret = "s3cr3t-Value_1";
    flow.handover = { pending: false, passes: 0, owner: [], addresses: [{ step: "Booking Webhook", method: "POST", url: "https://n8n.example.test/webhook/bookings?token=s3cr3t-Value_1", secret: { sentAs: "query", name: "token" } }] };
    flow.selfFix = { status: "passed", startedAt: "x", finishedAt: "x", spentUsd: 0, limitUsd: 1.5, now: "", tries: [], ownerSteps: [], notTested: [], summary: "", passedBuild: buildHash(b) };
    setFlow(db, job.id, flow);
    const office = fakeOffice(() => ALL_RAN);
    const done = await finishJob(db, job.id, office.client, { create: true });
    const made = office.workflows.get(done.workflowId!)!;
    expect(JSON.stringify(made.nodes)).toContain("s3cr3t-Value_1");
    expect(JSON.stringify(made.nodes)).not.toContain("REPLACE_WITH_GENERATED_SECRET");
    expect((made.nodes.find((x) => x.name === "Create Lead Page") as any).credentials).toBeUndefined();
    const list = done.list.join("\n");
    expect(list).toContain("Paste this address into the app that calls the workflow (step \"Booking Webhook\", POST): https://n8n.example.test/webhook/bookings?token=s3cr3t-Value_1");
    expect(list).toContain('Choose a saved login in the step "Create Lead Page"');
    // The stored build still holds the stand-in.
    expect(JSON.stringify((await import("@/lib/agents/team")).loadJobFiles(db, job.id).build)).not.toContain("s3cr3t-Value_1");
  });

  it("describes a change in plain sentences", () => {
    const now = { name: "W", nodes: [{ name: "A", type: "x", parameters: { a: 1 } }, { name: "Old", type: "x", parameters: {} }] };
    const next = { name: "W", nodes: [{ name: "A", type: "x", parameters: { a: 2 } }, { name: "New", type: "x", parameters: {} }], connections: {} };
    expect(describeChange(now as any, next as any)).toEqual(["Steps added: New.", "Steps removed: Old.", "Steps whose settings change: A."]);
    expect(describeChange(now as any, { ...now, connections: {} } as any)).toEqual(["Nothing differs: the workflow in n8n already matches the tested build."]);
  });
});

describe("lessons: every cause and fix is kept, and read before every build and every debug", () => {
  it("turns what Kai's check finds into lessons for any workflow that uses that kind of step, once each", async () => {
    const db = openDb(":memory:");
    const client = createClient(db, `Lesson Cafe ${++n}`);
    const job = createJob(db, client.id, SAMPLE_BRIEF.jobTitle);
    insertRun(db, { job_id: job.id, agent_id: "maya", status: "done", output_json: JSON.stringify(SAMPLE_BRIEF), finished_at: new Date().toISOString() });
    updateJob(db, job.id, { stage: "requirements", status: "active" });
    useHandoverTools(fakeN8n().tools);
    const team = () => ({
      submit_requirements: [SAMPLE_REQUIREMENTS], submit_architecture: [SAMPLE_ARCHITECTURE], submit_workflow: [BROKEN_BUILD, fixedBuild()], submit_qa: [QA],
      submit_security: [SAMPLE_SECURITY], submit_docs: [SAMPLE_DOCS], submit_proposal: [SAMPLE_PROPOSAL],
    });
    const m = fakeModel(team());
    await runPipeline(db, job.id, m.streamer);
    gateDecision(db, job.id, m.streamer, { action: "approve" });
    for (let i = 0; i < 600 && isRunning(job.id); i++) await new Promise((r) => setTimeout(r, 5));
    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });

    const lessons = db.prepare("SELECT * FROM hana_lessons ORDER BY rowid").all() as Array<Record<string, string>>;
    expect(lessons.map((l) => `${l.error_type}|${l.node_type}`).sort()).toEqual(["credentials|n8n-nodes-base.slack", "node_config|n8n-nodes-base.notion", "placeholder|n8n-nodes-base.notion"]);
    const setting = lessons.find((l) => l.error_type === "node_config")!;
    expect(setting.problem).toBe("A step of this kind was built with a setting it does not have: databaseId.");
    expect(setting.fix).toContain("dataSourceId");
    expect(setting.how_fixed).toBe("fixed_by_office");
    const login = lessons.find((l) => l.error_type === "credentials")!;
    expect(login.fix).toContain("the owner's is of type slackOAuth2Api");
    // Written for any workflow: no step name and no workflow name in the lesson itself.
    for (const l of lessons) expect(`${l.problem} ${l.cause} ${l.fix}`).not.toMatch(/Create Lead Page|Post New Lead|Sample: bookings/);

    // The same mistakes in another job do not make the same lessons again.
    const again = createJob(db, client.id, "Second job");
    insertRun(db, { job_id: again.id, agent_id: "maya", status: "done", output_json: JSON.stringify(SAMPLE_BRIEF), finished_at: new Date().toISOString() });
    updateJob(db, again.id, { stage: "requirements", status: "active" });
    const m2 = fakeModel(team());
    await runPipeline(db, again.id, m2.streamer);
    gateDecision(db, again.id, m2.streamer, { action: "approve" });
    for (let i = 0; i < 600 && isRunning(again.id); i++) await new Promise((r) => setTimeout(r, 5));
    expect((db.prepare("SELECT COUNT(*) AS c FROM hana_lessons").get() as { c: number }).c).toBe(3);

    // The second job's plan uses none of those kinds of step (Gmail, Code, Sheets, Telegram): Kai is not handed lessons that do not apply.
    expect(String(m2.requests.find((r) => r.tool === "submit_workflow")!.messages[0].content)).not.toContain("Lessons from earlier jobs");
    // Rosa reviews a build that does use them: she is given them before her review.
    const rosa = String(m2.requests.find((r) => r.tool === "submit_qa")!.messages[0].content);
    expect(rosa).toContain("Lessons from earlier jobs for the kinds of step used here");
    expect(rosa).toContain("[notion] When: A step of this kind was built with a setting it does not have: databaseId.");
    expect(rosa).toContain("[slack] When: A step of this kind was built with a login that is not one of the owner's saved logins");
  });

  it("gives Kai the lessons for the kinds of step in the plan before he builds, also when he fixes and rebuilds", async () => {
    const db = openDb(":memory:");
    const { addLesson, lessonsForSteps, addLessonOnce } = await import("@/lib/hana/store");
    const base = { how_fixed: "fixed_by_office" as const, workflow_name: "Some workflow", client_name: "Some client" };
    addLesson(db, { ...base, signature: "node_config|n8n-nodes-base.googleSheets", problem: "A Sheets step wrote into the wrong tab.", cause: "The tab was given by position.", fix: "Give the tab by its name." });
    addLesson(db, { ...base, signature: "credentials|n8n-nodes-base.telegram", problem: "A Telegram step could not sign in.", cause: "The bot token was revoked.", fix: "Tell the owner to make a new bot token." });
    addLesson(db, { ...base, signature: "node_config|n8n-nodes-base.notion", problem: "A Notion lesson.", cause: "Not for this plan.", fix: "Not shown." });
    addLesson(db, { ...base, how_fixed: "recovered", signature: "unknown|n8n-nodes-base.googleSheets", problem: "It failed once.", cause: "Not diagnosed: it stopped happening before anyone looked.", fix: "Nothing was changed." });
    // The same lesson is not saved twice.
    expect(addLessonOnce(db, { ...base, signature: "node_config|n8n-nodes-base.googleSheets", problem: "A Sheets step wrote into the wrong tab.", cause: "x", fix: "Give the tab by its name." }).added).toBe(false);
    expect(lessonsForSteps(db, ["n8n-nodes-base.googleSheets", "n8n-nodes-base.telegram"]).map((l) => l.problem)).toEqual(["A Telegram step could not sign in.", "A Sheets step wrote into the wrong tab."]);
    expect(lessonsForSteps(db, [])).toEqual([]);

    const client = createClient(db, `Lesson Cafe ${++n}`);
    const job = createJob(db, client.id, SAMPLE_BRIEF.jobTitle);
    insertRun(db, { job_id: job.id, agent_id: "maya", status: "done", output_json: JSON.stringify(SAMPLE_BRIEF), finished_at: new Date().toISOString() });
    updateJob(db, job.id, { stage: "requirements", status: "active" });
    useHandoverTools(null);
    const { SAMPLE_BUILD, SAMPLE_QA_FAIL, SAMPLE_QA_PASS } = await import("./fixtures");
    const m = fakeModel({
      submit_requirements: [SAMPLE_REQUIREMENTS], submit_architecture: [SAMPLE_ARCHITECTURE], submit_workflow: [SAMPLE_BUILD, SAMPLE_BUILD], submit_qa: [SAMPLE_QA_FAIL, SAMPLE_QA_PASS],
      submit_security: [SAMPLE_SECURITY], submit_docs: [SAMPLE_DOCS], submit_proposal: [SAMPLE_PROPOSAL],
    });
    await runPipeline(db, job.id, m.streamer);
    gateDecision(db, job.id, m.streamer, { action: "approve" });
    for (let i = 0; i < 600 && isRunning(job.id); i++) await new Promise((r) => setTimeout(r, 5));
    const builds = m.requests.filter((r) => r.tool === "submit_workflow").map((r) => String(r.messages[0].content));
    expect(builds).toHaveLength(2); // the build, and the fix after Rosa's review
    for (const text of builds) {
      expect(text).toContain("Lessons from earlier jobs for the kinds of step used here");
      expect(text).toContain("[googleSheets] When: A Sheets step wrote into the wrong tab.\n  Cause: The tab was given by position.\n  What to do: Give the tab by its name.");
      expect(text).toContain("[telegram] When: A Telegram step could not sign in.");
      expect(text).not.toContain("A Notion lesson.");
      expect(text).not.toContain("Not diagnosed");
      expect(text).not.toContain("Some client"); // a lesson is never tied to a client
    }
    // No other agent is given lessons.
    for (const tool of ["submit_requirements", "submit_architecture", "submit_security", "submit_docs", "submit_proposal"]) {
      expect(String(m.requests.find((r) => r.tool === tool)!.messages[0].content)).not.toContain("Lessons from earlier jobs");
    }
  });

  it("keeps what only the owner could fix as a lesson too, once", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    const office = fakeOffice(() => ({ ...ALL_RAN, "Post New Lead": { error: "invalid_auth" } }));
    await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office));
    await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office));
    const lessons = db.prepare("SELECT * FROM hana_lessons").all() as Array<Record<string, string>>;
    expect(lessons).toHaveLength(1);
    expect(lessons[0]).toMatchObject({ error_type: "credentials", node_type: "n8n-nodes-base.slack", how_fixed: "taught", problem: "A step could not sign in to its app during a test run." });
    expect(lessons[0].fix).toContain("check it is connected to the right account or workspace");
  });
});

describe("each go leaves a report with Rosa (the live view in both offices)", () => {
  const rosaRuns = (db: DB, jobId: string) => listRuns(db, jobId).filter((r) => r.agent_id === "rosa");

  it("a go that passed: Rosa's newest run is the report, and her test plan is still her newest finished output", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db);
    const office = fakeOffice((_n, wf) => (JSON.stringify(wf.nodes).includes("REPLACE_WITH_EVENT_SLUG") ? STOPS_AT_FILTER : ALL_RAN));
    const state = await runSelfFix(db, job.id, fakeModel({ submit_diagnosis: [diagnosis()], submit_workflow: [goodBuild()] }).streamer, deps(office));
    const [report] = rosaRuns(db, job.id);
    expect(report).toMatchObject({ status: "done", summary: "All 1 test pass in n8n after 1 fix by Kai." });
    expect(report.output_md).toContain("# Test and fix: All tests pass");
    expect(report.output_md).toContain("- **FAIL** happy-path.json, run 1 (n8n run 101)");
    expect(report.output_md).toContain('  - Cause (at "Only Discovery Calls"):');
    expect(report.output_md).toContain("  - Kai's fix: Changed the filter to compare the event type with discovery-call.");
    expect(report.output_md).toContain("- **PASS** happy-path.json, run 2 (n8n run 102)");
    expect(report.output_md).toContain("of its $1.50 limit");
    expect(selfFixReportMd(state)).toBe(report.output_md);
    expect(loadJobFiles(db, job.id).qa!.payloads[0].fileName).toBe("happy-path.json");
  });

  it("a go that needs the owner: Rosa is shown waiting, with the clicks in her report, and her test plan is untouched", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    await runSelfFix(db, job.id, fakeModel({}).streamer, deps(fakeOffice(() => ({ ...ALL_RAN, "Post New Lead": { error: "invalid_auth" } }))));
    const [report] = rosaRuns(db, job.id);
    expect(report.status).toBe("waiting");
    expect(report.output_json).toBeNull();
    expect(report.output_md).toContain("# Test and fix: Needs you");
    expect(report.output_md).toContain("## What you must do");
    expect(report.output_md).toContain('"Credentials", open "Slack account"');
    expect(loadJobFiles(db, job.id).qa!.testCases).toHaveLength(2);
  });
});

describe("the investigation: nobody is asked for a cause before the facts are read", () => {
  it("gives Rosa and Kai what the run shows about the fields the step reads, and puts what was checked in the report", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    // The Slack step reads "name" from the item it receives, but the step before it hands on only an id.
    const failsAtSlack: Outcome = { "Booking Webhook": { body: { type: "discovery-call", name: "[TEST] Jordan Lee" } }, "Only Discovery Calls": { body: { type: "discovery-call" } }, "Create Lead Page": { id: "page-1" }, "Post New Lead": { error: "Bad request - please check your parameters" } };
    const office = fakeOffice((n) => (n === 1 ? failsAtSlack : ALL_RAN));
    const fact = 'The step reads the field "name" from the item it received, but in this run the item it received had no field "name". Its fields: "id".';
    const kaiFix = goodBuild();
    (kaiFix.workflow.nodes[3].parameters as { text: string }).text = "=New lead: {{ $('Booking Webhook').item.json.body.name }}";
    kaiFix.summary = "The Slack text now reads the name from the webhook.";
    const m = fakeModel({
      submit_diagnosis: [diagnosis({ step: "Post New Lead", cause: 'The step "Post New Lead" builds its text from a field "name" that the item it received does not have, so Slack rejected the message.', fixForKai: 'In "Post New Lead", read the name from the step "Booking Webhook".', basedOn: [fact] })],
      submit_workflow: [kaiFix],
    });
    const state = await runSelfFix(db, job.id, m.streamer, deps(office));
    expect(state.status).toBe("passed");

    // Rosa: the facts, and that the app itself was not asked (no line to n8n in this test), so she must not assume it.
    const rosa = String(m.requests[0].messages[0].content);
    expect(rosa).toContain("## What the office checked at this step (build your cause on these facts; never guess past them)");
    expect(rosa).toContain(fact);
    expect(rosa).toContain("the definition and the real data in the app are NOT known: do not assume them");
    // Kai gets the same facts with his fix instruction.
    const kai = String(m.requests[1].messages[0].content);
    expect(kai).toContain(fact);
    expect(kai).toContain('In "Post New Lead", read the name from the step "Booking Webhook".');

    // What was checked is kept with the try and shown in the report and in Rosa's finding.
    expect(state.tries[0].checked).toContain(fact);
    expect(selfFixReportMd(state)).toContain('  - What was checked:\n    - The step checked: "Post New Lead" (where the test failed).');
    expect(selfFixReportMd(state)).toContain(`    - ${fact}`);
    const finding = listRuns(db, job.id).find((r) => r.agent_id === "rosa" && (r.output_md ?? "").startsWith("# Why the test"))!;
    expect(finding.output_md).toContain(`**The facts this rests on:**\n- ${fact}`);
    expect(finding.output_md).toContain("## What the office checked at this step");
    // The live office shows the investigation as a step of its own.
    expect((db.prepare("SELECT message FROM job_events WHERE job_id = ? AND type = 'selffix'").all(job.id) as Array<{ message: string }>).map((e) => e.message)).toContain(
      '"happy-path.json" did not pass at "Post New Lead". Checking that step against n8n\'s definition and the real data in the app…',
    );
  });

  it("stops without a paid call when the app says \"not found\" and the thing is not among what the step's login can see", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    // Kai's check before the tests still sees the database "Leads". By the time the test runs, the login cannot see it any more
    // (as when a login is reconnected to another workspace).
    const lists = structuredClone(LISTS_FOR_CHECK);
    const n8n = fakeN8n({ lists });
    const office = fakeOffice(() => {
      lists.getDataSources = [{ name: "Old leads", value: "ds-old-2" }];
      return { "Booking Webhook": { body: { type: "discovery-call" } }, "Only Discovery Calls": { body: { type: "discovery-call" } }, "Create Lead Page": { error: "object_not_found: Could not find database with ID ds-leads-1" } };
    });
    const m = fakeModel({});
    const state = await runSelfFix(db, job.id, m.streamer, deps(office, { tools: n8n.tools }));

    expect(state.status).toBe("needs_owner");
    expect(m.requests).toHaveLength(0); // neither Rosa nor Kai was paid to guess
    expect(state.tries[0]).toMatchObject({ fixBy: "owner", step: "Create Lead Page" });
    expect(state.ownerSteps[0]).toBe('The step "Create Lead Page" points at "Leads", and the app answered: object_not_found: Could not find database with ID ds-leads-1');
    expect(state.ownerSteps[1]).toBe('Through its login "Notion account" the office can see "Old leads". "Leads" is not among them.');
    expect(state.ownerSteps[2]).toContain('open "Notion account" and check which account or workspace it is connected to');
    expect(state.tries[0].checked!.join("\n")).toContain('Found: The step "Create Lead Page" points at "ds-leads-1" (dataSourceId), which the account behind the login "Notion account" does not have.');
    expect(office.log.updated).toEqual([]); // the build was not touched
    // It is kept as a lesson for any app.
    const lesson = (db.prepare("SELECT * FROM hana_lessons WHERE how_fixed = 'taught'").all() as Array<Record<string, string>>).find((l) => l.error_type === "wrong_resource")!;
    expect(lesson.node_type).toBe("n8n-nodes-base.notion");
    expect(lesson.fix).toContain("Do not rename it in the workflow.");
    expect(lesson.problem + lesson.cause + lesson.fix).not.toMatch(/Leads|Notion account|Loop Cafe/);
  });
});

describe("n8n says \"too many requests\" when a test is started (seen in the drill of 2026-11-15)", () => {
  it("waits and starts the same test again instead of ending the go, and counts it", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    const office = fakeOffice(() => ALL_RAN);
    const start = office.mcp.callTool;
    let refused = 0;
    office.mcp.callTool = async (name: string, args: Record<string, unknown>) => {
      if (refused++ < 2) throw new Error("n8n is rate-limiting requests (HTTP 429). Wait a minute and try again.");
      return start(name, args);
    };
    const waits: number[] = [];
    const state = await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office, { sleep: async (ms: number) => void waits.push(ms) }));
    expect(state.status).toBe("passed");
    expect(waits.filter((w) => w >= 20_000)).toEqual(RATE_LIMIT_WAITS_MS);
    expect(office.log.started).toHaveLength(1); // one run was really started
    expect(state.cantDo).toContain("n8n answered \"too many requests\"");
    expect((db.prepare("SELECT message FROM job_events WHERE job_id = ? AND type = 'selffix'").all(job.id) as Array<{ message: string }>).map((e) => e.message)).toContain(
      'n8n says "too many requests". Waiting 20 seconds, then starting "happy-path.json" again…',
    );
  });

  it("gives up after the second wait, and any other refusal is not waited for", async () => {
    const db = openDb(":memory:");
    const busy = fakeOffice(() => ALL_RAN);
    busy.mcp.callTool = async () => { throw new Error("HTTP 429: too many requests"); };
    const waits: number[] = [];
    const state = await runSelfFix(db, doneJob(db, goodBuild()).id, fakeModel({}).streamer, deps(busy, { sleep: async (ms: number) => void waits.push(ms) }));
    expect(state.status).toBe("stopped");
    expect(state.summary).toContain("could not be run");
    expect(waits.filter((w) => w >= 20_000)).toEqual(RATE_LIMIT_WAITS_MS);

    const broken = fakeOffice(() => ALL_RAN);
    broken.mcp.callTool = async () => { throw new Error("The workflow has no trigger."); };
    const none: number[] = [];
    await runSelfFix(db, doneJob(db, goodBuild()).id, fakeModel({}).streamer, deps(broken, { sleep: async (ms: number) => void none.push(ms) }));
    expect(none.filter((w) => w >= 20_000)).toEqual([]);
  });
});

describe("the \"Can't do yet\" list: what a go could not do is counted, once per go", () => {
  const titles = (db: DB) => listCantDo(db).filter((r) => r.seen_count > 0).map((r) => `${r.kind}:${r.seen_count}:${r.seen_with}`).sort();

  it("counts what no test of the go could cover, says so in the report, and counts again on the next go", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    const office = fakeOffice(() => ALL_RAN);
    const state = await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office));
    expect(state.status).toBe("passed");
    // The test plan has an error case nobody can send: what the workflow does when a step fails was not tested.
    expect(state.cantDo).toEqual(["What a workflow does when a step fails is not tested"]);
    expect(selfFixReportMd(state)).toContain("## What the office could not do in this go (counted on its \"Can't do yet\" list)\n- What a workflow does when a step fails is not tested");
    expect(titles(db)).toEqual(["error_path_not_run:1:"]);
    await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office));
    expect(titles(db)).toEqual(["error_path_not_run:2:"]);
  });

  it("counts a step left off for safety by why it was left off, with the kind of step and never its name", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    // No test channel, and no yes to test records: the Slack step and the Notion step both stay off.
    const flow = getFlow(db, job.id);
    flow.testSetup = { answeredAt: "x", allowWrites: false, testChannels: [] };
    setFlow(db, job.id, flow);
    const state = await runSelfFix(db, job.id, fakeModel({}).streamer, deps(fakeOffice(() => ({ "Booking Webhook": { body: { type: "discovery-call" } }, "Only Discovery Calls": { body: { type: "discovery-call" } } }))));
    expect(titles(db)).toEqual(["error_path_not_run:1:", "message_step_off:1:slack", "write_step_off:1:notion"]);
    expect(state.cantDo).toContain("A message step is left off when no test channel was named");
    expect(JSON.stringify(listCantDo(db))).not.toMatch(/Post New Lead|Create Lead Page|Loop Cafe/);
  });

  it("adds what Rosa says the office cannot handle yet, with her suggested upgrade, and counts three fixes that were not enough", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db);
    const cannotYet = { title: "A filter on a date in another time zone cannot be judged", now: "The office compares the text of the two dates, so the same moment written in two time zones looks different.", upgrade: "Compare dates as moments in time, not as text, when both sides are dates." };
    const m = fakeModel({ submit_diagnosis: [diagnosis({ cannotYet }), diagnosis(), diagnosis()], submit_workflow: [brokenFilter(), brokenFilter(), brokenFilter()] });
    const state = await runSelfFix(db, job.id, m.streamer, deps(fakeOffice(() => STOPS_AT_FILTER)));
    expect(state.status).toBe("stopped");
    const rosa = listCantDo(db).find((r) => r.source === "rosa")!;
    expect(rosa).toMatchObject({ title: cannotYet.title, upgrade: cannotYet.upgrade, seen_count: 1, seen_with: "filter" });
    expect(listCantDo(db).find((r) => r.kind === "fixes_exhausted")).toMatchObject({ seen_count: 1, seen_with: "filter" });
    expect(state.cantDo).toEqual(expect.arrayContaining([cannotYet.title, "A test still fails after three fixes"]));
  });

  it("brings the marked section of the progress file up to date at the end of a go, and touches nothing else in it", async () => {
    const file = path.join(tmp, "PROGRESS.md");
    const before = `# Progress\n\nNotes above.\n\n## Can't do yet\n<!-- cant-do-yet:start -->\n(empty)\n<!-- cant-do-yet:end -->\n\n## Next\nNotes below.\n`;
    fs.writeFileSync(file, before, "utf8");
    process.env.CANT_DO_FILE = file;
    try {
      const db = openDb(":memory:");
      await runSelfFix(db, doneJob(db, goodBuild()).id, fakeModel({}).streamer, deps(fakeOffice(() => ALL_RAN)));
    } finally {
      delete process.env.CANT_DO_FILE;
    }
    const after = fs.readFileSync(file, "utf8");
    expect(after.startsWith("# Progress\n\nNotes above.\n\n## Can't do yet\n<!-- cant-do-yet:start -->\n")).toBe(true);
    expect(after.endsWith("\n<!-- cant-do-yet:end -->\n\n## Next\nNotes below.\n")).toBe(true);
    expect(after).toContain("#### Met in real jobs\n1. **What a workflow does when a step fails is not tested** (met 1 time, last on ");
    expect(after).not.toContain("(empty)");
  });
});

describe("found in the review of 2026-11-15: a go that was cut off, and a testing limit that is used up", () => {
  const going = (over: Record<string, unknown> = {}) => ({ status: "running", startedAt: "2026-11-15T08:00:00.000Z", finishedAt: null, spentUsd: 0.2, limitUsd: 1.5, now: 'Running the test "happy-path.json" in n8n…', tries: [], ownerSteps: [], notTested: [], summary: "", ...over });

  it("ends a go that says \"running\" while nothing is running, so the button works again; a go that really runs is left alone", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, goodBuild());
    const flow = getFlow(db, job.id);
    flow.selfFix = going() as never;
    setFlow(db, job.id, flow);
    insertRun(db, { job_id: job.id, agent_id: "rosa", status: "thinking", summary: "Reading the failed run" });

    // The app was restarted: nothing holds the job any more.
    expect(isRunning(job.id)).toBe(false);
    expect(recoverInterruptedGo(db, job.id)).toBe(true);
    const after = getFlow(db, job.id).selfFix!;
    expect(after.status).toBe("stopped");
    expect(after.summary).toContain("The app was stopped while the tests were running");
    expect(after.summary).toContain("press “Test and fix” again");
    expect(after.spentUsd).toBe(0.2); // what was spent stays counted
    expect(listRuns(db, job.id).filter((r) => r.status === "thinking")).toEqual([]);
    expect(recoverInterruptedGo(db, job.id)).toBe(false); // once
    // The next go starts normally.
    const next = await runSelfFix(db, job.id, fakeModel({}).streamer, deps(fakeOffice(() => ALL_RAN)));
    expect(next.status).toBe("passed");

    // A go that is really running (the job is held) is never ended from outside.
    const busy = doneJob(db, goodBuild());
    const f2 = getFlow(db, busy.id);
    f2.selfFix = going() as never;
    setFlow(db, busy.id, f2);
    const release = holdJob(busy.id)!;
    expect(recoverInterruptedGo(db, busy.id)).toBe(false);
    expect(getFlow(db, busy.id).selfFix!.status).toBe("running");
    release();
  });

  it("lets the owner add to a job's testing limit when it is used up, inside the job's cap, without spending anything", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db);
    const flow = getFlow(db, job.id);
    expect(loopLimit(flow)).toBe(SELF_FIX_LIMIT_USD);
    // Earlier goes used the whole limit.
    flow.selfFix = going({ status: "paused", spentUsd: SELF_FIX_LIMIT_USD, finishedAt: "x" }) as never;
    setFlow(db, job.id, flow);
    const office = fakeOffice((_n, wf) => (JSON.stringify(wf.nodes).includes("REPLACE_WITH_EVENT_SLUG") ? STOPS_AT_FILTER : ALL_RAN));
    const stuck = await runSelfFix(db, job.id, fakeModel({}).streamer, deps(office));
    expect(stuck.status).toBe("paused");
    expect(stuck.summary).toContain("reached its own cost limit");

    const cost = getJob(db, job.id)!.cost_usd;
    expect(raiseLoopLimit(db, job.id)).toBe(SELF_FIX_LIMIT_USD + SELF_FIX_STEP_USD);
    expect(getJob(db, job.id)!.cost_usd).toBe(cost); // adding to the limit costs nothing
    expect(getFlow(db, job.id).selfFix!.limitUsd).toBe(2.5); // the card shows the new limit at once
    expect(getFlow(db, job.id).selfFixExtraUsd).toBe(1);
    expect((db.prepare("SELECT message FROM job_events WHERE job_id = ? ORDER BY id DESC LIMIT 1").get(job.id) as { message: string }).message).toContain("it is now US$2.50 (inside the job's cost cap)");

    // Now the office can pay for the fix, and the go passes.
    const m = fakeModel({ submit_diagnosis: [diagnosis()], submit_workflow: [goodBuild()] });
    const state = await runSelfFix(db, job.id, m.streamer, deps(office));
    expect(state).toMatchObject({ status: "passed", limitUsd: 2.5 });
    expect(m.requests.map((r) => r.tool)).toEqual(["submit_diagnosis", "submit_workflow"]);
    expect(raiseLoopLimit(db, job.id)).toBe(3.5); // and again, a dollar at a time
  });
});

describe("fixes that did not work are not left as the job's build (found in the review of 2026-11-15)", () => {
  it("puts the workflow back as it was before three fixes that did not make the test pass, and keeps them in Kai's history", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db);
    const before = loadJobFiles(db, job.id).build!;
    // Each "fix" changes the build but never the thing that is wrong.
    const attempt = (n: number) => {
      const b = brokenFilter();
      b.summary = `Attempt ${n}: renamed a sticky note.`;
      (b.workflow.nodes[4].parameters as { content: string }).content = `## Bookings, attempt ${n}`;
      return b;
    };
    const m = fakeModel({ submit_diagnosis: [diagnosis(), diagnosis(), diagnosis()], submit_workflow: [attempt(1), attempt(2), attempt(3)] });
    const state = await runSelfFix(db, job.id, m.streamer, deps(fakeOffice(() => STOPS_AT_FILTER)));

    expect(state.status).toBe("stopped");
    expect(state.summary).toContain("The workflow is back as it was before them.");
    expect(state.ownerSteps.join(" ")).toContain("nothing unproven is pushed or packaged");
    const after = loadJobFiles(db, job.id).build!;
    expect(buildHash(after)).toBe(buildHash(before));
    expect(JSON.stringify(after)).not.toContain("attempt 3");
    // Nothing is deleted: the three attempts are runs of Kai's, and the newest run carries the build that was put back.
    const kai = listRuns(db, job.id).filter((r) => r.agent_id === "kai");
    // (each attempt is there twice: Kai's fix, and his check of it, which carries the build too)
    expect(kai.filter((r) => /attempt \d/.test(r.output_json ?? "")).length).toBeGreaterThanOrEqual(3);
    expect(kai[0].output_json).not.toMatch(/attempt \d/);
    expect(kai[0].summary).toContain("did not make it pass, so the workflow is back as it was before them");
    // Rosa's test plan is untouched by it.
    expect(loadJobFiles(db, job.id).qa!.payloads[0].fileName).toBe("happy-path.json");
    expect(buildTested(db, job.id)).toBe("not_passed");
  });

  it("puts it back when Kai's fix does not pass the automatic checks, and leaves a fix that made the test pass in place", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db);
    const before = loadJobFiles(db, job.id).build!;
    const invalid = brokenFilter();
    // A fix that calls an AI model with a plain HTTP Request: Rosa's automatic checks never let that through (the owner's rule).
    Object.assign(invalid.workflow.nodes[3], {
      type: "n8n-nodes-base.httpRequest", typeVersion: 4.2, credentials: undefined,
      parameters: { method: "POST", url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent", authentication: "genericCredentialType", genericAuthType: "httpHeaderAuth" },
    });
    const state = await runSelfFix(db, job.id, fakeModel({ submit_diagnosis: [diagnosis()], submit_workflow: [invalid] }).streamer, deps(fakeOffice(() => STOPS_AT_FILTER)));
    expect(state.status).toBe("failed");
    expect(state.summary).toContain("did not pass the automatic checks");
    expect(state.ownerSteps[0]).toContain("The workflow in the office is back as it was before that fix.");
    expect(buildHash(loadJobFiles(db, job.id).build!)).toBe(buildHash(before));

    // A fix that worked stays: it is the build the tests passed on.
    const db2 = openDb(":memory:");
    const job2 = doneJob(db2);
    const office = fakeOffice((_n, wf) => (JSON.stringify(wf.nodes).includes("REPLACE_WITH_EVENT_SLUG") ? STOPS_AT_FILTER : ALL_RAN));
    const passed = await runSelfFix(db2, job2.id, fakeModel({ submit_diagnosis: [diagnosis()], submit_workflow: [goodBuild()] }).streamer, deps(office));
    expect(passed.status).toBe("passed");
    expect(JSON.stringify(loadJobFiles(db2, job2.id).build)).toContain("discovery-call");
    expect(buildTested(db2, job2.id)).toBe("passed");
  });
});
