import { describe, expect, it } from "vitest";
import type { ModelStreamer } from "@/lib/agents/llm";
import { EMPTY_FLOW, createClient, createJob, getJob, insertRun, listRuns, openDb, setFlow, type DB } from "@/lib/db";
import { auditWorkflows, placeholdersIn } from "@/lib/hana/audit";
import { officeBuilds, serviceName } from "@/lib/hana/builds";
import { detectIssues, executionProblem, plainError, statusLight, traceCause, type DetectedIssue } from "@/lib/hana/detect";
import { diagnoseIssue, switchedOffDiagnosis } from "@/lib/hana/diagnose";
import { FixError, applyChanges, approveFix, prepareFix, recheckIssue, rollbackFix, testFix } from "@/lib/hana/fix";
import { HandoffError, listHandoffs, routeIssue, startRedesignJob } from "@/lib/hana/handoffs";
import { hanaOverview } from "@/lib/hana/service";
import { getBackup, getIssue, getMark, listIssues, updateIssue, upsertIssues } from "@/lib/hana/store";
import { CHECK_EVERY_MS, runCheck } from "@/lib/hana/watch";
import { toCreateBody, type N8nClient, type N8nCredential, type N8nExecution, type N8nWorkflow, type N8nWorkflowInput } from "@/lib/n8n-client";
import { ChangeSchema, DiagnosisSchema } from "@/lib/schemas/hana";

/**
 * Hana's "catch every problem in every workflow" upgrade (2026-11-13).
 * One section per item of the owner's list (1-13), the behaviour rules, the
 * exact case she missed ("[TEST] Hana Test Cafe"), and the two things built
 * on top: switching a step back on as a fix, and "Start redesign job".
 */

const NOW = new Date("2026-11-13T10:00:00.000Z");
const minsAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();
const ME = "owner@example.com";

type Extra = Record<string, unknown>;
const node = (name: string, type: string, parameters: Extra = {}, extra: Extra = {}) => ({ id: name, name, type, typeVersion: 1, position: [0, 0], parameters, ...extra });
/** "A" -> "B" -> "C" on the main path. */
const chain = (...names: string[]) => Object.fromEntries(names.slice(0, -1).map((from, i) => [from, { main: [[{ node: names[i + 1], type: "main", index: 0 }]] }]));
function wf(id: string, name: string, nodes: object[], connections: object = {}, opts: { live?: boolean; settings?: Extra; archived?: boolean } = {}): N8nWorkflow {
  return { id, name, activeVersionId: opts.live ? "v1" : null, versionId: "v1", updatedAt: minsAgo(60 * 24 * 30), isArchived: opts.archived ?? false, nodes: nodes as any, connections: connections as any, settings: opts.settings ?? {} };
}
const from = (previousNode: string) => [{ previousNode, previousNodeOutput: 0, previousNodeRun: 0 }];
const ran = (json: object = { ok: true }, source: object[] = []) => [{ executionStatus: "success", source, data: { main: [[{ json }]] } }];
function run(id: string, workflowId: string, status: string, minutesAgo: number, resultData: object = {}, mode = "trigger", more: Extra = {}): N8nExecution {
  return { id, workflowId, status, mode, startedAt: minsAgo(minutesAgo), stoppedAt: minsAgo(minutesAgo - 0.05), data: { resultData }, ...more } as N8nExecution;
}
const failedAt = (nodeName: string, message: string, more: Extra = {}) => ({ error: { message, node: { name: nodeName }, ...more }, lastNodeExecuted: nodeName, runData: {} });
const only = (issues: DetectedIssue[], kind: string) => issues.filter((i) => i.kind === kind);

const SLACK = { slackApi: { id: "c-slack", name: "Slack account" } };
const NOTION = { notionApi: { id: "c-notion", name: "Notion account" } };
const SHEETS = { googleSheetsOAuth2Api: { id: "c-sheets", name: "Google Sheets account" } };
const LOGINS: N8nCredential[] = [
  { id: "c-slack", name: "Slack account", type: "slackApi" },
  { id: "c-notion", name: "Notion account", type: "notionApi" },
  { id: "c-sheets", name: "Google Sheets account", type: "googleSheetsOAuth2Api" },
];

/** A fake n8n that only has read calls. `bare` lists runs without their data, as the real API does. */
function fakeN8n(workflows: N8nWorkflow[], executions: N8nExecution[], opts: { credentials?: N8nCredential[]; bare?: boolean } = {}) {
  const calls: string[] = [];
  const client = {
    baseUrl: "https://n8n.example.test",
    async listWorkflows() { calls.push("listWorkflows"); return { data: workflows, nextCursor: null }; },
    async listExecutions(q: { workflowId?: string; status?: string; limit?: number }) {
      calls.push(`listExecutions ${q.workflowId ?? "*"} ${q.status ?? ""}`.trim());
      const data = executions
        .filter((e) => (!q.workflowId || e.workflowId === q.workflowId) && (!q.status || e.status === q.status))
        .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
        .slice(0, q.limit ?? 5)
        .map((e) => (opts.bare ? ({ ...e, data: undefined } as N8nExecution) : e));
      return { data };
    },
    async getExecution(id: string) { calls.push(`getExecution ${id}`); return executions.find((e) => e.id === id)!; },
    async listCredentials() { calls.push("listCredentials"); return opts.credentials ?? []; },
  } as unknown as N8nClient;
  return { client, calls };
}
const noAi: ModelStreamer = { async stream() { throw new Error("the AI must not be called for this"); } };

// ====================================================================
// The exact case Hana missed
// ====================================================================

/** "[TEST] Hana Test Cafe", as it is in the owner's n8n (helper nodes left out). */
const CAFE = wf(
  "cafe-test", "[TEST] Hana Test Cafe: question webhook to Gemini reply logged in Google Sheet",
  [
    node("Receive Cafe Question", "n8n-nodes-base.webhook", { httpMethod: "POST", path: "ai-office-test-89d43256ea3b", authentication: "none", responseMode: "responseNode" }),
    node("Check Required Fields", "n8n-nodes-base.if"),
    node("Respond Missing Fields", "n8n-nodes-base.respondToWebhook"),
    node("Ask Gemini for Reply", "n8n-nodes-base.httpRequest", { method: "POST", url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent", authentication: "genericCredentialType", genericAuthType: "httpHeaderAuth" }, { disabled: true, onError: "continueErrorOutput", retryOnFail: true }),
    node("Prepare Sheet Row", "n8n-nodes-base.set"),
    node("Check Reply Not Empty", "n8n-nodes-base.if"),
    node("Respond AI Error", "n8n-nodes-base.respondToWebhook"),
    node("Stop - AI Reply Failed", "n8n-nodes-base.stopAndError", { errorType: "errorMessage", errorMessage: "={{ 'Gemini call failed or returned an empty reply: ' + ($json.error?.message ?? 'empty reply') }}" }),
    node("Log Exchange to Sheet", "n8n-nodes-base.googleSheets", { operation: "append", documentId: { __rl: true, mode: "id", value: "1rwGWTOhESmNXSy8nBkyjqPtysc70_vQR2BqHJJbVlH8" }, sheetName: { __rl: true, mode: "name", value: "TEST hana-test-cafe b7f4" } }, { credentials: SHEETS, onError: "continueErrorOutput" }),
    node("Respond Success", "n8n-nodes-base.respondToWebhook"),
  ],
  {
    "Receive Cafe Question": { main: [[{ node: "Check Required Fields", type: "main", index: 0 }]] },
    "Check Required Fields": { main: [[{ node: "Ask Gemini for Reply", type: "main", index: 0 }], [{ node: "Respond Missing Fields", type: "main", index: 0 }]] },
    "Ask Gemini for Reply": { main: [[{ node: "Prepare Sheet Row", type: "main", index: 0 }], [{ node: "Respond AI Error", type: "main", index: 0 }]] },
    "Prepare Sheet Row": { main: [[{ node: "Check Reply Not Empty", type: "main", index: 0 }]] },
    "Check Reply Not Empty": { main: [[{ node: "Log Exchange to Sheet", type: "main", index: 0 }], [{ node: "Respond AI Error", type: "main", index: 0 }]] },
    "Respond AI Error": { main: [[{ node: "Stop - AI Reply Failed", type: "main", index: 0 }]] },
    "Log Exchange to Sheet": { main: [[{ node: "Respond Success", type: "main", index: 0 }]] },
  },
);
const ROW = { date: "2026-11-13 02:31:11", name: "Test Patient", email: "test.patient@example.com", question: "Do you have good options for a quiet place to study?", reply: "" };
/** Execution 71: a manual test run that ended at the Stop and Error step. The switched-off step is not in the run data. */
const CAFE_RUN = run("71", "cafe-test", "error", 30, {
  lastNodeExecuted: "Stop - AI Reply Failed",
  error: { message: "Gemini call failed or returned an empty reply: empty reply", node: { name: "Stop - AI Reply Failed" } },
  runData: {
    "Receive Cafe Question": ran({ body: ROW }),
    "Check Required Fields": [{ executionStatus: "success", source: from("Receive Cafe Question"), data: { main: [[{ json: { body: ROW } }], []] } }],
    "Prepare Sheet Row": ran(ROW, from("Ask Gemini for Reply")),
    "Check Reply Not Empty": [{ executionStatus: "success", source: from("Prepare Sheet Row"), data: { main: [[], [{ json: ROW }]] } }],
    "Respond AI Error": ran(ROW, from("Check Reply Not Empty")),
    "Stop - AI Reply Failed": [{ executionStatus: "error", source: from("Respond AI Error"), error: { message: "Gemini call failed or returned an empty reply: empty reply" } }],
  },
}, "manual");

describe("Hana upgrade: the failure she missed in \"[TEST] Hana Test Cafe\"", () => {
  it("is found now, and traced from the Stop and Error step back to the switched-off step", () => {
    const [issue, ...rest] = detectIssues({ workflows: [CAFE], executions: [CAFE_RUN], now: NOW });
    expect(rest).toEqual([]);
    expect(issue).toMatchObject({ kind: "failed", node: "Ask Gemini for Reply", nodeType: "n8n-nodes-base.httpRequest", category: "disabled_step", scope: "test", severity: "amber", executionId: "71" });
    expect(issue.context).toMatchObject({ endedAt: "Stop - AI Reply Failed", rootCause: "switched_off", runMode: "manual", service: "generativelanguage.googleapis.com" });
    expect(issue.context!.path).toEqual(["Ask Gemini for Reply", "Prepare Sheet Row", "Check Reply Not Empty", "Respond AI Error", "Stop - AI Reply Failed"]);
    expect(issue.message).toContain('The run ended at "Stop - AI Reply Failed", a Stop and Error step');
    expect(issue.message).toContain('the step "Ask Gemini for Reply" is switched off (deactivated)');
    expect(issue.message).toContain("a run of a [TEST] copy, not a live run");
  });

  it("the setup check sees the switched-off step before any run, and says why it is off and that it has no login", () => {
    const all = auditWorkflows({ workflows: [CAFE], now: NOW, credentials: LOGINS, ownerEmail: ME });
    expect(all.map((i) => i.kind)).toEqual(["disabled_step", "ai_http"]); // the second card is the advice added on 2026-11-13
    const issues = only(all, "disabled_step");
    expect(issues[0]).toMatchObject({ kind: "disabled_step", node: "Ask Gemini for Reply", severity: "blue", scope: "test", executionId: null });
    expect(issues[0].context).toMatchObject({ offOnPurpose: true, noLogin: true });
    expect(issues[0].message).toContain("switches steps like this off in a [TEST] copy on purpose");
    expect(issues[0].message).toContain("no saved login (credential) for generativelanguage.googleapis.com");
  });

  it("one full check: one card for the one cause, labelled Test run, and it closes when the next run is clean", async () => {
    const db = openDb(":memory:");
    const f = fakeN8n([CAFE], [CAFE_RUN], { credentials: LOGINS, bare: true });
    const r = await runCheck(db, f.client, NOW, { ownerEmail: ME });
    expect(r).toMatchObject({ ok: true, workflows: 1, testWorkflows: 1, created: 1, advice: 1 });
    expect(f.calls).toContain("getExecution 71");
    const view = hanaOverview(db);
    expect(view.open).toHaveLength(1);
    expect(view.open[0]).toMatchObject({ node: "Ask Gemini for Reply", scope: "test", scopeLabel: "Test run", severity: "amber", kind: "failed" });
    expect(view.advice.map((i) => i.kind)).toEqual(["ai_http"]); // the switched-off step is not shown a second time; the advice says how to build it instead
    expect(view.light).toBe("amber");

    // The step is switched on and the next test run finishes: the card closes by itself.
    // The job is rebuilt with n8n's AI nodes and the next test run finishes: both cards close by themselves.
    const fixed = {
      ...CAFE,
      nodes: [
        ...CAFE.nodes.map((n) => (n.name === "Ask Gemini for Reply" ? node("Ask Gemini for Reply", "@n8n/n8n-nodes-langchain.chainLlm", { promptType: "define", text: "={{ $json.question }}" }) : n)),
        node("Gemini Chat Model", "@n8n/n8n-nodes-langchain.lmChatGoogleGemini", {}, { credentials: { googlePalmApi: { id: "c-gem", name: "Google Gemini(PaLM) Api account" } } }),
      ],
      connections: { ...CAFE.connections, "Gemini Chat Model": { ai_languageModel: [[{ node: "Ask Gemini for Reply", type: "ai_languageModel", index: 0 }]] } },
    } as N8nWorkflow;
    const clean = run("72", "cafe-test", "success", -5, { runData: { "Receive Cafe Question": ran({ body: ROW }), "Ask Gemini for Reply": ran({ text: "Yes!" }), "Log Exchange to Sheet": ran({ Reply: "Yes!" }) } }, "manual");
    const later = await runCheck(db, fakeN8n([fixed], [CAFE_RUN, clean], { credentials: [...LOGINS, { id: "c-gem", name: "Google Gemini(PaLM) Api account", type: "googlePalmApi" }], bare: true }).client, new Date(NOW.getTime() + 10 * 60_000), { ownerEmail: ME });
    expect(later.recovered).toBe(1);
    expect(listIssues(db, "open", "with")).toEqual([]);
  });

  it("Diagnose is free here and honest: Hana will not switch on a step the test rules switched off, and it has no login anyway", async () => {
    const db = openDb(":memory:");
    await runCheck(db, fakeN8n([CAFE], [CAFE_RUN], { credentials: LOGINS }).client, NOW, { ownerEmail: ME });
    const id = listIssues(db, "open")[0].id;
    const client = { getWorkflow: async () => structuredClone(CAFE) } as unknown as N8nClient;
    const d = await diagnoseIssue(db, id, client, noAi);
    expect(d).toMatchObject({ causeCategory: "disabled_step", canAutoFix: false, changes: [], confidence: "high", noAi: true });
    expect(d.whyNotAutoFix).toContain("switched \"Ask Gemini for Reply\" off on purpose");
    expect(d.whyNotAutoFix).toContain("no saved login");
    expect(d.teachSteps.map((s) => s.title)).toEqual(["Know what you are looking at", "Open the real workflow", "Give \"Ask Gemini for Reply\" a saved login", "Test that step by hand"]);
    expect(DiagnosisSchema.safeParse(d).success).toBe(true);
    expect(getIssue(db, id)!.cost_usd).toBe(0);
    await expect(prepareFix(db, id, client, ME, {})).rejects.toThrow(/can't fix this one herself/);
  });
});

// ====================================================================
// Items 1-13
// ====================================================================

describe("Hana upgrade, item 1: failed runs are traced to the real upstream cause", () => {
  const flow = wf("w1", "Orders to Slack", [
    node("New Order", "n8n-nodes-base.webhook", { path: "orders" }),
    node("Look Up Customer", "n8n-nodes-base.hubspot", {}, { credentials: { hubspotApi: { id: "c-hub", name: "HubSpot" } }, onError: "continueErrorOutput" }),
    node("Build Message", "n8n-nodes-base.set"),
    node("Stop - Order Failed", "n8n-nodes-base.stopAndError"),
  ], chain("New Order", "Look Up Customer", "Build Message", "Stop - Order Failed"), { live: true, settings: { errorWorkflow: "err" } });

  it("a Stop and Error ending points at the step whose error was carried on (any app: here a CRM limit)", () => {
    const ex = run("5", "w1", "error", 10, {
      error: { message: "Order could not be processed", node: { name: "Stop - Order Failed" } }, lastNodeExecuted: "Stop - Order Failed",
      runData: {
        "New Order": ran({ id: 7 }),
        "Look Up Customer": [{ executionStatus: "success", source: from("New Order"), data: { main: [[], [{ json: { id: 7, error: { message: "You have reached your secondly limit.", description: "RATE_LIMIT" } } }]] } }],
        "Build Message": ran({ text: "" }, from("Look Up Customer")),
        "Stop - Order Failed": [{ executionStatus: "error", source: from("Build Message"), error: { message: "Order could not be processed" } }],
      },
    });
    expect(traceCause(flow, ex, "Stop - Order Failed")).toMatchObject({ node: "Look Up Customer", how: "hidden_error", path: ["Look Up Customer", "Build Message", "Stop - Order Failed"] });
    const [issue] = detectIssues({ workflows: [flow], executions: [ex], now: NOW });
    expect(issue).toMatchObject({ kind: "failed", node: "Look Up Customer", category: "quota", severity: "red", scope: "live" });
    expect(issue.message).toContain("The real cause is earlier:");
    expect(issue.message).toContain("usage limit was reached at Hubspot");
    expect(issue.message).toContain("set to carry on after an error");
    expect(issue.errorRaw).toContain("where the run ended: Order could not be processed");
  });

  it("a broken formula is traced to a switched-off step before it; an error that explains itself is not moved", () => {
    const off = { ...flow, nodes: flow.nodes.map((n) => (n.name === "Look Up Customer" ? { ...n, disabled: true } : n)) };
    const broke = run("6", "w1", "error", 10, {
      error: { message: "Cannot read properties of undefined (reading 'email')", node: { name: "Build Message" } },
      runData: { "New Order": ran({}), "Build Message": [{ executionStatus: "error", source: from("Look Up Customer"), error: { message: "Cannot read properties of undefined (reading 'email')" } }] },
    });
    expect(detectIssues({ workflows: [off], executions: [broke], now: NOW })[0]).toMatchObject({ node: "Look Up Customer", category: "disabled_step" });
    // A sign-in failure at a step is that step's own problem, whatever is switched off before it.
    const login = run("7", "w1", "error", 5, { error: { message: "invalid_auth", node: { name: "Build Message" } }, runData: { "Build Message": [{ source: from("Look Up Customer"), error: { message: "invalid_auth" } }] } });
    expect(detectIssues({ workflows: [off], executions: [login], now: NOW })[0]).toMatchObject({ node: "Build Message", category: "credentials" });
  });

  it("covers every kind of run: retries, sub-workflow runs and error-workflow runs are read like any other", () => {
    const issues = detectIssues({
      workflows: [flow],
      executions: [
        run("8", "w1", "error", 9, failedAt("Build Message", "boom A"), "retry", { retryOf: "3" }),
        run("9", "w1", "error", 8, failedAt("Build Message", "boom B"), "integrated"),
        run("10", "w1", "error", 7, failedAt("Build Message", "boom C"), "error"),
      ],
      now: NOW,
    });
    const failed = only(issues, "failed");
    expect(failed.map((i) => i.context!.runMode).sort()).toEqual(["error", "integrated", "retry"]);
    expect(failed.every((i) => i.scope === "live")).toBe(true);
    expect(issues.find((i) => i.context!.runMode === "retry")!.message).toContain("a retry of run 3");
  });
});

describe("Hana upgrade, item 2: switched-off steps on the path, before any run", () => {
  const base = (over: Extra = {}, live = true) => wf("w2", "Leads", [
    node("Form", "n8n-nodes-base.webhook", { path: "leads", authentication: "headerAuth" }, { credentials: { httpHeaderAuth: { id: "c-h", name: "Form secret" } } }),
    node("Clean Up", "n8n-nodes-base.set", {}, { disabled: true }),
    node("Save", "n8n-nodes-base.googleSheets", {}, { credentials: SHEETS }),
    node("Old Experiment", "n8n-nodes-base.set", {}, { disabled: true }),
  ], chain("Form", "Clean Up", "Save"), { live, settings: { errorWorkflow: "err" }, ...over });

  it("warns (amber) on a published workflow, advises (blue) on one that is not switched on", () => {
    const amber = only(auditWorkflows({ workflows: [base()], now: NOW }), "disabled_step");
    expect(amber).toHaveLength(1); // "Old Experiment" is not connected to anything: not reported
    expect(amber[0]).toMatchObject({ node: "Clean Up", severity: "amber", scope: "live", category: "disabled_step" });
    expect(amber[0].message).toContain("passes its input straight on");
    expect(only(auditWorkflows({ workflows: [base({}, false)], now: NOW }), "disabled_step")[0]).toMatchObject({ severity: "blue", scope: "test" });
  });

  it("a switched-off part of an AI step, and a published workflow whose only trigger is off", () => {
    const ai = wf("w2b", "Agent", [
      node("Chat", "n8n-nodes-base.webhook", { path: "chat" }),
      node("Agent", "@n8n/n8n-nodes-langchain.agent"),
      node("OpenAI Model", "@n8n/n8n-nodes-langchain.lmChatOpenAi", {}, { disabled: true, credentials: { openAiApi: { id: "c-o", name: "OpenAI" } } }),
    ], { ...chain("Chat", "Agent"), "OpenAI Model": { ai_languageModel: [[{ node: "Agent", type: "ai_languageModel", index: 0 }]] } }, { live: true });
    const [part] = only(auditWorkflows({ workflows: [ai], now: NOW }), "disabled_step");
    expect(part).toMatchObject({ node: "OpenAI Model", severity: "amber" });
    expect(part.message).toContain('it is the chat model of the AI step "Agent"');
    const dead = wf("w2c", "Nightly", [node("Every Night", "n8n-nodes-base.scheduleTrigger", { rule: { interval: [{ field: "days" }] } }, { disabled: true }), node("Do", "n8n-nodes-base.set")], chain("Every Night", "Do"), { live: true });
    expect(only(auditWorkflows({ workflows: [dead], now: NOW }), "disabled_step")[0].message).toContain('its trigger "Every Night" is switched off (deactivated). Nothing can start it.');
  });
});

describe("Hana upgrade, item 3: errors hidden by \"continue on fail\"", () => {
  const flow = wf("w3", "Alerts", [node("Hook", "n8n-nodes-base.webhook", { path: "a" }), node("Post to Slack", "n8n-nodes-base.slack", {}, { credentials: SLACK, onError: "continueRegularOutput" }), node("Done", "n8n-nodes-base.set")], chain("Hook", "Post to Slack", "Done"), { live: true });

  it("a non-Google app (Slack): the run says success, the step's own output carries the error", () => {
    const ex = run("20", "w3", "success", 5, { runData: { Hook: ran({}), "Post to Slack": ran({ orderId: 7, error: { message: "channel_not_found" } }), Done: ran({ ok: true }) } });
    expect(executionProblem(ex, flow)).toEqual({ node: "Post to Slack", error: "channel_not_found", fatal: false });
    const [issue] = detectIssues({ workflows: [flow], executions: [ex], now: NOW });
    expect(issue).toMatchObject({ kind: "node_error", node: "Post to Slack", category: "wrong_resource", severity: "amber" });
    expect(issue.context!.service).toBe("Slack");
    expect(issue.message).toContain("carried on, so nothing looked wrong from outside");
  });

  it("does not mistake a normal field called \"error\" for a failure on a step that does not carry on", () => {
    const plain = { ...flow, nodes: flow.nodes.map((n) => ({ ...n, onError: undefined })) };
    expect(executionProblem(run("21", "w3", "success", 5, { runData: { "Post to Slack": ran({ orderId: 7, error: { message: "customer typed this" } }) } }), plain)).toBeNull();
  });
});

describe("Hana upgrade, item 4: the run succeeded but the expected outcome did not happen", () => {
  const flow = wf("w4", "Bookings", [node("Form", "n8n-nodes-base.webhook", { path: "b" }), node("Valid?", "n8n-nodes-base.if"), node("Send Confirmation", "n8n-nodes-base.gmail", {}, { credentials: { gmailOAuth2: { id: "c-g", name: "Spot Gmail" } } }), node("Reject", "n8n-nodes-base.respondToWebhook")], {}, { live: true });
  const rejected = (id: string, mins: number) => run(id, "w4", "success", mins, { runData: { Form: ran({}), "Valid?": ran({}), Reject: ran({ ok: false }) } });

  it("uses Rosa's test plan: three clean runs in a row where the must-run step never ran", () => {
    const three = [rejected("1", 5), rejected("2", 15), rejected("3", 25)];
    const [issue] = detectIssues({ workflows: [flow], executions: three, now: NOW, plans: new Map([["w4", ["Send Confirmation"]]]) });
    expect(issue).toMatchObject({ kind: "no_outcome", severity: "amber", node: "Send Confirmation" });
    expect(issue.message).toContain("none of the steps that Rosa's test plan says must run did anything (\"Send Confirmation\")");
    expect(issue.message).toContain("no message was sent and nothing was saved");
    // Without a plan: the steps that talk to another app, as advice (blue).
    expect(detectIssues({ workflows: [flow], executions: three, now: NOW })[0]).toMatchObject({ kind: "no_outcome", severity: "blue" });
    // Two runs are not a pattern; and a run where it did happen breaks the streak.
    expect(detectIssues({ workflows: [flow], executions: three.slice(0, 2), now: NOW })).toEqual([]);
    const sent = run("0", "w4", "success", 1, { runData: { Form: ran({}), "Send Confirmation": ran({ id: "msg" }) } });
    expect(detectIssues({ workflows: [flow], executions: [sent, ...three], now: NOW, plans: new Map([["w4", ["Send Confirmation"]]]) })).toEqual([]);
  });

  it("reads Rosa's plan from the job that built the workflow", async () => {
    const db = openDb(":memory:");
    const client = createClient(db, "Calm Yoga");
    const job = createJob(db, client.id, "Bookings");
    setFlow(db, job.id, { ...EMPTY_FLOW, n8n: { workflowId: "w4", url: "", errorWorkflowId: null, errorUrl: null, verified: true, pushedAt: "x" } });
    insertRun(db, { job_id: job.id, agent_id: "rosa", status: "done", output_json: JSON.stringify({ testCases: [{ id: "T1", kind: "happy_path", mustRunNodes: ["Send Confirmation"] }, { id: "T2", kind: "edge_case", mustRunNodes: [] }] }) });
    await runCheck(db, fakeN8n([flow], [rejected("1", 5), rejected("2", 15), rejected("3", 25)]).client, NOW);
    expect(listIssues(db, "open").map((i) => [i.kind, i.severity])).toEqual([["no_outcome", "amber"]]);
  });

  it("an AI step that answered nothing", () => {
    const ai = wf("w4b", "Replies", [node("Hook", "n8n-nodes-base.webhook", { path: "r" }), node("Write Reply", "@n8n/n8n-nodes-langchain.chainLlm")], chain("Hook", "Write Reply"), { live: true });
    const [issue] = detectIssues({ workflows: [ai], executions: [run("1", "w4b", "success", 5, { runData: { Hook: ran({ q: "hi" }), "Write Reply": ran({ text: "  " }) } })], now: NOW });
    expect(issue).toMatchObject({ kind: "empty_reply", node: "Write Reply", severity: "amber" });
    expect(detectIssues({ workflows: [ai], executions: [run("2", "w4b", "success", 5, { runData: { "Write Reply": ran({ text: "Hello!" }) } })], now: NOW })).toEqual([]);
  });
});

describe("Hana upgrade, item 5: saved logins, for any app", () => {
  it("expired, revoked or missing logins are recognised from the error text of any app", () => {
    for (const raw of ["API token is invalid.", "token_revoked", "invalid_auth", "The API key is invalid or missing", "Authentication failed for user", "401 Unauthorized", "account_inactive"]) {
      expect(plainError(raw, "X").category, raw).toBe("credentials");
    }
    expect(plainError("token_revoked", "Create Page", "Notion").message).toBe('The step "Create Page" could not sign in to Notion. The saved login (credential) is missing, expired, or doesn\'t have permission.');
  });

  it("a step with no login attached: learned from the owner's own n8n, not from a list of apps", () => {
    const good = wf("a", "Alerts", [node("Hook", "n8n-nodes-base.webhook", { path: "a" }), node("Post", "n8n-nodes-base.slack", {}, { credentials: SLACK })], chain("Hook", "Post"), { live: true, settings: { errorWorkflow: "e" } });
    const bad = wf("b", "Alerts 2", [node("Hook", "n8n-nodes-base.webhook", { path: "b" }), node("Post Too", "n8n-nodes-base.slack"), node("Tidy", "n8n-nodes-base.set")], chain("Hook", "Post Too", "Tidy"), { live: true, settings: { errorWorkflow: "e" } });
    const found = only(auditWorkflows({ workflows: [good, bad], now: NOW, credentials: LOGINS }), "credential");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ workflowName: "Alerts 2", node: "Post Too", category: "credentials", severity: "amber" });
    expect(found[0].message).toContain("needs a saved login (credential), but none is attached");
    // With no Slack login anywhere in n8n there is nothing to learn from, so nothing is guessed.
    expect(only(auditWorkflows({ workflows: [bad], now: NOW, credentials: LOGINS }), "credential")).toEqual([]);
  });

  it("a step that says how it signs in but has no login, and a login that was deleted", () => {
    const flow = wf("c", "Pay", [
      node("Hook", "n8n-nodes-base.webhook", { path: "p" }),
      node("Charge", "n8n-nodes-base.httpRequest", { method: "GET", url: "https://api.stripe.com/v1/charges", authentication: "predefinedCredentialType", nodeCredentialType: "stripeApi" }),
      node("Note It", "n8n-nodes-base.notion", {}, { credentials: { notionApi: { id: "c-deleted", name: "Old Notion" } } }),
    ], chain("Hook", "Charge", "Note It"), { live: true, settings: { errorWorkflow: "e" } });
    const found = only(auditWorkflows({ workflows: [flow], now: NOW, credentials: LOGINS }), "credential");
    expect(found.map((i) => [i.node, i.context!.service])).toEqual([["Charge", "api.stripe.com"], ["Note It", "Notion"]]);
    expect(found[1].message).toContain('points at the saved login "Old Notion", which is not in your n8n\'s list of saved logins');
    // If the list of logins could not be read, "deleted" is not guessed.
    expect(only(auditWorkflows({ workflows: [flow], now: NOW, credentials: null }), "credential").map((i) => i.node)).toEqual(["Charge"]);
  });

  it("a login problem on a switched-on workflow goes to Omar; blue advice hands nobody a task", async () => {
    const db = openDb(":memory:");
    const good = wf("a", "Alerts", [node("Hook", "n8n-nodes-base.webhook", { path: "a" }), node("Post", "n8n-nodes-base.slack", {}, { credentials: SLACK })], chain("Hook", "Post"));
    const bad = wf("b", "Alerts 2", [node("Hook", "n8n-nodes-base.webhook", { path: "b" }), node("Post Too", "n8n-nodes-base.slack")], chain("Hook", "Post Too"), { live: true, settings: { errorWorkflow: "e" } });
    const draft = wf("d", "Draft", [node("Hook", "n8n-nodes-base.webhook", { path: "d" }), node("Post 3", "n8n-nodes-base.slack")], chain("Hook", "Post 3"));
    await runCheck(db, fakeN8n([good, bad, draft], [], { credentials: LOGINS }).client, NOW);
    expect(listHandoffs(db).map((h) => [h.to, h.workflow_name])).toEqual([["omar", "Alerts 2"]]);
    expect(listIssues(db, "open", "only").some((i) => i.workflow_name === "Draft" && i.kind === "credential")).toBe(true);
  });
});

describe("Hana upgrade, item 6: placeholders and values never filled in", () => {
  it("finds stand-in values, example IDs and empty choosers, and leaves real values and formulas alone", () => {
    expect(placeholdersIn(node("Save", "n8n-nodes-base.googleSheets", { documentId: { __rl: true, mode: "list", value: "", cachedResultName: "REPLACE_WITH_TEST_SPREADSHEET" }, sheetName: { __rl: true, mode: "list", value: "" } }))).toEqual(['documentId ("REPLACE_WITH_TEST_SPREADSHEET")', "sheetName (nothing chosen)"]);
    expect(placeholdersIn(node("Page", "n8n-nodes-base.notion", { databaseId: { __rl: true, mode: "id", value: "YOUR_DATABASE_ID" }, title: "={{ $json.your_name }}" }))).toEqual(['databaseId ("YOUR_DATABASE_ID")']);
    expect(placeholdersIn(node("Call", "n8n-nodes-base.httpRequest", { url: "", headerParameters: { parameters: [{ name: "x-api-key", value: "<your api key>" }] } }))).toEqual(['headerParameters.parameters[0].value ("<your api key>")', "url (empty)"]);
    expect(placeholdersIn(node("Mail", "n8n-nodes-base.gmail", { sendTo: "someone@example.com", subject: "Your booking, example of a real subject" }))).toEqual(['sendTo ("someone@example.com")']);
    expect(placeholdersIn(node("Sheet", "n8n-nodes-base.googleSheets", { documentId: { __rl: true, mode: "id", value: "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms" } }))).toHaveLength(1);
    expect(placeholdersIn(node("Fine", "n8n-nodes-base.slack", { channelId: { __rl: true, mode: "id", value: "C07ABCDEF12" }, text: "={{ $json.message }}" }))).toEqual([]);
  });

  it("is a warning on a published workflow and advice on a draft", () => {
    const make = (live: boolean) => wf("p", "Notes", [node("Hook", "n8n-nodes-base.webhook", { path: "n" }), node("Create Page", "n8n-nodes-base.notion", { databaseId: { __rl: true, mode: "id", value: "REPLACE_WITH_DATABASE_ID" } }, { credentials: NOTION })], chain("Hook", "Create Page"), { live, settings: { errorWorkflow: "e" } });
    const [amber] = only(auditWorkflows({ workflows: [make(true)], now: NOW }), "placeholder");
    expect(amber).toMatchObject({ node: "Create Page", severity: "amber", category: "placeholder" });
    expect(amber.message).toBe('The step "Create Page" still has values that were never filled in: databaseId ("REPLACE_WITH_DATABASE_ID"). It can\'t work until the real values are chosen.');
    expect(only(auditWorkflows({ workflows: [make(false)], now: NOW }), "placeholder")[0].severity).toBe("blue");
  });
});

describe("Hana upgrade, item 7: quota and rate limits from any service", () => {
  it("recognises limits by wording or by HTTP 429, whatever the app", () => {
    for (const raw of ["rate_limited", "You exceeded your current quota, please check your plan and billing details.", "Too Many Requests", "REQUEST_LIMIT_EXCEEDED", "Daily limit reached", "The API is overloaded", "Your credit balance is too low"]) {
      expect(plainError(raw, "X").category, raw).toBe("quota");
    }
    // The text says nothing useful, but n8n recorded the HTTP code.
    const flow = wf("q", "Deals", [node("Hook", "n8n-nodes-base.webhook", { path: "q" }), node("Update Deal", "n8n-nodes-base.pipedrive", {}, { credentials: { pipedriveApi: { id: "c-p", name: "Pipedrive" } } })], chain("Hook", "Update Deal"), { live: true });
    const [issue] = detectIssues({ workflows: [flow], executions: [run("1", "q", "error", 5, failedAt("Update Deal", "The service refused the request", { httpCode: "429" }))], now: NOW });
    expect(issue).toMatchObject({ category: "quota", node: "Update Deal", severity: "red" });
    expect(issue.message).toContain("usage limit was reached at Pipedrive");
    expect(issue.errorRaw).toBe("The service refused the request (HTTP 429)");
  });
});

describe("Hana upgrade, item 8: links to workflows that are gone", () => {
  it("an archived sub-workflow and a deleted error workflow are both reported before they are needed", () => {
    const parent = wf("par", "Parent", [node("Hook", "n8n-nodes-base.webhook", { path: "x" }), node("Run Child", "n8n-nodes-base.executeWorkflow", { source: "database", workflowId: { __rl: true, mode: "list", value: "child" } })], chain("Hook", "Run Child"), { live: true, settings: { errorWorkflow: "gone" } });
    const child = wf("child", "Child", [node("When Called", "n8n-nodes-base.executeWorkflowTrigger")], {}, { archived: true });
    const links = only(detectIssues({ workflows: [parent, child], executions: [], now: NOW }), "broken_link");
    expect(links.map((i) => i.message)).toEqual([
      "This workflow's error workflow (the one that should warn you when it fails) no longer exists in n8n. If this workflow fails, nobody is told.",
      'The step "Run Child" runs another workflow that was archived in n8n. It will fail the next time it is reached.',
    ]);
  });
});

describe("Hana upgrade, item 9: stopped running, and schedules that look wrong", () => {
  it("a published workflow with no fixed interval is compared with its own habit", () => {
    const flow = wf("h", "Form intake", [node("Form", "n8n-nodes-base.webhook", { path: "f" })], {}, { live: true });
    const every10 = (n: number, last: number) => Array.from({ length: n }, (_, i) => ({ ...run(String(i), "h", "success", last + i * 10), data: undefined }) as N8nExecution);
    const [quiet] = detectIssues({ workflows: [flow], executions: [], runs: every10(8, 300), now: NOW });
    expect(quiet).toMatchObject({ kind: "silent", severity: "amber" });
    expect(quiet.message).toContain("usually runs about every 10 minutes, but its last run was 5 hours ago");
    expect(detectIssues({ workflows: [flow], executions: [], runs: every10(8, 12), now: NOW })).toEqual([]);
    expect(detectIssues({ workflows: [flow], executions: [], runs: every10(3, 300), now: NOW })).toEqual([]); // too few runs to know its habit
  });

  it("a schedule that can never fire, and one that fires far too often", () => {
    const sched = (rule: object, live = true) => wf("s", "Reminders", [node("Timer", "n8n-nodes-base.scheduleTrigger", { rule: { interval: [rule] } }), node("Do", "n8n-nodes-base.set")], chain("Timer", "Do"), { live, settings: { errorWorkflow: "e" } });
    const bad = only(auditWorkflows({ workflows: [sched({ field: "cronExpression", expression: "0 9 * *" })], now: NOW }), "schedule");
    expect(bad[0]).toMatchObject({ severity: "amber", node: "Timer" });
    expect(bad[0].message).toContain('"0 9 * *" is not a valid schedule');
    expect(only(auditWorkflows({ workflows: [sched({ field: "minutes", minutesInterval: 0 })], now: NOW }), "schedule")[0].message).toContain("not a valid interval");
    expect(only(auditWorkflows({ workflows: [sched({ field: "cronExpression", expression: "* * * * *" })], now: NOW }), "schedule")[0]).toMatchObject({ severity: "blue" });
    expect(only(auditWorkflows({ workflows: [sched({ field: "seconds", secondsInterval: 5 })], now: NOW }), "schedule")[0].message).toContain("it runs every 5 seconds");
    for (const fine of [{ field: "cronExpression", expression: "0 9 * * 1-5" }, { field: "minutes", minutesInterval: 15 }, { field: "hours" }]) expect(only(auditWorkflows({ workflows: [sched(fine)], now: NOW }), "schedule")).toEqual([]);
  });
});

describe("Hana upgrade, item 10: slow, stuck and waiting runs", () => {
  const flow = wf("t", "Sync", [node("Every Hour", "n8n-nodes-base.scheduleTrigger", { rule: { interval: [{ field: "hours" }] } })], {}, { live: true });
  const quick = (id: string, mins: number) => ({ id, workflowId: "t", status: "success", mode: "trigger", startedAt: minsAgo(mins), stoppedAt: new Date(NOW.getTime() - mins * 60_000 + 4_000).toISOString() }) as N8nExecution;
  const history = [quick("1", 50), quick("2", 110), quick("3", 170), quick("4", 230), quick("5", 290)];

  it("a run far longer than usual is stuck (red after 6 hours on a live workflow)", () => {
    const going = (mins: number) => ({ id: "9", workflowId: "t", status: "running", mode: "trigger", startedAt: minsAgo(mins) }) as N8nExecution;
    const [stuck] = detectIssues({ workflows: [flow], executions: [], runs: [going(45), ...history], now: NOW });
    expect(stuck).toMatchObject({ kind: "stuck", severity: "amber", executionId: "9" });
    expect(stuck.message).toContain("A run has been going for 45 minutes; this workflow usually finishes in 4 seconds");
    expect(detectIssues({ workflows: [flow], executions: [], runs: [going(7 * 60), ...history], now: NOW })[0].severity).toBe("red");
    expect(detectIssues({ workflows: [flow], executions: [], runs: [going(3), ...history], now: NOW })).toEqual([]);
  });

  it("a run that should have resumed, one waiting on a person for days, and one much slower than usual", () => {
    const waiting = (waitTill: string | null, sinceMins: number) => ({ id: "w", workflowId: "t", status: "waiting", mode: "trigger", startedAt: minsAgo(sinceMins), stoppedAt: minsAgo(sinceMins), waitTill }) as unknown as N8nExecution;
    const overdue = detectIssues({ workflows: [flow], executions: [], runs: [waiting(minsAgo(40), 100), ...history], now: NOW })[0];
    expect(overdue).toMatchObject({ kind: "stuck", severity: "amber" });
    expect(overdue.message).toContain("was due to carry on 40 minutes ago but is still waiting");
    const forgotten = detectIssues({ workflows: [flow], executions: [], runs: [waiting("3000-01-01T00:00:00.000Z", 3 * 24 * 60), ...history], now: NOW })[0];
    expect(forgotten).toMatchObject({ kind: "stuck", severity: "blue" });
    expect(forgotten.message).toContain("waiting for a reply, a form or an approval for 3 days");
    const slow = { ...quick("0", 10), stoppedAt: new Date(NOW.getTime() - 10 * 60_000 + 240_000).toISOString() };
    expect(detectIssues({ workflows: [flow], executions: [], runs: [slow, ...history], now: NOW })[0]).toMatchObject({ kind: "slow", severity: "blue" });
  });
});

describe("Hana upgrade, item 11: published workflows with no error workflow", () => {
  it("is advice (blue) for a published main workflow only", () => {
    const flow = (over: object = {}, nodes: object[] = [node("Hook", "n8n-nodes-base.webhook", { path: "x", authentication: "headerAuth" }, { credentials: { httpHeaderAuth: { id: "h", name: "s" } } })]) => wf("e", "Orders", nodes, {}, { live: true, ...over });
    const [advice] = auditWorkflows({ workflows: [flow()], now: NOW });
    expect(advice).toMatchObject({ kind: "no_error_workflow", severity: "blue", node: null });
    expect(advice.message).toContain("has no error workflow");
    expect(auditWorkflows({ workflows: [flow({ settings: { errorWorkflow: "err" } })], now: NOW })).toEqual([]);
    expect(auditWorkflows({ workflows: [flow({ live: false })], now: NOW })).toEqual([]);
    // An error workflow itself, a sub-workflow, and a workflow that catches its own errors need none.
    expect(auditWorkflows({ workflows: [flow({}, [node("On Error", "n8n-nodes-base.errorTrigger")])], now: NOW })).toEqual([]);
    expect(auditWorkflows({ workflows: [flow({}, [node("When Called", "n8n-nodes-base.executeWorkflowTrigger")])], now: NOW })).toEqual([]);
  });
});

describe("Hana upgrade, item 12: wrong IDs and access problems in any app", () => {
  it("tells a wrong ID, a missing permission and a field mismatch apart (Notion, Slack, Airtable, a CRM)", () => {
    const cases: Array<[string, string]> = [
      ["Could not find database with ID: 1f2e3d. Make sure the relevant pages and databases are shared with your integration.", "access"],
      ["not_in_channel", "access"],
      ["missing_scope: needed chat:write", "access"],
      ["You do not have permission to edit this record", "access"],
      ["channel_not_found", "wrong_resource"],
      ["Could not find page with ID: 77", "wrong_resource"],
      ["The record with id 5001 does not exist", "wrong_resource"],
      ["Unknown field name: \"Phone\"", "field_mismatch"],
      ["INVALID_FIELD: No such column 'Stage__c' on entity 'Lead'", "field_mismatch"],
      ["Email is not a property that exists.", "field_mismatch"],
    ];
    for (const [raw, category] of cases) expect(plainError(raw, "X").category, raw).toBe(category);
    expect(plainError("not_in_channel", "Post", "Slack").message).toContain("signed in to Slack, but is not allowed to use that item");
  });

  it("names the app from the step itself, for apps nobody listed", () => {
    expect(serviceName(node("a", "n8n-nodes-base.notion", {}, { credentials: NOTION }))).toBe("Notion");
    expect(serviceName(node("b", "n8n-nodes-base.googleSheets", {}, { credentials: SHEETS }))).toBe("Google Sheets");
    expect(serviceName(node("c", "@n8n/n8n-nodes-langchain.lmChatGoogleGemini", {}, { credentials: { googlePalmApi: { id: "g", name: "g" } } }))).toBe("Google Gemini");
    expect(serviceName(node("d", "n8n-nodes-base.someAppFromNextYear", {}, { credentials: { nextYearApi: { id: "n", name: "n" } } }))).toBe("Some App From Next Year");
    expect(serviceName(node("e", "n8n-nodes-base.httpRequest", { url: "https://api.airtable.com/v0/app123/Leads" }))).toBe("api.airtable.com");
    expect(serviceName(node("f", "n8n-nodes-base.set"))).toBeNull();
  });

  it("an access problem is a card for the failing step, is never auto-fixable, and goes to Omar", async () => {
    const db = openDb(":memory:");
    const flow = wf("n", "Notes", [node("Hook", "n8n-nodes-base.webhook", { path: "n" }), node("Create Page", "n8n-nodes-base.notion", {}, { credentials: NOTION })], chain("Hook", "Create Page"), { live: true, settings: { errorWorkflow: "e" } });
    await runCheck(db, fakeN8n([flow], [run("1", "n", "error", 5, failedAt("Create Page", "Could not find database with ID: 1f2e3d.", { description: "Make sure the relevant pages and databases are shared with your integration." }))], { credentials: LOGINS }).client, NOW);
    const [issue] = listIssues(db, "open");
    expect(issue).toMatchObject({ category: "access", node: "Create Page", severity: "red" });
    expect(issue.message).toContain("signed in to Notion, but is not allowed to use that item");
    expect(DiagnosisSchema.safeParse({ cause: "The Notion database is not shared with the login.", evidence: "object_not_found", causeCategory: "access", confidence: "high", canAutoFix: true, whyNotAutoFix: null, fixSummary: "Share it.", changes: [{ nodeName: "Create Page", path: "parameters.x", newValue: 1, why: "w" }], teachSteps: [{ title: "t", where: "w", change: "c", why: "y" }], howToCheck: "Run it.", prevention: null }).success).toBe(false);
  });
});

describe("Hana upgrade, item 13: webhook problems", () => {
  const listener = (live: boolean) => wf("l", "Intake", [node("Intake Hook", "n8n-nodes-base.webhook", { httpMethod: "POST", path: "intake", authentication: "headerAuth" }, { credentials: { httpHeaderAuth: { id: "h", name: "secret" } } })], {}, { live, settings: { errorWorkflow: "e" } });
  const caller = (url: string, live = true) => wf("c", "Sender", [node("Timer", "n8n-nodes-base.scheduleTrigger", { rule: { interval: [{ field: "hours" }] } }), node("Send On", "n8n-nodes-base.httpRequest", { method: "POST", url })], chain("Timer", "Send On"), { live, settings: { errorWorkflow: "e" } });
  const audit = (workflows: N8nWorkflow[]) => only(auditWorkflows({ workflows, now: NOW, baseUrl: "https://n8n.example.test" }), "webhook");

  it("a test address used for real, a wrong path, and a target that is not switched on", () => {
    const test = audit([listener(true), caller("https://n8n.example.test/webhook-test/intake")]);
    expect(test).toHaveLength(1);
    expect(test[0]).toMatchObject({ node: "Send On", severity: "amber" });
    expect(test[0].message).toContain("calls a test address (it contains /webhook-test/)");
    expect(audit([listener(true), caller("https://n8n.example.test/webhook/intakee")])[0].message).toContain("calls the webhook address /webhook/intakee, but no workflow in your n8n has a webhook with that path");
    expect(audit([listener(false), caller("https://n8n.example.test/webhook/intake")])[0].message).toContain('calls the webhook of "Intake", which is not switched on');
    expect(audit([listener(true), caller("https://n8n.example.test/webhook/intake")])).toEqual([]);
    expect(audit([listener(true), caller("https://hooks.other-app.com/webhook/abc")])).toEqual([]); // someone else's webhook: not ours to judge
  });

  it("no secret header, a secret chosen but no login for it, and two webhooks on one address", () => {
    const open = wf("o", "Public form", [node("Form Hook", "n8n-nodes-base.webhook", { httpMethod: "POST", path: "form", authentication: "none" })], {}, { live: true, settings: { errorWorkflow: "e" } });
    expect(audit([open])[0]).toMatchObject({ severity: "blue", node: "Form Hook" });
    expect(audit([open])[0].message).toContain("has no secret: anyone who knows its address can start this workflow");
    const noLogin = wf("o2", "Guarded form", [node("Form Hook", "n8n-nodes-base.webhook", { httpMethod: "POST", path: "form2", authentication: "headerAuth" })], {}, { live: true, settings: { errorWorkflow: "e" } });
    expect(auditWorkflows({ workflows: [noLogin], now: NOW }).map((i) => [i.kind, i.severity])).toEqual([["credential", "amber"]]);
    const twin = wf("o3", "Copy of public form", [node("Form Hook 2", "n8n-nodes-base.webhook", { httpMethod: "POST", path: "/form/", authentication: "none" })], {}, { live: true, settings: { errorWorkflow: "e" } });
    expect(audit([open, twin]).filter((i) => i.fingerprint.endsWith("|clash")).map((i) => i.message)[0]).toContain('uses the same address (POST /form) as "Copy of public form"');
  });

  it("a failed call to a webhook that is not listening is explained as a webhook problem", () => {
    expect(plainError('The requested webhook "POST intake" is not registered.', "Send On").category).toBe("webhook");
  });
});

// ====================================================================
// Behaviour
// ====================================================================

describe("Hana upgrade: how she checks", () => {
  const flow = wf("w", "Orders", [node("Hook", "n8n-nodes-base.webhook", { path: "o", authentication: "headerAuth" }, { credentials: { httpHeaderAuth: { id: "h", name: "s" } } }), node("Save", "n8n-nodes-base.googleSheets", {}, { credentials: SHEETS })], chain("Hook", "Save"), { live: true, settings: { errorWorkflow: "err" } });
  const errWf = wf("err", "Errors", [node("On Error", "n8n-nodes-base.errorTrigger")]);
  const fail = (id: string, mins: number, mode = "webhook") => run(id, "w", "error", mins, failedAt("Save", "Unable to parse range: Orders!A:Z"), mode);
  const clean = (id: string, mins: number, mode = "webhook") => run(id, "w", "success", mins, { runData: { Hook: ran({}), Save: ran({ row: 2 }) } }, mode);

  it("checks every 2 minutes", () => {
    expect(CHECK_EVERY_MS).toBe(120_000);
  });

  it("groups repeats into one card with a count, and never counts a run twice", async () => {
    const db = openDb(":memory:");
    const runs = [fail("1", 50), fail("2", 40), fail("3", 30), fail("4", 20)];
    const f = fakeN8n([flow, errWf], runs, { bare: true });
    expect((await runCheck(db, f.client, NOW)).created).toBe(1);
    expect(listIssues(db, "open")).toHaveLength(1);
    expect(listIssues(db, "open")[0]).toMatchObject({ seen_count: 4, execution_id: "4", severity: "red", scope: "live" });
    await runCheck(db, f.client, NOW);
    expect(listIssues(db, "open")[0].seen_count).toBe(4);
    await runCheck(db, fakeN8n([flow, errWf], [...runs, fail("5", 5)], { bare: true }).client, NOW);
    expect(listIssues(db, "open")[0]).toMatchObject({ seen_count: 5, execution_id: "5" });
  });

  it("catches up after the app was closed: a mark per workflow, oldest first, nothing skipped and nothing read twice", async () => {
    const db = openDb(":memory:");
    await runCheck(db, fakeN8n([flow, errWf], [clean("1", 600)], { bare: true }).client, NOW);
    expect(getMark(db, "w")).toMatchObject({ executionId: "1" });
    expect(listIssues(db, "open", "with")).toEqual([]);

    // The app was closed; 25 runs failed meanwhile.
    const missed = Array.from({ length: 25 }, (_, i) => fail(String(100 + i), 245 - i * 10));
    const f = fakeN8n([flow, errWf], [clean("1", 600), ...missed], { bare: true });
    const first = await runCheck(db, f.client, NOW);
    expect(first).toMatchObject({ created: 1, behind: 5 });
    expect(f.calls.filter((c) => c.startsWith("getExecution")).map((c) => c.split(" ")[1])).toEqual(missed.slice(0, 20).map((e) => e.id));
    expect(listIssues(db, "open")[0].seen_count).toBe(20);
    expect(getMark(db, "w")).toMatchObject({ executionId: "119" });

    const second = await runCheck(db, f.client, NOW);
    expect(second).toMatchObject({ created: 0, behind: 0 });
    expect(listIssues(db, "open")[0]).toMatchObject({ seen_count: 25, execution_id: "124" });
    expect(getMark(db, "w")).toMatchObject({ executionId: "124" });
    const reads = f.calls.filter((c) => c.startsWith("getExecution"));
    expect(new Set(reads).size).toBe(reads.length); // no run was opened twice
    expect(reads).toHaveLength(25);
  });

  it("closes a card by itself when the next run succeeds: a live problem needs a clean live run, a test-run problem any clean run", async () => {
    const db = openDb(":memory:");
    await runCheck(db, fakeN8n([flow, errWf], [fail("1", 30), fail("2", 25, "manual")], { bare: true }).client, NOW);
    expect(listIssues(db, "open").map((i) => i.scope).sort()).toEqual(["live", "test"]);
    // The owner tests by hand and it works: only the test-run card closes.
    await runCheck(db, fakeN8n([flow, errWf], [fail("1", 30), fail("2", 25, "manual"), clean("3", 10, "manual")], { bare: true }).client, NOW);
    expect(listIssues(db, "open").map((i) => i.scope)).toEqual(["live"]);
    // The next real run is clean: the live card closes too.
    const r = await runCheck(db, fakeN8n([flow, errWf], [fail("1", 30), clean("3", 10, "manual"), clean("4", 2)], { bare: true }).client, NOW);
    expect(r.recovered).toBe(1);
    expect(listIssues(db, "open")).toEqual([]);
    expect(listIssues(db, undefined, "with").map((i) => [i.status, i.resolved_how])).toEqual([["resolved", "recovered"], ["resolved", "recovered"]]);
  });

  it("\"Known / ignore\" puts a card away for good, for run problems and setup problems alike", async () => {
    const db = openDb(":memory:");
    const off = { ...flow, nodes: [...flow.nodes, node("Tidy", "n8n-nodes-base.set", {}, { disabled: true })], connections: chain("Hook", "Tidy", "Save") } as N8nWorkflow;
    await runCheck(db, fakeN8n([off, errWf], [fail("1", 30)], { bare: true }).client, NOW);
    expect(listIssues(db, "open").map((i) => i.kind).sort()).toEqual(["disabled_step", "failed"]);
    for (const i of listIssues(db, "open")) updateIssue(db, i.id, { status: "ignored", resolved_how: "ignored" });
    const r = await runCheck(db, fakeN8n([off, errWf], [fail("1", 30), fail("2", 5)], { bare: true }).client, NOW);
    expect(r).toMatchObject({ created: 0, reopened: 0 });
    expect(listIssues(db, "open")).toEqual([]);
    expect(hanaOverview(db).light).toBe("green");
    expect(hanaOverview(db).closed.map((i) => i.status)).toEqual(["ignored", "ignored"]);
  });

  it("three severities: blue advice is listed apart and never changes the light or the problem counts", async () => {
    const db = openDb(":memory:");
    const bare = wf("b", "Public", [node("Hook", "n8n-nodes-base.webhook", { path: "pub", authentication: "none" }), node("Tidy", "n8n-nodes-base.set")], chain("Hook", "Tidy"), { live: true });
    const r = await runCheck(db, fakeN8n([bare], []).client, NOW);
    expect(r).toMatchObject({ created: 0, advice: 2 });
    const view = hanaOverview(db);
    expect(view.open).toEqual([]);
    expect(view.advice.map((i) => [i.kind, i.severity, i.scopeLabel]).sort()).toEqual([["no_error_workflow", "blue", "Live"], ["webhook", "blue", "Live"]]);
    expect(view.light).toBe("green");
    expect(view.counts).toEqual({ red: 0, amber: 0 });
    expect(statusLight([{ severity: "blue" }])).toBe("green");
    expect(listIssues(db, "open")).toEqual([]); // what Sam and the handoffs read
    // Fixed in n8n: the advice goes away by itself.
    const tidy = { ...bare, settings: { errorWorkflow: "e2" }, nodes: [node("Hook", "n8n-nodes-base.webhook", { path: "pub", authentication: "headerAuth" }, { credentials: { httpHeaderAuth: { id: "h", name: "s" } } }), bare.nodes[1]] } as N8nWorkflow;
    const again = await runCheck(db, fakeN8n([tidy, wf("e2", "Errs", [node("On Error", "n8n-nodes-base.errorTrigger")])], []).client, NOW);
    expect(again.recovered).toBe(0); // advice is not counted as a recovered problem
    expect(hanaOverview(db).advice).toEqual([]);
  });

  it("labels: Live for real runs and switched-on workflows, Test run for manual runs and [TEST] copies, and says when a workflow is simply not switched on", async () => {
    const db = openDb(":memory:");
    const draft = wf("d", "Draft", [node("Hook", "n8n-nodes-base.webhook", { path: "d" }), node("Page", "n8n-nodes-base.notion", { databaseId: { __rl: true, mode: "id", value: "" } }, { credentials: NOTION })], chain("Hook", "Page"));
    await runCheck(db, fakeN8n([flow, errWf, draft], [fail("1", 30), fail("2", 20, "manual")], { bare: true, credentials: [...LOGINS, { id: "h", name: "s", type: "httpHeaderAuth" }] }).client, NOW);
    const view = hanaOverview(db);
    expect(view.open.map((i) => i.scopeLabel).sort()).toEqual(["Live", "Test run"]);
    expect(view.advice.map((i) => [i.workflowName, i.kind, i.scopeLabel])).toEqual([["Draft", "placeholder", "Not switched on"]]);
  });

  it("does not watch the [TEST] copies Hana made herself to try a fix", async () => {
    const db = openDb(":memory:");
    upsertIssues(db, [{ fingerprint: "x", workflowId: "w", workflowName: "Orders", kind: "failed", severity: "red", category: "bad_expression", node: "Save", nodeType: null, errorRaw: null, message: "m", executionId: "1", at: minsAgo(60) }]);
    updateIssue(db, listIssues(db)[0].id, { fix_json: JSON.stringify({ status: "prepared", test: { workflowId: "hana-copy" } }) });
    const copy = wf("hana-copy", "[TEST] Orders", flow.nodes, flow.connections);
    const r = await runCheck(db, fakeN8n([flow, errWf, copy], [run("9", "hana-copy", "error", 5, failedAt("Save", "boom"), "manual")], { bare: true }).client, NOW);
    expect(r.workflows).toBe(2);
    expect(listIssues(db, undefined, "with").some((i) => i.workflow_id === "hana-copy")).toBe(false);
  });

  it("closes the cards of a workflow that is no longer in n8n (a [TEST] copy replaced by a fresh one), but not when the list is incomplete", async () => {
    const db = openDb(":memory:");
    const copy = wf("old-copy", "[TEST] Orders", flow.nodes, flow.connections);
    await runCheck(db, fakeN8n([flow, errWf, copy], [run("9", "old-copy", "error", 5, failedAt("Save", "boom"), "manual")], { bare: true }).client, NOW);
    expect(listIssues(db, "open").map((i) => i.workflow_id)).toEqual(["old-copy"]);
    const r = await runCheck(db, fakeN8n([flow, errWf], [], { bare: true }).client, NOW);
    expect(r.recovered).toBe(0); // it did not recover: it is gone
    expect(listIssues(db, undefined, "with").find((i) => i.workflow_id === "old-copy")).toMatchObject({ status: "resolved", resolved_how: "removed" });
  });

  it("links a job's [TEST] copy to its client and job, without counting it as a delivered workflow", () => {
    const db = openDb(":memory:");
    const client = createClient(db, "Hana Test Cafe");
    const job = createJob(db, client.id, "Question to reply");
    setFlow(db, job.id, { ...EMPTY_FLOW, n8n: { workflowId: "cafe", url: "", errorWorkflowId: null, errorUrl: null, verified: true, pushedAt: "x" }, testRun: { workflowId: "cafe-test", url: "", trigger: "webhook", webhookPath: "p", httpMethod: "POST", changes: [], createdAt: "x", results: {} } });
    expect(officeBuilds(db).get("cafe-test")).toMatchObject({ clientName: "Hana Test Cafe", jobTitle: "Question to reply", part: "test_copy" });
    expect(hanaOverview(db).watching).toEqual({ officeWorkflows: 1, clients: 1 });
  });
});

describe("Hana upgrade: one card per cause, not one per step", () => {
  // A workflow the office pushed to n8n: no logins attached yet, placeholders still in it.
  const pushed = wf("job", "Bright Smile - Appointments", [
    node("Form", "n8n-nodes-base.webhook", { path: "book", authentication: "headerAuth" }),
    node("Save Request", "n8n-nodes-base.googleSheets", { authentication: "oAuth2", documentId: { __rl: true, mode: "id", value: "REPLACE_WITH_SHEET_ID" } }),
    node("Send Confirmation", "n8n-nodes-base.gmail", { sendTo: "={{ $json.email }}", message: "Call us on REPLACE_WITH_CLINIC_PHONE" }),
    node("Mark Sent", "n8n-nodes-base.googleSheets", { authentication: "oAuth2", documentId: { __rl: true, mode: "id", value: "REPLACE_WITH_SHEET_ID" } }),
  ], chain("Form", "Save Request", "Send Confirmation", "Mark Sent"));
  const other = wf("o", "Other", [node("Hook", "n8n-nodes-base.webhook", { path: "o" }), node("Mail", "n8n-nodes-base.gmail", { sendTo: "a@b.co" }, { credentials: { gmailOAuth2: { id: "c-g", name: "Spot Gmail" } } })], chain("Hook", "Mail"));

  it("missing logins and unfilled values are grouped per workflow, with the number of steps as the count", async () => {
    const issues = auditWorkflows({ workflows: [pushed, other], now: NOW });
    expect(issues.map((i) => [i.kind, i.severity, i.count, i.node])).toEqual([["credential", "blue", 4, "Form"], ["placeholder", "blue", 3, "Save Request"]]);
    expect(issues[0].message).toContain('4 steps need a saved login (credential) but have none attached: "Form", "Save Request", "Send Confirmation", "Mark Sent".');
    expect(issues[0].message).toContain("arrives without logins on purpose");
    expect(issues[1].message).toContain('3 steps still have values that were never filled in: "Save Request" (documentId ("REPLACE_WITH_SHEET_ID")); "Send Confirmation" (message ("REPLACE_WITH_CLINIC_PHONE")); "Mark Sent"');
    expect(issues[1].context!.steps).toEqual(["Save Request", "Send Confirmation", "Mark Sent"]);

    // Stored as two advice cards; filling one step in changes the count, not the number of cards.
    const db = openDb(":memory:");
    await runCheck(db, fakeN8n([pushed, other], []).client, NOW);
    expect(listIssues(db, "open", "only").map((i) => [i.kind, i.seen_count])).toEqual([["credential", 4], ["placeholder", 3]]);
    const partly = { ...pushed, nodes: pushed.nodes.map((n) => (n.name === "Mark Sent" ? { ...n, parameters: { authentication: "oAuth2", documentId: { __rl: true, mode: "id", value: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abc" } }, credentials: SHEETS } : n)) } as N8nWorkflow;
    await runCheck(db, fakeN8n([partly, other], []).client, NOW);
    expect(listIssues(db, "open", "only").map((i) => [i.kind, i.seen_count])).toEqual([["credential", 3], ["placeholder", 2]]);
  });

  it("n8n's own \"this step is not set up\" refusal names the step and what is missing", () => {
    const ex = run("23", "job", "error", 5, { error: { message: "The 'Save Request' node has issues:\n- Not a valid Google Drive File URL" } }, "manual");
    expect(executionProblem(ex)).toMatchObject({ node: "Save Request", fatal: true });
    const [issue] = detectIssues({ workflows: [pushed], executions: [ex], now: NOW });
    expect(issue).toMatchObject({ node: "Save Request", category: "node_config", scope: "test" });
    expect(issue.message).toContain('The step "Save Request" is not fully set up, so n8n refused to start the run: Not a valid Google Drive File URL.');
  });

  it("when a failed run is described better later, the older card for that same run is folded into the new one", async () => {
    const db = openDb(":memory:");
    // A card made before Hana could trace causes: it blames the step where the run ended.
    upsertIssues(db, [{ fingerprint: "cafe-test|failed|Stop - AI Reply Failed|unknown|old", workflowId: "cafe-test", workflowName: CAFE.name, kind: "failed", severity: "amber", category: "unknown", node: "Stop - AI Reply Failed", nodeType: "n8n-nodes-base.stopAndError", errorRaw: "x", message: "old", executionId: "71", at: CAFE_RUN.stoppedAt!, scope: "test" }]);
    await runCheck(db, fakeN8n([CAFE], [CAFE_RUN], { credentials: LOGINS }).client, NOW, { ownerEmail: ME });
    // That card itself was re-written in place (same run): still one card, now naming the real cause.
    expect(listIssues(db, undefined).map((i) => [i.node, i.status])).toEqual([["Ask Gemini for Reply", "open"]]);
    // A second, older card for the same run (left over from before) is closed as "now part of another card".
    db.prepare("INSERT INTO hana_issues (id, fingerprint, workflow_id, workflow_name, kind, severity, category, node, message, execution_id, first_seen, last_seen, updated_at, scope) VALUES ('older', 'cafe-test|failed|Respond AI Error|unknown|older', 'cafe-test', ?, 'failed', 'amber', 'unknown', 'Respond AI Error', 'older', '71', ?, ?, ?, 'test')").run(CAFE.name, CAFE_RUN.stoppedAt, CAFE_RUN.stoppedAt, CAFE_RUN.stoppedAt);
    await runCheck(db, fakeN8n([CAFE], [CAFE_RUN], { credentials: LOGINS }).client, NOW, { ownerEmail: ME });
    expect(listIssues(db, "open").map((i) => i.node)).toEqual(["Ask Gemini for Reply"]);
    expect(listIssues(db, undefined, "with").find((i) => i.node === "Respond AI Error")).toMatchObject({ status: "resolved", resolved_how: "merged" });
  });
});

// ====================================================================
// Switching a step back on, as a fix (the live Approve / Roll back trial uses this)
// ====================================================================

describe("Hana upgrade: switching a step back on", () => {
  const live = (): N8nWorkflow => ({
    id: "wf-greet", name: "[TEST] Hana check", activeVersionId: null, versionId: "v1", updatedAt: minsAgo(9000), isArchived: false,
    nodes: [
      node("Start", "n8n-nodes-base.manualTrigger"),
      node("Make Greeting", "n8n-nodes-base.set", { assignments: { assignments: [{ id: "g", name: "greeting", value: "Hello", type: "string" }] }, options: {} }, { disabled: true }),
      node("Greeting Present?", "n8n-nodes-base.if"),
      node("Stop - No Greeting", "n8n-nodes-base.stopAndError", { errorMessage: "No greeting was made" }),
    ] as any,
    connections: { ...chain("Start", "Make Greeting", "Greeting Present?"), "Greeting Present?": { main: [[], [{ node: "Stop - No Greeting", type: "main", index: 0 }]] } },
    settings: { executionOrder: "v1" },
  });
  const FAILED = run("50", "wf-greet", "error", 20, {
    error: { message: "No greeting was made", node: { name: "Stop - No Greeting" } }, lastNodeExecuted: "Stop - No Greeting",
    runData: { Start: ran({}), "Greeting Present?": [{ source: from("Make Greeting"), data: { main: [[], [{ json: {} }]] } }], "Stop - No Greeting": [{ source: from("Greeting Present?"), error: { message: "No greeting was made" } }] },
  }, "manual");

  function fakeWritable(wfNow: N8nWorkflow, testRuns: N8nExecution[] = []) {
    const store = new Map<string, N8nWorkflow>([[wfNow.id, structuredClone(wfNow)]]);
    const writes: string[] = [];
    let n = 0;
    const client = {
      baseUrl: "https://n8n.example.test",
      workflowUrl: (id: string) => `https://n8n.example.test/workflow/${id}`,
      async getWorkflow(id: string) { return structuredClone(store.get(id)!); },
      async listCredentials() { return []; },
      async createWorkflow(input: N8nWorkflowInput) {
        const made = { ...structuredClone(toCreateBody(input)), id: `test-${++n}`, active: false, activeVersionId: null } as N8nWorkflow;
        store.set(made.id, made);
        writes.push(`create ${made.id} "${made.name}"`);
        return made;
      },
      async deleteTestWorkflow(id: string) { store.delete(id); writes.push(`delete ${id}`); return true; },
      async updateWorkflow(id: string, next: N8nWorkflow, o: { publishIfActive: boolean }) {
        const prev = store.get(id)!;
        store.set(id, { ...structuredClone(next), id, versionId: `v${Number(String(prev.versionId).slice(1)) + 1}`, activeVersionId: prev.activeVersionId ?? null });
        writes.push(`update ${id} publishIfActive=${o.publishIfActive}`);
        return store.get(id)!;
      },
      async getExecution(id: string) { return [FAILED, ...testRuns].find((e) => e.id === id)!; },
      async listExecutions(q: { workflowId?: string }) { return { data: q.workflowId?.startsWith("test-") ? [...testRuns] : [FAILED] }; },
    } as unknown as N8nClient;
    return { client, store, writes };
  }
  const passRun = (id: string): N8nExecution => ({ id, status: "success", mode: "manual", startedAt: new Date(Date.now() - 1000).toISOString(), stoppedAt: new Date().toISOString(), data: { resultData: { runData: { Start: ran({}), "Make Greeting": ran({ greeting: "Hello" }), "Greeting Present?": ran({ greeting: "Hello" }) } } } }) as N8nExecution;
  const fast = { sleep: async () => {}, tries: 2, env: {} };
  const shape = (w: N8nWorkflow) => ({ name: w.name, nodes: w.nodes, connections: w.connections, settings: w.settings });

  function found(db: DB) {
    upsertIssues(db, detectIssues({ workflows: [live()], executions: [FAILED], now: NOW }));
    return listIssues(db, "open")[0];
  }

  it("the only change outside a step's parameters is \"switch back on\": never off, never anything else", () => {
    const change = { nodeName: "Make Greeting", path: "switchedOn", newValue: true, why: "It is switched off." };
    expect(ChangeSchema.safeParse(change).success).toBe(true);
    expect(ChangeSchema.safeParse({ ...change, newValue: false }).success).toBe(false);
    for (const path of ["disabled", "credentials", "name", "type", "switchedOn.x"]) expect(ChangeSchema.safeParse({ ...change, path }).success, path).toBe(false);
    const { workflow, diff } = applyChanges(live(), [change]);
    expect((workflow.nodes[1] as { disabled?: boolean }).disabled).toBe(false);
    expect(diff).toEqual([{ nodeName: "Make Greeting", path: "switchedOn", before: false, after: true, why: "It is switched off." }]);
    expect(() => applyChanges(live(), [{ ...change, newValue: false }])).toThrow(/never off/);
    expect(() => applyChanges(live(), [{ ...change, nodeName: "Start" }])).toThrow(/nothing to change/); // already on
    expect(() => applyChanges(live(), [{ ...change, path: "disabled" }])).toThrow(FixError);
  });

  it("Hana offers it herself, free, only when it is safe and enough", () => {
    const row = { category: "disabled_step", node: "Make Greeting", context_json: null, workflow_name: "x" };
    const d = switchedOffDiagnosis(row, live(), ME)!;
    expect(d).toMatchObject({ canAutoFix: true, changes: [{ nodeName: "Make Greeting", path: "switchedOn", newValue: true }], fixSummary: 'Switch the step "Make Greeting" back on.' });
    expect(DiagnosisSchema.safeParse(d).success).toBe(true);
    // No login: switching it on would only fail.
    const needsLogin = { ...live(), nodes: live().nodes.map((n) => (n.name === "Make Greeting" ? node("Make Greeting", "n8n-nodes-base.httpRequest", { method: "GET", url: "https://api.notion.com/v1/users", authentication: "predefinedCredentialType" }, { disabled: true }) : n)) } as N8nWorkflow;
    expect(switchedOffDiagnosis(row, needsLogin, ME)).toMatchObject({ canAutoFix: false, changes: [] });
    expect(switchedOffDiagnosis(row, needsLogin, ME)!.teachSteps.map((s) => s.title)).toEqual(['Give "Make Greeting" a saved login', 'Switch "Make Greeting" back on']);
    // A messaging step in a [TEST] copy was switched off on purpose (here: Slack).
    const slack = { ...live(), nodes: live().nodes.map((n) => (n.name === "Make Greeting" ? node("Make Greeting", "n8n-nodes-base.slack", {}, { disabled: true, credentials: SLACK }) : n)) } as N8nWorkflow;
    expect(switchedOffDiagnosis(row, slack, ME)!.whyNotAutoFix).toContain("off on purpose");
    // Not this kind of problem, or already switched on: the normal diagnosis is used.
    expect(switchedOffDiagnosis({ ...row, category: "quota" }, live(), ME)).toBeNull();
    expect(switchedOffDiagnosis({ ...row, node: "Start" }, live(), ME)).toBeNull();
  });

  it("end to end: test copy, pass, approve, roll back to exactly what it was, then apply again", async () => {
    const db = openDb(":memory:");
    const issue = found(db);
    expect(issue).toMatchObject({ node: "Make Greeting", category: "disabled_step", scope: "test" });
    const f = fakeWritable(live(), [passRun("t1")]);
    const before = shape(f.store.get("wf-greet")!);

    await diagnoseIssue(db, issue.id, f.client, noAi);
    await prepareFix(db, issue.id, f.client, ME, {});
    expect(f.writes).toEqual(['create test-1 "[TEST] [TEST] Hana check"']);
    expect((f.store.get("test-1")!.nodes.find((n) => n.name === "Make Greeting") as { disabled?: boolean }).disabled).toBe(false);
    expect((f.store.get("wf-greet")!.nodes[1] as { disabled?: boolean }).disabled).toBe(true); // the real one is untouched
    await expect(approveFix(db, issue.id, f.client)).rejects.toThrow(/not been tested/);

    expect(await testFix(db, issue.id, f.client, ME, fast)).toMatchObject({ status: "pass" });
    const applied = await approveFix(db, issue.id, f.client);
    expect(applied).toMatchObject({ status: "applied", wasLive: false });
    expect(f.writes.at(-1)).toBe("update wf-greet publishIfActive=false");
    expect((f.store.get("wf-greet")!.nodes[1] as { disabled?: boolean }).disabled).toBe(false);
    expect(getIssue(db, issue.id)).toMatchObject({ status: "resolved", resolved_how: "fixed_by_hana", cost_usd: 0 });
    expect(shape(getBackup<N8nWorkflow>(db, applied.backupId!)!.workflow)).toEqual(before);

    await rollbackFix(db, issue.id, f.client);
    expect(shape(f.store.get("wf-greet")!)).toEqual(before); // identical to before the fix
    expect(getIssue(db, issue.id)!.status).toBe("open");

    // Apply it again: a fresh diagnosis (the workflow's version changed), a fresh test copy, a fresh pass.
    await diagnoseIssue(db, issue.id, f.client, noAi);
    expect(f.writes.at(-1)).toBe("delete test-1"); // the first test copy is not left behind in n8n
    await prepareFix(db, issue.id, f.client, ME, {});
    expect(f.writes.at(-1)).toBe('create test-2 "[TEST] [TEST] Hana check"');
    expect(await testFix(db, issue.id, f.client, ME, fast)).toMatchObject({ status: "pass" });
    await approveFix(db, issue.id, f.client);
    expect((f.store.get("wf-greet")!.nodes[1] as { disabled?: boolean }).disabled).toBe(false);
    expect(f.store.get("wf-greet")!.activeVersionId).toBeNull(); // never switched on
    expect(f.writes.filter((w) => w.startsWith("update"))).toHaveLength(3);
  });

  it("the test must show the step running: a copy that merely does not fail is not a pass", async () => {
    const db = openDb(":memory:");
    const issue = found(db);
    const skipped: N8nExecution = { ...passRun("t2"), data: { resultData: { runData: { Start: ran({}) } } } } as N8nExecution;
    const f = fakeWritable(live(), [skipped]);
    await diagnoseIssue(db, issue.id, f.client, noAi);
    await prepareFix(db, issue.id, f.client, ME, {});
    const r = await testFix(db, issue.id, f.client, ME, fast);
    expect(r.status).toBe("fail");
    expect(r.message).toContain('"Make Greeting" did not run');
    await expect(approveFix(db, issue.id, f.client)).rejects.toThrow(/did not pass/);
    expect(f.writes.some((w) => w.startsWith("update"))).toBe(false);
  });

  it("\"Did it work?\" on a setup card points to Check now instead of guessing from old runs", async () => {
    const db = openDb(":memory:");
    upsertIssues(db, auditWorkflows({ workflows: [{ ...live(), activeVersionId: "v1" }], now: NOW }).filter((i) => i.kind === "disabled_step"));
    const id = listIssues(db, "open")[0].id;
    const f = fakeWritable(live());
    expect(await recheckIssue(db, id, f.client)).toMatchObject({ state: "no_new_run" });
    expect(getIssue(db, id)!.status).toBe("open");
  });
});

// ====================================================================
// "Start redesign job"
// ====================================================================

describe("Hana upgrade: Start redesign job", () => {
  const REDESIGN = JSON.stringify({ cause: "It calls the AI once per email.", causeCategory: "quota", canAutoFix: false, whyNotAutoFix: "The plan allows 20 calls a day.", fixSummary: "Batch the emails.", needsRedesign: true, redesignBrief: "Sort the emails in one batch every hour instead of one call per email." });

  function setUp(withClient: boolean) {
    const db = openDb(":memory:");
    const client = createClient(db, "Harbor Legal");
    const job = createJob(db, client.id, "Inbox sorter");
    if (withClient) setFlow(db, job.id, { ...EMPTY_FLOW, n8n: { workflowId: "wf-inbox", url: "", errorWorkflowId: null, errorUrl: null, verified: true, pushedAt: "x" } });
    upsertIssues(db, [{ fingerprint: "wf-inbox|failed|Sort|quota|x", workflowId: "wf-inbox", workflowName: "Inbox sorter", kind: "failed", severity: "red", category: "quota", node: "Sort", nodeType: null, errorRaw: "429", message: "limit reached", executionId: "1", at: minsAgo(30) }]);
    const issue = listIssues(db)[0];
    updateIssue(db, issue.id, { diagnosis_json: REDESIGN });
    routeIssue(db, issue.id);
    return { db, client, job, issue };
  }

  it("creates one new job for the same client and nothing else; pressing it again shows the same job", () => {
    const { db, client, job } = setUp(true);
    const [kai, lena] = listHandoffs(db).sort((a, b) => a.to.localeCompare(b.to));
    expect([kai.kind, lena.kind]).toEqual(["rebuild", "redesign"]);
    const jobsBefore = (db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n;

    const made = startRedesignJob(db, lena.id);
    expect(made).toMatchObject({ title: "Redesign: Inbox sorter", clientName: "Harbor Legal", existed: false });
    expect(made.brief).toContain('This is a redesign of a workflow that is already running in n8n: "Inbox sorter" (client: Harbor Legal).');
    expect(made.brief).toContain("Sort the emails in one batch every hour");
    const created = getJob(db, made.jobId)!;
    // A plain new job at the first step of the normal pipeline: nothing was run, nothing was spent.
    expect(created).toMatchObject({ client_id: client.id, stage: "intake", status: "active", cost_usd: 0 });
    expect(created.state_json ?? null).toBeNull();
    expect(listRuns(db, made.jobId)).toEqual([]);
    expect((db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n).toBe(jobsBefore + 1);
    expect(getJob(db, job.id)).toMatchObject({ title: "Inbox sorter", stage: "intake" }); // the original job is untouched

    // From Kai's task, or pressed twice: the same job, no duplicate.
    expect(startRedesignJob(db, kai.id)).toMatchObject({ jobId: made.jobId, existed: true });
    expect((db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n).toBe(jobsBefore + 1);
    expect(hanaOverview(db).handoffs.filter((h) => h.kind !== "credential_review").every((h) => h.newJobId === made.jobId)).toBe(true);
  });

  it("a workflow the office did not build gets a new client that Maya names; other tasks cannot be started as jobs", () => {
    const { db } = setUp(false);
    const lena = listHandoffs(db, { to: "lena" })[0];
    const made = startRedesignJob(db, lena.id);
    expect(made).toMatchObject({ clientName: "New client", existed: false });
    expect(getJob(db, made.jobId)).toMatchObject({ stage: "intake" });

    updateIssue(db, listIssues(db)[0].id, { diagnosis_json: JSON.stringify({ cause: "c", causeCategory: "credentials", canAutoFix: false, fixSummary: "f", needsRedesign: false }) });
    routeIssue(db, listIssues(db)[0].id);
    const omar = listHandoffs(db, { to: "omar" })[0];
    expect(() => startRedesignJob(db, omar.id)).toThrow(HandoffError);
    expect(() => startRedesignJob(db, "no-such-task")).toThrow(/not found/);
  });
});
