import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/db";
import { detectIssues, executionProblem, expectedIntervalMs, isWatched, plainError, producedNothing, recheckOutcome, statusLight } from "@/lib/hana/detect";
import { addLesson, getIssue, lessonsFor, listIssues, updateIssue, upsertIssues } from "@/lib/hana/store";
import { runCheck } from "@/lib/hana/watch";
import type { N8nClient, N8nExecution, N8nWorkflow } from "@/lib/n8n-client";

const NOW = new Date("2026-11-13T10:00:00.000Z");
const minsAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();

const node = (name: string, type: string, parameters: object = {}, extra: object = {}) => ({ id: name, name, type, typeVersion: 1, position: [0, 0], parameters, ...extra });
function workflow(id: string, name: string, opts: { live?: boolean; nodes?: object[]; updatedAt?: string; archived?: boolean } = {}): N8nWorkflow {
  return {
    id, name, activeVersionId: opts.live ? "v1" : null, versionId: "v1", updatedAt: opts.updatedAt ?? minsAgo(60 * 24 * 7), isArchived: opts.archived ?? false,
    nodes: (opts.nodes ?? [node("Hook", "n8n-nodes-base.webhook"), node("Sort the email", "@n8n/n8n-nodes-langchain.textClassifier"), node("Save", "n8n-nodes-base.googleSheets")]) as any,
    connections: {}, settings: {},
  };
}
const out = (...json: object[]) => [{ executionStatus: "success", data: { main: [json.map((j) => ({ json: j }))] } }];
function run(id: string, workflowId: string, status: string, startedMinsAgo: number, resultData: object = {}, mode = "trigger"): N8nExecution {
  return { id, workflowId, status, mode, startedAt: minsAgo(startedMinsAgo), stoppedAt: minsAgo(startedMinsAgo - 0.1), data: { resultData } } as N8nExecution;
}
const failedAt = (nodeName: string, message: string, description?: string) => ({ error: { message, description, node: { name: nodeName } }, lastNodeExecuted: nodeName, runData: { Hook: out({ body: {} }) } });
const GEMINI_429 = "The service is receiving too many requests from you";
const GEMINI_DESC = "[GoogleGenerativeAI Error]: Error fetching from https://generativelanguage.googleapis.com/v1beta/models/gemini:generateContent: [429 Too Many Requests] You exceeded your current quota";

describe("Hana: plain-English errors", () => {
  const cases: Array<[string, string]> = [
    [`${GEMINI_429} — ${GEMINI_DESC}`, "quota"],
    ["Request failed with status code 429", "quota"],
    ["invalid_grant: Token has been expired or revoked.", "credentials"],
    ["Authorization failed - please check your credentials", "credentials"],
    ["Credentials not found", "credentials"],
    ["Forbidden - perhaps check your credentials? 403", "credentials"],
    ["Unable to parse range: Sheet9!A:Z", "wrong_resource"],
    ["The resource you are requesting could not be found — Requested entity was not found.", "wrong_resource"],
    ["Sheet with name Orders not found", "wrong_resource"],
    ["Column names were updated after the node's setup", "field_mismatch"],
    ["Could not find column 'Phone'", "field_mismatch"],
    ["Cannot read properties of undefined (reading 'email')", "bad_expression"],
    ["ExpressionError: Referenced node doesn't exist", "bad_expression"],
    ["Can't get data for expression under 'To' field", "bad_expression"],
    ["502 Bad Gateway", "external_service"],
    ["connect ETIMEDOUT 142.250.70.42:443", "external_service"],
    ["Bad request - please check your parameters", "node_config"],
    ["Something nobody has seen before", "unknown"],
  ];
  it.each(cases)("%s → %s", (raw, category) => {
    expect(plainError(raw, "Send Email").category).toBe(category);
  });

  it("names the failing step and uses no jargon", () => {
    const m = plainError("invalid_grant", "Send Confirmation").message;
    expect(m).toContain('The step "Send Confirmation"');
    expect(m).toMatch(/saved login \(credential\)/);
    expect(plainError("x", null).message).toMatch(/^A step/);
  });
});

describe("Hana: reading executions", () => {
  it("finds the failing step and message of a failed run", () => {
    expect(executionProblem(run("1", "w", "error", 5, failedAt("Sort the email", GEMINI_429, GEMINI_DESC)))).toEqual({ node: "Sort the email", error: `${GEMINI_429} — ${GEMINI_DESC}`, fatal: true });
    expect(executionProblem(run("2", "w", "crashed", 5))!.error).toMatch(/crashed/);
  });

  it("finds a step that failed while the run carried on (continue on error)", () => {
    const soft = run("3", "w", "success", 5, { runData: { Hook: out({}), Save: out({ error: "Unable to parse range: Sheet9!A:Z" }) } });
    expect(executionProblem(soft)).toEqual({ node: "Save", error: "Unable to parse range: Sheet9!A:Z", fatal: false });
    const hard = run("4", "w", "success", 5, { runData: { Save: [{ error: { message: "403 Forbidden" }, data: { main: [[{ json: {} }]] } }] } });
    expect(executionProblem(hard)).toMatchObject({ node: "Save", fatal: false });
    expect(executionProblem(run("5", "w", "success", 5, { runData: { Hook: out({ ok: true, error: "" }) } }))).toBeNull();
    expect(executionProblem(run("6", "w", "running", 1))).toBeNull();
  });

  it("recognises a run that did nothing after its trigger", () => {
    const wf = workflow("w", "W");
    expect(producedNothing(run("1", "w", "success", 5, { runData: { Hook: out({ a: 1 }), Save: [{ data: { main: [[]] } }] } }), wf)).toBe(true);
    expect(producedNothing(run("2", "w", "success", 5, { runData: { Hook: out({ a: 1 }), Save: out({ row: 2 }) } }), wf)).toBe(false);
    expect(producedNothing(run("3", "w", "success", 5), wf)).toBe(false); // no data: can't tell
    expect(producedNothing(run("4", "w", "error", 5, { runData: { Hook: out({}) } }), wf)).toBe(false);
  });

  it("works out how often a scheduled workflow should run", () => {
    const sched = (rule: object) => workflow("s", "S", { nodes: [node("Every", "n8n-nodes-base.scheduleTrigger", { rule: { interval: [rule] } })] });
    expect(expectedIntervalMs(sched({ field: "minutes", minutesInterval: 15 }))).toBe(15 * 60_000);
    expect(expectedIntervalMs(sched({ field: "hours", hoursInterval: 2 }))).toBe(2 * 3_600_000);
    expect(expectedIntervalMs(sched({ field: "days" }))).toBe(86_400_000);
    expect(expectedIntervalMs(sched({ field: "cronExpression", expression: "0 9 * * 1" }))).toBeNull(); // not guessed
    expect(expectedIntervalMs(workflow("w", "W"))).toBeNull();
  });
});

describe("Hana: detection", () => {
  const live = workflow("live", "Inbox cleaner (24/7)", { live: true });
  const off = workflow("off", "Draft flow");

  it("flags a failed run: red when the workflow is switched on, amber when it is off", () => {
    const issues = detectIssues({
      workflows: [live, off],
      executions: [run("42", "live", "error", 30, failedAt("Sort the email", GEMINI_429, GEMINI_DESC)), run("43", "off", "error", 20, failedAt("Save", "Unable to parse range: Sheet9!A:Z"))],
      now: NOW,
    });
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatchObject({ workflowName: "Inbox cleaner (24/7)", kind: "failed", severity: "red", category: "quota", node: "Sort the email", nodeType: "@n8n/n8n-nodes-langchain.textClassifier", executionId: "42" });
    expect(issues[0].message).toContain("usage limit was reached");
    expect(issues[1]).toMatchObject({ workflowName: "Draft flow", severity: "amber", category: "wrong_resource", node: "Save" });
  });

  it("counts the same problem once, keeping the newest run; different problems stay separate", () => {
    const issues = detectIssues({
      workflows: [live],
      executions: [
        run("1", "live", "error", 50, failedAt("Sort the email", GEMINI_429, GEMINI_DESC)),
        run("2", "live", "error", 10, failedAt("Sort the email", GEMINI_429, GEMINI_DESC)),
        run("3", "live", "error", 5, failedAt("Save", "invalid_grant")),
      ],
      now: NOW,
    });
    expect(issues.map((i) => [i.node, i.executionId])).toEqual([["Save", "3"], ["Sort the email", "2"]]);
  });

  // Changed with the "catch every problem" upgrade: manual runs and [TEST] copies used to be skipped.
  it("catches the owner's manual runs and [TEST] copies as test runs (amber, never red); archived workflows stay ignored", () => {
    const issues = detectIssues({
      workflows: [live, workflow("t", "[TEST] Dental Wu", { live: true }), workflow("a", "Old", { archived: true })],
      executions: [
        run("1", "live", "error", 5, failedAt("Save", "boom"), "manual"),
        run("2", "t", "error", 5, failedAt("Save", "boom")),
        run("3", "a", "error", 5, failedAt("Save", "boom")),
      ],
      now: NOW,
    });
    expect(issues.map((i) => [i.workflowName, i.scope, i.severity]).sort()).toEqual([["Inbox cleaner (24/7)", "test", "amber"], ["[TEST] Dental Wu", "test", "amber"]]);
    expect(issues.find((i) => i.workflowId === "live")!.message).toContain("a test run started by hand, not a live run");
    expect(issues.find((i) => i.workflowId === "t")!.message).toContain("a run of a [TEST] copy, not a live run");
    expect(isWatched({ name: "[TEST] x" })).toBe(true);
    expect(isWatched({ name: "Real", isArchived: true })).toBe(false);
  });

  it("flags a step error that the run hid by carrying on (amber)", () => {
    const issues = detectIssues({ workflows: [live], executions: [run("9", "live", "success", 5, { runData: { Hook: out({}), Save: out({ error: "Could not find column 'Phone'" }) } })], now: NOW });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: "node_error", severity: "amber", category: "field_mismatch", node: "Save" });
    expect(issues[0].message).toContain("carried on");
  });

  describe("silent workflows", () => {
    const every15 = (updatedAt?: string) =>
      workflow("s", "Reminders", { live: true, updatedAt, nodes: [node("Every 15 Minutes", "n8n-nodes-base.scheduleTrigger", { rule: { interval: [{ field: "minutes", minutesInterval: 15 }] } }), node("Read", "n8n-nodes-base.googleSheets")] });
    const ok = (id: string, mins: number) => run(id, "s", "success", mins, { runData: { "Every 15 Minutes": out({}), Read: out({ row: 1 }) } });

    it("is quiet while it runs on time", () => {
      expect(detectIssues({ workflows: [every15()], executions: [ok("1", 12)], now: NOW })).toEqual([]);
    });
    it("warns when it is late, and turns red when it is very late", () => {
      const late = detectIssues({ workflows: [every15()], executions: [ok("1", 40)], now: NOW });
      expect(late[0]).toMatchObject({ kind: "silent", severity: "amber" });
      expect(late[0].message).toBe("This workflow is switched on and should run every 15 minutes, but its last run was 40 minutes ago.");
      const dead = detectIssues({ workflows: [every15()], executions: [ok("1", 180)], now: NOW });
      expect(dead[0]).toMatchObject({ kind: "silent", severity: "red" });
    });
    it("uses the last save time when it has never run, and doesn't flag a workflow that was just switched on", () => {
      expect(detectIssues({ workflows: [every15(minsAgo(5))], executions: [], now: NOW })).toEqual([]);
      expect(detectIssues({ workflows: [every15(minsAgo(600))], executions: [], now: NOW })[0].message).toContain("has not run since it was last saved");
    });
    it("never flags a switched-off or cron-based workflow as silent", () => {
      const offSched = { ...every15(), activeVersionId: null };
      expect(detectIssues({ workflows: [offSched], executions: [], now: NOW })).toEqual([]);
      const cron = workflow("c", "Cron", { live: true, nodes: [node("Cron", "n8n-nodes-base.scheduleTrigger", { rule: { interval: [{ field: "cronExpression", expression: "0 9 * * *" }] } })] });
      expect(detectIssues({ workflows: [cron], executions: [], now: NOW })).toEqual([]);
    });
  });

  it("flags three runs in a row that did nothing, but not two", () => {
    const empty = (id: string, mins: number) => run(id, "live", "success", mins, { runData: { Hook: out({}), Save: [{ data: { main: [[]] } }] } });
    expect(detectIssues({ workflows: [live], executions: [empty("1", 5), empty("2", 15)], now: NOW })).toEqual([]);
    const issues = detectIssues({ workflows: [live], executions: [empty("1", 5), empty("2", 15), empty("3", 25)], now: NOW });
    expect(issues[0]).toMatchObject({ kind: "no_output", severity: "amber" });
    const mixed = [empty("1", 5), run("2", "live", "success", 15, { runData: { Hook: out({}), Save: out({ row: 2 }) } }), empty("3", 25)];
    expect(detectIssues({ workflows: [live], executions: mixed, now: NOW })).toEqual([]);
  });

  it("status light: green when nothing is open, amber for warnings, red for any failure", () => {
    expect(statusLight([])).toBe("green");
    expect(statusLight([{ severity: "amber" }])).toBe("amber");
    expect(statusLight([{ severity: "amber" }, { severity: "red" }])).toBe("red");
  });
});

describe("Hana: 'Did it work?'", () => {
  const issue = { kind: "failed", lastSeen: minsAgo(60) };
  it("needs a run after the problem was seen", () => {
    expect(recheckOutcome(issue, [run("1", "w", "success", 90)]).state).toBe("no_new_run");
    expect(recheckOutcome(issue, [run("2", "w", "running", 1)]).state).toBe("no_new_run");
  });
  it("says fixed after a clean newer run (a manual test run counts), and still failing otherwise", () => {
    expect(recheckOutcome(issue, [run("3", "w", "success", 10, { runData: { Save: out({ row: 1 }) } }, "manual")])).toMatchObject({ state: "fixed" });
    const still = recheckOutcome(issue, [run("4", "w", "error", 5, failedAt("Save", "invalid_grant")), run("3", "w", "success", 10)]);
    expect(still.state).toBe("still_failing");
    expect(still.detail).toContain("invalid_grant");
  });
});

// ---------- storage ----------

describe("Hana: issue storage", () => {
  const found = (over: object = {}) => ({
    fingerprint: "live|failed|Save|quota|x", workflowId: "live", workflowName: "Inbox cleaner", kind: "failed" as const, severity: "red" as const, category: "quota" as const,
    node: "Save", nodeType: "n8n-nodes-base.googleSheets", errorRaw: "429", message: "limit reached", executionId: "1", at: minsAgo(30), ...over,
  });

  it("creates an issue once and counts later occurrences, but not the same run twice", () => {
    const db = openDb(":memory:");
    expect(upsertIssues(db, [found()])).toEqual({ created: 1, reopened: 0, updated: 0 });
    expect(upsertIssues(db, [found()])).toEqual({ created: 0, reopened: 0, updated: 0 }); // same run, next check
    expect(upsertIssues(db, [found({ executionId: "2", at: minsAgo(10) })])).toEqual({ created: 0, reopened: 0, updated: 1 });
    const [row] = listIssues(db, "open");
    expect(row).toMatchObject({ seen_count: 2, execution_id: "2", status: "open", cost_cap_usd: 2 });
  });

  it("re-opens a resolved issue when it happens again, and leaves an ignored one ignored", () => {
    const db = openDb(":memory:");
    upsertIssues(db, [found()]);
    const id = listIssues(db)[0].id;
    updateIssue(db, id, { status: "resolved", resolved_how: "taught" });
    expect(upsertIssues(db, [found({ executionId: "5", at: minsAgo(1) })]).reopened).toBe(1);
    expect(getIssue(db, id)).toMatchObject({ status: "open", resolved_how: null });
    updateIssue(db, id, { status: "ignored" });
    upsertIssues(db, [found({ executionId: "6", at: minsAgo(0.5) })]);
    expect(getIssue(db, id)!.status).toBe("ignored");
  });

  it("finds past lessons for a similar problem: same category and step type", () => {
    const db = openDb(":memory:");
    addLesson(db, { signature: "quota|n8n-nodes-base.googleSheets", problem: "p", cause: "Too many writes per minute.", fix: "Added a Wait step.", how_fixed: "taught", workflow_name: "Orders" });
    addLesson(db, { signature: "credentials|n8n-nodes-base.gmail", problem: "p", cause: "c", fix: "f", how_fixed: "taught", workflow_name: "Other" });
    expect(lessonsFor(db, { category: "quota", node_type: "n8n-nodes-base.googleSheets" }).map((l) => l.fix)).toEqual(["Added a Wait step."]);
    expect(lessonsFor(db, { category: "quota", node_type: "n8n-nodes-base.gmail" })).toEqual([]);
  });
});

// ---------- one full check against a fake n8n ----------

function fakeN8n(workflows: N8nWorkflow[], executions: N8nExecution[]) {
  const calls: string[] = [];
  const client = {
    baseUrl: "https://n8n.example.test",
    async listWorkflows() { calls.push("listWorkflows"); return { data: workflows, nextCursor: null }; },
    async listExecutions(q: { workflowId?: string; status?: string; limit?: number }) {
      calls.push(`listExecutions ${q.workflowId ?? "*"} ${q.status ?? ""}`.trim());
      const data = executions.filter((e) => (!q.workflowId || e.workflowId === q.workflowId) && (!q.status || e.status === q.status)).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt))).slice(0, q.limit ?? 5);
      return { data };
    },
    async getExecution(id: string) { calls.push(`getExecution ${id}`); return executions.find((e) => e.id === id)!; },
  } as unknown as N8nClient;
  return { client, calls };
}

describe("Hana: a full check", () => {
  const live = workflow("live", "Inbox cleaner (24/7)", { live: true });

  it("reads n8n, records the problem, and never changes anything there", async () => {
    const db = openDb(":memory:");
    const f = fakeN8n([live, workflow("t", "[TEST] copy", { live: true })], [run("42", "live", "error", 30, failedAt("Sort the email", GEMINI_429, GEMINI_DESC)), run("7", "t", "error", 5, failedAt("Save", "boom"))]);
    const r = await runCheck(db, f.client, NOW);
    // Changed with the "catch every problem" upgrade: the [TEST] copy is watched too.
    expect(r).toMatchObject({ ok: true, workflows: 2, liveWorkflows: 2, testWorkflows: 1, created: 2, error: null });
    const [issue, testIssue] = listIssues(db, "open");
    expect(issue).toMatchObject({ workflow_name: "Inbox cleaner (24/7)", node: "Sort the email", category: "quota", severity: "red", execution_id: "42", scope: "live" });
    expect(testIssue).toMatchObject({ workflow_name: "[TEST] copy", severity: "amber", execution_id: "7", scope: "test" });
    // Only read calls exist on the fake: anything else would have thrown.
    expect(f.calls.every((c) => /^(listWorkflows|listExecutions|getExecution)/.test(c))).toBe(true);

    const again = await runCheck(db, f.client, NOW);
    expect(again.created).toBe(0);
    expect(listIssues(db, "open")[0].seen_count).toBe(1);
  });

  it("closes a problem that went away on its own, and remembers it as a lesson", async () => {
    const db = openDb(":memory:");
    const failed = run("42", "live", "error", 30, failedAt("Sort the email", GEMINI_429, GEMINI_DESC));
    await runCheck(db, fakeN8n([live], [failed]).client, NOW);
    const id = listIssues(db, "open")[0].id;

    const later = new Date(NOW.getTime() + 20 * 60_000);
    const clean = { ...run("43", "live", "success", 0, { runData: { Hook: out({}), "Sort the email": out({ label: "spam" }) } }), startedAt: new Date(NOW.getTime() + 5 * 60_000).toISOString() };
    const r = await runCheck(db, fakeN8n([live], [clean]).client, later);
    expect(r.recovered).toBe(1);
    expect(getIssue(db, id)).toMatchObject({ status: "resolved", resolved_how: "recovered" });
    const [lesson] = lessonsFor(db, { category: "quota", node_type: "@n8n/n8n-nodes-langchain.textClassifier" });
    expect(lesson).toMatchObject({ how_fixed: "recovered", workflow_name: "Inbox cleaner (24/7)" });
    expect(lesson.cause).toMatch(/temporary/);
  });

  it("reports an n8n outage as a failed check instead of crashing or clearing issues", async () => {
    const db = openDb(":memory:");
    await runCheck(db, fakeN8n([live], [run("42", "live", "error", 30, failedAt("Save", "boom"))]).client, NOW);
    const broken = { listWorkflows: async () => { throw new Error("Could not reach n8n"); } } as unknown as N8nClient;
    const r = await runCheck(db, broken, NOW);
    expect(r).toMatchObject({ ok: false, error: "Could not reach n8n" });
    expect(listIssues(db, "open")).toHaveLength(1);
  });
});
