import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_CREDENTIALS } from "@/config/test-run";
import type { FinalMessage, ModelStreamer, StreamRequest } from "@/lib/agents/llm";
import { loadJobFiles } from "@/lib/agents/team";
import { createClient, createJob, getFlow, insertRun, listRuns, openDb, setFlow, updateJob, type DB } from "@/lib/db";
import { checkHandover, ownerList } from "@/lib/handover/check";
import { N8nError, type N8nClient, type N8nExecution, type N8nWorkflow, type N8nWorkflowInput } from "@/lib/n8n-client";
import { runSelfFix, selfFixReportMd } from "@/lib/self-fix/loop";
import { SETUP, TestRunError, autoTrigger, chatMessage, formFields, handTest, makeTestCopy, testTrigger, triggerItems, waitsForPerson } from "@/lib/test-run";
import { SAMPLE_ARCHITECTURE, SAMPLE_BRIEF, SAMPLE_QA_PASS, SAMPLE_REQUIREMENTS } from "./fixtures";
import { BROKEN_BUILD, LOGINS, fakeN8n, fixedBuild } from "./handover-fixtures";

/**
 * "Test and fix" for every kind of trigger (the owner's request of
 * 2026-11-15): a form is filled in, a chat gets a message, a schedule is
 * started directly, an app's trigger is faked with sample data while every
 * later step runs for real, and what cannot be tested is said plainly with
 * one test to do by hand.
 */

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-triggers-"));
  process.env.PROJECTS_DIR = tmp;
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  delete process.env.PROJECTS_DIR;
});

const OWNER = "owner@example.com";
type Params = Record<string, unknown>;
const step = (name: string, type: string, typeVersion: number, x: number, parameters: Params = {}, extra: Params = {}) => ({
  id: name.toLowerCase().replace(/\s+/g, "-"), name, type, typeVersion, position: [x, 0] as [number, number], parameters, ...extra,
});
const to = (name: string) => ({ main: [[{ node: name, type: "main", index: 0 }]] });

const FORM = step("Enquiry Form", "n8n-nodes-base.formTrigger", 2.6, 0, {
  authentication: "none", formTitle: "Contact us", formFields: { values: [{ fieldLabel: "Name", fieldType: "text" }, { fieldLabel: "Email", fieldType: "text" }, { fieldLabel: "Message", fieldType: "textarea" }] },
  responseMode: "onReceived", options: { path: "enquiry" },
});
const CHAT = step("Shop Chat", "@n8n/n8n-nodes-langchain.chatTrigger", 1.5, 0, { public: false, options: {} });
const SCHEDULE = step("Every Morning", "n8n-nodes-base.scheduleTrigger", 1.4, 0, { rule: { interval: [{ field: "days" }] } });
const MAIL = step("New Email", "n8n-nodes-base.gmailTrigger", 1.4, 0, { event: "messageReceived", simple: true }, { credentials: { gmailOAuth2: { id: "cred-gmail", name: "Gmail account" } } });
const WORK = ["Prepare Enquiry", "Keep Enquiry"];

/** A build that starts with the given trigger: trigger -> Prepare Enquiry -> Keep Enquiry (plus any steps given, after it). */
function buildWith(trigger: ReturnType<typeof step>, more: Array<ReturnType<typeof step>> = []) {
  const chain = [trigger.name, ...WORK, ...more.map((m) => m.name)];
  return {
    summary: "Built the enquiry workflow.",
    workflow: {
      name: "Sample: enquiries",
      nodes: [
        trigger,
        step("Prepare Enquiry", "n8n-nodes-base.set", 3.4, 220, { mode: "manual", assignments: { assignments: [{ id: "a1", name: "Name", type: "string", value: "={{ $json.Name }}" }] }, options: {} }),
        step("Keep Enquiry", "n8n-nodes-base.noOp", 1, 440),
        ...more,
        step("Note", "n8n-nodes-base.stickyNote", 1, 0, { content: "## Enquiries\nEvery enquiry is prepared and kept." }),
      ],
      connections: Object.fromEntries(chain.slice(0, -1).map((name, i) => [name, to(chain[i + 1])])),
      settings: { executionOrder: "v1" },
    },
    errorWorkflow: null, credentialPlaceholders: [], uncertain: [],
  };
}
const qaWith = (payloads: Array<{ fileName: string; payload: unknown }>) => ({
  ...SAMPLE_QA_PASS,
  testCases: [
    payloads.length
      ? { id: "T1", title: "New enquiry", kind: "happy_path", payloadFile: payloads[0].fileName, mustRunNodes: WORK, steps: ["Send the sample enquiry"], expected: "The enquiry is kept" }
      : { id: "T1", title: "The run", kind: "happy_path", payloadFile: null, mustRunNodes: WORK, steps: ["Start the workflow"], expected: "It finishes" },
    { id: "T2", title: "The app is down", kind: "error_case", payloadFile: null, mustRunNodes: [], steps: ["Disconnect the app"], expected: "The owner is told" },
  ],
  payloads: payloads.map((p) => ({ description: "Sample data", ...p })),
});
const FORM_DATA = { Name: "[TEST] Jordan Lee", Email: "jordan.lee@example.com", Message: "Group booking? Ref test-{{RUN}}-001" };

// ---------- a stand-in for n8n ----------

function ran(id: string, names: string[], json: Record<string, unknown> = { ok: true }): N8nExecution {
  const runData = Object.fromEntries(names.map((name) => [name, [{ data: { main: [[{ json }]] } }]]));
  return { id, status: "success", startedAt: new Date().toISOString(), data: { resultData: { lastNodeExecuted: names.at(-1), runData } } } as N8nExecution;
}
function fakeOffice(logins: Array<{ id: string; name: string; type: string }> = []) {
  const workflows = new Map<string, N8nWorkflow>();
  const runs = new Map<string, N8nExecution>();
  const log = { created: [] as string[], updated: [] as string[], calls: [] as Array<{ tool: string; args: Record<string, unknown>; copy: N8nWorkflow }> };
  let ids = 0;
  const client = {
    baseUrl: "https://n8n.example.test",
    workflowUrl: (id: string) => `https://n8n.example.test/workflow/${id}`,
    listCredentials: async () => logins,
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
    updateTestWorkflow: async (id: string, wf: N8nWorkflowInput) => {
      const current = workflows.get(id);
      if (!current || !current.name.startsWith("[TEST]") || current.active) throw new Error("Refused to change");
      workflows.set(id, { ...structuredClone(wf), id, active: false, activeVersionId: null });
      log.updated.push(id);
      return workflows.get(id)!;
    },
    deleteTestWorkflow: async (id: string) => workflows.delete(id),
    getExecution: async (id: string) => runs.get(id)!,
  } as unknown as N8nClient;
  const mcp = {
    callTool: async (tool: string, args: Record<string, unknown>) => {
      const copy = structuredClone(workflows.get(String(args.workflowId))!);
      log.calls.push({ tool, args, copy });
      if (tool === "prepare_workflow_pin_data") return { nodeSchemasToGenerate: { "New Email": { type: "object", properties: { subject: { type: "string" }, from: { type: "string" } } } } };
      if (tool !== "execute_workflow" && tool !== "test_workflow") throw new Error(`unexpected tool ${tool}`);
      const id = String(200 + log.calls.length);
      // Every step that is switched on runs, in the order of the copy (the office's own helper steps included).
      // Each step hands on what the trigger was given.
      const given = (args.inputs as { formData?: Record<string, unknown> } | undefined)?.formData ?? { ok: true };
      runs.set(id, ran(id, copy.nodes.filter((n) => n.disabled !== true && n.type !== "n8n-nodes-base.stickyNote").map((n) => String(n.name)), given));
      return tool === "test_workflow" ? { executionId: id, status: "success" } : { executionId: id };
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
const noModel = () => fakeModel({}).streamer;

function doneJob(db: DB, build: unknown, qa: unknown) {
  const client = createClient(db, `Trigger Cafe ${++n}`);
  const job = createJob(db, client.id, SAMPLE_BRIEF.jobTitle);
  const add = (agent: string, json: unknown) => insertRun(db, { job_id: job.id, agent_id: agent, status: "done", output_json: JSON.stringify(json), finished_at: new Date().toISOString() });
  add("maya", SAMPLE_BRIEF);
  add("arjun", SAMPLE_REQUIREMENTS);
  add("lena", SAMPLE_ARCHITECTURE);
  add("kai", build);
  add("rosa", qa);
  updateJob(db, job.id, { stage: "done", status: "done" });
  const flow = getFlow(db, job.id);
  flow.testAsk = { askedAt: "x", writes: [], messages: [] };
  flow.testSetup = { answeredAt: "x", allowWrites: true, testChannels: [] };
  flow.freshIdsChecked = true;
  setFlow(db, job.id, flow);
  return job;
}
const deps = (o: ReturnType<typeof fakeOffice>, extra: Record<string, unknown> = {}) => ({ client: o.client, mcp: o.mcp, ownerEmail: OWNER, sheet: null, tools: null, sleep: async () => {}, waitTries: 2, ...extra });
const starts = (o: ReturnType<typeof fakeOffice>) => o.log.calls.filter((c) => c.tool === "execute_workflow" || c.tool === "test_workflow");

// ---------- which trigger, and what it is given ----------

describe("telling how a workflow starts", () => {
  const wf = (trigger: ReturnType<typeof step>, more: Array<ReturnType<typeof step>> = []) => buildWith(trigger, more).workflow as unknown as N8nWorkflowInput;

  it("knows every kind of trigger, and treats any other trigger as an app's trigger", () => {
    expect(autoTrigger(wf(FORM))).toMatchObject({ kind: "form", node: { name: "Enquiry Form" } });
    expect(autoTrigger(wf(CHAT)).kind).toBe("chat");
    expect(autoTrigger(wf(SCHEDULE)).kind).toBe("schedule");
    expect(autoTrigger(wf(MAIL)).kind).toBe("app");
    expect(autoTrigger(wf(step("On Error", "n8n-nodes-base.errorTrigger", 1, 0))).kind).toBe("app");
    expect(autoTrigger(wf(step("Hook", "n8n-nodes-base.webhook", 2.2, 0, { path: "x" }))).kind).toBe("webhook");
    expect(autoTrigger(wf(step("Start", "n8n-nodes-base.manualTrigger", 1, 0))).kind).toBe("manual");
    expect(() => autoTrigger({ name: "x", nodes: [step("Only", "n8n-nodes-base.set", 3.4, 0)], connections: {} } as unknown as N8nWorkflowInput)).toThrow(/no trigger step/);
  });

  it("leaves the hand test card's rule as it was: only a Webhook or Manual trigger", () => {
    expect(() => testTrigger(wf(FORM))).toThrow(TestRunError);
    expect(() => makeTestCopy(wf(FORM), OWNER, "abc123")).toThrow(/Webhook or Manual/);
  });

  it("turns Rosa's sample data into what each trigger is given", () => {
    expect(formFields(FORM_DATA)).toEqual(FORM_DATA);
    expect(formFields({ body: FORM_DATA })).toEqual(FORM_DATA); // written the way n8n shows a webhook
    expect(formFields({})).toEqual({});
    expect(chatMessage({ chatInput: "Opening hours?" })).toBe("Opening hours?");
    expect(chatMessage("Opening hours?")).toBe("Opening hours?");
    expect(chatMessage({ message: "Hi" })).toBe("Hi");
    expect(chatMessage({ other: 1 })).toBe("");
    expect(triggerItems({ subject: "Hi" })).toEqual([{ json: { subject: "Hi" } }]);
    expect(triggerItems([{ subject: "A" }, { json: { subject: "B" } }])).toEqual([{ json: { subject: "A" } }, { json: { subject: "B" } }]);
    expect(triggerItems("nothing")).toEqual([]);
  });

  it("knows a workflow that waits for a person, from the kind of step (any app)", () => {
    expect(waitsForPerson(wf(FORM))).toBeNull();
    expect(waitsForPerson(wf(FORM, [step("Second Page", "n8n-nodes-base.form", 1, 660, { operation: "page" })]))).toContain('"Second Page" shows a further form page');
    expect(waitsForPerson(wf(FORM, [step("Wait For Reply", "n8n-nodes-base.wait", 1.1, 660, { resume: "webhook" })]))).toContain("waits for a person or another system");
    expect(waitsForPerson(wf(FORM, [step("Pause", "n8n-nodes-base.wait", 1.1, 660, { resume: "timeInterval", amount: 5 })]))).toBeNull();
    expect(waitsForPerson(wf(FORM, [step("Ask Manager", "n8n-nodes-base.slack", 2.7, 660, { operation: "sendAndWait" })]))).toContain("waits for a person's answer");
    expect(waitsForPerson(wf(FORM, [step("Ask Manager", "n8n-nodes-base.slack", 2.7, 660, { operation: "sendAndWait" }, { disabled: true })]))).toBeNull();
  });

  it("writes one exact hand test for each kind of trigger", () => {
    expect(handTest("Enquiries", "form", "Enquiry Form")[0]).toContain("fill it in with made-up details");
    expect(handTest("Enquiries", "chat", "Shop Chat")[0]).toContain('"Open chat"');
    expect(handTest("Enquiries", "app", "New Email")[0]).toContain('whatever the step "New Email" listens for');
    expect(handTest("Enquiries", "schedule", "Every Morning")).toHaveLength(2);
  });
});

describe("the [TEST] copy for the office's own runs", () => {
  const auto = { allowWrites: false, testChannels: [] };

  it("gives a form its own address, and says a faked trigger is faked", () => {
    const form = makeTestCopy(buildWith(FORM).workflow as unknown as N8nWorkflowInput, OWNER, "abc123", { auto });
    expect(form).toMatchObject({ start: "form", trigger: "manual", todo: [] });
    expect((form.workflow.nodes[0].parameters as { options: { path: string } }).options.path).toBe("ai-office-test-abc123");
    expect(form.workflow.settings).toMatchObject({ availableInMCP: true });

    const app = makeTestCopy(buildWith(MAIL).workflow as unknown as N8nWorkflowInput, OWNER, "abc123", { auto, credentials: [{ id: "cred-gmail", name: "Gmail account", type: "gmailOAuth2" }] });
    expect(app.start).toBe("app");
    expect(app.changes).toContain('"New Email": sample data stands in for this trigger in the test. Every step after it runs for real.');
    // The faked trigger needs no login in the copy, and nobody is asked to pick one.
    expect(app.workflow.nodes[0].credentials).toBeUndefined();
    expect(app.todo).toEqual([]);
  });

  it('writes "clear old test rows first" into the copy itself for a trigger that cannot carry that note', () => {
    const rule = TEST_CREDENTIALS.find((r) => r.credentialType === "googleSheetsOAuth2Api")!;
    const sheetLogin = { id: "cred-sheets", name: rule.name, type: rule.credentialType };
    const save = step("Save Row", "n8n-nodes-base.googleSheets", 4.7, 660, {
      resource: "sheet", operation: "append", documentId: { __rl: true, mode: "id", value: "real" }, sheetName: { __rl: true, mode: "name", value: "Enquiries" },
      columns: { mappingMode: "defineBelow", value: { Name: "={{ $json.Name }}" }, matchingColumns: [], schema: [] },
    });
    const wf = buildWith(FORM, [save]).workflow as unknown as N8nWorkflowInput;
    const opts = (clearNow: boolean) => ({ sheet: { id: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789", tab: "TEST tab" }, credentials: [sheetLogin], auto: { ...auto, clearNow } });
    const asked = (clearNow: boolean) => {
      const node = makeTestCopy(wf, OWNER, "abc123", opts(clearNow)).workflow.nodes.find((x) => x.name === SETUP.clearAsked)!;
      return (node.parameters as { conditions: { conditions: Array<{ leftValue: string }> } }).conditions.conditions[0].leftValue;
    };
    expect(asked(true)).toBe("={{ true }}");
    expect(asked(false)).toBe("={{ false }}");
  });
});

// ---------- the loop ----------

describe("Test and fix starts every kind of trigger by itself", () => {
  it("fills in a Form Trigger with the sample data", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, buildWith(FORM), qaWith([{ fileName: "happy-path.json", payload: FORM_DATA }]));
    const office = fakeOffice();
    const state = await runSelfFix(db, job.id, noModel(), deps(office));

    expect(state.status).toBe("passed");
    expect(state.summary).toBe("All 1 test pass in n8n without a single fix.");
    const [start] = starts(office);
    expect(start.tool).toBe("execute_workflow");
    expect(start.args).toMatchObject({ executionMode: "manual", triggerNodeName: "Enquiry Form" });
    const sent = (start.args.inputs as { formData: Record<string, string> }).formData;
    expect(sent.Name).toBe("[TEST] Jordan Lee");
    expect(sent.Email).toBe("jordan.lee@example.com");
    expect(sent.Message).toMatch(/^Group booking\? Ref test-[a-z0-9]+-001$/); // a fresh ID where Rosa wrote {{RUN}}
    expect(getFlow(db, job.id).testRun).toMatchObject({ start: "form", trigger: "manual", auto: true });
    expect(office.workflows.get("t1")!.name).toBe("[TEST] Sample: enquiries");
  });

  it("sends a Chat Trigger one message", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, buildWith(CHAT), qaWith([{ fileName: "question.json", payload: { chatInput: "Do you take group bookings?" } }]));
    const office = fakeOffice();
    const state = await runSelfFix(db, job.id, noModel(), deps(office));
    expect(state.status).toBe("passed");
    expect(starts(office)[0].args).toEqual({ workflowId: "t1", executionMode: "manual", triggerNodeName: "Shop Chat", inputs: { chatInput: "Do you take group bookings?" } });
  });

  it("starts a Schedule Trigger directly, with nothing, as one run", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, buildWith(SCHEDULE), qaWith([]));
    const office = fakeOffice();
    const state = await runSelfFix(db, job.id, noModel(), deps(office));
    expect(state.status).toBe("passed");
    expect(state.tries.map((t) => t.test)).toEqual(["scheduled-run"]);
    expect(starts(office)).toHaveLength(1);
    expect(starts(office)[0].args).toEqual({ workflowId: "t1", executionMode: "manual", triggerNodeName: "Every Morning" });
  });

  it("fakes an app's trigger with the sample data, runs the rest for real, and says the trigger is not tested", async () => {
    const db = openDb(":memory:");
    const mail = { id: "mail-{{RUN}}", subject: "Booking question", from: "jordan.lee@example.com" };
    const job = doneJob(db, buildWith(MAIL), qaWith([{ fileName: "new-email.json", payload: mail }]));
    const office = fakeOffice([{ id: "cred-gmail", name: "Gmail account", type: "gmailOAuth2" }]);
    const state = await runSelfFix(db, job.id, noModel(), deps(office));

    expect(state.status).toBe("passed");
    const [start] = starts(office);
    expect(start.tool).toBe("test_workflow"); // never execute_workflow: n8n cannot make the app fire
    const pins = start.args.pinData as Record<string, Array<{ json: Record<string, string> }>>;
    // Sample data for the trigger and nothing else: every other step runs for real.
    expect(Object.keys(pins)).toEqual(["New Email"]);
    expect(pins["New Email"]).toHaveLength(1);
    expect(pins["New Email"][0].json).toMatchObject({ subject: "Booking question", from: "jordan.lee@example.com" });
    expect(pins["New Email"][0].json.id).toMatch(/^mail-[a-z0-9]+$/);
    expect(start.args).toMatchObject({ workflowId: "t1", triggerNodeName: "New Email" });

    expect(state.summary).toContain('The trigger "New Email" was faked with sample data, so it is not tested');
    expect(state.notTested.join("\n")).toContain('The trigger "New Email" itself was not tested');
    expect(state.notTested.join("\n")).toContain('click "Execute workflow"');
    expect(selfFixReportMd(state)).toContain("## Not tested");
  });

  it("says plainly when a workflow cannot be tested by itself, runs nothing, and puts one hand test on the owner's list", async () => {
    const db = openDb(":memory:");
    const page = step("Second Page", "n8n-nodes-base.form", 1, 660, { operation: "page" });
    const job = doneJob(db, buildWith(FORM, [page]), qaWith([{ fileName: "happy-path.json", payload: FORM_DATA }]));
    const office = fakeOffice();
    const state = await runSelfFix(db, job.id, noModel(), deps(office));

    expect(state.status).toBe("needs_owner");
    expect(state.summary).toContain("The office cannot test this workflow by itself");
    expect(state.summary).toContain('"Second Page" shows a further form page');
    expect(state.ownerSteps).toHaveLength(2);
    expect(state.ownerSteps[0]).toContain('open the workflow "Sample: enquiries" and click "Execute workflow"');
    expect(state.notTested).toEqual(['The whole workflow was not tested by the office: the step "Second Page" shows a further form page and waits for a person to fill it in.']);
    // Nothing was created or started in n8n.
    expect(office.log.created).toEqual([]);
    expect(office.log.calls).toEqual([]);
    expect(selfFixReportMd(state)).toContain("## What you must do");
  });

  it("has Rosa write the sample data for the trigger when it is not what the trigger is given", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, buildWith(FORM), qaWith([{ fileName: "happy-path.json", payload: {} }]));
    const office = fakeOffice();
    const model = fakeModel({ submit_qa: [qaWith([{ fileName: "happy-path.json", payload: FORM_DATA }])] });
    const state = await runSelfFix(db, job.id, model.streamer, deps(office));

    expect(state.status).toBe("passed");
    expect(model.requests).toHaveLength(1);
    const told = JSON.stringify(model.requests[0].messages);
    expect(told).toContain("is not what this trigger is given");
    expect(told).toContain("whose keys are exactly the form's field labels");
    expect(told).toContain('\\"Name\\", \\"Email\\", \\"Message\\"');
    expect((starts(office)[0].args.inputs as { formData: Record<string, string> }).formData.Email).toBe("jordan.lee@example.com");
    expect(loadJobFiles(db, job.id).qa!.payloads[0].payload).toEqual(FORM_DATA);
  });

  it("clears the test tab once per pass for a form: the note is in the copy for the first test only", async () => {
    const rule = TEST_CREDENTIALS.find((r) => r.credentialType === "googleSheetsOAuth2Api")!;
    const sheetLogin = { id: "cred-sheets", name: rule.name, type: rule.credentialType };
    const save = step("Save Row", "n8n-nodes-base.googleSheets", 4.7, 660, {
      resource: "sheet", operation: "append", documentId: { __rl: true, mode: "list", value: "real-doc", cachedResultName: "Enquiries" }, sheetName: { __rl: true, mode: "list", value: "gid=0", cachedResultName: "Sheet1" },
      columns: { mappingMode: "defineBelow", value: { Name: "={{ $json.Name }}" }, matchingColumns: [], schema: [] },
    }, { credentials: { googleSheetsOAuth2Api: { id: "cred-sheets", name: rule.name } } });
    const db = openDb(":memory:");
    const qa = qaWith([{ fileName: "happy-path.json", payload: FORM_DATA }, { fileName: "no-message.json", payload: { Name: "[TEST] Sam Roe", Email: "sam@example.com", Message: "" } }]);
    const job = doneJob(db, buildWith(FORM, [save]), qa);
    const office = fakeOffice([sheetLogin]);
    const st = await runSelfFix(db, job.id, noModel(), deps(office, { sheet: { id: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789", tab: "TEST tab" } }));
    expect(st.summary).toBe("All 2 tests pass in n8n without a single fix.");

    const flag = (wf: N8nWorkflow) => (wf.nodes.find((x) => x.name === SETUP.clearAsked)!.parameters as { conditions: { conditions: Array<{ leftValue: string }> } }).conditions.conditions[0].leftValue;
    const [first, second] = starts(office);
    expect(flag(first.copy)).toBe("={{ true }}");
    expect(flag(second.copy)).toBe("={{ false }}");
    expect(flag(office.workflows.get("t1")!)).toBe("={{ false }}");
    // The copy's Sheets step writes to the test sheet, never to the real one.
    expect((first.copy.nodes.find((x) => x.name === "Save Row")!.parameters as { documentId: { value: string } }).documentId.value).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
  });
});

// ---------- Kai's check, before any test ----------

describe("Test and fix begins with Kai's check of every step, against n8n as it is now", () => {
  const STEPS = ["Booking Webhook", "Only Discovery Calls", "Create Lead Page", "Post New Lead"];
  const qa = {
    ...SAMPLE_QA_PASS,
    testCases: [
      { id: "T1", title: "New booking", kind: "happy_path", payloadFile: "happy-path.json", mustRunNodes: STEPS, steps: ["Send the sample booking"], expected: "A lead page" },
      { id: "T2", title: "Notion down", kind: "error_case", payloadFile: null, mustRunNodes: [], steps: ["Disconnect Notion"], expected: "The team is told" },
    ],
    payloads: [{ fileName: "happy-path.json", description: "A new booking", payload: { type: "discovery-call", name: "Jordan Lee", email: "jordan@example.com" } }],
  };
  const kaiRuns = (db: DB, jobId: string) => listRuns(db, jobId).filter((r) => r.agent_id === "kai");

  it("checks for free and asks Kai nothing when there is nothing he can settle", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, fixedBuild(), qa);
    const office = fakeOffice(LOGINS);
    const n8n = fakeN8n();
    const before = kaiRuns(db, job.id).length;
    const state = await runSelfFix(db, job.id, noModel(), deps(office, { tools: n8n.tools }));
    expect(state.status).toBe("passed");
    // The check was really made against n8n, and is kept as a run of Kai's that carries the build.
    expect(n8n.asked.lookups.length).toBeGreaterThan(0);
    expect(kaiRuns(db, job.id).length).toBe(before + 1);
    expect(state.spentUsd).toBe(0);
  });

  it("has Kai fill in what the check newly found, before the first test, and counts the cost", async () => {
    const db = openDb(":memory:");
    const job = doneJob(db, BROKEN_BUILD, qa);
    const office = fakeOffice(LOGINS);
    const model = fakeModel({ submit_workflow: [fixedBuild()] });
    const state = await runSelfFix(db, job.id, model.streamer, deps(office, { tools: fakeN8n().tools }));
    expect(model.requests.map((r) => r.tool)).toEqual(["submit_workflow"]);
    expect(JSON.stringify(model.requests[0].messages)).toContain("Leads");
    expect(state.status).toBe("passed");
    expect(state.spentUsd).toBeGreaterThan(0);
    // A correction before the tests is a fix too, and the summary says so (seen in the drill of 2026-11-15: it used to say "without a single fix").
    expect(state.summary).toContain("without a fix after a failed test. Before the tests, Kai corrected what his check of every step found against your n8n.");
    expect(state.summary).not.toContain("without a single fix");
    // The test ran on the build Kai filled in: the copy holds the real data source, and nothing ran before the fill.
    const [start] = starts(office);
    expect(JSON.stringify(start.copy.nodes)).toContain("ds-leads-1");
    expect(loadJobFiles(db, job.id).build!.summary).toBe(fixedBuild().summary);
  });

  it("does not pay Kai again for findings he could not settle last time", async () => {
    const db = openDb(":memory:");
    // As the pipeline leaves a job: the build as the last check left it, and that check's list saved on the job.
    const last = await checkHandover(structuredClone(BROKEN_BUILD) as never, fakeN8n().tools);
    const job = doneJob(db, last.build, qa);
    const known = ownerList(await checkHandover(structuredClone(last.build), fakeN8n().tools));
    const flow = getFlow(db, job.id);
    flow.handover = { ...(flow.handover ?? {}), owner: known } as never;
    setFlow(db, job.id, flow);
    const office = fakeOffice(LOGINS);
    const state = await runSelfFix(db, job.id, noModel(), deps(office, { tools: fakeN8n().tools }));
    // No AI was asked (the fake model has nothing queued and would have failed the go).
    expect([state.status, state.summary]).not.toContain("failed");
    expect(state.summary).not.toContain("fake model");
    expect(state.spentUsd).toBe(0);
  });
});