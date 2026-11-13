import { describe, expect, it } from "vitest";
import { hanaForSam } from "@/lib/agents/chat";
import { EMPTY_FLOW, createClient, createJob, openDb, setFlow, type DB } from "@/lib/db";
import { attachedTo, buildGraph, calledWorkflowId, linkOf, officeBuilds, partsOf, workflowRole } from "@/lib/hana/builds";
import { detectIssues } from "@/lib/hana/detect";
import { listHandoffs, planHandoffs, routeIssue, setHandoffDone } from "@/lib/hana/handoffs";
import { hanaOverview, issueView } from "@/lib/hana/service";
import { addLesson, getIssue, lessonsFor, listIssues, relatedLessons, updateIssue } from "@/lib/hana/store";
import { runCheck } from "@/lib/hana/watch";
import type { N8nClient, N8nExecution, N8nWorkflow } from "@/lib/n8n-client";
import { DiagnosisSchema } from "@/lib/schemas/hana";
import { makeTestCopy } from "@/lib/test-run";

const NOW = new Date("2026-11-14T10:00:00.000Z");
const minsAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();

// ---------- three clients' worth of workflows, of every kind ----------

const node = (name: string, type: string, parameters: Record<string, unknown> = {}, extra: object = {}) => ({ id: name, name, type, typeVersion: 1, position: [0, 0], parameters, ...extra });
const main = (to: string) => ({ main: [[{ node: to, type: "main", index: 0 }]] });
const plug = (type: string, into: string) => ({ [type]: [[{ node: into, type, index: 0 }]] });
function wf(id: string, name: string, nodes: object[], connections: object, opts: { live?: boolean; settings?: Record<string, unknown>; archived?: boolean } = {}): N8nWorkflow {
  return { id, name, activeVersionId: opts.live ? "v1" : null, versionId: "v1", updatedAt: minsAgo(9000), isArchived: opts.archived ?? false, nodes: nodes as any, connections: connections as any, settings: opts.settings ?? {} };
}

const ANTHROPIC = { anthropicApi: { id: "c-anth", name: "Anthropic account" } };
const GMAIL = { gmailOAuth2: { id: "c-gmail", name: "Spot Gmail" } };

/** Client 1: a simple automation with its own error workflow. */
const dental = wf("wf-dental", "Dental bookings", [node("Booking Form", "n8n-nodes-base.webhook"), node("Save Booking", "n8n-nodes-base.googleSheets")], { "Booking Form": main("Save Booking") }, { live: true, settings: { errorWorkflow: "wf-dental-err" } });
const dentalErr = wf("wf-dental-err", "Dental bookings errors", [node("On Error", "n8n-nodes-base.errorTrigger"), node("Email Owner", "n8n-nodes-base.gmail", {}, { credentials: GMAIL })], { "On Error": main("Email Owner") });

/** Client 2: an AI agent (model + memory) that also runs a sub-workflow. */
const legal = wf(
  "wf-legal", "Legal intake agent",
  [
    node("Chat In", "n8n-nodes-base.webhook"),
    node("Intake Agent", "@n8n/n8n-nodes-langchain.agent"),
    node("Claude Model", "@n8n/n8n-nodes-langchain.lmChatAnthropic", {}, { credentials: ANTHROPIC }),
    node("Chat Memory", "@n8n/n8n-nodes-langchain.memoryMongoDbChat", {}, { credentials: { mongoDb: { id: "c-mongo", name: "Client Mongo" } } }),
    node("Run Conflict Check", "n8n-nodes-base.executeWorkflow", { source: "database", workflowId: { __rl: true, mode: "list", value: "wf-legal-sub" } }),
  ],
  { "Chat In": main("Intake Agent"), "Intake Agent": main("Run Conflict Check"), "Claude Model": plug("ai_languageModel", "Intake Agent"), "Chat Memory": plug("ai_memory", "Intake Agent") },
  { live: true },
);
const legalSub = wf("wf-legal-sub", "Conflict check", [node("When Called", "n8n-nodes-base.executeWorkflowTrigger"), node("Look Up Client", "n8n-nodes-base.googleSheets")], { "When Called": main("Look Up Client") });

/** Not built by the office, but uses the same Anthropic login. */
const inbox = wf("wf-inbox", "Inbox cleaner", [node("Every Hour", "n8n-nodes-base.scheduleTrigger", { rule: { interval: [{ field: "hours" }] } }), node("Sort", "@n8n/n8n-nodes-langchain.lmChatAnthropic", {}, { credentials: ANTHROPIC })], {}, {});

const ALL = [dental, dentalErr, legal, legalSub, inbox];

function run(id: string, workflowId: string, mode: string, minutesAgo: number, resultData: object, status = "error"): N8nExecution {
  return { id, workflowId, status, mode, startedAt: minsAgo(minutesAgo), stoppedAt: minsAgo(minutesAgo), data: { resultData } } as N8nExecution;
}
/** n8n reports the failure on the agent; the model that really failed has its own error. */
const AGENT_MODEL_FAIL = run("e1", "wf-legal", "webhook", 30, {
  error: { message: "The AI step could not finish", node: { name: "Intake Agent" } }, lastNodeExecuted: "Intake Agent",
  runData: { "Chat In": [{ data: { main: [[{ json: {} }]] } }], "Claude Model": [{ error: { message: "Authorization failed - please check your credentials", description: "invalid x-api-key" } }] },
});
const PARENT_CALL_FAIL = run("e2", "wf-legal", "webhook", 20, { error: { message: "The workflow it ran ended with a problem", node: { name: "Run Conflict Check" } }, runData: {} });
const SUB_FAIL = run("e3", "wf-legal-sub", "integrated", 20, { error: { message: "Unable to parse range: Clients!A:Z", node: { name: "Look Up Client" } }, runData: {} });
const ERR_WF_FAIL = run("e4", "wf-dental-err", "error", 10, { error: { message: "invalid_grant: Token has been expired or revoked.", node: { name: "Email Owner" } }, runData: {} });
const INBOX_FAIL = run("e5", "wf-inbox", "trigger", 5, { error: { message: "429 Too Many Requests", node: { name: "Sort" } }, runData: {} });
const RUNS = [AGENT_MODEL_FAIL, PARENT_CALL_FAIL, SUB_FAIL, ERR_WF_FAIL, INBOX_FAIL];

function fakeN8n(workflows: N8nWorkflow[], executions: N8nExecution[]) {
  return {
    baseUrl: "https://n8n.example.test",
    async listWorkflows() { return { data: workflows, nextCursor: null }; },
    async listExecutions(q: { workflowId?: string; status?: string; limit?: number }) {
      return { data: executions.filter((e) => (!q.workflowId || e.workflowId === q.workflowId) && (!q.status || e.status === q.status)).slice(0, q.limit ?? 5) };
    },
    async getExecution(id: string) { return executions.find((e) => e.id === id)!; },
  } as unknown as N8nClient;
}

/** Two clients with one job each, pushed to n8n. */
function office(db: DB) {
  const link = (clientName: string, title: string, workflowId: string, errorWorkflowId: string | null) => {
    const client = createClient(db, clientName);
    const job = createJob(db, client.id, title);
    setFlow(db, job.id, { ...EMPTY_FLOW, n8n: { workflowId, url: "", errorWorkflowId, errorUrl: null, verified: true, pushedAt: "x" } });
    return { client, job };
  };
  return { dental: link("Bright Smile Dental", "Booking form to sheet", "wf-dental", "wf-dental-err"), legal: link("Harbor Legal", "Client intake agent", "wf-legal", null) };
}
const byNode = (db: DB, nodeName: string) => listIssues(db).find((i) => i.node === nodeName)!;

// ====================================================================

describe("Hana: every kind of build", () => {
  it("tells main workflows, sub-workflows and error workflows apart", () => {
    expect(ALL.map((w) => workflowRole(w))).toEqual(["main", "error_workflow", "main", "sub_workflow", "main"]);
    // A workflow that can also be started by a webhook is not only a sub-workflow.
    expect(workflowRole(wf("x", "x", [node("A", "n8n-nodes-base.executeWorkflowTrigger"), node("B", "n8n-nodes-base.webhook")], {}))).toBe("main");
  });

  it("knows which step is the model or memory of which AI agent", () => {
    expect(attachedTo(legal, "Claude Model")).toMatchObject({ agent: "Intake Agent", part: "chat model" });
    expect(attachedTo(legal, "Chat Memory")).toMatchObject({ agent: "Intake Agent", part: "memory" });
    expect(attachedTo(legal, "Intake Agent")).toBeNull();
    expect(partsOf(legal, "Intake Agent").map((p) => p.name).sort()).toEqual(["Chat Memory", "Claude Model"]);
  });

  it("finds who runs a sub-workflow and whose error handler a workflow is; expressions are not guessed", () => {
    const g = buildGraph(ALL);
    expect(g.callers.get("wf-legal-sub")?.map((w) => w.name)).toEqual(["Legal intake agent"]);
    expect(g.guards.get("wf-dental-err")?.map((w) => w.name)).toEqual(["Dental bookings"]);
    expect(calledWorkflowId(node("X", "n8n-nodes-base.executeWorkflow", { workflowId: { __rl: true, mode: "id", value: "={{ $json.id }}" } }))).toBeNull();
    expect(calledWorkflowId(node("X", "n8n-nodes-base.executeWorkflow", { source: "parameter", workflowId: "abc" }))).toBeNull();
    expect(calledWorkflowId(node("X", "n8n-nodes-base.executeWorkflow", { workflowId: "abc" }))).toBe("abc");
  });

  it("AI agent: blames the part that really failed (the chat model), not the agent", () => {
    const [issue] = detectIssues({ workflows: ALL, executions: [AGENT_MODEL_FAIL], now: NOW });
    expect(issue).toMatchObject({ workflowName: "Legal intake agent", node: "Claude Model", nodeType: "@n8n/n8n-nodes-langchain.lmChatAnthropic", category: "credentials", severity: "red" });
    expect(issue.message).toContain('It is the chat model plugged into the AI step "Intake Agent".');
    expect(issue.context).toMatchObject({ role: "main", ai: { agent: "Intake Agent", part: "chat model" }, credentials: [{ type: "anthropicApi", name: "Anthropic account" }], sharedWith: ["Inbox cleaner"] });
    expect(JSON.stringify(issue.context)).not.toContain("c-anth"); // credential ids are not kept
  });

  it("a card made before Hana could name the failing part is updated, not duplicated, and keeps its diagnosis", async () => {
    const db = openDb(":memory:");
    const flat = { ...legal, connections: { "Chat In": main("Intake Agent") } }; // as if the model's link was not understood
    await runCheck(db, fakeN8n([flat, legalSub], [AGENT_MODEL_FAIL]), NOW);
    const before = listIssues(db)[0];
    expect(before.node).toBe("Intake Agent");
    updateIssue(db, before.id, { diagnosis_json: "{}", cost_usd: 0.03 });

    const r = await runCheck(db, fakeN8n([legal, legalSub], [AGENT_MODEL_FAIL]), NOW);
    expect(r.created).toBe(0);
    expect(listIssues(db)).toHaveLength(1);
    expect(listIssues(db)[0]).toMatchObject({ id: before.id, node: "Claude Model", category: "credentials", diagnosis_json: "{}", cost_usd: 0.03, seen_count: 1 });
  });

  it("sub-workflow: the calling step points at the workflow it runs, and the sub-workflow's own failure is red because a live workflow depends on it", () => {
    const issues = detectIssues({ workflows: ALL, executions: [PARENT_CALL_FAIL, SUB_FAIL], now: NOW });
    const parent = issues.find((i) => i.workflowId === "wf-legal")!;
    expect(parent.context?.subWorkflow).toEqual({ id: "wf-legal-sub", name: "Conflict check" });
    expect(parent.message).toContain('This step runs another workflow ("Conflict check"). The cause is usually inside that workflow');
    const sub = issues.find((i) => i.workflowId === "wf-legal-sub")!;
    expect(sub).toMatchObject({ node: "Look Up Client", category: "wrong_resource", severity: "red" }); // the sub-workflow itself is not "live"
    expect(sub.context).toMatchObject({ role: "sub_workflow", calledBy: ["Legal intake agent"], parents: ["wf-legal"] });
    expect(sub.message).toContain('This is a sub-workflow, run by "Legal intake agent".');
  });

  it("error workflow: a broken alarm is a failure, and says whose failures now go unnoticed", () => {
    const [issue] = detectIssues({ workflows: ALL, executions: [ERR_WF_FAIL], now: NOW });
    expect(issue).toMatchObject({ workflowName: "Dental bookings errors", node: "Email Owner", category: "credentials", severity: "red" });
    expect(issue.context).toMatchObject({ role: "error_workflow", guards: ["Dental bookings"] });
    expect(issue.message).toContain('the alarm that tells you when "Dental bookings" fails. While it is broken, those failures can go unnoticed.');
  });

  it("a sub-workflow nobody live depends on stays a warning", () => {
    const quiet = { ...legal, activeVersionId: null };
    const [issue] = detectIssues({ workflows: [quiet, legalSub], executions: [SUB_FAIL], now: NOW });
    expect(issue.severity).toBe("amber");
  });

  describe("links to workflows that are gone", () => {
    it("warns when a live workflow's error workflow was deleted or archived", () => {
      const deleted = detectIssues({ workflows: [dental], executions: [], now: NOW });
      expect(deleted).toHaveLength(1);
      expect(deleted[0]).toMatchObject({ kind: "broken_link", severity: "amber", category: "wrong_resource", node: null });
      expect(deleted[0].message).toBe("This workflow's error workflow (the one that should warn you when it fails) no longer exists in n8n. If this workflow fails, nobody is told.");
      const archived = detectIssues({ workflows: [dental, { ...dentalErr, isArchived: true }], executions: [], now: NOW });
      expect(archived[0].message).toContain("was archived in n8n");
      expect(detectIssues({ workflows: [dental, dentalErr], executions: [], now: NOW })).toEqual([]);
    });
    it("warns when a step runs a workflow that is gone, before it fails", () => {
      const [issue] = detectIssues({ workflows: [legal], executions: [], now: NOW });
      expect(issue).toMatchObject({ kind: "broken_link", node: "Run Conflict Check", nodeType: "n8n-nodes-base.executeWorkflow" });
    });
    it("does not guess when the workflow list is incomplete, and ignores switched-off workflows", () => {
      expect(detectIssues({ workflows: [dental], executions: [], now: NOW, listComplete: false })).toEqual([]);
      expect(detectIssues({ workflows: [{ ...dental, activeVersionId: null }], executions: [], now: NOW })).toEqual([]);
    });
    it("closes the warning once the link is repaired", async () => {
      const db = openDb(":memory:");
      await runCheck(db, fakeN8n([dental], []), NOW);
      expect(listIssues(db, "open").map((i) => i.kind)).toEqual(["broken_link"]);
      const r = await runCheck(db, fakeN8n([dental, dentalErr], []), new Date(NOW.getTime() + 600_000));
      expect(r.recovered).toBe(1);
      expect(listIssues(db, "open")).toEqual([]);
    });
  });

  it("test copy of an AI workflow: the chat model stays on, its memory (real data, real login) is switched off", () => {
    const copy = makeTestCopy(legal, "owner@example.com", "abc123", { liveWorkflow: true, credentials: [] });
    const off = (name: string) => (copy.workflow.nodes.find((n) => n.name === name) as { disabled?: boolean }).disabled === true;
    expect(off("Claude Model")).toBe(false);
    expect(off("Chat Memory")).toBe(true);
    expect(off("Run Conflict Check")).toBe(true); // never runs another real workflow in a test
    expect(copy.switchedOff.sort()).toEqual(["Chat Memory", "Run Conflict Check"]);
    expect(copy.changes.join("\n")).toContain("\"Chat Memory\": switched off for the test (it is an AI step's memory, tool or data store");
  });
});

describe("Hana: many clients", () => {
  it("links every workflow the office built to its client and job, including the job's error workflow", () => {
    const db = openDb(":memory:");
    const o = office(db);
    const builds = officeBuilds(db);
    expect([...builds.keys()].sort()).toEqual(["wf-dental", "wf-dental-err", "wf-legal"]);
    expect(builds.get("wf-dental-err")).toMatchObject({ clientName: "Bright Smile Dental", jobId: o.dental.job.id, part: "error_workflow" });
    expect(builds.get("wf-legal")).toMatchObject({ clientName: "Harbor Legal", jobTitle: "Client intake agent", part: "main" });
    // A sub-workflow the office did not push itself belongs to the client whose workflow runs it.
    expect(linkOf(builds, { workflow_id: "wf-legal-sub", context_json: JSON.stringify({ parents: ["wf-legal"] }) })?.clientName).toBe("Harbor Legal");
    expect(linkOf(builds, { workflow_id: "wf-inbox", context_json: null })).toBeNull();
  });

  it("one check finds problems for every client and keeps them apart", async () => {
    const db = openDb(":memory:");
    const o = office(db);
    const r = await runCheck(db, fakeN8n(ALL, RUNS), NOW);
    expect(r).toMatchObject({ ok: true, workflows: 5, officeWorkflows: 3, clients: 2, created: 5 });

    const view = hanaOverview(db);
    expect(view.watching).toEqual({ officeWorkflows: 3, clients: 2 });
    expect(view.clients.map((c) => [c.name, c.open, c.red])).toEqual([
      ["Harbor Legal", 3, 3],
      ["Bright Smile Dental", 1, 1],
      ["Other workflows in your n8n", 1, 0],
    ]);
    expect(view.clients[0].jobs).toEqual([{ id: o.legal.job.id, title: "Client intake agent", open: 3, red: 3 }]);

    // Filter by client, then by job: what the panel's two dropdowns do.
    const ofClient = (id: string | null) => view.open.filter((i) => (i.client?.id ?? null) === id).map((i) => i.workflowName).sort();
    expect(ofClient(o.dental.client.id)).toEqual(["Dental bookings errors"]);
    expect(ofClient(o.legal.client.id)).toEqual(["Conflict check", "Legal intake agent", "Legal intake agent"]);
    expect(ofClient(null)).toEqual(["Inbox cleaner"]);
    expect(view.open.filter((i) => i.job?.id === o.dental.job.id)).toHaveLength(1);
    expect(view.open.find((i) => i.workflowId === "wf-dental-err")!.job).toMatchObject({ title: "Booking form to sheet", part: "error_workflow" });
    expect(view.light).toBe("red");

    // A client with nothing wrong is still in the filter list.
    const calm = openDb(":memory:");
    office(calm);
    expect(hanaOverview(calm).clients.map((c) => [c.name, c.open, c.jobs.length])).toEqual([["Bright Smile Dental", 0, 1], ["Harbor Legal", 0, 1]]);
  });

  it("gives Sam the open problems client by client, with who has been handed work", async () => {
    const db = openDb(":memory:");
    office(db);
    await runCheck(db, fakeN8n(ALL, RUNS), NOW);
    const text = hanaForSam(db);
    expect(text).toContain("### Harbor Legal: 3 open (3 failures, 0 warnings)");
    expect(text).toContain("### Bright Smile Dental: 1 open (1 failure, 0 warnings)");
    expect(text).toContain("### Other workflows in your n8n: 1 open (0 failures, 1 warning)");
    expect(text).toContain("- [red] Dental bookings errors (job: Booking form to sheet) / Email Owner:");
    expect(text).toContain("- omar: Saved login problem in Dental bookings errors (client: Bright Smile Dental)");
    expect(text.indexOf("Harbor Legal")).toBeLessThan(text.indexOf("Other workflows"));
    expect(hanaForSam(openDb(":memory:"))).toContain("None.");
  });
});

describe("Hana: handoffs to the team", () => {
  const diagnosis = (over: object) => JSON.stringify({
    cause: "c".repeat(30), evidence: "evidence", causeCategory: "logic", confidence: "high", canAutoFix: false, whyNotAutoFix: "It needs different steps.", fixSummary: "Add a loop.",
    changes: [], teachSteps: [{ title: "t", where: "w", change: "c", why: "y" }], howToCheck: "check it", prevention: null, needsRedesign: false, redesignBrief: null, diagnosedAt: "x", workflowVersionId: "v1", ...over,
  });

  it("saved-login problems go to Omar straight from the check, with what else shares the login and no secrets", async () => {
    const db = openDb(":memory:");
    const o = office(db);
    await runCheck(db, fakeN8n(ALL, RUNS), NOW);
    const omar = listHandoffs(db, { to: "omar", status: "open" });
    expect(omar.map((h) => h.workflow_name).sort()).toEqual(["Dental bookings errors", "Legal intake agent"]);
    const legalTask = omar.find((h) => h.workflow_name === "Legal intake agent")!;
    expect(legalTask).toMatchObject({ kind: "credential_review", client_name: "Harbor Legal", job_id: o.legal.job.id });
    expect(legalTask.note).toContain("Saved login on that step: Anthropic account (anthropicApi).");
    expect(legalTask.note).toContain("The same saved login is used by: Inbox cleaner.");
    expect(legalTask.note).toContain("Hana never creates or changes a saved login.");
    expect(legalTask.note).not.toContain("c-anth");
    // The quota problem and the wrong-sheet problem are not Omar's.
    expect(listHandoffs(db).every((h) => h.to === "omar")).toBe(true);
    expect(listHandoffs(db)).toHaveLength(2);

    // Checking again does not hand the same work over twice.
    await runCheck(db, fakeN8n(ALL, RUNS), NOW);
    expect(listHandoffs(db)).toHaveLength(2);
    expect(hanaOverview(db).open.find((i) => i.node === "Claude Model")!.handoffs.map((h) => [h.to, h.kind, h.status])).toEqual([["omar", "credential_review", "open"]]);
  });

  it("a diagnosis that says 'credentials' also goes to Omar, even when the quick check missed it", async () => {
    const db = openDb(":memory:");
    office(db);
    await runCheck(db, fakeN8n(ALL, [PARENT_CALL_FAIL]), NOW);
    const id = listIssues(db)[0].id;
    expect(routeIssue(db, id)).toEqual([]);
    updateIssue(db, id, { diagnosis_json: diagnosis({ causeCategory: "credentials", whyNotAutoFix: "Only you can sign in again." }) });
    expect(routeIssue(db, id).map((h) => h.to)).toEqual(["omar"]);
  });

  it("a redesign goes to Lena (architecture) and Kai (rebuild) with the brief; a setting change does not", async () => {
    const db = openDb(":memory:");
    office(db);
    await runCheck(db, fakeN8n(ALL, [SUB_FAIL]), NOW);
    const id = byNode(db, "Look Up Client").id;
    updateIssue(db, id, { diagnosis_json: diagnosis({}) });
    expect(routeIssue(db, id)).toEqual([]);

    updateIssue(db, id, { diagnosis_json: diagnosis({ needsRedesign: true, redesignBrief: "Look clients up one at a time with a loop, and handle an empty result." }) });
    const made = routeIssue(db, id);
    expect(made.map((h) => [h.to, h.kind])).toEqual([["lena", "redesign"], ["kai", "rebuild"]]);
    expect(made[0].client_name).toBe("Harbor Legal"); // via the workflow that runs this sub-workflow
    expect(made[0].note).toContain("What needs to change: Look clients up one at a time with a loop, and handle an empty result.");
    expect(made[0].note).toContain("Start it as a new job for this client");
    expect(made[1].note).toContain("wait for Lena's updated architecture");
    expect(routeIssue(db, id)).toEqual([]); // once only
    expect(listHandoffs(db, { to: "kai" })).toHaveLength(1);
  });

  it("the diagnosis schema keeps 'redesign' and 'fix it myself' apart", () => {
    const base = JSON.parse(diagnosis({}));
    expect(DiagnosisSchema.safeParse(base).success).toBe(true);
    expect(DiagnosisSchema.safeParse({ ...base, needsRedesign: true, redesignBrief: null }).success).toBe(false);
    expect(DiagnosisSchema.safeParse({ ...base, needsRedesign: true, redesignBrief: "Add a wait step between calls." }).success).toBe(true);
    const fixable = { ...base, canAutoFix: true, whyNotAutoFix: null, changes: [{ nodeName: "A", path: "parameters.x", newValue: 1, why: "w" }] };
    expect(DiagnosisSchema.safeParse({ ...fixable, needsRedesign: true, redesignBrief: "x" }).success).toBe(false);
    // A diagnosis saved before this field existed is still valid.
    const { needsRedesign: _a, redesignBrief: _b, ...old } = base;
    expect(DiagnosisSchema.parse(old)).toMatchObject({ needsRedesign: false, redesignBrief: null });
  });

  it("after a fix on a client's workflow, Priya is asked to update that client's guides; Omar's task closes", async () => {
    const db = openDb(":memory:");
    const o = office(db);
    await runCheck(db, fakeN8n(ALL, [ERR_WF_FAIL]), NOW);
    const id = byNode(db, "Email Owner").id;
    expect(listHandoffs(db, { status: "open" }).map((h) => h.to)).toEqual(["omar"]);

    updateIssue(db, id, { status: "resolved", resolved_how: "taught", diagnosis_json: diagnosis({ causeCategory: "credentials", fixSummary: "Reconnect the Gmail login." }) });
    const made = routeIssue(db, id);
    expect(made.map((h) => [h.to, h.kind])).toEqual([["priya", "update_guides"]]);
    expect(made[0].title).toBe("Update Bright Smile Dental's guides: Dental bookings errors");
    expect(made[0].note).toContain("- Reconnect the Gmail login.");
    expect(made[0].note).toContain(`projects/bright-smile-dental/${o.dental.job.id}/`);
    expect(listHandoffs(db, { to: "omar" })[0].status).toBe("done");
    expect(listHandoffs(db, { jobId: o.dental.job.id, status: "open" }).map((h) => h.to)).toEqual(["priya"]);
  });

  it("Priya gets the exact before/after when Hana applied the fix", () => {
    const db = openDb(":memory:");
    office(db);
    const issue = {
      id: "i1", workflow_id: "wf-dental", workflow_name: "Dental bookings", status: "resolved", resolved_how: "fixed_by_hana", category: "wrong_resource", node: "Save Booking", message: "Wrong tab.",
      diagnosis_json: diagnosis({ fixSummary: "Use the Bookings tab." }), context_json: null,
      fix_json: JSON.stringify({ diff: [{ nodeName: "Save Booking", path: "parameters.sheetName.value", before: "Sheet9", after: "Bookings", why: "w" }] }),
    } as any;
    const [task] = planHandoffs(issue, officeBuilds(db).get("wf-dental")!);
    expect(task.to).toBe("priya");
    expect(task.note).toContain('- "Save Booking": sheetName.value changed from "Sheet9" to "Bookings"');
    expect(task.note).toContain("applied by Hana after the owner approved");
  });

  it("no guides to update for a workflow the office did not build, or a problem that went away by itself", () => {
    const base = { id: "i", workflow_id: "wf-inbox", workflow_name: "Inbox cleaner", category: "quota", node: "Sort", message: "m", diagnosis_json: null, fix_json: null, context_json: null };
    expect(planHandoffs({ ...base, status: "resolved", resolved_how: "taught" } as any, null)).toEqual([]);
    const db = openDb(":memory:");
    office(db);
    expect(planHandoffs({ ...base, workflow_id: "wf-dental", status: "resolved", resolved_how: "recovered" } as any, officeBuilds(db).get("wf-dental")!)).toEqual([]);
    expect(planHandoffs({ ...base, status: "ignored", category: "credentials" } as any, null)).toEqual([]);
  });

  it("a task can be marked done and reopened", async () => {
    const db = openDb(":memory:");
    office(db);
    await runCheck(db, fakeN8n(ALL, [ERR_WF_FAIL]), NOW);
    const [task] = listHandoffs(db);
    expect(setHandoffDone(db, task.id, true)).toBe(true);
    expect(listHandoffs(db, { status: "open" })).toEqual([]);
    expect(hanaOverview(db).handoffs).toEqual([]);
    // Marked done stays done: the next check does not hand it over again.
    await runCheck(db, fakeN8n(ALL, [ERR_WF_FAIL]), NOW);
    expect(listHandoffs(db, { status: "open" })).toEqual([]);
    expect(setHandoffDone(db, task.id, false)).toBe(true);
    expect(setHandoffDone(db, "nope", true)).toBe(false);
  });
});

describe("Hana: lessons are tagged, not tied to a client", () => {
  it("a fix learned on one client's workflow is shown for another client's workflow with the same error type and step type", async () => {
    const db = openDb(":memory:");
    office(db);
    await runCheck(db, fakeN8n(ALL, [ERR_WF_FAIL]), NOW); // Bright Smile Dental: Gmail login expired
    const dentalIssue = byNode(db, "Email Owner");
    const lesson = addLesson(db, { signature: "credentials|n8n-nodes-base.gmail", workflow_id: dentalIssue.workflow_id, problem: dentalIssue.message, cause: "The Gmail login expired.", fix: "Reconnected Spot Gmail in Credentials.", how_fixed: "taught", workflow_name: dentalIssue.workflow_name });
    expect(lesson).toMatchObject({ error_type: "credentials", node_type: "n8n-nodes-base.gmail", client_name: "Bright Smile Dental" });

    // Harbor Legal later gets the same kind of problem on the same kind of step.
    const other = { id: "x", category: "credentials", node_type: "n8n-nodes-base.gmail", workflow_id: "wf-legal", lesson_id: null } as any;
    expect(lessonsFor(db, other).map((l) => [l.client_name, l.fix])).toEqual([["Bright Smile Dental", "Reconnected Spot Gmail in Credentials."]]);
    const view = issueView(db, { ...getIssue(db, dentalIssue.id)!, id: "other", workflow_id: "wf-legal", lesson_id: null });
    expect(view.pastLessons[0]).toMatchObject({ client: "Bright Smile Dental", errorType: "credentials", nodeType: "n8n-nodes-base.gmail", match: "same error and step type" });
    expect(view.client?.name).toBe("Harbor Legal");
  });

  it("falls back to the same error type on a different step type, marked as a weaker match", () => {
    const db = openDb(":memory:");
    addLesson(db, { signature: "credentials|n8n-nodes-base.gmail", problem: "p", cause: "c", fix: "Reconnected the login.", how_fixed: "taught", workflow_name: "A", client_name: "Client A" });
    addLesson(db, { signature: "credentials|n8n-nodes-base.slack", problem: "p", cause: "c", fix: "nothing", how_fixed: "recovered", workflow_name: "B" });
    addLesson(db, { signature: "unknown|n8n-nodes-base.gmail", problem: "p", cause: "c", fix: "f", how_fixed: "taught", workflow_name: "C" });
    const sheets = { category: "credentials", node_type: "n8n-nodes-base.googleSheets" };
    expect(lessonsFor(db, sheets)).toEqual([]); // exact tags only
    expect(relatedLessons(db, sheets).map((l) => l.fix)).toEqual(["Reconnected the login."]); // not the "recovered" one
    expect(relatedLessons(db, { category: "credentials", node_type: "n8n-nodes-base.gmail" })).toEqual([]); // exact matches are not repeated as related
    expect(relatedLessons(db, { category: "unknown", node_type: "n8n-nodes-base.slack" })).toEqual([]); // too vague to reuse
  });

  it("a lesson with no step type (a silent schedule) is tagged by error type alone", () => {
    const db = openDb(":memory:");
    expect(addLesson(db, { signature: "no_output|-", problem: "p", cause: "c", fix: "f", how_fixed: "taught", workflow_name: "W" })).toMatchObject({ error_type: "no_output", node_type: null, client_name: null });
  });
});
