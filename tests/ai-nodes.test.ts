import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_CREDENTIALS } from "@/config/test-run";
import { aiHttpCall } from "@/lib/ai-http";
import type { FinalMessage, ModelStreamer, StreamRequest } from "@/lib/agents/llm";
import { agentRolePrompt } from "@/lib/agents/runner";
import { buildInput, loadJobFiles } from "@/lib/agents/team";
import { createClient, createJob, getFlow, getJob, insertRun, listEvents, listMessages, listRuns, openDb, updateJob, type DB } from "@/lib/db";
import { auditWorkflows } from "@/lib/hana/audit";
import { listHandoffs, routeIssue, startRedesignJobWithBrief } from "@/lib/hana/handoffs";
import { hanaOverview } from "@/lib/hana/service";
import { listIssues, updateIssue, upsertIssues } from "@/lib/hana/store";
import { loadCatalog } from "@/lib/knowledge";
import type { N8nExecution, N8nWorkflow, N8nWorkflowInput } from "@/lib/n8n-client";
import { runPipeline, gateDecision, isRunning } from "@/lib/orchestrator";
import { RebuildError, rebuildWorkflow } from "@/lib/rebuild";
import { TEST_NOTE, judgeExecution, makeTestCopy, unsafeNodes } from "@/lib/test-run";
import { validateWorkflows } from "@/lib/validator";
import { SAMPLE_ARCHITECTURE, SAMPLE_BRIEF, SAMPLE_BUILD, SAMPLE_DOCS, SAMPLE_PROPOSAL, SAMPLE_QA_PASS, SAMPLE_REQUIREMENTS, SAMPLE_SECURITY, SAMPLE_WORKFLOW } from "./fixtures";

/**
 * The owner's rule of 2026-11-13: an AI step is built with n8n's own AI nodes
 * (a Basic LLM Chain or AI Agent with a chat model sub-node) and a saved AI
 * login, never with a raw HTTP Request to the model's API.
 * Kai is told so, Rosa's validator rejects the HTTP form, Hana advises on
 * workflows that already use it, and a finished job can be rebuilt.
 */

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-ai-"));
  process.env.PROJECTS_DIR = tmp;
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  delete process.env.PROJECTS_DIR;
});

const ME = "owner@example.com";
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
const node = (name: string, type: string, typeVersion: number, x: number, parameters: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  id: name.toLowerCase().replace(/\s+/g, "-"), name, type, typeVersion, position: [x, 0] as [number, number], parameters, ...extra,
});
const main = (to: string) => ({ main: [[{ node: to, type: "main", index: 0 }]] });

/** The cafe workflow as Kai first built it: Gemini called with an HTTP Request. */
const WITH_HTTP = {
  name: "Hana Test Cafe: question to Gemini reply",
  nodes: [
    node("Receive Cafe Question", "n8n-nodes-base.webhook", 2.2, 0, { httpMethod: "POST", path: "cafe-question" }),
    node("Ask Gemini for Reply", "n8n-nodes-base.httpRequest", 4.2, 220, { method: "POST", url: GEMINI_URL, authentication: "genericCredentialType", genericAuthType: "httpHeaderAuth" }, { onError: "continueErrorOutput" }),
    node("Log Exchange to Sheet", "n8n-nodes-base.googleSheets", 4.7, 440, { resource: "sheet", operation: "append" }, { credentials: { googleSheetsOAuth2Api: { id: "REPLACE_ME", name: "Google Sheets (client)" } } }),
    node("Note", "n8n-nodes-base.stickyNote", 1, 0, { content: "## Cafe questions" }),
  ],
  connections: { "Receive Cafe Question": main("Ask Gemini for Reply"), "Ask Gemini for Reply": main("Log Exchange to Sheet") },
  settings: { executionOrder: "v1" },
};
/** The same workflow built by the rule: a Basic LLM Chain with a Gemini chat model plugged into it. */
const WITH_AI_NODES = {
  ...WITH_HTTP,
  nodes: [
    WITH_HTTP.nodes[0],
    node("Ask Gemini for Reply", "@n8n/n8n-nodes-langchain.chainLlm", 1.9, 220, { promptType: "define", text: "={{ $json.question }}", messages: { messageValues: [{ type: "SystemMessagePromptTemplate", message: "Reply in at most 3 friendly sentences." }] } }, { onError: "continueErrorOutput" }),
    node("Gemini Chat Model", "@n8n/n8n-nodes-langchain.lmChatGoogleGemini", 1.2, 220, { options: {} }, { credentials: { googlePalmApi: { id: "REPLACE_ME", name: "Google Gemini(PaLM) Api account" } } }),
    WITH_HTTP.nodes[2],
    WITH_HTTP.nodes[3],
  ],
  connections: { ...WITH_HTTP.connections, "Gemini Chat Model": { ai_languageModel: [[{ node: "Ask Gemini for Reply", type: "ai_languageModel", index: 0 }]] } },
};

// ---------- fake model, as in the orchestrator tests ----------

let n = 0;
type Reply = { tool: string; input: unknown } | { throw: string };
function fakeModel(queues: Record<string, Reply[]>) {
  const requests: Array<StreamRequest & { tool: string }> = [];
  const streamer: ModelStreamer = {
    async stream(req) {
      const tool = req.tools[0]?.name ?? "chat";
      requests.push({ ...structuredClone({ ...req, signal: undefined }), tool });
      const r = queues[tool]?.shift();
      if (!r) throw new Error(`fake model: nothing queued for ${tool}`);
      if ("throw" in r) throw new Error(r.throw);
      return {
        id: `msg_${++n}`, type: "message", role: "assistant", model: req.model,
        content: [{ type: "tool_use", id: `toolu_${++n}`, name: r.tool, input: r.input }],
        stop_reason: "tool_use", stop_sequence: null,
        usage: { input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      } as unknown as FinalMessage;
    },
  };
  return { streamer, requests };
}
const out = (tool: string, input: unknown): Reply => ({ tool, input });
const build = (workflow: unknown) => ({ ...SAMPLE_BUILD, workflow, credentialPlaceholders: [] });

/** A job taken through the whole pipeline with the given build, so it is "done". */
async function finishedJob(db: DB, firstBuild: unknown) {
  const client = createClient(db, "Hana Test Cafe");
  const job = createJob(db, client.id, SAMPLE_BRIEF.jobTitle);
  insertRun(db, { job_id: job.id, agent_id: "maya", status: "done", output_json: JSON.stringify(SAMPLE_BRIEF), finished_at: new Date().toISOString() });
  updateJob(db, job.id, { stage: "requirements", status: "active" });
  const m = fakeModel({
    submit_requirements: [out("submit_requirements", SAMPLE_REQUIREMENTS)], submit_architecture: [out("submit_architecture", SAMPLE_ARCHITECTURE)],
    submit_workflow: [out("submit_workflow", firstBuild)], submit_qa: [out("submit_qa", SAMPLE_QA_PASS)], submit_security: [out("submit_security", SAMPLE_SECURITY)],
    submit_docs: [out("submit_docs", SAMPLE_DOCS)], submit_proposal: [out("submit_proposal", SAMPLE_PROPOSAL)],
  });
  await runPipeline(db, job.id, m.streamer);
  gateDecision(db, job.id, m.streamer, { action: "approve" });
  for (let i = 0; i < 400 && isRunning(job.id); i++) await new Promise((r) => setTimeout(r, 5));
  expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });
  return { job, client, dir: path.join(tmp, client.slug, job.id) };
}

// ====================================================================

describe("AI rule: recognising a raw HTTP call to an AI model", () => {
  const http = (url: string, method = "POST") => ({ type: "n8n-nodes-base.httpRequest", parameters: { method, url } });

  it("knows the model providers by their address, and OpenAI-compatible services by the shape of the call", () => {
    expect(aiHttpCall(http(GEMINI_URL))).toBe("generativelanguage.googleapis.com");
    expect(aiHttpCall(http("https://api.openai.com/v1/chat/completions"))).toBe("api.openai.com");
    expect(aiHttpCall(http("=https://api.anthropic.com/v1/messages"))).toBe("api.anthropic.com");
    expect(aiHttpCall(http("https://my-company.openai.azure.com/openai/deployments/gpt/chat/completions?api-version=1"))).toBe("my-company.openai.azure.com");
    expect(aiHttpCall(http("http://localhost:11434/v1/chat/completions"))).toBe("localhost:11434");
    expect(aiHttpCall(http("=https://{{ $json.region }}-aiplatform.googleapis.com/v1/projects/p/models/gemini:generateContent"))).not.toBeNull();
  });

  it("leaves ordinary HTTP calls and other nodes alone", () => {
    for (const url of ["https://slack.com/api/chat.postMessage", "https://api.stripe.com/v1/charges", "https://sheets.googleapis.com/v4/spreadsheets/abc", "https://api.typeform.com/forms/abc/responses", "https://example.com/messages", ""]) {
      expect(aiHttpCall(http(url)), url).toBeNull();
    }
    expect(aiHttpCall({ type: "@n8n/n8n-nodes-langchain.lmChatGoogleGemini", parameters: { url: GEMINI_URL } })).toBeNull();
  });
});

describe("AI rule: Rosa's validator", () => {
  it("fails a build that calls an AI model with an HTTP Request, and says what to use instead", () => {
    const r = validateWorkflows({ workflow: WITH_HTTP }, loadCatalog());
    expect(r.ok).toBe(false);
    const check = r.checks.find((c) => c.id === "ai_nodes")!;
    expect(check).toMatchObject({ label: "AI steps use n8n's built-in AI nodes, not an HTTP Request", passed: false });
    expect(check.details).toEqual([
      'Node "Ask Gemini for Reply" calls an AI model (generativelanguage.googleapis.com) with an HTTP Request. Use n8n\'s built-in AI nodes instead: a Basic LLM Chain (or an AI Agent) with a chat model sub-node, for example Google Gemini Chat Model, and the owner\'s saved AI login. Keep the node\'s name for the AI step, and make the steps after it read the answer from that step\'s output.',
    ]);
    // It is the only check that fails: nothing else about the build was wrong.
    expect(r.checks.filter((c) => !c.passed).map((c) => c.id)).toEqual(["ai_nodes"]);
  });

  it("passes the same workflow built with a Basic LLM Chain and a Gemini chat model (both are in the catalog, read from the owner's n8n)", () => {
    const r = validateWorkflows({ workflow: WITH_AI_NODES }, loadCatalog());
    expect(r.checks.filter((c) => !c.passed)).toEqual([]);
    expect(r.ok).toBe(true);
    const catalog = Object.fromEntries(loadCatalog().map((c) => [c.type, c]));
    expect(catalog["@n8n/n8n-nodes-langchain.chainLlm"]).toMatchObject({ displayName: "Basic LLM Chain", typeVersion: 1.9, isTrigger: false });
    expect(catalog["@n8n/n8n-nodes-langchain.lmChatGoogleGemini"]).toMatchObject({ displayName: "Google Gemini Chat Model", typeVersion: 1.2, isTrigger: false });
  });

  it("checks the error workflow too, and does not mind an ordinary HTTP Request", () => {
    const errorWorkflow = { name: "Errors", nodes: [node("On Error", "n8n-nodes-base.errorTrigger", 1, 0), node("Summarise", "n8n-nodes-base.httpRequest", 4.2, 220, { method: "POST", url: "https://api.openai.com/v1/chat/completions" })], connections: { "On Error": main("Summarise") }, settings: {} };
    const r = validateWorkflows({ workflow: WITH_AI_NODES, errorWorkflow }, loadCatalog());
    expect(r.checks.find((c) => c.id === "ai_nodes")!.details[0]).toContain('[error workflow] Node "Summarise" calls an AI model (api.openai.com)');
    const plain = { ...WITH_HTTP, nodes: WITH_HTTP.nodes.map((x) => (x.name === "Ask Gemini for Reply" ? { ...x, parameters: { method: "POST", url: "https://api.stripe.com/v1/charges" } } : x)) };
    expect(validateWorkflows({ workflow: plain }, loadCatalog()).checks.find((c) => c.id === "ai_nodes")!.passed).toBe(true);
  });
});

describe("AI rule: Kai", () => {
  it("his rules say it, including what to do when the plan says HTTP Request", () => {
    const rules = agentRolePrompt("kai");
    expect(rules).toContain("always use n8n's built-in AI nodes, never an HTTP Request to the model's API");
    expect(rules).toContain("This holds even if Lena's plan says HTTP Request for that step");
    expect(rules).toContain("@n8n/n8n-nodes-langchain.chainLlm");
    expect(rules).toContain('"ai_languageModel"');
    expect(rules).toContain("Its answer is `$json.text`");
  });

  it("for a plan with an AI step he is given the AI nodes' real definitions and the owner's saved AI login by name", () => {
    const db = openDb(":memory:");
    const client = createClient(db, "Hana Test Cafe");
    const job = createJob(db, client.id, "Cafe questions");
    const plan = {
      ...SAMPLE_ARCHITECTURE,
      steps: [
        { ...SAMPLE_ARCHITECTURE.steps[0], name: "Receive Cafe Question", nodeType: "n8n-nodes-base.webhook" },
        { ...SAMPLE_ARCHITECTURE.steps[1], name: "Ask Gemini for Reply", nodeType: "n8n-nodes-base.httpRequest", purpose: `Gets a short reply from Google Gemini. Method POST. URL: ${GEMINI_URL}` },
      ],
    };
    insertRun(db, { job_id: job.id, agent_id: "maya", status: "done", output_json: JSON.stringify(SAMPLE_BRIEF) });
    insertRun(db, { job_id: job.id, agent_id: "arjun", status: "done", output_json: JSON.stringify(SAMPLE_REQUIREMENTS) });
    insertRun(db, { job_id: job.id, agent_id: "lena", status: "done", output_json: JSON.stringify(plan) });
    const input = buildInput(db, "kai", loadJobFiles(db, job.id));
    expect(input).toContain("The owner's saved AI logins in n8n (use these exact credential types and names on the chat model node)");
    expect(input).toContain('"credentials": { "googlePalmApi": { "id": "REPLACE_ME", "name": "Google Gemini(PaLM) Api account" } }');
    expect(input).toContain("# @n8n/n8n-nodes-langchain.chainLlm");
    expect(input).toContain("# @n8n/n8n-nodes-langchain.lmChatGoogleGemini");
    expect(input).toContain("export interface LcChainLlmV19Params");

    // A plan with no AI in it is not given any of that.
    insertRun(db, { job_id: job.id, agent_id: "lena", status: "done", output_json: JSON.stringify(SAMPLE_ARCHITECTURE), started_at: new Date(Date.now() + 1000).toISOString() });
    const plain = buildInput(db, "kai", loadJobFiles(db, job.id));
    expect(plain).not.toContain("saved AI logins");
    expect(plain).not.toContain("LcChainLlmV19Params");
  });
});

describe("AI rule: Lena", () => {
  const rules = agentRolePrompt("lena");

  it("her rules say it too, so the plan names the AI nodes and Kai has nothing to replace", () => {
    expect(rules).toContain("always plan n8n's built-in AI nodes, never an HTTP Request to the model's API");
    expect(rules).toContain("The chat model is its own entry in the node-by-node plan");
    expect(rules).toContain("Never plan a Header Auth login for an AI model");
    expect(rules).toContain("do not fall back to an HTTP Request");
  });

  it("every AI node type her rules name is in the catalog (her plan is rejected otherwise)", () => {
    const named = [...new Set(rules.match(/@n8n\/n8n-nodes-langchain\.\w+/g) ?? [])];
    expect(named).toEqual(expect.arrayContaining(["@n8n/n8n-nodes-langchain.chainLlm", "@n8n/n8n-nodes-langchain.agent", "@n8n/n8n-nodes-langchain.lmChatGoogleGemini"]));
    const catalog = new Set(loadCatalog().map((n) => n.type));
    for (const type of named) expect(catalog.has(type), type).toBe(true);
  });
});

describe("AI rule: the [TEST] copy can now run the AI step", () => {
  const LOGINS = [
    { id: "c-gem", name: "Google Gemini(PaLM) Api account", type: "googlePalmApi" },
    { id: "c-sheets", name: "Google Sheets account", type: "googleSheetsOAuth2Api" },
  ];

  it("the owner's Gemini login is attached by name and nothing on the AI path is switched off", () => {
    expect(TEST_CREDENTIALS.find((c) => c.credentialType === "googlePalmApi")).toEqual({ nodeTypes: ["@n8n/n8n-nodes-langchain.lmChatGoogleGemini"], credentialType: "googlePalmApi", name: "Google Gemini(PaLM) Api account" });
    const copy = makeTestCopy(WITH_AI_NODES as N8nWorkflowInput, ME, "abc123", { credentials: LOGINS });
    const byName = Object.fromEntries(copy.workflow.nodes.map((x) => [String(x.name), x as { disabled?: boolean; credentials?: unknown }]));
    expect(byName["Gemini Chat Model"].credentials).toEqual({ googlePalmApi: { id: "c-gem", name: "Google Gemini(PaLM) Api account" } });
    expect(byName["Gemini Chat Model"].disabled).not.toBe(true);
    expect(byName["Ask Gemini for Reply"].disabled).not.toBe(true);
    expect(copy.switchedOff).toEqual([]);
    expect(copy.changes).toContain('Your credential "Google Gemini(PaLM) Api account" attached to: Gemini Chat Model.');
    expect(unsafeNodes(copy.workflow, ME)).toEqual([]);

    // The old build: the same copy switches the HTTP call off, which is why its happy path could never pass.
    const old = makeTestCopy(WITH_HTTP as N8nWorkflowInput, ME, "abc123", { credentials: LOGINS });
    expect(old.switchedOff).toEqual(["Ask Gemini for Reply"]);
  });

  it("a happy-path run counts the chat model as having run, although its answer is not on the main output", () => {
    const ex = {
      id: "90", status: "success", mode: "manual", startedAt: new Date().toISOString(),
      data: { resultData: { runData: {
        "Receive Cafe Question": [{ data: { main: [[{ json: { body: { question: "Open on Sunday?" } } }]] } }],
        "Gemini Chat Model": [{ data: { ai_languageModel: [[{ json: { response: { generations: [[{ text: "Yes, from 8 am." }]] } } }]] } }],
        "Ask Gemini for Reply": [{ data: { main: [[{ json: { text: "Yes, from 8 am." } }]] } }],
        "Log Exchange to Sheet": [{ data: { main: [[{ json: { Reply: "Yes, from 8 am." } }]] } }],
      } } },
    } as unknown as N8nExecution;
    const expectRun = { happyPath: true, mustRun: ["Gemini Chat Model", "Ask Gemini for Reply", "Log Exchange to Sheet"], rowNodes: [], rowValues: [] };
    expect(judgeExecution("happy-path.json", ex, undefined, expectRun)).toMatchObject({ status: "pass" });
    // Still strict: a step that did not run at all is a fail.
    const skipped = structuredClone(ex);
    delete (skipped.data!.resultData!.runData as Record<string, unknown>)["Gemini Chat Model"];
    expect(judgeExecution("happy-path.json", skipped, undefined, expectRun)).toMatchObject({ status: "fail", failedNode: "Gemini Chat Model" });
  });
});

describe("Test copy of a workflow that is already a [TEST] copy (Hana fixing one)", () => {
  const LOGINS = [
    { id: "c-gem", name: "Google Gemini(PaLM) Api account", type: "googlePalmApi" },
    { id: "c-sheets", name: "Google Sheets account", type: "googleSheetsOAuth2Api" },
  ];
  const SHEET = { id: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abc", tab: "TEST hana-test-cafe b7f4" };
  const withColumns = { ...WITH_AI_NODES, nodes: WITH_AI_NODES.nodes.map((x) => (x.name === "Log Exchange to Sheet" ? { ...x, parameters: { resource: "sheet", operation: "append", columns: { mappingMode: "defineBelow", value: { Date: "={{ $json.date }}", Reply: "={{ $json.reply }}" } } } } : x)) };
  const ids = (wf: N8nWorkflowInput) => wf.nodes.map((x) => String(x.id));
  const names = (wf: N8nWorkflowInput) => wf.nodes.map((x) => String(x.name));
  const setup = (wf: N8nWorkflowInput) => names(wf).filter((x) => x.startsWith("[TEST setup]"));

  it("the helper nodes are added once, not twice: no duplicate node ids or names (n8n answered HTTP 400 to that)", () => {
    // Rosa's [TEST] copy of the job: it has the nine helper nodes.
    const first = makeTestCopy(withColumns as N8nWorkflowInput, ME, "aaa111", { sheet: SHEET, credentials: LOGINS });
    expect(setup(first.workflow)).toHaveLength(9);

    // Hana makes a test copy of that copy to try a fix. Before the fix this had every helper node twice.
    const second = makeTestCopy(first.workflow, ME, "bbb222", { sheet: { ...SHEET, tab: "TEST hana 2d82" }, credentials: LOGINS, liveWorkflow: true });
    expect(setup(second.workflow)).toHaveLength(9);
    expect(new Set(ids(second.workflow)).size).toBe(ids(second.workflow).length);
    expect(new Set(names(second.workflow)).size).toBe(names(second.workflow).length);
    expect(second.workflow.nodes).toHaveLength(first.workflow.nodes.length);

    // The helpers belong to the NEW copy: its own tab, hanging off the trigger exactly once.
    const helper = second.workflow.nodes.find((x) => x.name === "[TEST setup] Create test tab") as { parameters: { title: string } };
    expect(helper.parameters.title).toBe("TEST hana 2d82");
    const fromTrigger = (second.workflow.connections["Receive Cafe Question"] as { main: Array<Array<{ node: string }>> }).main[0].map((t) => t.node);
    expect(fromTrigger).toEqual(["[TEST setup] Create test tab", "Ask Gemini for Reply"]);
    // Every connection points at a node that exists.
    const all = new Set(names(second.workflow));
    for (const [from, outs] of Object.entries(second.workflow.connections as Record<string, Record<string, Array<Array<{ node: string }> | null>>>)) {
      expect(all.has(from), from).toBe(true);
      for (const branches of Object.values(outs)) for (const branch of branches) for (const t of branch ?? []) expect(all.has(t.node), t.node).toBe(true);
    }
    // The workflow's own steps are untouched, and the AI step still runs with its login.
    expect(names(second.workflow).filter((x) => !x.startsWith("[TEST setup]") && x !== TEST_NOTE).sort()).toEqual(names(withColumns as N8nWorkflowInput).sort());
    expect(second.switchedOff).toEqual([]);
    expect(validateWorkflows({ workflow: second.workflow }, loadCatalog()).checks.filter((c) => !c.passed && ["unique_names", "connections"].includes(c.id))).toEqual([]);
  });

  it("a copy with no test sheet drops the old helper nodes and adds none; a normal build is unchanged by this", () => {
    const first = makeTestCopy(withColumns as N8nWorkflowInput, ME, "aaa111", { sheet: SHEET, credentials: LOGINS });
    const bare = makeTestCopy(first.workflow, ME, "ccc333", { credentials: LOGINS, liveWorkflow: true });
    expect(setup(bare.workflow)).toEqual([]);
    expect((bare.workflow.connections["Receive Cafe Question"] as { main: Array<Array<{ node: string }>> }).main[0].map((t) => t.node)).toEqual(["Ask Gemini for Reply"]);
    const again = makeTestCopy(withColumns as N8nWorkflowInput, ME, "aaa111", { sheet: SHEET, credentials: LOGINS });
    expect(again.workflow).toEqual(first.workflow);
  });
});

describe("Default Gemini model", () => {
  it("Kai and Lena are both told to use models/gemini-3.8-flash unless the owner names another", () => {
    const kai = agentRolePrompt("kai");
    const lena = agentRolePrompt("lena");
    expect(kai).toContain("for Google Gemini use `models/gemini-3.8-flash` (the office's default), unless the owner's instructions name another model");
    expect(kai).toContain("Do not copy an older Gemini model name from the plan");
    expect(lena).toContain("When a step uses Google Gemini, name the model `models/gemini-3.8-flash` (the office's default), unless the owner asked for another one");
    for (const rules of [kai, lena]) expect(rules).not.toMatch(/gemini-2\.|gemini-1\./);
  });
});

describe("AI rule: Hana's advice", () => {
  const NOW = new Date("2026-11-13T10:00:00.000Z");
  const asN8n = (id: string, wf: typeof WITH_HTTP, live = false): N8nWorkflow => ({ id, activeVersionId: live ? "v1" : null, versionId: "v1", isArchived: false, ...wf } as unknown as N8nWorkflow);

  it("is a blue card for a workflow that calls an AI model with an HTTP Request, even a switched-on one; none for the AI nodes", () => {
    const [advice] = auditWorkflows({ workflows: [asN8n("old", WITH_HTTP, true)], now: NOW }).filter((i) => i.kind === "ai_http");
    expect(advice).toMatchObject({ severity: "blue", node: "Ask Gemini for Reply", category: "setup", count: 1 });
    expect(advice.message).toContain('The step "Ask Gemini for Reply" calls an AI model (generativelanguage.googleapis.com) with a plain HTTP Request.');
    expect(advice.message).toContain("so it can never be test-run");
    expect(advice.message).toContain("Use n8n's built-in AI nodes instead: a Basic LLM Chain (or an AI Agent) with a chat model sub-node");
    expect(auditWorkflows({ workflows: [asN8n("new", WITH_AI_NODES, true)], now: NOW }).filter((i) => i.kind === "ai_http")).toEqual([]);
  });
});

describe("AI rule: rebuilding a finished job", () => {
  it("Kai rebuilds, Rosa's automatic check sends the HTTP form back to him, and the second build passes; the job stays done", async () => {
    const db = openDb(":memory:");
    const { job, dir } = await finishedJob(db, build(SAMPLE_WORKFLOW));
    const before = getJob(db, job.id)!.cost_usd;
    // Round 1: Kai still uses an HTTP Request. Round 2: he uses the AI nodes.
    const m = fakeModel({ submit_workflow: [out("submit_workflow", build(WITH_HTTP)), out("submit_workflow", build(WITH_AI_NODES))], submit_qa: [out("submit_qa", SAMPLE_QA_PASS)] });
    const r = await rebuildWorkflow(db, job.id, m.streamer, { notes: { kai: "Use the built-in AI nodes.", rosa: "The HTTP step is replaced on purpose." } });

    expect(r).toMatchObject({ ok: true, rounds: 2 });
    expect(m.requests.map((q) => q.tool)).toEqual(["submit_workflow", "submit_workflow", "submit_qa"]); // no paid review of the build that failed the automatic check
    const second = String((m.requests[1].messages[0] as { content: unknown }).content);
    expect(second).toContain("calls an AI model (generativelanguage.googleapis.com) with an HTTP Request");
    expect(second).toContain("Use the built-in AI nodes."); // the owner's instruction reaches Kai
    expect(String((m.requests[2].messages[0] as { content: unknown }).content)).toContain("The HTTP step is replaced on purpose.");

    const saved = JSON.parse(fs.readFileSync(path.join(dir, "workflow.json"), "utf8")) as { nodes: Array<{ type: string }> };
    expect(saved.nodes.map((x) => x.type)).toContain("@n8n/n8n-nodes-langchain.chainLlm");
    expect(saved.nodes.map((x) => x.type)).not.toContain("n8n-nodes-base.httpRequest");
    // A tool beside the pipeline: the job is still done, at the same stage, and only Kai and Rosa ran.
    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });
    expect(getJob(db, job.id)!.cost_usd).toBeGreaterThan(before);
    expect(r.costUsd).toBeCloseTo(getJob(db, job.id)!.cost_usd - before, 4);
    expect(getFlow(db, job.id).notes).toMatchObject({ kai: ["Use the built-in AI nodes."], rosa: ["The HTTP step is replaced on purpose."] });
    expect(listEvents(db, job.id).at(-1)!.message).toContain("Rebuilt and passed QA in round 2");
    expect(listRuns(db, job.id).filter((x) => ["omar", "priya", "leo"].includes(x.agent_id))).toHaveLength(3); // not redone
  });

  it("refuses a job that is not finished, and reports a rebuild that never passes", async () => {
    const db = openDb(":memory:");
    const client = createClient(db, "Draft Co");
    const draft = createJob(db, client.id, "Draft");
    await expect(rebuildWorkflow(db, draft.id, fakeModel({}).streamer)).rejects.toThrow(RebuildError);
    await expect(rebuildWorkflow(db, "nope", fakeModel({}).streamer)).rejects.toThrow(/not found/);

    const { job } = await finishedJob(db, build(SAMPLE_WORKFLOW));
    const stubborn = fakeModel({ submit_workflow: [1, 2, 3].map(() => out("submit_workflow", build(WITH_HTTP))) });
    const r = await rebuildWorkflow(db, job.id, stubborn.streamer);
    expect(r).toMatchObject({ ok: false, rounds: 3 });
    expect(r.summary).toContain("calls an AI model (generativelanguage.googleapis.com) with an HTTP Request");
    expect(stubborn.requests.map((q) => q.tool)).toEqual(["submit_workflow", "submit_workflow", "submit_workflow"]); // Rosa's paid review never ran
    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });
  });
});

describe("Start redesign job: the brief goes into the new job's chat", () => {
  const REDESIGN = JSON.stringify({ cause: "It calls the AI once per email.", causeCategory: "quota", canAutoFix: false, whyNotAutoFix: "The plan allows 20 calls a day.", fixSummary: "Batch the emails.", needsRedesign: true, redesignBrief: "Sort the emails in one batch every hour instead of one call per email." });
  function setUp() {
    const db = openDb(":memory:");
    const client = createClient(db, "Harbor Legal");
    upsertIssues(db, [{ fingerprint: "wf-inbox|failed|Sort|quota|x", workflowId: "wf-inbox", workflowName: "Inbox sorter", kind: "failed", severity: "red", category: "quota", node: "Sort", nodeType: null, errorRaw: "429", message: "limit reached", executionId: "1", at: new Date().toISOString() }]);
    const issue = listIssues(db)[0];
    updateIssue(db, issue.id, { diagnosis_json: REDESIGN });
    db.prepare("UPDATE hana_issues SET context_json = ? WHERE id = ?").run(null, issue.id);
    routeIssue(db, issue.id);
    return { db, client, lena: listHandoffs(db, { to: "lena" })[0], kai: listHandoffs(db, { to: "kai" })[0] };
  }

  it("Maya gets the brief as the owner's first message and answers it; the button in Kai's list opens the same job without sending it again", async () => {
    const { db, lena, kai } = setUp();
    const m = fakeModel({ ask_questions: [out("ask_questions", { questions: ["Which inbox is it?", "How many emails a day?"] })] });
    const started = await startRedesignJobWithBrief(db, lena.id, m.streamer);
    expect(started).toMatchObject({ existed: false, briefSent: true, note: null, title: "Redesign: Inbox sorter" });

    const chat = listMessages(db, started.jobId, "maya");
    expect(chat.map((x) => x.role)).toEqual(["user", "assistant"]);
    expect(chat[0].content).toBe(started.brief);
    expect(chat[0].content).toContain('This is a redesign of a workflow that is already running in n8n: "Inbox sorter"');
    expect(chat[0].content).toContain("Sort the emails in one batch every hour");
    // One ordinary Maya turn: the job waits for the owner's answers at intake, with a few cents on it.
    expect(getJob(db, started.jobId)).toMatchObject({ stage: "intake", status: "waiting" });
    expect(getJob(db, started.jobId)!.cost_usd).toBeGreaterThan(0);
    expect(m.requests).toHaveLength(1);

    const again = await startRedesignJobWithBrief(db, kai.id, m.streamer);
    expect(again).toMatchObject({ jobId: started.jobId, existed: true, briefSent: true });
    expect(m.requests).toHaveLength(1);
    expect(listMessages(db, started.jobId, "maya")).toHaveLength(2);
    // Both lists (Lena's and Kai's) now show the job as started.
    expect(hanaOverview(db).handoffs.filter((h) => h.to === "lena" || h.to === "kai").map((h) => h.newJobId)).toEqual([started.jobId, started.jobId]);
  });

  it("if Maya can't be reached the job still exists, the owner is told, and the next press tries again", async () => {
    const { db, lena } = setUp();
    const down = fakeModel({ ask_questions: [{ throw: "connection reset" }] });
    const started = await startRedesignJobWithBrief(db, lena.id, down.streamer);
    expect(started.briefSent).toBe(false);
    expect(started.note).toContain("The job was created, but the brief could not be given to Maya");
    expect(getJob(db, started.jobId)).toBeTruthy();
  });
});
