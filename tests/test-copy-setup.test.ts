import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, createJob, getFlow, insertRun, listEvents, openDb, type DB } from "@/lib/db";
import { toCreateBody, type N8nClient, type N8nCredential, type N8nWorkflow, type N8nWorkflowInput } from "@/lib/n8n-client";
import { createTestCopy, runTest, testSheet } from "@/lib/n8n-jobs";
import { SETUP_PREFIX, TestRunError, expectedSheetColumns, makeTestCopy, unsafeNodes } from "@/lib/test-run";
import { SAMPLE_BRIEF, SAMPLE_BUILD, SAMPLE_QA_PASS } from "./fixtures";

const ME = "owner@example.com";
const SHEET = { id: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abc", tab: "Sheet1" };
const CREDS: N8nCredential[] = [
  { id: "c-sheets", name: "Google Sheets account", type: "googleSheetsOAuth2Api" },
  { id: "c-gmail", name: "Spot Gmail", type: "gmailOAuth2" },
  { id: "c-tg", name: "Telegram account", type: "telegramApi" },
];

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-testcopy-"));
  process.env.PROJECTS_DIR = tmp;
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  delete process.env.PROJECTS_DIR;
});

const n = (name: string, type: string, parameters: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  id: name, name, type, typeVersion: 1, position: [0, 0], parameters, ...extra,
});
const rl = (value: string, mode: string) => ({ __rl: true, mode, value });
const sheetsCred = { credentials: { googleSheetsOAuth2Api: { id: "REPLACE_ME", name: "Google Sheets (client)" } } };
const appendColumns = {
  mappingMode: "defineBelow",
  value: { "Request ID": "={{ $json.requestId }}", Name: "={{ $json.name }}", Email: "={{ $json.email }}", Status: "New" },
  matchingColumns: [],
  schema: [{ id: "Request ID", displayName: "Request ID", type: "string" }, { id: "Name" }, { id: "Email" }, { id: "Status" }],
};
const updateColumns = {
  mappingMode: "defineBelow",
  value: { "Request ID": "={{ $json.requestId }}", "Email Status": "Sent" },
  matchingColumns: ["Request ID"],
};

/** Shaped like Kai's Dental Wu build: webhook → read → append → email → update. */
const WF: N8nWorkflowInput = {
  name: "Dental Wu: Appointment form",
  nodes: [
    n("Website Form Webhook", "n8n-nodes-base.webhook", { httpMethod: "POST", path: "dental", authentication: "headerAuth" }, { typeVersion: 2.2, position: [0, 300], credentials: { httpHeaderAuth: { id: "REPLACE_ME", name: "Header" } } }),
    n("Find Recent Rows by Email", "n8n-nodes-base.googleSheets", { resource: "sheet", operation: "read", authentication: "oAuth2", documentId: rl("REPLACE_WITH_SHEET_ID", "id"), sheetName: rl("REPLACE_WITH_TAB_NAME", "name"), filtersUI: { values: [{ lookupColumn: "Email", lookupValue: "={{ $json.email }}" }] } }, { typeVersion: 4.7, position: [220, 300], onError: "continueRegularOutput", ...sheetsCred }),
    n("Append Request Row", "n8n-nodes-base.googleSheets", { resource: "sheet", operation: "append", authentication: "oAuth2", documentId: rl("REPLACE_WITH_SHEET_ID", "id"), sheetName: rl("REPLACE_WITH_TAB_NAME", "name"), columns: appendColumns, options: {} }, { typeVersion: 4.7, position: [440, 300], ...sheetsCred }),
    n("Send Confirmation", "n8n-nodes-base.gmail", { resource: "message", operation: "send", sendTo: "={{ $json.email }}", subject: "Hi" }, { typeVersion: 2.2, position: [660, 300], credentials: { gmailOAuth2: { id: "REPLACE_ME", name: "Gmail (client)" } } }),
    n("Mark Email Sent", "n8n-nodes-base.googleSheets", { resource: "sheet", operation: "update", authentication: "oAuth2", documentId: rl("REPLACE_WITH_SHEET_ID", "id"), sheetName: rl("REPLACE_WITH_TAB_NAME", "name"), columns: updateColumns }, { typeVersion: 4.7, position: [880, 300], ...sheetsCred }),
    n("Note", "n8n-nodes-base.stickyNote", { content: "x" }, { position: [0, 100] }),
  ],
  connections: {
    "Website Form Webhook": { main: [[{ node: "Find Recent Rows by Email", type: "main", index: 0 }]] },
    "Find Recent Rows by Email": { main: [[{ node: "Append Request Row", type: "main", index: 0 }]] },
    "Append Request Row": { main: [[{ node: "Send Confirmation", type: "main", index: 0 }]] },
    "Send Confirmation": { main: [[{ node: "Mark Email Sent", type: "main", index: 0 }]] },
  },
  settings: { executionOrder: "v1" },
};

const node = (wf: N8nWorkflowInput, name: string) => wf.nodes.find((x) => x.name === name) as Record<string, any>;
const ready = () => makeTestCopy(WF, ME, "abc", { sheet: SHEET, credentials: CREDS });

describe("[TEST] copy: test sheet", () => {
  it("points every Google Sheets node at the test sheet and tab", () => {
    const { workflow } = ready();
    for (const name of ["Find Recent Rows by Email", "Append Request Row", "Mark Email Sent"]) {
      expect(node(workflow, name).parameters.documentId, name).toEqual({ __rl: true, mode: "id", value: SHEET.id });
      expect(node(workflow, name).parameters.sheetName, name).toEqual({ __rl: true, mode: "name", value: "Sheet1" });
    }
    expect(JSON.stringify(workflow)).not.toContain("REPLACE_WITH_SHEET_ID");
    expect(JSON.stringify(workflow)).not.toContain("REPLACE_WITH_TAB_NAME");
  });

  it("keeps column mappings, 'column to match on', filters and values exactly as Kai built them", () => {
    const { workflow } = ready();
    expect(node(workflow, "Append Request Row").parameters.columns).toEqual(appendColumns);
    expect(node(workflow, "Mark Email Sent").parameters.columns).toEqual(updateColumns);
    expect(node(workflow, "Find Recent Rows by Email").parameters.filtersUI).toEqual(node(WF, "Find Recent Rows by Email").parameters.filtersUI);
    expect(node(workflow, "Append Request Row").parameters).toMatchObject({ resource: "sheet", operation: "append", authentication: "oAuth2", options: {} });
    expect(node(workflow, "Find Recent Rows by Email").onError).toBe("continueRegularOutput");
  });

  it("uses the tab from settings and rejects a malformed sheet ID", () => {
    const { workflow } = makeTestCopy(WF, ME, "abc", { sheet: { id: SHEET.id, tab: "Test tab" }, credentials: CREDS });
    expect(node(workflow, "Append Request Row").parameters.sheetName.value).toBe("Test tab");
    expect(() => makeTestCopy(WF, ME, "abc", { sheet: { id: "https://docs.google.com/x", tab: "Sheet1" } })).toThrow(TestRunError);
    expect(testSheet({})).toBeUndefined();
    expect(testSheet({ TEST_SHEET_ID: ` ${SHEET.id} ` })).toEqual({ id: SHEET.id, tab: "Sheet1" });
    expect(testSheet({ TEST_SHEET_ID: SHEET.id, TEST_SHEET_TAB: "Leads" })).toEqual({ id: SHEET.id, tab: "Leads" });
  });

  it("without a test sheet, leaves the nodes alone and says what to do by hand", () => {
    const { workflow, todo } = makeTestCopy(WF, ME, "abc", { credentials: CREDS });
    expect(node(workflow, "Append Request Row").parameters.documentId.value).toBe("REPLACE_WITH_SHEET_ID");
    expect(todo.join(" ")).toMatch(/TEST_SHEET_ID/);
    expect(workflow.nodes.some((x) => String(x.name).startsWith(SETUP_PREFIX))).toBe(false);
  });
});

describe("[TEST] copy: existing credentials", () => {
  it("attaches the owner's credentials by node type and name, with their real ids", () => {
    const { workflow, changes, todo } = ready();
    for (const name of ["Find Recent Rows by Email", "Append Request Row", "Mark Email Sent"]) {
      expect(node(workflow, name).credentials, name).toEqual({ googleSheetsOAuth2Api: { id: "c-sheets", name: "Google Sheets account" } });
    }
    expect(node(workflow, "Send Confirmation").credentials).toEqual({ gmailOAuth2: { id: "c-gmail", name: "Spot Gmail" } });
    expect(node(workflow, "Website Form Webhook")).not.toHaveProperty("credentials");
    expect(JSON.stringify(workflow)).not.toContain("REPLACE_ME");
    expect(changes.join("\n")).toContain('Your credential "Google Sheets account" attached to: Find Recent Rows by Email, Append Request Row, Mark Email Sent.');
    expect(changes.join("\n")).toContain('Your credential "Spot Gmail" attached to: Send Confirmation.');
    expect(todo).toEqual([]);
  });

  it("does not attach a credential with the right name but the wrong type, or the wrong name", () => {
    const wrong: N8nCredential[] = [
      { id: "x1", name: "Google Sheets account", type: "googleApi" },
      { id: "x2", name: "Gmail account", type: "gmailOAuth2" },
    ];
    const { workflow, todo } = makeTestCopy(WF, ME, "abc", { sheet: SHEET, credentials: wrong });
    expect(workflow.nodes.every((x) => !("credentials" in x))).toBe(true);
    expect(todo.join("\n")).toMatch(/no credential named "Google Sheets account"/);
    expect(todo.join("\n")).toMatch(/no credential named "Spot Gmail"/);
    expect(todo.join("\n")).toMatch(/Add this header row to the test sheet yourself/);
  });

  it("leaves a node alone when Kai built it for a different kind of credential", () => {
    const wf = structuredClone(WF);
    node(wf, "Append Request Row").credentials = { googleApi: { id: "REPLACE_ME", name: "Service account" } };
    const { workflow, todo } = makeTestCopy(wf, ME, "abc", { sheet: SHEET, credentials: CREDS });
    expect(node(workflow, "Append Request Row")).not.toHaveProperty("credentials");
    expect(todo.join("\n")).toMatch(/Append Request Row \(needs a "googleApi" credential\)/);
  });

  it("the emails still go only to the owner", () => {
    const { workflow } = ready();
    expect(node(workflow, "Send Confirmation").parameters.sendTo).toBe(ME);
  });
});

describe("[TEST] copy: test-sheet helper nodes", () => {
  const H = (name: string) => `${SETUP_PREFIX} ${name}`;

  it("works out the columns the workflow expects, in Kai's mapping order", () => {
    expect(expectedSheetColumns(WF)).toEqual(["Request ID", "Name", "Email", "Status", "Email Status"]);
  });

  it("uses only Google Sheets, IF and Set nodes (n8n blocks Google credentials in HTTP Request nodes)", () => {
    const helpers = ready().workflow.nodes.filter((x) => String(x.name).startsWith(SETUP_PREFIX));
    expect(helpers.map((x) => x.name)).toEqual([H("Clear old rows?"), H("Clear old rows"), H("Read header row"), H("Header row empty?"), H("Header columns"), H("Add header row")]);
    expect(new Set(helpers.map((x) => x.type))).toEqual(new Set(["n8n-nodes-base.if", "n8n-nodes-base.googleSheets", "n8n-nodes-base.set"]));
    expect(JSON.stringify(ready().workflow)).not.toContain("httpRequest");
    expect(JSON.stringify(ready().workflow)).not.toContain("sheets.googleapis.com");
  });

  it("reads row 1 with the Google Sheets node and adds the header only if it is empty", () => {
    const { workflow, changes } = ready();
    const onTestSheet = { resource: "sheet", authentication: "oAuth2", documentId: { __rl: true, mode: "id", value: SHEET.id }, sheetName: { __rl: true, mode: "name", value: "Sheet1" } };
    const cred = { googleSheetsOAuth2Api: { id: "c-sheets", name: "Google Sheets account" } };

    const read = node(workflow, H("Read header row"));
    expect(read).toMatchObject({ type: "n8n-nodes-base.googleSheets", typeVersion: 4.7, credentials: cred, alwaysOutputData: true, onError: "continueRegularOutput" });
    expect(read.parameters).toMatchObject({ ...onTestSheet, operation: "read", options: { dataLocationOnSheet: { values: { rangeDefinition: "specifyRange", headerRow: 1, firstDataRow: 1 } } } });

    const empty = node(workflow, H("Header row empty?"));
    expect(empty.type).toBe("n8n-nodes-base.if");
    expect(empty.parameters.conditions.conditions[0]).toMatchObject({ leftValue: "={{ Object.keys($json).length === 0 }}", operator: { type: "boolean", operation: "true" } });

    const cols = node(workflow, H("Header columns"));
    expect(cols.type).toBe("n8n-nodes-base.set");
    expect(JSON.parse(cols.parameters.jsonOutput)).toEqual({ "Request ID": "", Name: "", Email: "", Status: "", "Email Status": "" });

    const add = node(workflow, H("Add header row"));
    expect(add).toMatchObject({ type: "n8n-nodes-base.googleSheets", credentials: cred, onError: "continueRegularOutput" });
    expect(add.parameters).toMatchObject({ ...onTestSheet, operation: "append", columns: { mappingMode: "autoMapInputData" }, options: { handlingExtraData: "insertInNewColumn" } });
    expect(changes.join("\n")).toMatch(/add the header row \(Request ID, Name, Email, Status, Email Status\) if row 1 of the test sheet is empty/);
  });

  it("clears old rows but keeps the header, only when the app asks for it", () => {
    const { workflow, changes } = ready();
    const ask = node(workflow, H("Clear old rows?"));
    expect(ask.parameters.conditions.conditions[0].leftValue).toBe("={{ !!$json.query && $json.query.aiOfficeClear === '1' }}");
    const clear = node(workflow, H("Clear old rows"));
    expect(clear.parameters).toMatchObject({ operation: "clear", clear: "wholeSheet", keepFirstRow: true, documentId: { value: SHEET.id }, sheetName: { value: "Sheet1" } });
    expect(clear).toMatchObject({ onError: "continueRegularOutput", alwaysOutputData: true });
    expect(changes.join("\n")).toMatch(/clear old test rows \(the header stays\) before a happy-path run/);
  });

  it("wires the helpers as their own branch from the trigger, above the workflow, leaving its data path alone", () => {
    const { workflow } = ready();
    const c = workflow.connections as Record<string, any>;
    const to = (from: string, branch = 0) => (c[from].main[branch] ?? []).map((x: any) => x.node);
    expect(to("Website Form Webhook")).toEqual([H("Clear old rows?"), "Find Recent Rows by Email"]);
    expect(to(H("Clear old rows?"), 0)).toEqual([H("Clear old rows")]); // yes
    expect(to(H("Clear old rows?"), 1)).toEqual([H("Read header row")]); // no
    expect(to(H("Clear old rows"))).toEqual([H("Read header row")]);
    expect(to(H("Read header row"))).toEqual([H("Header row empty?")]);
    expect(to(H("Header row empty?"), 0)).toEqual([H("Header columns")]);
    expect(to(H("Header row empty?"), 1)).toEqual([]);
    expect(to(H("Header columns"))).toEqual([H("Add header row")]);
    expect(c["Find Recent Rows by Email"]).toEqual(WF.connections["Find Recent Rows by Email"]);

    // Topmost on the canvas, so n8n (execution order v1) finishes this branch first.
    const ys = workflow.nodes.filter((x) => !String(x.name).startsWith(SETUP_PREFIX)).map((x) => (x.position as number[])[1]);
    for (const h of workflow.nodes.filter((x) => String(x.name).startsWith(SETUP_PREFIX))) expect((h.position as number[])[1]).toBeLessThan(Math.min(...ys));
    expect(workflow.settings).toMatchObject({ executionOrder: "v1" });
    expect(new Set(workflow.nodes.map((x) => x.name)).size).toBe(workflow.nodes.length);
  });

  it("with auto-mapped columns: still clears, but asks the owner to add the header", () => {
    const wf: N8nWorkflowInput = {
      ...WF,
      nodes: [WF.nodes[0], n("Append", "n8n-nodes-base.googleSheets", { operation: "append", columns: { mappingMode: "autoMapInputData", value: {} } }, sheetsCred)],
      connections: { "Website Form Webhook": { main: [[{ node: "Append", type: "main", index: 0 }]] } },
    };
    const { workflow, todo } = makeTestCopy(wf, ME, "abc", { sheet: SHEET, credentials: CREDS });
    expect(workflow.nodes.filter((x) => String(x.name).startsWith(SETUP_PREFIX)).map((x) => x.name)).toEqual([H("Clear old rows?"), H("Clear old rows")]);
    expect((workflow.connections as any)[H("Clear old rows?")].main).toEqual([[{ node: H("Clear old rows"), type: "main", index: 0 }], []]);
    expect(todo.join(" ")).toMatch(/Add the header row to the test sheet yourself/);
  });

  it("a Manual-trigger workflow gets the header helpers but no clearing (nothing is posted to it)", () => {
    const wf: N8nWorkflowInput = {
      ...WF,
      nodes: [n("Go", "n8n-nodes-base.manualTrigger"), WF.nodes[2]],
      connections: { Go: { main: [[{ node: "Append Request Row", type: "main", index: 0 }]] } },
    };
    const { workflow } = makeTestCopy(wf, ME, "abc", { sheet: SHEET, credentials: CREDS });
    const names = workflow.nodes.map((x) => String(x.name)).filter((x) => x.startsWith(SETUP_PREFIX));
    expect(names).toEqual([H("Read header row"), H("Header row empty?"), H("Header columns"), H("Add header row")]);
    expect((workflow.connections as any).Go.main[0][0].node).toBe(H("Read header row"));
  });

  it("adds no helper nodes when the workflow has no Google Sheets node", () => {
    const wf: N8nWorkflowInput = { ...WF, nodes: [WF.nodes[0], WF.nodes[3]], connections: { "Website Form Webhook": { main: [[{ node: "Send Confirmation", type: "main", index: 0 }]] } } };
    expect(makeTestCopy(wf, ME, "abc", { sheet: SHEET, credentials: CREDS }).workflow.nodes).toHaveLength(2);
  });
});

describe("[TEST] copy: live safety re-check with a test sheet", () => {
  it("accepts the fresh copy, including the app's own helper nodes", () => {
    expect(unsafeNodes(ready().workflow, ME, { sheet: SHEET })).toEqual([]);
  });

  it("refuses a Sheets node pointed back at another spreadsheet, helper or not", () => {
    const wf = ready().workflow;
    node(wf, "Append Request Row").parameters.documentId = rl("1ClientRealSheet000000000000000000000000000", "id");
    expect(unsafeNodes(wf, ME, { sheet: SHEET }).join(" ")).toMatch(/"Append Request Row" points at a spreadsheet that is not your test sheet/);
    const wf2 = ready().workflow;
    node(wf2, `${SETUP_PREFIX} Clear old rows`).parameters.documentId = rl("1ClientRealSheet000000000000000000000000000", "id");
    expect(unsafeNodes(wf2, ME, { sheet: SHEET }).join(" ")).toMatch(/Clear old rows" points at a spreadsheet that is not your test sheet/);
  });

  it("refuses every write HTTP call, whatever it is named", () => {
    const wf = ready().workflow;
    wf.nodes.push(n(`${SETUP_PREFIX} Sneaky`, "n8n-nodes-base.httpRequest", { method: "POST", url: `https://sheets.googleapis.com/v4/spreadsheets/${SHEET.id}/values/A1` }));
    expect(unsafeNodes(wf, ME, { sheet: SHEET }).join(" ")).toMatch(/Sneaky.*HTTP POST/);
  });
});

// ---------- job-level: replace the old test copy ----------

function fakeN8n(credentials: N8nCredential[] = CREDS) {
  const store = new Map<string, N8nWorkflow>();
  const log: string[] = [];
  let seq = 0;
  const client = {
    baseUrl: "https://n8n.example.test",
    workflowUrl: (id: string) => `https://n8n.example.test/workflow/${id}`,
    async listCredentials() { log.push("listCredentials"); return credentials; },
    async createWorkflow(input: N8nWorkflowInput, o: { stripCredentials?: boolean } = {}) {
      const saved = { ...structuredClone(toCreateBody(input, o)), id: `wf${++seq}`, active: false } as N8nWorkflow;
      store.set(saved.id, saved);
      log.push(`create ${saved.id}`);
      return saved;
    },
    async getWorkflow(id: string) { return store.get(id)!; },
    async deleteTestWorkflow(id: string) {
      const wf = store.get(id);
      if (!wf) return false;
      if (!wf.name.startsWith("[TEST]")) throw new Error("refused");
      store.delete(id);
      log.push(`delete ${id}`);
      return true;
    },
    async listExecutions() { return { data: [] }; },
    async getExecution() { return null; },
  } as unknown as N8nClient;
  return { client, store, log };
}

function builtJob(db: DB) {
  const client = createClient(db, "Dental Wu");
  const job = createJob(db, client.id, "Appointment form");
  const done = (agent: string, out: unknown) => insertRun(db, { job_id: job.id, agent_id: agent, status: "done", output_json: JSON.stringify(out), finished_at: new Date().toISOString() });
  done("maya", SAMPLE_BRIEF);
  const wf = structuredClone(WF);
  for (const x of wf.nodes) if (x.type === "n8n-nodes-base.googleSheets" || x.type === "n8n-nodes-base.gmail") x.typeVersion = x.type.endsWith("gmail") ? 2.2 : 4.7;
  done("kai", { ...SAMPLE_BUILD, workflow: wf, errorWorkflow: null });
  done("rosa", SAMPLE_QA_PASS);
  return job;
}

describe("uploading a fresh [TEST] copy", () => {
  it("reads credentials, uploads a ready-to-run copy, and stores what was done", async () => {
    const db = openDb(":memory:");
    const job = builtJob(db);
    const f = fakeN8n();
    const tr = await createTestCopy(db, job.id, f.client, ME, SHEET);

    expect(f.log).toEqual(["listCredentials", "create wf1"]);
    const saved = f.store.get("wf1")!;
    expect(saved.name).toBe("[TEST] Dental Wu: Appointment form");
    expect(node(saved, "Append Request Row")).toMatchObject({ credentials: { googleSheetsOAuth2Api: { id: "c-sheets", name: "Google Sheets account" } } });
    expect(node(saved, "Append Request Row").parameters.documentId.value).toBe(SHEET.id);
    expect(saved.nodes.filter((x) => String(x.name).startsWith(SETUP_PREFIX))).toHaveLength(6);
    expect(tr.todo).toEqual([]);
    expect(getFlow(db, job.id).testRun).toMatchObject({ workflowId: "wf1", todo: [] });
  });

  it("deletes the job's previous [TEST] copy first and clears old results", async () => {
    const db = openDb(":memory:");
    const job = builtJob(db);
    const f = fakeN8n();
    await createTestCopy(db, job.id, f.client, ME, SHEET);
    const flow = getFlow(db, job.id);
    flow.testRun!.results["happy-path.json"] = { status: "pass", message: "old", executionId: "1", failedNode: null, nodesRun: [], at: "x" };
    const { setFlow } = await import("@/lib/db");
    setFlow(db, job.id, flow);

    const tr = await createTestCopy(db, job.id, f.client, ME, SHEET);
    expect(f.log).toEqual(["listCredentials", "create wf1", "listCredentials", "delete wf1", "create wf2"]);
    expect([...f.store.keys()]).toEqual(["wf2"]);
    expect(tr.workflowId).toBe("wf2");
    expect(tr.results).toEqual({});
    expect(tr.changes.join("\n")).toContain("The previous [TEST] copy was deleted from n8n.");
    expect(listEvents(db, job.id).some((e) => e.message.startsWith("Deleted the previous [TEST] copy"))).toBe(true);
  });

  it("still uploads when the old copy can't be deleted or credentials can't be read, and says so", async () => {
    const db = openDb(":memory:");
    const job = builtJob(db);
    const f = fakeN8n();
    await createTestCopy(db, job.id, f.client, ME, SHEET);
    (f.client as any).deleteTestWorkflow = async () => { throw new Error("Refused to delete"); };
    (f.client as any).listCredentials = async () => { throw new Error("HTTP 403"); };
    const tr = await createTestCopy(db, job.id, f.client, ME, SHEET);
    expect(tr.workflowId).toBe("wf2");
    expect(tr.changes.join("\n")).toMatch(/previous \[TEST\] copy was not deleted: Refused to delete/);
    expect(tr.changes.join("\n")).toMatch(/Could not read your credentials from n8n \(HTTP 403\)/);
    expect(tr.todo!.join("\n")).toMatch(/Pick a credential by hand/);
  });

  it("re-checks the live copy against the test sheet before sending a payload", async () => {
    const db = openDb(":memory:");
    const job = builtJob(db);
    const f = fakeN8n();
    const tr = await createTestCopy(db, job.id, f.client, ME, SHEET);
    node(f.store.get(tr.workflowId)!, "Mark Email Sent").parameters.documentId = rl("1SomeOtherSheet00000000000000000000000000000", "id");
    let sent = 0;
    const fetchImpl = (async () => { sent++; return new Response("{}"); }) as unknown as typeof fetch;
    await expect(runTest(db, job.id, f.client, ME, "happy-path.json", { fetchImpl, sheet: SHEET, sleep: async () => {}, tries: 1 })).rejects.toThrow(/not your test sheet/);
    expect(sent).toBe(0);
  });
});
