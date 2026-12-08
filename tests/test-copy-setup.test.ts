import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, createJob, getFlow, insertRun, listEvents, openDb, setFlow, type DB } from "@/lib/db";
import { toCreateBody, type N8nClient, type N8nCredential, type N8nExecution, type N8nWorkflow, type N8nWorkflowInput } from "@/lib/n8n-client";
import { createTestCopy, runTest, testSheet, testTabName } from "@/lib/n8n-jobs";
import { SETUP, SETUP_PREFIX, TEST_NOTE, TestRunError, buildExpectations, expectedSheetColumns, judgeExecution, makeTestCopy, unsafeNodes } from "@/lib/test-run";
import { SAMPLE_BRIEF, SAMPLE_BUILD, SAMPLE_QA_PASS } from "./fixtures";

const ME = "owner@example.com";
const SHEET = { id: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abc", tab: "TEST dental-wu 048f" };
const CREDS: N8nCredential[] = [
  { id: "c-sheets", name: "Google Sheets account", type: "googleSheetsOAuth2Api" },
  { id: "c-gmail", name: "Spot Gmail", type: "gmailOAuth2" },
  { id: "c-tg", name: "Telegram account", type: "telegramApi" },
];
const COLUMNS = ["Request ID", "Name", "Email", "Status", "Email Status"];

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
const OWN_SHEETS = ["Find Recent Rows by Email", "Append Request Row", "Mark Email Sent"];

const node = (wf: N8nWorkflowInput, name: string) => wf.nodes.find((x) => x.name === name) as Record<string, any>;
const helpers = (wf: N8nWorkflowInput) => wf.nodes.filter((x) => String(x.name).startsWith(SETUP_PREFIX));
const ready = () => makeTestCopy(WF, ME, "abc", { sheet: SHEET, credentials: CREDS });
const condition = (wf: N8nWorkflowInput, name: string) => node(wf, name).parameters.conditions.conditions[0].leftValue as string;

describe("[TEST] copy: each job has its own tab in the test sheet", () => {
  it("names the tab after the client and job, so two jobs never share a header", () => {
    expect(testTabName("bright-smile-dental", "2cb90f1e-7c4a-41b1-8a80-4905f97a922c")).toBe("TEST bright-smile-dental 2cb9");
    expect(testTabName("bright-smile-dental", "9a110f1e-7c4a-41b1-8a80-4905f97a922c")).not.toBe(testTabName("bright-smile-dental", "2cb90f1e-7c4a-41b1-8a80-4905f97a922c"));
    expect(testTabName("dental-wu", "048fba51-4e19-4ccb-907c-e89792f11ec8")).toBe("TEST dental-wu 048f");
    expect(testTabName("x".repeat(200), "048fba51-4e19-4ccb-907c-e89792f11ec8").length).toBeLessThanOrEqual(100); // Google's tab-name limit
  });

  it("reads the sheet ID from .env and works out the job's tab", () => {
    const db = openDb(":memory:");
    const client = createClient(db, "Bright Smile Dental");
    const job = createJob(db, client.id, "Appointments");
    expect(testSheet(db, job.id, {})).toBeUndefined();
    expect(testSheet(db, job.id, { TEST_SHEET_ID: ` ${SHEET.id} ` })).toEqual({ id: SHEET.id, tab: `TEST bright-smile-dental ${job.id.slice(0, 4)}` });
    expect(testSheet(db, "no-such-job", { TEST_SHEET_ID: SHEET.id })).toBeUndefined();
  });

  it("points every Google Sheets node of the workflow at that tab", () => {
    const { workflow, changes } = ready();
    for (const name of OWN_SHEETS) {
      expect(node(workflow, name).parameters.documentId, name).toEqual({ __rl: true, mode: "id", value: SHEET.id });
      expect(node(workflow, name).parameters.sheetName, name).toEqual({ __rl: true, mode: "name", value: SHEET.tab });
    }
    expect(JSON.stringify(workflow)).not.toContain("REPLACE_WITH_SHEET_ID");
    expect(JSON.stringify(workflow)).not.toContain("REPLACE_WITH_TAB_NAME");
    expect(changes.join("\n")).toContain(`This job has its own tab in the test sheet: "${SHEET.tab}"`);
  });

  it("keeps column mappings, 'column to match on', filters and values exactly as Kai built them", () => {
    const { workflow } = ready();
    expect(node(workflow, "Append Request Row").parameters.columns).toEqual(appendColumns);
    expect(node(workflow, "Mark Email Sent").parameters.columns).toEqual(updateColumns);
    expect(node(workflow, "Find Recent Rows by Email").parameters.filtersUI).toEqual(node(WF, "Find Recent Rows by Email").parameters.filtersUI);
    expect(node(workflow, "Append Request Row").parameters).toMatchObject({ resource: "sheet", operation: "append", authentication: "oAuth2", options: {} });
    expect(node(workflow, "Find Recent Rows by Email").onError).toBe("continueRegularOutput");
  });

  it("rejects a malformed sheet ID; without a test sheet it leaves the nodes alone and says what to do", () => {
    expect(() => makeTestCopy(WF, ME, "abc", { sheet: { id: "https://docs.google.com/x", tab: "T" } })).toThrow(TestRunError);
    const { workflow, todo } = makeTestCopy(WF, ME, "abc", { credentials: CREDS });
    expect(node(workflow, "Append Request Row").parameters.documentId.value).toBe("REPLACE_WITH_SHEET_ID");
    expect(todo.join(" ")).toMatch(/TEST_SHEET_ID/);
    expect(helpers(workflow)).toHaveLength(0);
  });
});

describe("[TEST] copy: existing credentials", () => {
  it("attaches the owner's credentials by node type and name, with their real ids", () => {
    const { workflow, changes, todo } = ready();
    for (const name of OWN_SHEETS) expect(node(workflow, name).credentials, name).toEqual({ googleSheetsOAuth2Api: { id: "c-sheets", name: "Google Sheets account" } });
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
    expect(helpers(workflow)).toHaveLength(0);
    expect(todo.join("\n")).toMatch(/no credential named "Google Sheets account"/);
    expect(todo.join("\n")).toMatch(/no credential named "Spot Gmail"/);
    expect(todo.join("\n")).toContain(`Create a tab named "${SHEET.tab}" in the test sheet and add this header row yourself`);
  });

  it("leaves a node alone when Kai built it for a different kind of credential", () => {
    const wf = structuredClone(WF);
    node(wf, "Append Request Row").credentials = { googleApi: { id: "REPLACE_ME", name: "Service account" } };
    const { workflow, todo } = makeTestCopy(wf, ME, "abc", { sheet: SHEET, credentials: CREDS });
    expect(node(workflow, "Append Request Row")).not.toHaveProperty("credentials");
    expect(todo.join("\n")).toMatch(/Append Request Row \(needs a "googleApi" credential\)/);
  });

  it("the emails still go only to the owner", () => {
    expect(node(ready().workflow, "Send Confirmation").parameters.sendTo).toBe(ME);
  });
});

describe("[TEST] copy: helper nodes that prepare the job's tab", () => {
  const onTab = { resource: "sheet", authentication: "oAuth2", documentId: { __rl: true, mode: "id", value: SHEET.id }, sheetName: { __rl: true, mode: "name", value: SHEET.tab } };
  const cred = { googleSheetsOAuth2Api: { id: "c-sheets", name: "Google Sheets account" } };

  it("works out the columns the workflow expects, in Kai's mapping order", () => {
    expect(expectedSheetColumns(WF)).toEqual(COLUMNS);
  });

  it("uses only Google Sheets, IF and Set nodes (n8n blocks Google credentials in HTTP Request nodes)", () => {
    const h = helpers(ready().workflow);
    expect(h.map((x) => x.name)).toEqual([
      SETUP.createTab, SETUP.readHeader, SETUP.headerCorrect, SETUP.clearAsked, SETUP.clearRows, SETUP.resetAsked, SETUP.clearTab, SETUP.headerColumns, SETUP.writeHeader,
    ]);
    expect(new Set(h.map((x) => x.type))).toEqual(new Set(["n8n-nodes-base.if", "n8n-nodes-base.googleSheets", "n8n-nodes-base.set"]));
    expect(JSON.stringify(ready().workflow)).not.toContain("httpRequest");
    expect(JSON.stringify(ready().workflow)).not.toContain("googleapis.com");
  });

  it("creates the job's tab with the Google Sheets node, tolerating 'already exists'", () => {
    const create = node(ready().workflow, SETUP.createTab);
    expect(create).toMatchObject({ type: "n8n-nodes-base.googleSheets", typeVersion: 4.7, credentials: cred, onError: "continueRegularOutput", alwaysOutputData: true, executeOnce: true });
    expect(create.parameters).toMatchObject({ resource: "sheet", operation: "create", title: SHEET.tab, documentId: { __rl: true, mode: "id", value: SHEET.id } });
  });

  it("reads row 1 of the tab and compares it with the exact columns the workflow expects", () => {
    const { workflow } = ready();
    const read = node(workflow, SETUP.readHeader);
    expect(read).toMatchObject({ credentials: cred, alwaysOutputData: true, onError: "continueRegularOutput", executeOnce: true });
    expect(read.parameters).toMatchObject({ ...onTab, operation: "read", options: { dataLocationOnSheet: { values: { rangeDefinition: "specifyRange", headerRow: 1, firstDataRow: 1 } } } });
    expect(condition(workflow, SETUP.headerCorrect)).toBe(
      `={{ Object.keys($json).filter((k) => k !== 'row_number').join('|~|') === "Request ID|~|Name|~|Email|~|Status|~|Email Status" }}`,
    );
  });

  it("when the header is right: clears old rows but keeps the header, only if the app asks (happy path)", () => {
    const { workflow } = ready();
    expect(condition(workflow, SETUP.clearAsked)).toBe(`={{ $("Website Form Webhook").first().json.query?.aiOfficeClear === '1' }}`);
    const clear = node(workflow, SETUP.clearRows);
    expect(clear.parameters).toMatchObject({ ...onTab, operation: "clear", clear: "wholeSheet", keepFirstRow: true });
    expect(clear).toMatchObject({ onError: "continueRegularOutput", executeOnce: true });
  });

  it("when row 1 is empty, or wrong on a happy-path run: clears the tab and writes the exact header", () => {
    const { workflow } = ready();
    expect(condition(workflow, SETUP.resetAsked)).toBe(
      `={{ Object.keys($json).filter((k) => k !== 'row_number').length === 0 || $("Website Form Webhook").first().json.query?.aiOfficeClear === '1' }}`,
    );
    expect(node(workflow, SETUP.clearTab).parameters).toMatchObject({ ...onTab, operation: "clear", clear: "wholeSheet", keepFirstRow: false });
    expect(JSON.parse(node(workflow, SETUP.headerColumns).parameters.jsonOutput)).toEqual({ "Request ID": "", Name: "", Email: "", Status: "", "Email Status": "" });
    expect(Object.keys(JSON.parse(node(workflow, SETUP.headerColumns).parameters.jsonOutput))).toEqual(COLUMNS); // order matters
    const write = node(workflow, SETUP.writeHeader);
    expect(write).toMatchObject({ credentials: cred, onError: "continueRegularOutput", executeOnce: true });
    expect(write.parameters).toMatchObject({ ...onTab, operation: "append", columns: { mappingMode: "autoMapInputData" }, options: { handlingExtraData: "insertInNewColumn" } });
  });

  it("wires the helpers as their own branch from the trigger, above the workflow, leaving its data path alone", () => {
    const { workflow } = ready();
    const c = workflow.connections as Record<string, any>;
    const to = (from: string, branch = 0) => (c[from].main[branch] ?? []).map((x: any) => x.node);
    expect(to("Website Form Webhook")).toEqual([SETUP.createTab, "Find Recent Rows by Email"]);
    expect(to(SETUP.createTab)).toEqual([SETUP.readHeader]);
    expect(to(SETUP.readHeader)).toEqual([SETUP.headerCorrect]);
    expect(to(SETUP.headerCorrect, 0)).toEqual([SETUP.clearAsked]); // header is right
    expect(to(SETUP.headerCorrect, 1)).toEqual([SETUP.resetAsked]); // header is empty or wrong
    expect(to(SETUP.clearAsked, 0)).toEqual([SETUP.clearRows]);
    expect(to(SETUP.clearAsked, 1)).toEqual([]);
    expect(to(SETUP.resetAsked, 0)).toEqual([SETUP.clearTab]);
    expect(to(SETUP.resetAsked, 1)).toEqual([]); // wrong header on another test: left alone and reported
    expect(to(SETUP.clearTab)).toEqual([SETUP.headerColumns]);
    expect(to(SETUP.headerColumns)).toEqual([SETUP.writeHeader]);
    expect(c["Find Recent Rows by Email"]).toEqual(WF.connections["Find Recent Rows by Email"]);

    // Topmost on the canvas, so n8n (execution order v1) finishes this branch first. (The note at the top of the copy is
    // not a step: it has no connections and never runs.)
    const ys = workflow.nodes.filter((x) => !String(x.name).startsWith(SETUP_PREFIX) && x.name !== TEST_NOTE).map((x) => (x.position as number[])[1]);
    for (const h of helpers(workflow)) expect((h.position as number[])[1]).toBeLessThan(Math.min(...ys));
    expect(workflow.settings).toMatchObject({ executionOrder: "v1" });
    expect(new Set(workflow.nodes.map((x) => x.name)).size).toBe(workflow.nodes.length);
  });

  it("with auto-mapped columns: creates the tab and clears on request, but asks the owner to add the header", () => {
    const wf: N8nWorkflowInput = {
      ...WF,
      nodes: [WF.nodes[0], n("Append", "n8n-nodes-base.googleSheets", { operation: "append", columns: { mappingMode: "autoMapInputData", value: {} } }, sheetsCred)],
      connections: { "Website Form Webhook": { main: [[{ node: "Append", type: "main", index: 0 }]] } },
    };
    const { workflow, todo } = makeTestCopy(wf, ME, "abc", { sheet: SHEET, credentials: CREDS });
    expect(helpers(workflow).map((x) => x.name)).toEqual([SETUP.createTab, SETUP.clearAsked, SETUP.clearRows]);
    expect(todo.join(" ")).toContain(`Add the header row to the tab "${SHEET.tab}" yourself`);
  });

  it("a Manual-trigger workflow gets the tab and header helpers; clearing is never requested", () => {
    const wf: N8nWorkflowInput = {
      ...WF,
      nodes: [n("Go", "n8n-nodes-base.manualTrigger"), WF.nodes[2]],
      connections: { Go: { main: [[{ node: "Append Request Row", type: "main", index: 0 }]] } },
    };
    const { workflow } = makeTestCopy(wf, ME, "abc", { sheet: SHEET, credentials: CREDS });
    expect(helpers(workflow)).toHaveLength(9);
    expect((workflow.connections as any).Go.main[0][0].node).toBe(SETUP.createTab);
    expect(condition(workflow, SETUP.clearAsked)).toBe("={{ false }}");
    expect(condition(workflow, SETUP.resetAsked)).toBe("={{ Object.keys($json).filter((k) => k !== 'row_number').length === 0 || false }}");
  });

  it("adds no helper nodes when the workflow has no Google Sheets node", () => {
    const wf: N8nWorkflowInput = { ...WF, nodes: [WF.nodes[0], WF.nodes[3]], connections: { "Website Form Webhook": { main: [[{ node: "Send Confirmation", type: "main", index: 0 }]] } } };
    const made = makeTestCopy(wf, ME, "abc", { sheet: SHEET, credentials: CREDS }).workflow;
    expect(helpers(made)).toEqual([]);
    // The workflow's two steps, and the note at the top that says what the copy is.
    expect(made.nodes.map((x) => x.name)).toEqual(["Website Form Webhook", "Send Confirmation", TEST_NOTE]);
  });
});

describe("[TEST] copy: live safety re-check with a test sheet", () => {
  it("accepts the fresh copy, including the app's own helper nodes", () => {
    expect(unsafeNodes(ready().workflow, ME, { sheet: SHEET })).toEqual([]);
  });

  it("refuses a Sheets node on another spreadsheet or on another job's tab, helper or not", () => {
    const wf = ready().workflow;
    node(wf, "Append Request Row").parameters.documentId = rl("1ClientRealSheet000000000000000000000000000", "id");
    expect(unsafeNodes(wf, ME, { sheet: SHEET }).join(" ")).toMatch(/"Append Request Row" points at a spreadsheet that is not your test sheet/);

    const wf2 = ready().workflow;
    node(wf2, "Mark Email Sent").parameters.sheetName = rl("TEST other-client 1234", "name");
    expect(unsafeNodes(wf2, ME, { sheet: SHEET }).join(" ")).toMatch(/"Mark Email Sent" points at the tab "TEST other-client 1234", not this job's test tab/);

    const wf3 = ready().workflow;
    node(wf3, SETUP.clearTab).parameters.sheetName = rl("Sheet1", "name");
    expect(unsafeNodes(wf3, ME, { sheet: SHEET }).join(" ")).toMatch(/Clear whole tab" points at the tab "Sheet1"/);

    const wf4 = ready().workflow;
    node(wf4, SETUP.createTab).parameters.title = "Something else";
    expect(unsafeNodes(wf4, ME, { sheet: SHEET }).join(" ")).toMatch(/would create a tab that is not this job's test tab/);
  });

  it("refuses every write HTTP call, whatever it is named", () => {
    const wf = ready().workflow;
    wf.nodes.push(n(`${SETUP_PREFIX} Sneaky`, "n8n-nodes-base.httpRequest", { method: "POST", url: `https://sheets.googleapis.com/v4/spreadsheets/${SHEET.id}/values/A1` }));
    expect(unsafeNodes(wf, ME, { sheet: SHEET }).join(" ")).toMatch(/Sneaky.*HTTP POST/);
  });
});

describe("Rosa reports a test sheet header mismatch", () => {
  const out = (...json: object[]) => [{ executionStatus: "success", data: { main: [json.map((j) => ({ json: j }))] } }];
  const exec = (runData: object, extra: object = {}, status = "success"): N8nExecution =>
    ({ id: "58", status, data: { resultData: { runData, ...extra } } }) as N8nExecution;
  const header = (cols: string[]) => Object.fromEntries([["row_number", "row_number"], ...cols.map((c) => [c, c])]);
  const expectFor = (test: string) => buildExpectations(WF, test, { name: "Test Patient", email: "t@example.com" }, [{ kind: "happy_path", payloadFile: "happy-path.json" }], SHEET);
  const DENTAL_WU = ["Request ID", "Submitted At", "Name", "Phone", "Email", "Status", "Email Status", "Notes"];

  it("every test knows the expected header and the job's tab", () => {
    expect(expectFor("missing-phone.json")).toMatchObject({ happyPath: false, sheetColumns: COLUMNS, sheetTab: SHEET.tab });
    expect(expectFor("happy-path.json")).toMatchObject({ happyPath: true, sheetColumns: COLUMNS, sheetTab: SHEET.tab });
    expect(buildExpectations(WF, "happy-path.json", {}, [])).not.toHaveProperty("sheetColumns"); // no test sheet configured
  });

  it("the exact failure from Phase 6: old header in the tab, n8n says 'Column names were updated'", () => {
    const ex = exec(
      {
        "Website Form Webhook": out({ body: {} }),
        [SETUP.createTab]: out({}),
        [SETUP.readHeader]: out(header(DENTAL_WU), { row_number: 2, "Request ID": "53" }),
        [SETUP.headerCorrect]: [{ data: { main: [[], [{ json: header(DENTAL_WU) }]] } }],
        [SETUP.resetAsked]: [{ data: { main: [[], [{ json: header(DENTAL_WU) }]] } }],
        "Append Request Row": [{ executionStatus: "error", error: { message: "Column names were updated after the node's setup" } }],
      },
      { lastNodeExecuted: "Append Request Row", error: { message: "Column names were updated after the node's setup", node: { name: "Append Request Row" } } },
      "error",
    );
    const r = judgeExecution("missing-phone.json", ex, "now", expectFor("missing-phone.json"));
    expect(r).toMatchObject({ status: "fail", failedNode: "Append Request Row" });
    expect(r.message).toBe(
      `Test sheet header mismatch in the tab "${SHEET.tab}". ` +
        "Expected columns: Request ID, Name, Email, Status, Email Status. " +
        "Actual columns: Request ID, Submitted At, Name, Phone, Email, Status, Email Status, Notes. " +
        'Run the happy-path test to reset the tab, or correct row 1 yourself. (Stopped at "Append Request Row".)',
    );
  });

  it("reports a mismatch even when no node errored (a wrong header would silently misplace data)", () => {
    const ex = exec({ "Website Form Webhook": out({}), [SETUP.readHeader]: out(header(["Name", "Email"])), "Append Request Row": out({ Name: "x" }) });
    const r = judgeExecution("missing-phone.json", ex, "now", expectFor("missing-phone.json"));
    expect(r.status).toBe("fail");
    expect(r.message).toContain("Test sheet header mismatch");
    expect(r.message).toContain("Actual columns: Name, Email.");
  });

  it("order matters: the same columns in a different order are a mismatch", () => {
    const ex = exec({ [SETUP.readHeader]: out(header([...COLUMNS].reverse())), "Append Request Row": out({}) });
    expect(judgeExecution("missing-phone.json", ex, "now", expectFor("missing-phone.json")).message).toContain("Test sheet header mismatch");
  });

  it("no mismatch when the header is right, or when the happy-path run rewrote it", () => {
    const right = exec({ [SETUP.createTab]: out({}), [SETUP.readHeader]: out(header(COLUMNS)), "Append Request Row": out({ Name: "x" }) });
    expect(judgeExecution("missing-phone.json", right, "now", expectFor("missing-phone.json")).status).toBe("pass");

    const reset = exec({
      [SETUP.readHeader]: out(header(DENTAL_WU)),
      [SETUP.clearTab]: out({}),
      [SETUP.headerColumns]: out({}),
      [SETUP.writeHeader]: out({}),
      "Append Request Row": out({ Name: "Test Patient", Email: "t@example.com" }),
      "Send Confirmation": out({ id: "m1" }),
    });
    const r = judgeExecution("happy-path.json", reset, "now", expectFor("happy-path.json"));
    expect(r.status).toBe("pass");
    expect(r.message).not.toContain("mismatch");
  });

  it("an empty tab or an unreadable header is not called a mismatch on its own", () => {
    const empty = exec({ [SETUP.readHeader]: out({}), [SETUP.writeHeader]: out({}), "Append Request Row": out({}) });
    expect(judgeExecution("missing-phone.json", empty, "now", expectFor("missing-phone.json")).status).toBe("pass");
    const unreadable = exec({ [SETUP.readHeader]: out({ error: "Sheet not found" }), "Append Request Row": out({}) });
    const r = judgeExecution("missing-phone.json", unreadable, "now", expectFor("missing-phone.json"));
    expect(r.status).toBe("pass");
    expect(r.message).toMatch(/helper ".*Read header row" failed \(Sheet not found\)/);
  });

  it("'tab already exists' from the create step is expected and never mentioned", () => {
    const ex = exec({ [SETUP.createTab]: out({ error: "A sheet with the name already exists" }), [SETUP.readHeader]: out(header(COLUMNS)), "Append Request Row": out({}) });
    const r = judgeExecution("missing-phone.json", ex, "now", expectFor("missing-phone.json"));
    expect(r.status).toBe("pass");
    expect(r.message).not.toMatch(/helper|already exists/);
    expect(r.nodesRun).toEqual(["Append Request Row"]);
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

function builtJob(db: DB, clientName = "Dental Wu") {
  const client = createClient(db, clientName);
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
  it("uses the job's own tab by default, attaches credentials, and stores what was done", async () => {
    const db = openDb(":memory:");
    const job = builtJob(db, "Bright Smile Dental");
    const f = fakeN8n();
    process.env.TEST_SHEET_ID = SHEET.id;
    try {
      const tr = await createTestCopy(db, job.id, f.client, ME);
      const tab = `TEST bright-smile-dental ${job.id.slice(0, 4)}`;
      expect(f.log).toEqual(["listCredentials", "create wf1"]);
      const saved = f.store.get("wf1")!;
      expect(saved.name).toBe("[TEST] Dental Wu: Appointment form");
      for (const name of OWN_SHEETS) expect(node(saved, name).parameters.sheetName.value, name).toBe(tab);
      expect(node(saved, SETUP.createTab).parameters.title).toBe(tab);
      expect(node(saved, "Append Request Row")).toMatchObject({ credentials: { googleSheetsOAuth2Api: { id: "c-sheets", name: "Google Sheets account" } } });
      expect(helpers(saved)).toHaveLength(9);
      expect(tr.todo).toEqual([]);
      expect(getFlow(db, job.id).testRun).toMatchObject({ workflowId: "wf1", todo: [] });
    } finally {
      delete process.env.TEST_SHEET_ID;
    }
  });

  it("two jobs get two different tabs", async () => {
    const db = openDb(":memory:");
    const a = builtJob(db, "Clinic A");
    const b = builtJob(db, "Clinic B");
    const f = fakeN8n();
    process.env.TEST_SHEET_ID = SHEET.id;
    try {
      await createTestCopy(db, a.id, f.client, ME);
      await createTestCopy(db, b.id, f.client, ME);
      const tabs = ["wf1", "wf2"].map((id) => node(f.store.get(id)!, "Append Request Row").parameters.sheetName.value);
      expect(tabs[0]).toBe(`TEST clinic-a ${a.id.slice(0, 4)}`);
      expect(tabs[1]).toBe(`TEST clinic-b ${b.id.slice(0, 4)}`);
    } finally {
      delete process.env.TEST_SHEET_ID;
    }
  });

  it("deletes the job's previous [TEST] copy first and clears old results", async () => {
    const db = openDb(":memory:");
    const job = builtJob(db);
    const f = fakeN8n();
    await createTestCopy(db, job.id, f.client, ME, SHEET);
    const flow = getFlow(db, job.id);
    flow.testRun!.results["happy-path.json"] = { status: "pass", message: "old", executionId: "1", failedNode: null, nodesRun: [], at: "x" };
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

  it("re-checks the live copy against the test sheet and tab before sending a payload", async () => {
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
