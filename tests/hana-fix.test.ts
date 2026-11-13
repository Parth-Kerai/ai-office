import { describe, expect, it } from "vitest";
import type { FinalMessage, ModelStreamer, StreamRequest } from "@/lib/agents/llm";
import { openDb, type DB } from "@/lib/db";
import { HanaError, buildDiagnosisInput, canSpendOnIssue, diagnoseIssue, executionForHana, maskPersonal, teachSteps, workflowForHana } from "@/lib/hana/diagnose";
import { FixError, SLOW_WEBHOOK_MESSAGE, applyChanges, approveFix, canApply, getAt, parsePath, prepareFix, recheckIssue, rollbackFix, testFix, type FixState } from "@/lib/hana/fix";
import { issueView } from "@/lib/hana/service";
import { addLesson, getBackup, getIssue, lessonsFor, listIssues, updateIssue, upsertIssues } from "@/lib/hana/store";
import { toCreateBody, type N8nClient, type N8nExecution, type N8nWorkflow, type N8nWorkflowInput } from "@/lib/n8n-client";
import { DiagnosisSchema } from "@/lib/schemas/hana";

const ME = "owner@example.com";
const ENV = { TEST_SHEET_ID: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abc" };
const iso = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000).toISOString();

// ---------- a real-looking workflow with one broken expression ----------

const node = (name: string, type: string, parameters: object = {}, extra: object = {}) => ({ id: name, name, type, typeVersion: 1, position: [0, 0], parameters, ...extra });
const chain = (...names: string[]) => Object.fromEntries(names.slice(0, -1).map((from, i) => [from, { main: [[{ node: names[i + 1], type: "main", index: 0 }]] }]));

function liveWorkflow(over: Partial<N8nWorkflow> = {}): N8nWorkflow {
  return {
    id: "wf-live", name: "Leads to sheet", activeVersionId: "v1", versionId: "v1", updatedAt: iso(9000), isArchived: false,
    staticData: { lastId: 7 },
    nodes: [
      node("Lead Form", "n8n-nodes-base.webhook", { httpMethod: "POST", path: "leads" }, { typeVersion: 2.2, webhookId: "wh-1" }),
      node("Clean Up", "n8n-nodes-base.set", { assignments: { assignments: [{ id: "a1", name: "email", value: "={{ $json.body.emial }}", type: "string" }, { id: "a2", name: "name", value: "={{ $json.body.name }}", type: "string" }] }, options: {} }),
      node("Save Lead", "n8n-nodes-base.googleSheets", { resource: "sheet", operation: "append", documentId: { __rl: true, mode: "id", value: "1RealClientSheet0000000000000000000000000000" }, sheetName: { __rl: true, mode: "name", value: "Leads" }, columns: { mappingMode: "defineBelow", value: { Email: "={{ $json.email }}", Name: "={{ $json.name }}" }, matchingColumns: [] } }, { typeVersion: 4.7, credentials: { googleSheetsOAuth2Api: { id: "c-sheets", name: "Google Sheets account" } } }),
      node("Thank Lead", "n8n-nodes-base.gmail", { resource: "message", operation: "send", sendTo: "={{ $json.Email }}", subject: "Thanks" }, { typeVersion: 2.2, credentials: { gmailOAuth2: { id: "c-gmail", name: "Spot Gmail" } } }),
      node("Add To CRM", "n8n-nodes-base.hubspot", { resource: "contact" }, { credentials: { hubspotApi: { id: "c-hub", name: "HubSpot" } } }),
    ] as any,
    connections: chain("Lead Form", "Clean Up", "Save Lead", "Thank Lead", "Add To CRM"),
    settings: { executionOrder: "v1", timezone: "Australia/Sydney" },
    ...over,
  };
}

const FAILED_RUN: N8nExecution = {
  id: "88", workflowId: "wf-live", status: "error", mode: "webhook", startedAt: iso(30), stoppedAt: iso(30),
  data: {
    resultData: {
      lastNodeExecuted: "Thank Lead",
      error: { message: "Can't get data for expression under 'To' field", description: "The 'To' field is empty", node: { name: "Thank Lead" } },
      runData: {
        "Lead Form": [{ executionStatus: "success", data: { main: [[{ json: { headers: { authorization: "Bearer abc" }, query: { src: "web" }, body: { emial: "jane.citizen@example.com", name: "Jane Citizen", phone: "+61 400 123 456" } } }]] } }],
        "Clean Up": [{ executionStatus: "success", data: { main: [[{ json: { name: "Jane Citizen" } }]] } }],
        "Save Lead": [{ executionStatus: "success", source: [{ previousNode: "Clean Up" }], data: { main: [[{ json: { Email: "", Name: "Jane Citizen" } }]] } } as any],
        "Thank Lead": [{ executionStatus: "error", source: [{ previousNode: "Save Lead" }], error: { message: "Can't get data for expression under 'To' field" } } as any],
      },
    },
  },
} as N8nExecution;

const GOOD_DIAGNOSIS = {
  cause: "The step \"Clean Up\" reads the email from a field called emial, which is a typo. So the email is empty and the thank-you email has no address.",
  evidence: "Clean Up maps email from $json.body.emial; the form sends the field as email.",
  causeCategory: "bad_expression", confidence: "high", canAutoFix: true, whyNotAutoFix: null,
  fixSummary: "Correct the field name in Clean Up from emial to email.",
  changes: [{ nodeName: "Clean Up", path: "parameters.assignments.assignments[0].value", newValue: "={{ $json.body.email }}", why: "Reads the email from the right field." }],
  teachSteps: [
    { title: "Open the step", where: "In the workflow editor, double-click \"Clean Up\".", change: "Find the row named email.", why: "That is where the typo is." },
    { title: "Fix the field name", where: "In the email row's value box.", change: "Change emial to email, then click Save.", why: "The form sends the address as email." },
  ],
  howToCheck: "Submit the form once and see the thank-you email arrive.", prevention: "Copy field names from a real run.",
};
const TEACH_ONLY = {
  ...GOOD_DIAGNOSIS, causeCategory: "credentials", canAutoFix: false, changes: [],
  whyNotAutoFix: "The Gmail login has expired, and only you can sign in again.",
  cause: "The saved login (credential) for Gmail has expired, so n8n could not send the email.", fixSummary: "Reconnect the Gmail login.",
};

// ---------- fakes ----------

let seq = 0;
function fakeModel(replies: Array<{ tool: string; input: unknown } | { text: string }>) {
  const requests: StreamRequest[] = [];
  const streamer: ModelStreamer = {
    async stream(req) {
      requests.push(structuredClone({ ...req, signal: undefined }));
      const r = replies.shift();
      if (!r) throw new Error("fake model: nothing queued");
      return {
        id: `m${++seq}`, type: "message", role: "assistant", model: req.model,
        content: "text" in r ? [{ type: "text", text: r.text }] : [{ type: "tool_use", id: `t${seq}`, name: r.tool, input: r.input }],
        stop_reason: "text" in r ? "end_turn" : "tool_use", stop_sequence: null,
        usage: { input_tokens: 10_000, output_tokens: 1_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      } as unknown as FinalMessage;
    },
  };
  return { streamer, requests };
}

/** Fake n8n holding one live workflow. Records every call that would change something. */
function fakeN8n(live: N8nWorkflow, opts: { executions?: N8nExecution[]; testRuns?: N8nExecution[] } = {}) {
  const store = new Map<string, N8nWorkflow>([[live.id, structuredClone(live)]]);
  const writes: string[] = [];
  let n = 0;
  const client = {
    baseUrl: "https://n8n.example.test",
    workflowUrl: (id: string) => `https://n8n.example.test/workflow/${id}`,
    async getWorkflow(id: string) { return structuredClone(store.get(id)!); },
    async listCredentials() { return [{ id: "c-sheets", name: "Google Sheets account", type: "googleSheetsOAuth2Api" }, { id: "c-gmail", name: "Spot Gmail", type: "gmailOAuth2" }]; },
    async createWorkflow(input: N8nWorkflowInput) {
      const wf = { ...structuredClone(toCreateBody(input)), id: `test-${++n}`, active: false, activeVersionId: null } as N8nWorkflow;
      store.set(wf.id, wf);
      writes.push(`create ${wf.id} "${wf.name}"`);
      return wf;
    },
    async deleteTestWorkflow(id: string) {
      if (!store.get(id)?.name.startsWith("[TEST]")) throw new Error("refused");
      store.delete(id);
      writes.push(`delete ${id}`);
      return true;
    },
    async updateWorkflow(id: string, wf: N8nWorkflow, o: { publishIfActive: boolean }) {
      const prev = store.get(id)!;
      const next = { ...structuredClone(wf), id, versionId: `v${Number(String(prev.versionId).slice(1)) + 1}`, activeVersionId: prev.activeVersionId ? (o.publishIfActive ? "published" : prev.activeVersionId) : null };
      store.set(id, next);
      writes.push(`update ${id} publishIfActive=${o.publishIfActive}`);
      return next;
    },
    async getExecution(id: string) { return [...(opts.executions ?? []), ...(opts.testRuns ?? [])].find((e) => e.id === id)!; },
    async listExecutions(q: { workflowId?: string }) {
      const all = q.workflowId?.startsWith("test-") ? (opts.testRuns ?? []) : (opts.executions ?? []).filter((e) => e.workflowId === q.workflowId);
      return { data: [...all] };
    },
  } as unknown as N8nClient;
  return { client, store, writes };
}

function issueFor(db: DB, over: object = {}) {
  upsertIssues(db, [{
    fingerprint: "wf-live|failed|Thank Lead|bad_expression|x", workflowId: "wf-live", workflowName: "Leads to sheet", kind: "failed", severity: "red", category: "bad_expression",
    node: "Thank Lead", nodeType: "n8n-nodes-base.gmail", errorRaw: "Can't get data for expression under 'To' field", message: "The step \"Thank Lead\" has a formula that broke.",
    executionId: "88", at: iso(30), ...over,
  }]);
  return listIssues(db)[0].id;
}
const fixOf = (db: DB, id: string) => JSON.parse(getIssue(db, id)!.fix_json!) as FixState;
const passRun = (): N8nExecution => ({
  id: "t-1", status: "success", mode: "manual", startedAt: new Date(Date.now() + 2000).toISOString(),
  data: { resultData: { runData: { "Lead Form": [{ data: { main: [[{ json: {} }]] } }], "Clean Up": [{ data: { main: [[{ json: { email: "x" } }]] } }], "Thank Lead": [{ data: { main: [[{ json: { id: "msg" } }]] } }] } } },
}) as N8nExecution;
const okFetch = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
const fast = { fetchImpl: okFetch, sleep: async () => {}, tries: 2, env: ENV };

// ====================================================================

describe("Hana: diagnosis parsing", () => {
  it("accepts a well-formed diagnosis", () => {
    expect(DiagnosisSchema.safeParse(GOOD_DIAGNOSIS).success).toBe(true);
    expect(DiagnosisSchema.safeParse(TEACH_ONLY).success).toBe(true);
  });

  it("never lets a login, quota or outage problem be 'fixed' by editing the workflow", () => {
    for (const causeCategory of ["credentials", "quota", "external_service"]) {
      const r = DiagnosisSchema.safeParse({ ...GOOD_DIAGNOSIS, causeCategory });
      expect(r.success, causeCategory).toBe(false);
      expect(JSON.stringify(r.error?.issues)).toContain("never fixed by editing the workflow");
    }
  });

  it("requires changes when it says it can fix, none when it can't, and a reason when it can't", () => {
    expect(DiagnosisSchema.safeParse({ ...GOOD_DIAGNOSIS, changes: [] }).success).toBe(false);
    expect(DiagnosisSchema.safeParse({ ...TEACH_ONLY, changes: GOOD_DIAGNOSIS.changes }).success).toBe(false);
    expect(DiagnosisSchema.safeParse({ ...TEACH_ONLY, whyNotAutoFix: null }).success).toBe(false);
    expect(DiagnosisSchema.safeParse({ ...GOOD_DIAGNOSIS, teachSteps: [] }).success).toBe(false);
  });

  it("only allows changes inside a step's parameters", () => {
    const withPath = (path: string) => DiagnosisSchema.safeParse({ ...GOOD_DIAGNOSIS, changes: [{ ...GOOD_DIAGNOSIS.changes[0], path }] }).success;
    expect(withPath("parameters.sheetName.value")).toBe(true);
    expect(withPath("parameters.assignments.assignments[2].value")).toBe(true);
    for (const bad of ["credentials.gmailOAuth2.id", "name", "type", "parameters", "disabled", "parameters..x", "parameters.a b"]) expect(withPath(bad), bad).toBe(false);
  });

  it("hides personal details, logins and secrets from what the AI is shown", () => {
    expect(maskPersonal("jane.citizen@example.com rang +61 400 123 456")).toBe("j***@example.com rang ******56");
    const shown = JSON.stringify(executionForHana(FAILED_RUN, "Thank Lead"));
    expect(shown).not.toContain("jane.citizen");
    expect(shown).not.toContain("Bearer abc");
    expect(shown).toContain('"fromStep":"Save Lead"'); // the data the failing step received
    expect(shown).toContain("Can't get data for expression");

    const wf = liveWorkflow();
    (wf.nodes[1] as any).parameters.apiKey = "sk-live-0123456789abcdef";
    const seen = JSON.stringify(workflowForHana(wf));
    expect(seen).not.toContain("sk-live-0123456789abcdef");
    expect(seen).not.toContain("c-gmail"); // credential ids are not sent
    expect(seen).toContain('"credentialTypes":["gmailOAuth2"]');
    expect(seen).toContain("$json.body.emial"); // the thing to diagnose is there
  });

  it("stores the diagnosis, charges the issue, and shows past lessons first", async () => {
    const db = openDb(":memory:");
    const id = issueFor(db);
    addLesson(db, { signature: "bad_expression|n8n-nodes-base.gmail", problem: "To field empty", cause: "A typo in a field name.", fix: "Corrected the field name.", how_fixed: "taught", workflow_name: "Old flow" });
    const m = fakeModel([{ tool: "submit_diagnosis", input: GOOD_DIAGNOSIS }]);
    const d = await diagnoseIssue(db, id, fakeN8n(liveWorkflow(), { executions: [FAILED_RUN] }).client, m.streamer);

    expect(d).toMatchObject({ canAutoFix: true, workflowVersionId: "v1", causeCategory: "bad_expression" });
    expect(m.requests[0].model).toBe("claude-sonnet-5-5");
    expect(m.requests[0].system).toContain("Hana: the Fixer");
    const input = String(m.requests[0].messages[0].content);
    expect(input).toContain("Lessons from similar problems solved before");
    expect(input).toContain("Corrected the field name.");
    expect(input).not.toContain("jane.citizen");
    const row = getIssue(db, id)!;
    expect(row.cost_usd).toBeCloseTo(0.03, 6); // 10k in + 1k out on Sonnet 5.5
    const view = issueView(db, row);
    expect(view.diagnosis?.cause).toContain("typo");
    expect(view.pastLessons[0]).toMatchObject({ workflow: "Old flow", fix: "Corrected the field name." });
  });

  it("retries once when the answer is invalid, then gives up with a clear message", async () => {
    const db = openDb(":memory:");
    const id = issueFor(db);
    const n8n = fakeN8n(liveWorkflow(), { executions: [FAILED_RUN] });
    const bad = { tool: "submit_diagnosis", input: { ...GOOD_DIAGNOSIS, causeCategory: "credentials" } };
    const m = fakeModel([bad, { tool: "submit_diagnosis", input: GOOD_DIAGNOSIS }]);
    await diagnoseIssue(db, id, n8n.client, m.streamer);
    expect(m.requests).toHaveLength(2);
    expect(JSON.stringify(m.requests[1].messages.at(-1))).toContain("never fixed by editing the workflow");
    expect(getIssue(db, id)!.cost_usd).toBeCloseTo(0.06, 6);

    const m2 = fakeModel([bad, { text: "I think it is fine." }]);
    await expect(diagnoseIssue(db, id, n8n.client, m2.streamer)).rejects.toThrow(/failed validation twice/);
  });

  it("respects the cost cap of the issue", async () => {
    const db = openDb(":memory:");
    const id = issueFor(db);
    updateIssue(db, id, { cost_usd: 2.01 });
    expect(canSpendOnIssue(getIssue(db, id)!)).toMatchObject({ ok: false });
    const m = fakeModel([{ tool: "submit_diagnosis", input: GOOD_DIAGNOSIS }]);
    await expect(diagnoseIssue(db, id, fakeN8n(liveWorkflow()).client, m.streamer)).rejects.toThrow(HanaError);
    expect(m.requests).toHaveLength(0);
  });

  it("Teach me: English steps cost nothing; a translation is made once and cached", async () => {
    const db = openDb(":memory:");
    const id = issueFor(db);
    updateIssue(db, id, { diagnosis_json: JSON.stringify({ ...TEACH_ONLY, diagnosedAt: "x", workflowVersionId: "v1" }) });
    const none = fakeModel([]);
    expect(await teachSteps(db, id, "en-IN", none.streamer)).toHaveLength(2);
    const hi = TEACH_ONLY.teachSteps.map((s) => ({ ...s, title: `हिंदी: ${s.title}` }));
    const m = fakeModel([{ tool: "submit_translation", input: { steps: hi } }]);
    expect((await teachSteps(db, id, "hi-IN", m.streamer))[0].title).toContain("हिंदी");
    expect((await teachSteps(db, id, "hi-IN", m.streamer))[0].title).toContain("हिंदी"); // cached: no second call
    expect(m.requests).toHaveLength(1);
    const short = fakeModel([{ tool: "submit_translation", input: { steps: hi.slice(0, 1) } }]);
    await expect(teachSteps(db, id, "gu-IN", short.streamer)).rejects.toThrow(/different number of steps/);
  });
});

describe("Hana: applying parameter changes", () => {
  const change = GOOD_DIAGNOSIS.changes[0];

  it("changes only the named value, on a copy, and reports before/after", () => {
    const wf = liveWorkflow();
    const { workflow, diff } = applyChanges(wf, [change]);
    expect(getAt(workflow.nodes[1], change.path)).toBe("={{ $json.body.email }}");
    expect(getAt(wf.nodes[1], change.path)).toBe("={{ $json.body.emial }}"); // original untouched
    expect(diff).toEqual([{ nodeName: "Clean Up", path: change.path, before: "={{ $json.body.emial }}", after: "={{ $json.body.email }}", why: change.why }]);
    // Everything else is identical.
    const rest = (w: N8nWorkflow) => JSON.stringify({ ...w, nodes: w.nodes.filter((n) => n.name !== "Clean Up") });
    expect(rest(workflow)).toBe(rest(wf));
    expect((workflow.nodes[1] as any).parameters.assignments.assignments[1]).toEqual((wf.nodes[1] as any).parameters.assignments.assignments[1]);
  });

  it("refuses unknown steps, paths outside parameters, made-up paths and unsafe keys", () => {
    const wf = liveWorkflow();
    expect(() => applyChanges(wf, [{ ...change, nodeName: "No Such Step" }])).toThrow(/no step named/);
    expect(() => applyChanges(wf, [{ ...change, path: "credentials.gmailOAuth2.id" }])).toThrow(FixError);
    expect(() => applyChanges(wf, [{ ...change, path: "parameters.does.not.exist" }])).toThrow(/does not exist in this step/);
    expect(() => applyChanges(wf, [{ ...change, path: "parameters.assignments.assignments[9].value" }])).toThrow(FixError);
    expect(() => parsePath("parameters.__proto__.polluted")).toThrow(FixError);
    expect(() => parsePath("parameters.constructor.prototype")).toThrow(FixError);
    expect(() => applyChanges(wf, [])).toThrow(/no changes/);
  });

  it("refuses a change that changes nothing", () => {
    expect(() => applyChanges(liveWorkflow(), [{ ...change, newValue: "={{ $json.body.emial }}" }])).toThrow(/nothing to change/);
  });
});

describe("Hana: the approval gate", () => {
  const base: FixState = {
    status: "prepared", baseVersionId: "v1", diff: [], backupId: null, wasLive: null, preparedAt: "x", appliedAt: null, rolledBackAt: null,
    test: { workflowId: "t", url: "u", trigger: "webhook", webhookPath: "p", httpMethod: "POST", changes: [], todo: [], switchedOff: [], sheetTab: null, payload: null, result: null },
  };
  const result = (status: "pass" | "fail" | "not_run") => ({ test: "fix", status, message: "m", executionId: "1", failedNode: null, nodesRun: [], at: "x" });

  it("is closed until the fix has been tested and the test passed", () => {
    expect(canApply(null)).toMatchObject({ ok: false, reason: expect.stringMatching(/No fix has been prepared/) });
    expect(canApply(base)).toMatchObject({ ok: false, reason: expect.stringMatching(/not been tested/) });
    expect(canApply({ ...base, status: "tested", test: { ...base.test, result: result("fail") } })).toMatchObject({ ok: false, reason: expect.stringMatching(/did not pass/) });
    expect(canApply({ ...base, status: "prepared", test: { ...base.test, result: result("not_run") } })).toMatchObject({ ok: false });
    expect(canApply({ ...base, status: "tested", test: { ...base.test, result: result("pass") } })).toEqual({ ok: true });
  });

  it("is closed again once applied or rolled back", () => {
    const passed = { ...base, test: { ...base.test, result: result("pass") } };
    expect(canApply({ ...passed, status: "applied" })).toMatchObject({ ok: false, reason: expect.stringMatching(/already applied/) });
    expect(canApply({ ...passed, status: "rolled_back" })).toMatchObject({ ok: false, reason: expect.stringMatching(/rolled back/) });
  });
});

describe("Hana: Fix it for me, end to end", () => {
  async function diagnosed(db: DB, diagnosis: object = GOOD_DIAGNOSIS, live = liveWorkflow(), testRuns: N8nExecution[] = [passRun()]) {
    const id = issueFor(db);
    const n8n = fakeN8n(live, { executions: [FAILED_RUN], testRuns });
    await diagnoseIssue(db, id, n8n.client, fakeModel([{ tool: "submit_diagnosis", input: diagnosis }]).streamer);
    return { id, n8n };
  }

  it("refuses to fix what must be taught, and never touches n8n for it", async () => {
    const db = openDb(":memory:");
    const { id, n8n } = await diagnosed(db, TEACH_ONLY);
    await expect(prepareFix(db, id, n8n.client, ME, ENV)).rejects.toThrow(/can't fix this one herself.*Gmail login has expired/);
    expect(n8n.writes).toEqual([]);
  });

  it("prepares the fix on an inactive [TEST] copy; the live workflow is only read", async () => {
    const db = openDb(":memory:");
    const live = liveWorkflow();
    const { id, n8n } = await diagnosed(db, GOOD_DIAGNOSIS, live);
    const fix = await prepareFix(db, id, n8n.client, ME, ENV);

    expect(n8n.writes).toEqual(['create test-1 "[TEST] Leads to sheet"']);
    expect(n8n.store.get("wf-live")).toEqual(live); // untouched
    expect(fix.status).toBe("prepared");
    expect(fix.diff).toHaveLength(1);
    expect(fix.diff[0]).toMatchObject({ nodeName: "Clean Up", before: "={{ $json.body.emial }}", after: "={{ $json.body.email }}" });

    const copy = n8n.store.get("test-1")!;
    const byName = (name: string) => copy.nodes.find((x) => x.name === name) as Record<string, any>;
    expect(copy.activeVersionId).toBeNull();
    expect(getAt(byName("Clean Up"), GOOD_DIAGNOSIS.changes[0].path)).toBe("={{ $json.body.email }}"); // the fix is in the copy
    expect(byName("Thank Lead").parameters.sendTo).toBe(ME); // emails only to the owner
    expect(byName("Save Lead").parameters.documentId.value).toBe(ENV.TEST_SHEET_ID); // not the client's sheet
    expect(byName("Save Lead").parameters.sheetName.value).toBe(`TEST hana ${id.slice(0, 4)}`);
    expect(byName("Add To CRM").disabled).toBe(true); // a real CRM login is never used in a test
    expect(fix.test.switchedOff).toEqual(["Add To CRM"]);
    // The failed run's data is replayed (the real form fields, incl. the query string).
    expect(fix.test.payload).toEqual({ body: { emial: "jane.citizen@example.com", name: "Jane Citizen", phone: "+61 400 123 456" }, query: { src: "web" } });
  });

  it("can't approve before a passing test; a failed test keeps the gate closed", async () => {
    const db = openDb(":memory:");
    const failing: N8nExecution = { ...passRun(), status: "error", data: { resultData: { error: { message: "still broken", node: { name: "Thank Lead" } }, runData: {} } } } as N8nExecution;
    const { id, n8n } = await diagnosed(db, GOOD_DIAGNOSIS, liveWorkflow(), [failing]);
    await prepareFix(db, id, n8n.client, ME, ENV);
    await expect(approveFix(db, id, n8n.client)).rejects.toThrow(/has not been tested yet/);

    const r = await testFix(db, id, n8n.client, ME, fast);
    expect(r.status).toBe("fail");
    await expect(approveFix(db, id, n8n.client)).rejects.toThrow(/did not pass/);
    expect(n8n.writes.some((w) => w.startsWith("update"))).toBe(false);
    expect(issueView(db, getIssue(db, id)!).fix).toMatchObject({ canApprove: false });
  });

  it("the test needs the previously failing step to run: 'no errors' alone is not a pass", async () => {
    const db = openDb(":memory:");
    const skipped: N8nExecution = { ...passRun(), data: { resultData: { runData: { "Lead Form": [{ data: { main: [[{ json: {} }]] } }] } } } } as N8nExecution;
    const { id, n8n } = await diagnosed(db, GOOD_DIAGNOSIS, liveWorkflow(), [skipped]);
    await prepareFix(db, id, n8n.client, ME, ENV);
    const r = await testFix(db, id, n8n.client, ME, fast);
    expect(r.status).toBe("fail");
    expect(r.message).toContain('"Thank Lead" did not run');
  });

  it("replays the failed run's data against the test copy and passes", async () => {
    const db = openDb(":memory:");
    const { id, n8n } = await diagnosed(db);
    const fix = await prepareFix(db, id, n8n.client, ME, ENV);
    const sent: Array<{ url: string; body: unknown }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => { sent.push({ url: String(url), body: JSON.parse(String(init.body)) }); return new Response("{}"); }) as unknown as typeof fetch;
    const r = await testFix(db, id, n8n.client, ME, { ...fast, fetchImpl });
    expect(r.status).toBe("pass");
    expect(sent).toEqual([{ url: `https://n8n.example.test/webhook-test/${fix.test.webhookPath}?src=web`, body: { emial: "jane.citizen@example.com", name: "Jane Citizen", phone: "+61 400 123 456" } }]);
    expect(fixOf(db, id).status).toBe("tested");
    expect(issueView(db, getIssue(db, id)!).fix).toMatchObject({ canApprove: true, approveNote: null });
  });

  describe("a webhook that takes longer than 30 seconds to answer", () => {
    // What fetch throws when AbortSignal.timeout() fires.
    const timesOut = (async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); }) as unknown as typeof fetch;
    const offline = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;

    it("is not called a connection problem: the finished run is read and judged as usual", async () => {
      const db = openDb(":memory:");
      const { id, n8n } = await diagnosed(db);
      await prepareFix(db, id, n8n.client, ME, ENV);
      const r = await testFix(db, id, n8n.client, ME, { ...fast, fetchImpl: timesOut });
      expect(r.status).toBe("pass");
      expect(issueView(db, getIssue(db, id)!).fix).toMatchObject({ canApprove: true });
    });

    it("a slow run that fails is still a fail", async () => {
      const db = openDb(":memory:");
      const skipped: N8nExecution = { ...passRun(), data: { resultData: { runData: { "Lead Form": [{ data: { main: [[{ json: {} }]] } }] } } } } as N8nExecution;
      const { id, n8n } = await diagnosed(db, GOOD_DIAGNOSIS, liveWorkflow(), [skipped]);
      await prepareFix(db, id, n8n.client, ME, ENV);
      const r = await testFix(db, id, n8n.client, ME, { ...fast, fetchImpl: timesOut });
      expect(r.status).toBe("fail");
      expect(issueView(db, getIssue(db, id)!).fix).toMatchObject({ canApprove: false });
    });

    it("with no finished run yet, says it was slow and what to do, and Approve stays closed", async () => {
      const db = openDb(":memory:");
      const { id, n8n } = await diagnosed(db, GOOD_DIAGNOSIS, liveWorkflow(), []);
      await prepareFix(db, id, n8n.client, ME, ENV);
      const r = await testFix(db, id, n8n.client, ME, { ...fast, fetchImpl: timesOut });
      expect(r.status).toBe("not_run");
      expect(r.message).toBe(SLOW_WEBHOOK_MESSAGE);
      expect(r.message).not.toMatch(/could not reach|internet connection/i);
      expect(fixOf(db, id).status).toBe("prepared");
      expect(issueView(db, getIssue(db, id)!).fix).toMatchObject({ canApprove: false });
    });

    it("a real connection failure still says so", async () => {
      const db = openDb(":memory:");
      const { id, n8n } = await diagnosed(db);
      await prepareFix(db, id, n8n.client, ME, ENV);
      const r = await testFix(db, id, n8n.client, ME, { ...fast, fetchImpl: offline });
      expect(r.status).toBe("not_run");
      expect(r.message).toContain("Could not reach the test webhook");
    });
  });

  it("refuses to test if the [TEST] copy was made unsafe in n8n", async () => {
    const db = openDb(":memory:");
    const { id, n8n } = await diagnosed(db);
    const fix = await prepareFix(db, id, n8n.client, ME, ENV);
    (n8n.store.get(fix.test.workflowId)!.nodes.find((x) => x.name === "Add To CRM") as any).disabled = false;
    let called = 0;
    const fetchImpl = (async () => { called++; return new Response("{}"); }) as unknown as typeof fetch;
    await expect(testFix(db, id, n8n.client, ME, { ...fast, fetchImpl })).rejects.toThrow(/switched off for safety but is switched on again/);
    expect(called).toBe(0);
  });

  it("on approval: backs up, applies exactly the diff, makes it live only because the workflow was live, and saves a lesson", async () => {
    const db = openDb(":memory:");
    const live = liveWorkflow();
    const { id, n8n } = await diagnosed(db, GOOD_DIAGNOSIS, live);
    await prepareFix(db, id, n8n.client, ME, ENV);
    await testFix(db, id, n8n.client, ME, fast);
    const fix = await approveFix(db, id, n8n.client);

    expect(n8n.writes.filter((w) => w.startsWith("update"))).toEqual(["update wf-live publishIfActive=true"]);
    const now = n8n.store.get("wf-live")!;
    expect(getAt(now.nodes[1], GOOD_DIAGNOSIS.changes[0].path)).toBe("={{ $json.body.email }}");
    // Nothing else changed: credentials, static data, other steps.
    expect(now.nodes[3]).toEqual(live.nodes[3]);
    expect(now.staticData).toEqual({ lastId: 7 });
    expect(now.connections).toEqual(live.connections);

    expect(fix).toMatchObject({ status: "applied", wasLive: true });
    expect(getBackup<N8nWorkflow>(db, fix.backupId!)!.workflow).toEqual(live); // the exact old version
    expect(getIssue(db, id)).toMatchObject({ status: "resolved", resolved_how: "fixed_by_hana" });
    expect(lessonsFor(db, { category: "bad_expression", node_type: "n8n-nodes-base.gmail" })[0]).toMatchObject({ how_fixed: "fixed_by_hana", fix: GOOD_DIAGNOSIS.fixSummary });
    await expect(approveFix(db, id, n8n.client)).rejects.toThrow(/already applied/);
  });

  it("never switches on a workflow that is switched off", async () => {
    const db = openDb(":memory:");
    const off = liveWorkflow({ activeVersionId: null });
    const { id, n8n } = await diagnosed(db, GOOD_DIAGNOSIS, off);
    await prepareFix(db, id, n8n.client, ME, ENV);
    await testFix(db, id, n8n.client, ME, fast);
    const fix = await approveFix(db, id, n8n.client);
    expect(n8n.writes.filter((w) => w.startsWith("update"))).toEqual(["update wf-live publishIfActive=false"]);
    expect(n8n.store.get("wf-live")!.activeVersionId).toBeNull();
    expect(fix.wasLive).toBe(false);
  });

  it("refuses to apply if the workflow changed in n8n after the fix was prepared", async () => {
    const db = openDb(":memory:");
    const { id, n8n } = await diagnosed(db);
    await prepareFix(db, id, n8n.client, ME, ENV);
    await testFix(db, id, n8n.client, ME, fast);
    n8n.store.get("wf-live")!.versionId = "v2"; // the owner edited it meanwhile
    await expect(approveFix(db, id, n8n.client)).rejects.toThrow(/changed in n8n after this fix was prepared/);
    expect(n8n.writes.some((w) => w.startsWith("update"))).toBe(false);
    await expect(prepareFix(db, id, n8n.client, ME, ENV)).rejects.toThrow(/Diagnose again/);
  });

  it("rollback puts the workflow back exactly as it was and re-opens the issue", async () => {
    const db = openDb(":memory:");
    const live = liveWorkflow();
    const { id, n8n } = await diagnosed(db, GOOD_DIAGNOSIS, live);
    await expect(rollbackFix(db, id, n8n.client)).rejects.toThrow(/no fix to roll back/);
    await prepareFix(db, id, n8n.client, ME, ENV);
    await expect(rollbackFix(db, id, n8n.client)).rejects.toThrow(/Only a fix that was applied/);
    await testFix(db, id, n8n.client, ME, fast);
    await approveFix(db, id, n8n.client);

    const fix = await rollbackFix(db, id, n8n.client);
    const restored = n8n.store.get("wf-live")!;
    expect(restored.nodes).toEqual(live.nodes);
    expect(restored.connections).toEqual(live.connections);
    expect(restored.settings).toEqual(live.settings);
    expect(restored.staticData).toEqual(live.staticData);
    expect(getAt(restored.nodes[1], GOOD_DIAGNOSIS.changes[0].path)).toBe("={{ $json.body.emial }}");
    expect(n8n.writes.filter((w) => w.startsWith("update"))).toEqual(["update wf-live publishIfActive=true", "update wf-live publishIfActive=true"]);
    expect(fix).toMatchObject({ status: "rolled_back" });
    expect(getIssue(db, id)).toMatchObject({ status: "open", resolved_how: null });
    await expect(rollbackFix(db, id, n8n.client)).rejects.toThrow(/Only a fix that was applied/);
    // Nothing was ever deleted except Hana's own test copies, and nothing was published by a separate call.
    expect(n8n.writes.filter((w) => w.startsWith("delete")).every((w) => w.startsWith("delete test-"))).toBe(true);
  });

  it("says so when a workflow can't be test-run, instead of applying an untested fix", async () => {
    const db = openDb(":memory:");
    const scheduled = liveWorkflow();
    scheduled.nodes[0] = node("Every Hour", "n8n-nodes-base.scheduleTrigger", { rule: { interval: [{ field: "hours" }] } }) as any;
    scheduled.connections = chain("Every Hour", "Clean Up", "Save Lead", "Thank Lead", "Add To CRM");
    const { id, n8n } = await diagnosed(db, GOOD_DIAGNOSIS, scheduled);
    await expect(prepareFix(db, id, n8n.client, ME, ENV)).rejects.toThrow(/can't be tested automatically.*Teach me/s);
    expect(n8n.writes).toEqual([]);
  });

  it("won't claim to prove a fix when the failing step itself can't be run safely", async () => {
    const db = openDb(":memory:");
    const id = issueFor(db, { node: "Add To CRM", nodeType: "n8n-nodes-base.hubspot", fingerprint: "wf-live|failed|Add To CRM|x" });
    const n8n = fakeN8n(liveWorkflow(), { executions: [FAILED_RUN] });
    await diagnoseIssue(db, id, n8n.client, fakeModel([{ tool: "submit_diagnosis", input: GOOD_DIAGNOSIS }]).streamer);
    await expect(prepareFix(db, id, n8n.client, ME, ENV)).rejects.toThrow(/can't be run safely in a test/);
    expect(n8n.writes).toEqual([]);
  });
});

describe("Hana: Teach me → 'Did it work?'", () => {
  it("resolves the issue and saves a lesson when a newer run is clean", async () => {
    const db = openDb(":memory:");
    const id = issueFor(db);
    updateIssue(db, id, { diagnosis_json: JSON.stringify({ ...TEACH_ONLY, diagnosedAt: "x", workflowVersionId: "v1" }) });
    const clean = { id: "90", workflowId: "wf-live", status: "success", mode: "manual", startedAt: iso(1), data: { resultData: { runData: { "Thank Lead": [{ data: { main: [[{ json: { id: "m" } }]] } }] } } } } as N8nExecution;

    const none = await recheckIssue(db, id, fakeN8n(liveWorkflow(), { executions: [FAILED_RUN] }).client);
    expect(none.state).toBe("no_new_run");
    expect(getIssue(db, id)!.status).toBe("open");

    const done = await recheckIssue(db, id, fakeN8n(liveWorkflow(), { executions: [FAILED_RUN, clean] }).client);
    expect(done.state).toBe("fixed");
    expect(getIssue(db, id)).toMatchObject({ status: "resolved", resolved_how: "taught" });
    expect(lessonsFor(db, { category: "bad_expression", node_type: "n8n-nodes-base.gmail" })[0]).toMatchObject({ how_fixed: "taught", fix: "Reconnect the Gmail login." });
  });
});
