import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, createJob, getFlow, insertRun, listEvents, openDb, type DB } from "@/lib/db";
import { toCreateBody, type N8nClient, type N8nExecution, type N8nWorkflow, type N8nWorkflowInput } from "@/lib/n8n-client";
import { createTestCopy, ownerTestEmail, pushJobToN8n, runTest } from "@/lib/n8n-jobs";
import { TestRunError, judgeExecution, makeTestCopy, slowWebhookMessage, testTrigger, unsafeNodes } from "@/lib/test-run";
import { SAMPLE_BRIEF, SAMPLE_BUILD, SAMPLE_QA_PASS, SAMPLE_WORKFLOW } from "./fixtures";

const ME = "owner@example.com";
let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-testrun-"));
  process.env.PROJECTS_DIR = tmp;
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  delete process.env.PROJECTS_DIR;
});

const n = (name: string, type: string, parameters: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  id: name, name, type, typeVersion: 1, position: [0, 0], parameters, ...extra,
});
const chain = (...names: string[]) =>
  Object.fromEntries(names.slice(0, -1).map((from, i) => [from, { main: [[{ node: names[i + 1], type: "main", index: 0 }]] }]));

/** Webhook → Sheets → confirmation email → owner email → Telegram → CRM POST. */
const WEBHOOK_WF: N8nWorkflowInput = {
  name: "Clinic: enquiries",
  nodes: [
    n("Receive", "n8n-nodes-base.webhook", { httpMethod: "POST", path: "enquiry", authentication: "headerAuth" }, { credentials: { httpHeaderAuth: { id: "REPLACE_ME", name: "Form" } } }),
    n("Save Row", "n8n-nodes-base.googleSheets", { resource: "sheet", operation: "append" }),
    n("Confirm To Patient", "n8n-nodes-base.gmail", { resource: "message", operation: "send", sendTo: "={{ $json.body.email }}", options: { ccList: "boss@clinic.example", bccList: "x@clinic.example" } }),
    n("Mail Staff", "n8n-nodes-base.emailSend", { toEmail: "staff@clinic.example", ccEmail: "cc@clinic.example", subject: "New" }),
    n("Reply In Thread", "n8n-nodes-base.gmail", { resource: "message", operation: "reply", messageId: "={{ $json.id }}" }),
    n("Read Inbox", "n8n-nodes-base.gmail", { resource: "message", operation: "getAll" }),
    n("Ping Team", "n8n-nodes-base.telegram", { chatId: "12345", text: "hi" }),
    n("Create In CRM", "n8n-nodes-base.httpRequest", { method: "POST", url: "https://crm.example/api" }),
    n("Lookup", "n8n-nodes-base.httpRequest", { url: "https://crm.example/api" }),
    n("Nightly", "n8n-nodes-base.scheduleTrigger"),
  ],
  connections: chain("Receive", "Save Row", "Confirm To Patient", "Mail Staff", "Reply In Thread", "Read Inbox", "Ping Team", "Create In CRM", "Lookup"),
  settings: { executionOrder: "v1", errorWorkflow: "err1" },
};

const byName = (wf: N8nWorkflowInput, name: string) => wf.nodes.find((x) => x.name === name) as Record<string, any>;

describe("test copy safety rules", () => {
  it("only tests workflows that start with a Webhook or Manual trigger", () => {
    expect(testTrigger(WEBHOOK_WF).kind).toBe("webhook");
    expect(testTrigger({ ...WEBHOOK_WF, nodes: [n("Go", "n8n-nodes-base.manualTrigger")] }).kind).toBe("manual");
    expect(() => testTrigger(SAMPLE_WORKFLOW as unknown as N8nWorkflowInput)).toThrow(TestRunError); // Gmail trigger
    expect(() => makeTestCopy({ ...WEBHOOK_WF, nodes: [n("Nightly", "n8n-nodes-base.scheduleTrigger")] }, ME, "x")).toThrow(/Webhook or Manual/);
  });

  it("redirects every email to the owner and removes cc/bcc", () => {
    const { workflow, changes } = makeTestCopy(WEBHOOK_WF, ME, "abc");
    expect(byName(workflow, "Confirm To Patient").parameters).toMatchObject({ sendTo: ME, options: {} });
    expect(byName(workflow, "Mail Staff").parameters.toEmail).toBe(ME);
    expect(byName(workflow, "Mail Staff").parameters).not.toHaveProperty("ccEmail");
    expect(JSON.stringify(workflow)).not.toContain("clinic.example");
    expect(changes.join(" ")).toContain("recipient replaced with your own email");
  });

  it("switches off messaging nodes, Gmail replies, write HTTP calls and extra triggers; keeps reads", () => {
    const { workflow } = makeTestCopy(WEBHOOK_WF, ME, "abc");
    for (const name of ["Ping Team", "Create In CRM", "Reply In Thread", "Nightly"]) expect(byName(workflow, name).disabled, name).toBe(true);
    for (const name of ["Save Row", "Read Inbox", "Lookup", "Receive"]) expect(byName(workflow, name).disabled, name).toBeUndefined();
  });

  it("renames it [TEST], gives the webhook a private test path with no auth, drops credentials and the error workflow", () => {
    const copy = makeTestCopy(WEBHOOK_WF, ME, "abc");
    expect(copy.workflow.name).toBe("[TEST] Clinic: enquiries");
    expect(copy).toMatchObject({ trigger: "webhook", webhookPath: "ai-office-test-abc", httpMethod: "POST" });
    expect(byName(copy.workflow, "Receive").parameters).toMatchObject({ path: "ai-office-test-abc", authentication: "none" });
    expect(copy.workflow.nodes.every((x) => !("credentials" in x))).toBe(true);
    expect(copy.workflow.settings).toMatchObject({ saveManualExecutions: true, saveDataErrorExecution: "all" });
    expect(copy.workflow.settings).not.toHaveProperty("errorWorkflow");
    expect(copy.workflow).not.toHaveProperty("active");
    // the original is untouched
    expect(byName(WEBHOOK_WF, "Mail Staff").parameters.toEmail).toBe("staff@clinic.example");
  });

  it("rejects a missing or malformed owner email", () => {
    expect(() => makeTestCopy(WEBHOOK_WF, "not-an-email", "x")).toThrow(TestRunError);
    expect(() => ownerTestEmail({})).toThrow(/OWNER_TEST_EMAIL/);
    expect(ownerTestEmail({ OWNER_TEST_EMAIL: ` ${ME} ` })).toBe(ME);
  });

  it("re-checks the live workflow: the fresh copy is safe, an edited one is refused", () => {
    const { workflow } = makeTestCopy(WEBHOOK_WF, ME, "abc");
    expect(unsafeNodes(workflow, ME)).toEqual([]);
    expect(unsafeNodes(workflow, "OWNER@example.com")).toEqual([]); // case-insensitive match

    const edited = structuredClone(workflow);
    byName(edited, "Confirm To Patient").parameters.sendTo = "={{ $json.body.email }}";
    byName(edited, "Mail Staff").parameters.bccEmail = "someone@else.example";
    byName(edited, "Ping Team").disabled = false;
    byName(edited, "Create In CRM").disabled = false;
    byName(edited, "Reply In Thread").disabled = false;
    edited.name = "Clinic: enquiries";
    const problems = unsafeNodes(edited, ME).join("\n");
    for (const s of ["Confirm To Patient", "Mail Staff", "Ping Team", "Create In CRM", "Reply In Thread", "[TEST]"]) expect(problems).toContain(s);
    expect(unsafeNodes(WEBHOOK_WF, ME).length).toBeGreaterThan(4); // the real workflow is never safe to test
  });
});

describe("pass/fail from an n8n execution", () => {
  const ex = (status: string, resultData: object = {}): N8nExecution => ({ id: "42", status, data: { resultData } }) as N8nExecution;

  it("without happy-path rules: passes a run with no errors, and says only errors were checked", () => {
    const r = judgeExecution("missing-phone.json", ex("success", { lastNodeExecuted: "Save Row", runData: { Receive: [{}], "Save Row": [{}] } }));
    expect(r).toMatchObject({ status: "pass", executionId: "42", nodesRun: ["Receive", "Save Row"], failedNode: null });
    expect(r.message).toBe('Finished without errors; 2 nodes ran, ending at "Save Row". Only errors are checked for this test: compare the outcome with the test plan.');
  });

  it("fails with the node and message when the run errors", () => {
    const r = judgeExecution("t", ex("error", { error: { message: "Sheet not found", node: { name: "Save Row" } }, lastNodeExecuted: "Save Row", runData: { Receive: [{}] } }));
    expect(r).toMatchObject({ status: "fail", failedNode: "Save Row" });
    expect(r.message).toBe('Failed at "Save Row": Sheet not found');
  });

  it("fails when a node errored but the workflow carried on (continue on fail)", () => {
    const r = judgeExecution("t", ex("success", { runData: { Receive: [{}], "Save Row": [{ error: { message: "403 Forbidden" } }] } }));
    expect(r).toMatchObject({ status: "fail", failedNode: "Save Row" });
  });

  it("does not call an unfinished run a pass", () => {
    expect(judgeExecution("t", ex("running")).status).toBe("not_run");
  });
});

// ---------- job-level actions with a fake n8n ----------

function fakeN8n(opts: { live?: (wf: N8nWorkflow) => N8nWorkflow; executions?: N8nExecution[] } = {}) {
  const created: N8nWorkflowInput[] = [];
  const deleted: string[] = [];
  const store = new Map<string, N8nWorkflow>();
  const client = {
    baseUrl: "https://n8n.example.test",
    workflowUrl: (id: string) => `https://n8n.example.test/workflow/${id}`,
    async createWorkflow(input: N8nWorkflowInput, o: { stripCredentials?: boolean } = {}) {
      const wf = toCreateBody(input, o); // exactly what the real client would send
      const saved = { ...structuredClone(wf), id: `wf${created.length + 1}`, active: false };
      created.push(structuredClone(wf));
      store.set(saved.id, saved);
      return saved;
    },
    async getWorkflow(id: string) {
      const wf = store.get(id)!;
      return opts.live ? opts.live(structuredClone(wf)) : wf;
    },
    async listWorkflows() { return { data: [...store.values()] }; },
    async listCredentials() { return []; },
    async deleteTestWorkflow(id: string) {
      if (!store.has(id)) return false;
      store.delete(id);
      deleted.push(id);
      return true;
    },
    async listExecutions() { return { data: opts.executions ?? [] }; },
    async getExecution(id: string) { return (opts.executions ?? []).find((e) => e.id === id)!; },
  } as unknown as N8nClient;
  return { client, created, store, deleted };
}

function builtJob(db: DB, workflow: unknown = SAMPLE_WORKFLOW, errorWorkflow: unknown = null) {
  const client = createClient(db, "Clinic");
  const job = createJob(db, client.id, "Enquiries");
  const done = (agent: string, out: unknown) => insertRun(db, { job_id: job.id, agent_id: agent, status: "done", output_json: JSON.stringify(out), finished_at: new Date().toISOString() });
  done("maya", SAMPLE_BRIEF);
  done("kai", { ...SAMPLE_BUILD, workflow, errorWorkflow });
  done("rosa", SAMPLE_QA_PASS);
  return job;
}

const TESTABLE = {
  name: "Clinic: enquiries",
  nodes: [
    n("Receive", "n8n-nodes-base.webhook", { httpMethod: "POST", path: "enquiry" }, { typeVersion: 2.2 }),
    n("Save Row", "n8n-nodes-base.googleSheets", { resource: "sheet", operation: "append" }, { typeVersion: 4.7, onError: "continueRegularOutput" }),
    n("Confirm", "n8n-nodes-base.gmail", { resource: "message", operation: "send", sendTo: "={{ $json.body.email }}" }, { typeVersion: 2.2, credentials: { gmailOAuth2: { id: "REPLACE_ME", name: "Gmail (client)" } } }),
    n("Note", "n8n-nodes-base.stickyNote", { content: "Enquiries" }),
  ],
  connections: chain("Receive", "Save Row", "Confirm"),
  settings: { executionOrder: "v1" },
};
const ERROR_WF = {
  name: "Clinic: errors",
  nodes: [n("On Error", "n8n-nodes-base.errorTrigger"), n("Tell Owner", "n8n-nodes-base.gmail", { sendTo: "REPLACE_WITH_OWNER_EMAIL" }, { typeVersion: 2.2 })],
  connections: chain("On Error", "Tell Owner"),
  settings: { executionOrder: "v1" },
};

describe("push to my n8n", () => {
  it("pushes the error workflow first, links it, strips credentials, and stores the links", async () => {
    const db = openDb(":memory:");
    const job = builtJob(db, TESTABLE, ERROR_WF);
    const f = fakeN8n();
    const r = await pushJobToN8n(db, job.id, f.client);

    expect(f.created.map((w) => w.name)).toEqual(["Clinic: errors", "Clinic: enquiries"]);
    expect(f.created[1].settings).toMatchObject({ errorWorkflow: "wf1" });
    expect(JSON.stringify(f.created)).not.toContain("REPLACE_ME");
    expect(JSON.stringify(f.created)).not.toContain('"active"');
    expect(r).toMatchObject({ workflowId: "wf2", url: "https://n8n.example.test/workflow/wf2", errorWorkflowId: "wf1", verified: true });
    expect(getFlow(db, job.id).n8n).toMatchObject({ workflowId: "wf2", verified: true });
    expect(listEvents(db, job.id).at(-1)).toMatchObject({ agent_id: "kai", type: "push" });
  });

  it("refuses to push a workflow that fails the validator", async () => {
    const db = openDb(":memory:");
    const broken = structuredClone(TESTABLE);
    broken.nodes[1].type = "n8n-nodes-base.invented";
    const job = builtJob(db, broken);
    const f = fakeN8n();
    await expect(pushJobToN8n(db, job.id, f.client)).rejects.toThrow(/automatic checks/);
    expect(f.created).toHaveLength(0);
  });
});

describe("test run", () => {
  const okFetch = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
  const fast = { sleep: async () => {}, tries: 2 };

  it("uploads the safe copy, sends the payload to the test webhook, and reports PASS", async () => {
    const db = openDb(":memory:");
    const job = builtJob(db, TESTABLE);
    const out = (json: object) => [{ data: { main: [[{ json }]] } }];
    const f = fakeN8n({ executions: [{ id: "7", status: "success", startedAt: new Date(Date.now() + 1000).toISOString(), data: { resultData: { runData: {
      Receive: out({ body: { customer: "Test Customer", email: "test@example.com" } }),
      "Save Row": out({ Customer: "Test Customer", Email: "test@example.com" }),
      Confirm: out({ id: "msg1", labelIds: ["SENT"] }),
    } } } } as N8nExecution] });
    const tr = await createTestCopy(db, job.id, f.client, ME);
    expect(tr).toMatchObject({ trigger: "webhook", httpMethod: "POST" });
    expect(f.created[0].name).toBe("[TEST] Clinic: enquiries");
    expect((f.created[0].nodes.find((x) => x.name === "Confirm") as Record<string, any>).parameters.sendTo).toBe(ME);

    const sent: Array<{ url: string; body: unknown }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const r = await runTest(db, job.id, f.client, ME, "happy-path.json", { ...fast, fetchImpl });

    expect(sent).toHaveLength(1);
    // happy path: the app asks the test copy to clear old rows first
    expect(sent[0].url).toBe(`https://n8n.example.test/webhook-test/${tr.webhookPath}?aiOfficeClear=1`);
    expect(sent[0].body).toEqual(SAMPLE_QA_PASS.payloads[0].payload);
    expect(r).toMatchObject({ test: "happy-path.json", status: "pass", executionId: "7" });
    expect(getFlow(db, job.id).testRun!.results["happy-path.json"].status).toBe("pass");
    const md = fs.readFileSync(path.join(tmp, "clinic", job.id, "test-results.md"), "utf8");
    expect(md).toContain("| happy-path.json | ✅ PASS |");
  });

  it("reports FAIL with the failing node", async () => {
    const db = openDb(":memory:");
    const job = builtJob(db, TESTABLE);
    const f = fakeN8n({ executions: [{ id: "8", status: "error", startedAt: new Date(Date.now() + 1000).toISOString(), data: { resultData: { error: { message: "Sheet not found", node: { name: "Save Row" } } } } } as N8nExecution] });
    await createTestCopy(db, job.id, f.client, ME);
    const r = await runTest(db, job.id, f.client, ME, "happy-path.json", { ...fast, fetchImpl: okFetch });
    expect(r).toMatchObject({ status: "fail", failedNode: "Save Row" });
    expect(listEvents(db, job.id).at(-1)).toMatchObject({ agent_id: "rosa", type: "test_fail" });
  });

  it("says how to fix it when n8n is not listening (404), without marking a failure", async () => {
    const db = openDb(":memory:");
    const job = builtJob(db, TESTABLE);
    const f = fakeN8n();
    await createTestCopy(db, job.id, f.client, ME);
    const notListening = (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;
    const r = await runTest(db, job.id, f.client, ME, "happy-path.json", { ...fast, fetchImpl: notListening });
    expect(r.status).toBe("not_run");
    expect(r.message).toMatch(/Execute workflow/);
  });

  it("when n8n took the payload but no finished run is found, names the real button (Send) and the Execute click it needs", async () => {
    const db = openDb(":memory:");
    const job = builtJob(db, TESTABLE);
    const f = fakeN8n();
    await createTestCopy(db, job.id, f.client, ME);
    const r = await runTest(db, job.id, f.client, ME, "happy-path.json", { ...fast, fetchImpl: okFetch });
    expect(r.status).toBe("not_run");
    expect(r.message).toContain('click "Execute workflow" in n8n, then press Send');
    expect(r.message).not.toContain("Check result");
  });

  describe("a webhook that takes longer than 30 seconds to answer", () => {
    // What fetch throws when AbortSignal.timeout() fires.
    const timesOut = (async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); }) as unknown as typeof fetch;

    it("is not called a connection problem: the finished run is read and judged as usual", async () => {
      const db = openDb(":memory:");
      const job = builtJob(db, TESTABLE);
      const f = fakeN8n({ executions: [{ id: "8", status: "error", startedAt: new Date(Date.now() + 1000).toISOString(), data: { resultData: { error: { message: "Sheet not found", node: { name: "Save Row" } } } } } as N8nExecution] });
      await createTestCopy(db, job.id, f.client, ME);
      const r = await runTest(db, job.id, f.client, ME, "happy-path.json", { ...fast, fetchImpl: timesOut });
      expect(r).toMatchObject({ status: "fail", failedNode: "Save Row", executionId: "8" });
    });

    it("with no finished run yet, says it was slow and what to do, without marking a failure", async () => {
      const db = openDb(":memory:");
      const job = builtJob(db, TESTABLE);
      const f = fakeN8n();
      await createTestCopy(db, job.id, f.client, ME);
      const r = await runTest(db, job.id, f.client, ME, "happy-path.json", { ...fast, fetchImpl: timesOut });
      expect(r.status).toBe("not_run");
      expect(r.message).toBe(slowWebhookMessage("Send"));
      expect(r.message).toContain("not a connection problem");
      expect(r.message).not.toMatch(/could not reach|internet connection/i);
    });

    it("a real connection failure still says so", async () => {
      const db = openDb(":memory:");
      const job = builtJob(db, TESTABLE);
      const f = fakeN8n();
      await createTestCopy(db, job.id, f.client, ME);
      const offline = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
      const r = await runTest(db, job.id, f.client, ME, "happy-path.json", { ...fast, fetchImpl: offline });
      expect(r.status).toBe("not_run");
      expect(r.message).toContain("Could not reach the test webhook");
    });
  });

  it("sends nothing if the test workflow was edited in n8n to email someone else", async () => {
    const db = openDb(":memory:");
    const job = builtJob(db, TESTABLE);
    const f = fakeN8n({
      live: (wf) => {
        (wf.nodes.find((x) => x.name === "Confirm") as Record<string, any>).parameters.sendTo = "patient@real.example";
        return wf;
      },
    });
    await createTestCopy(db, job.id, f.client, ME);
    let called = 0;
    const fetchImpl = (async () => { called++; return new Response("{}"); }) as unknown as typeof fetch;
    await expect(runTest(db, job.id, f.client, ME, "happy-path.json", { ...fast, fetchImpl })).rejects.toThrow(/someone other than you/);
    expect(called).toBe(0);
  });

  it("refuses unknown payloads, a missing test copy, and non-testable triggers", async () => {
    const db = openDb(":memory:");
    const job = builtJob(db, TESTABLE);
    const f = fakeN8n();
    await expect(runTest(db, job.id, f.client, ME, "happy-path.json", fast)).rejects.toThrow(/Upload the \[TEST\] copy first/);
    await createTestCopy(db, job.id, f.client, ME);
    await expect(runTest(db, job.id, f.client, ME, "nope.json", { ...fast, fetchImpl: okFetch })).rejects.toThrow(/No sample payload/);

    const gmailJob = builtJob(openDb(":memory:"));
    void gmailJob;
    const db2 = openDb(":memory:");
    const job2 = builtJob(db2); // starts with a Gmail trigger
    await expect(createTestCopy(db2, job2.id, fakeN8n().client, ME)).rejects.toThrow(/Webhook or Manual/);
  });
});
