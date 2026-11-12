import { describe, expect, it } from "vitest";
import type { N8nExecution, N8nWorkflowInput } from "@/lib/n8n-client";
import { QaSchema } from "@/lib/schemas/team";
import { SETUP_PREFIX, buildExpectations, judgeExecution, sendToTestWebhook, webhookRequest } from "@/lib/test-run";
import { SAMPLE_QA_PASS } from "./fixtures";

const n = (name: string, type: string, parameters: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  id: name, name, type, typeVersion: 1, position: [0, 0], parameters, ...extra,
});

/** The Dental Wu workflow, as Kai built it (the parts that matter here). */
const DENTAL: N8nWorkflowInput = {
  name: "Dental Wu: Appointment form",
  nodes: [
    n("Website Form Webhook", "n8n-nodes-base.webhook", { httpMethod: "POST", path: "dental" }),
    n("Normalize Fields", "n8n-nodes-base.set"),
    n("Find Recent Rows by Email", "n8n-nodes-base.googleSheets", { operation: "read" }),
    n("Decide Status", "n8n-nodes-base.code"),
    n("Append Request Row", "n8n-nodes-base.googleSheets", { operation: "append" }),
    n("Should Send Email?", "n8n-nodes-base.if"),
    n("Send Confirmation", "n8n-nodes-base.gmail", { resource: "message", operation: "send", sendTo: "={{ $('Decide Status').first().json.email }}" }),
    n("Mark Email Sent", "n8n-nodes-base.googleSheets", { operation: "update" }),
    n("Alert Staff Email Failed", "n8n-nodes-base.gmail", { resource: "message", operation: "send", sendTo: "REPLACE_WITH_STAFF_EMAIL" }),
  ],
  connections: {},
  settings: {},
};
/** Rosa's payload exactly as stored for Dental Wu: wrapped in "body". */
const WRAPPED = { body: { name: "Test Patient", phone: "+1 555 010 0001", email: "test.patient@example.com" } };
const CASES = [
  { kind: "happy_path", payloadFile: "happy-path.json" },
  { kind: "edge_case", payloadFile: "happy-path.json" }, // "duplicate within 24 hours" reuses the file
  { kind: "edge_case", payloadFile: "missing-phone.json" },
];

const out = (json: object, extra: object = {}) => [{ executionStatus: "success", data: { main: [[{ json }]] }, ...extra }];
const ifNode = (branch: 0 | 1, json: object) => [{ executionStatus: "success", data: { main: branch === 0 ? [[{ json }], []] : [[], [{ json }]] } }];
const exec = (runData: object, lastNodeExecuted: string, status = "success"): N8nExecution =>
  ({ id: "52", status, mode: "manual", data: { resultData: { runData, lastNodeExecuted } } }) as N8nExecution;

/** Execution 52 as n8n really returned it: body double-wrapped, fields empty, stopped before the email. */
const EXECUTION_52 = exec(
  {
    "Website Form Webhook": out({ headers: {}, params: {}, query: {}, body: { body: WRAPPED.body }, executionMode: "test" }),
    [`${SETUP_PREFIX} Read header row`]: out({ error: "This credential is configured to prevent use within an HTTP Request or GraphQL node" }),
    [`${SETUP_PREFIX} Header row empty?`]: ifNode(1, { error: "x" }),
    "Normalize Fields": out({ requestId: "52", name: "", phone: "", phoneDigits: "", email: "" }),
    "Find Recent Rows by Email": out({ row_number: 2, "Request ID": "45", Name: "", Phone: "", Email: "", Status: "Incomplete" }),
    "Decide Status": out({ requestId: "52", name: "", phone: "", email: "", status: "Incomplete", sendEmail: false }),
    "Append Request Row": out({ "Request ID": "52", "Submitted At": "2026-11-12T23:51:30.201+11:00", Name: "", Phone: "", Email: "", Status: "Incomplete", "Email Status": "Not sent - incomplete", Notes: "Missing: name, phone" }),
    "Should Send Email?": ifNode(1, { "Request ID": "52", Status: "Incomplete" }),
  },
  "Should Send Email?",
);

const GOOD_RUN = exec(
  {
    "Website Form Webhook": out({ query: { aiOfficeClear: "1" }, body: WRAPPED.body }),
    [`${SETUP_PREFIX} Clear old rows?`]: ifNode(0, {}),
    [`${SETUP_PREFIX} Clear old rows`]: out({}),
    [`${SETUP_PREFIX} Read header row`]: out({ "Request ID": "Request ID" }),
    [`${SETUP_PREFIX} Header row empty?`]: ifNode(1, {}),
    "Normalize Fields": out({ requestId: "60", name: "Test Patient", phone: "+1 555 010 0001", phoneDigits: "15550100001", email: "test.patient@example.com" }),
    "Find Recent Rows by Email": out({}),
    "Decide Status": out({ requestId: "60", status: "New", sendEmail: true }),
    "Append Request Row": out({ "Request ID": "60", Name: "Test Patient", Phone: "+1 555 010 0001", Email: "test.patient@example.com", Status: "New" }),
    "Should Send Email?": ifNode(0, { "Request ID": "60" }),
    "Send Confirmation": out({ id: "19a", threadId: "19a", labelIds: ["SENT"] }),
    "Mark Email Sent": out({ "Request ID": "60", "Email Status": "Sent" }),
  },
  "Mark Email Sent",
);

describe("bug 1: payloads are posted unwrapped", () => {
  it("unwraps a payload written as n8n shows webhook data ({ body: {...} })", () => {
    expect(webhookRequest(WRAPPED)).toEqual({ body: WRAPPED.body, query: {} });
    expect(webhookRequest({ body: { a: 1 }, headers: { "x-secret": "s" }, query: { source: "web", n: 2 } })).toEqual({ body: { a: 1 }, query: { source: "web", n: "2" } });
  });

  it("leaves a plain payload alone, including a form that has its own 'body' text field", () => {
    expect(webhookRequest({ name: "Test Patient", email: "t@example.com" })).toEqual({ body: { name: "Test Patient", email: "t@example.com" }, query: {} });
    expect(webhookRequest({ subject: "Hi", body: "message text" }).body).toEqual({ subject: "Hi", body: "message text" });
    expect(webhookRequest({ body: { a: 1 }, name: "x" }).body).toEqual({ body: { a: 1 }, name: "x" });
  });

  it("the sender posts the inner object, so the workflow sees $json.body.name", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    await sendToTestWebhook("https://n8n.example.test/", "ai-office-test-x", "POST", WRAPPED, fetchImpl, { aiOfficeClear: "1" });
    await sendToTestWebhook("https://n8n.example.test", "ai-office-test-x", "POST", { name: "Plain" }, fetchImpl);
    expect(calls[0]).toEqual({ url: "https://n8n.example.test/webhook-test/ai-office-test-x?aiOfficeClear=1", body: WRAPPED.body });
    expect(calls[1]).toEqual({ url: "https://n8n.example.test/webhook-test/ai-office-test-x", body: { name: "Plain" } });
  });

  it("Rosa's schema tells her not to wrap payloads, and accepts mustRunNodes", () => {
    const withNodes = structuredClone(SAMPLE_QA_PASS) as any;
    withNodes.testCases[0].mustRunNodes = ["Kitchen Alert"];
    const parsed = QaSchema.parse(withNodes);
    expect(parsed.testCases[0].mustRunNodes).toEqual(["Kitchen Alert"]);
    expect(parsed.testCases[1].mustRunNodes).toEqual([]); // older outputs without the field still load
    expect(JSON.stringify(QaSchema.shape.payloads)).toBeDefined();
  });
});

describe("bug 3: what a happy-path PASS requires", () => {
  it("requires the customer email node and the contact details in the new row", () => {
    const e = buildExpectations(DENTAL, "happy-path.json", WRAPPED, CASES);
    expect(e).toEqual({
      happyPath: true,
      mustRun: ["Send Confirmation"], // recipient comes from the data; the staff alert (fixed address) is not required
      rowNodes: ["Append Request Row"],
      rowValues: [
        { field: "name", value: "Test Patient" },
        { field: "phone", value: "+1 555 010 0001" },
        { field: "email", value: "test.patient@example.com" },
      ],
    });
  });

  it("uses the nodes Rosa named, when she named real ones", () => {
    const cases = [{ kind: "happy_path", payloadFile: "happy-path.json", mustRunNodes: ["Send Confirmation", "Mark Email Sent", "No Such Node"] }];
    expect(buildExpectations(DENTAL, "happy-path.json", WRAPPED, cases).mustRun).toEqual(["Send Confirmation", "Mark Email Sent"]);
  });

  it("applies the strict rules only to the happy path", () => {
    expect(buildExpectations(DENTAL, "missing-phone.json", { body: { name: "X" } }, CASES)).toEqual({ happyPath: false, mustRun: [], rowNodes: [], rowValues: [] });
    expect(buildExpectations(DENTAL, "happy-path.json", WRAPPED, []).happyPath).toBe(true); // by file name when Rosa listed no cases
    expect(buildExpectations(DENTAL, "other.json", WRAPPED, []).happyPath).toBe(false);
  });

  it("FAILS execution 52: no errors, but the email never ran and the row had no name, phone or email", () => {
    const r = judgeExecution("happy-path.json", EXECUTION_52, "now", buildExpectations(DENTAL, "happy-path.json", WRAPPED, CASES));
    expect(r.status).toBe("fail");
    expect(r.failedNode).toBe("Send Confirmation");
    expect(r.message).toContain('"Send Confirmation" did not run (the run stopped at "Should Send Email?").');
    expect(r.message).toContain('The row added by "Append Request Row" is missing the name, phone, email that was sent.');
    expect(r.message).toContain("helper"); // the blocked helper is reported as a note
    expect(r.nodesRun).not.toContain(`${SETUP_PREFIX} Read header row`);
    // Before this fix the same execution was reported as a pass:
    expect(judgeExecution("happy-path.json", EXECUTION_52).status).toBe("pass");
  });

  it("PASSES a run where the confirmation was sent and the row holds what was posted", () => {
    const r = judgeExecution("happy-path.json", GOOD_RUN, "now", buildExpectations(DENTAL, "happy-path.json", WRAPPED, CASES));
    expect(r).toMatchObject({ status: "pass", failedNode: null });
    expect(r.message).toBe('Happy path completed: "Send Confirmation" ran, and the new row contains the name, phone, email that was sent. 8 nodes ran.');
  });

  it("matches values the way a sheet stores them: case, spaces and phone formatting don't matter", () => {
    const run = structuredClone(GOOD_RUN) as any;
    run.data.resultData.runData["Append Request Row"] = out({ Name: " test patient ", Phone: "15550100001", Email: "TEST.PATIENT@EXAMPLE.COM" });
    expect(judgeExecution("happy-path.json", run, "now", buildExpectations(DENTAL, "happy-path.json", WRAPPED, CASES)).status).toBe("pass");
  });

  it("fails when only one detail is missing, and names it", () => {
    const run = structuredClone(GOOD_RUN) as any;
    run.data.resultData.runData["Append Request Row"] = out({ Name: "Test Patient", Phone: "", Email: "test.patient@example.com" });
    const r = judgeExecution("happy-path.json", run, "now", buildExpectations(DENTAL, "happy-path.json", WRAPPED, CASES));
    expect(r).toMatchObject({ status: "fail", failedNode: "Append Request Row" });
    expect(r.message).toContain("is missing the phone that was sent");
  });

  it("fails when the email node ran but produced nothing, or the row was never added", () => {
    const e = buildExpectations(DENTAL, "happy-path.json", WRAPPED, CASES);
    const noOutput = structuredClone(GOOD_RUN) as any;
    noOutput.data.resultData.runData["Send Confirmation"] = [{ executionStatus: "success", data: { main: [[]] } }];
    expect(judgeExecution("happy-path.json", noOutput, "now", e).message).toContain('"Send Confirmation" ran but produced nothing.');
    const noRow = structuredClone(GOOD_RUN) as any;
    delete noRow.data.resultData.runData["Append Request Row"];
    expect(judgeExecution("happy-path.json", noRow, "now", e).message).toContain('No row was added to the sheet ("Append Request Row" did not run).');
  });

  it("an email node that errored but continued is still a failure", () => {
    const run = structuredClone(GOOD_RUN) as any;
    run.data.resultData.runData["Send Confirmation"] = [{ executionStatus: "success", error: { message: "Invalid grant" }, data: { main: [[{ json: { error: "Invalid grant" } }]] } }];
    const r = judgeExecution("happy-path.json", run, "now", buildExpectations(DENTAL, "happy-path.json", WRAPPED, CASES));
    expect(r).toMatchObject({ status: "fail", failedNode: "Send Confirmation" });
    expect(r.message).toContain("Invalid grant");
  });

  it("a failed helper node is a note, never the reason for pass or fail", () => {
    const run = structuredClone(GOOD_RUN) as any;
    run.data.resultData.runData[`${SETUP_PREFIX} Clear old rows`] = [{ error: { message: "403 no access" }, data: { main: [[{ json: {} }]] } }];
    const r = judgeExecution("happy-path.json", run, "now", buildExpectations(DENTAL, "happy-path.json", WRAPPED, CASES));
    expect(r.status).toBe("pass");
    expect(r.message).toMatch(/test-sheet helper ".*Clear old rows" failed \(403 no access\)/);
  });
});

describe("nodes that fail but continue", () => {
  it("counts a continue-on-error failure (n8n marks the node success and outputs { error })", () => {
    const run = structuredClone(GOOD_RUN) as any;
    run.data.resultData.runData["Mark Email Sent"] = out({ error: "Unable to parse range: Sheet9!A:Z" });
    const r = judgeExecution("happy-path.json", run, "now", buildExpectations(DENTAL, "happy-path.json", WRAPPED, CASES));
    expect(r).toMatchObject({ status: "fail", failedNode: "Mark Email Sent" });
    expect(r.message).toContain("Unable to parse range");
    // also without happy-path rules
    expect(judgeExecution("missing-phone.json", run).status).toBe("fail");
  });

  it("does not mistake a normal item that merely has an 'error' field for a failure", () => {
    const run = structuredClone(GOOD_RUN) as any;
    run.data.resultData.runData["Decide Status"] = out({ requestId: "60", status: "New", error: "" });
    expect(judgeExecution("happy-path.json", run, "now", buildExpectations(DENTAL, "happy-path.json", WRAPPED, CASES)).status).toBe("pass");
  });
});
