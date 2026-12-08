import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FinalMessage, ModelStreamer, StreamRequest } from "@/lib/agents/llm";
import { loadJobFiles } from "@/lib/agents/team";
import { createClient, createJob, getFlow, getJob, insertRun, listEvents, listRuns, openDb, updateJob, type DB } from "@/lib/db";
import { MCP_TOOLS } from "@/lib/n8n-mcp";
import { gateDecision, isRunning, runPipeline } from "@/lib/orchestrator";
import { gatherKaiFacts, handoverTools, useHandoverTools } from "@/lib/handover/run";
import { rebuildWorkflow } from "@/lib/rebuild";
import { SAMPLE_ARCHITECTURE, SAMPLE_BRIEF, SAMPLE_BUILD, SAMPLE_DOCS, SAMPLE_PROPOSAL, SAMPLE_QA_FAIL, SAMPLE_QA_PASS, SAMPLE_REQUIREMENTS, SAMPLE_SECURITY } from "./fixtures";
import { BROKEN_BUILD, LOGINS, fakeN8n, fixedBuild } from "./handover-fixtures";

/**
 * Kai's check of every step inside the build step of the pipeline (and the
 * rebuild tool): where it runs, what goes back to Kai, what the owner is left
 * with, and that it can never stop a job.
 */

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-handover-"));
  process.env.PROJECTS_DIR = tmp;
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  delete process.env.PROJECTS_DIR;
});
afterEach(() => useHandoverTools(undefined));

let n = 0;
type Reply = { tool: string; input: unknown };
function fakeModel(queues: Record<string, Reply[]>) {
  const requests: Array<StreamRequest & { tool: string }> = [];
  const streamer: ModelStreamer = {
    async stream(req) {
      const tool = req.tools[0]?.name ?? "chat";
      requests.push({ ...structuredClone({ ...req, signal: undefined }), tool });
      const r = queues[tool]?.shift();
      if (!r) throw new Error(`fake model: nothing queued for ${tool}`);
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
const team = (builds: unknown[], qa: unknown[] = [SAMPLE_QA_PASS]) => ({
  submit_requirements: [out("submit_requirements", SAMPLE_REQUIREMENTS)],
  submit_architecture: [out("submit_architecture", SAMPLE_ARCHITECTURE)],
  submit_workflow: builds.map((b) => out("submit_workflow", b)),
  submit_qa: qa.map((q) => out("submit_qa", q)),
  submit_security: [out("submit_security", SAMPLE_SECURITY)],
  submit_docs: [out("submit_docs", SAMPLE_DOCS)],
  submit_proposal: [out("submit_proposal", SAMPLE_PROPOSAL)],
});

function approvedJob(db: DB) {
  const client = createClient(db, `Check Cafe ${++n}`);
  const job = createJob(db, client.id, SAMPLE_BRIEF.jobTitle);
  insertRun(db, { job_id: job.id, agent_id: "maya", status: "done", output_json: JSON.stringify(SAMPLE_BRIEF), finished_at: new Date().toISOString() });
  updateJob(db, job.id, { stage: "requirements", status: "active" });
  return { job, dir: path.join(tmp, client.slug, job.id) };
}
async function finish(db: DB, jobId: string, m: ReturnType<typeof fakeModel>) {
  await runPipeline(db, jobId, m.streamer);
  gateDecision(db, jobId, m.streamer, { action: "approve" });
  for (let i = 0; i < 600 && isRunning(jobId); i++) await new Promise((r) => setTimeout(r, 5));
  expect(isRunning(jobId)).toBe(false);
}
const inputs = (m: ReturnType<typeof fakeModel>, tool: string) => m.requests.filter((r) => r.tool === tool).map((r) => String(r.messages[0].content));
const kaiRuns = (db: DB, jobId: string) => listRuns(db, jobId).filter((r) => r.agent_id === "kai").reverse();

describe("the build step with Kai's check, and n8n to ask", () => {
  it("sends what the check found back to Kai with the real lists, checks again, and only then lets Rosa review", async () => {
    const db = openDb(":memory:");
    const { job, dir } = approvedJob(db);
    const n8n = fakeN8n();
    useHandoverTools(n8n.tools);
    const m = fakeModel(team([BROKEN_BUILD, fixedBuild()]));
    await finish(db, job.id, m);

    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });
    // Kai built, was sent back once, and Rosa reviewed once: no QA round was spent on it.
    expect(m.requests.map((r) => r.tool).slice(2, 5)).toEqual(["submit_workflow", "submit_workflow", "submit_qa"]);
    expect(getFlow(db, job.id).qaLoops).toBe(0);

    // The second pass: findings, real lists, the build they are about, and the job details in the client's words.
    const [first, fill] = inputs(m, "submit_workflow");
    expect(fill).toContain("Your check of every step found these. Fix each one and change nothing else");
    expect(fill).toContain('- "Leads" (value "ds-leads-1")');
    expect(fill).toContain('"Slack account" (type slackOAuth2Api, id cred-slack)');
    expect(fill).toContain("your previous workflow.json");
    expect(fill).toContain("brief.json (the job details in the client's own words");
    // The build Kai gets back already carries what the check settled by itself.
    expect(fill).toContain('"id": "cred-notion"');
    expect(fill).not.toContain("QA round");
    expect(first).not.toContain("Your check of every step");

    // Both times Kai was told the owner's real saved logins.
    for (const text of [first, fill]) {
      expect(text).toContain("The owner's saved logins in n8n, read just now");
      expect(text).toContain('- "credentials": { "slackOAuth2Api": { "id": "cred-slack", "name": "Slack account" } }');
    }

    // What the job remembers, and what the owner finds in the job's folder.
    const h = getFlow(db, job.id).handover!;
    expect(h).toMatchObject({ pending: false, passes: 1, live: true, steps: 4 });
    expect(h.owner).toHaveLength(1);
    expect(h.owner![0]).toContain("REPLACE_WITH_EVENT_SLUG");
    const list = fs.readFileSync(path.join(dir, "you-must-do-this.md"), "utf8");
    expect(list).toContain("# You must do this: Sample: bookings to Notion and Slack");
    expect(list).toContain('1. The step "Only Discovery Calls"');
    expect(fs.readFileSync(path.join(dir, "build-notes.md"), "utf8")).toContain("## Kai's check of every step");
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "workflow.json"), "utf8"));
    expect(saved.nodes.find((x: { name: string }) => x.name === "Post New Lead").credentials).toEqual({ slackOAuth2Api: { id: "cred-slack", name: "Slack account" } });

    // The history shows each step: build, check, fill, check.
    expect(kaiRuns(db, job.id).map((r) => r.summary)).toEqual([
      BROKEN_BUILD.summary,
      "Checked all 4 steps: 3 things to fill in from your n8n. Filling them in now.",
      "Filled in the real Notion data source and the owner's Slack login.",
      'Checked all 4 steps against your n8n: 4 values confirmed or filled in. 1 thing is on your "You must do this" list.',
    ]);
    expect(kaiRuns(db, job.id).every((r) => r.status === "done")).toBe(true);
    expect(listEvents(db, job.id).filter((e) => e.type === "check")).toHaveLength(2);
    // The newest build is still a build, whoever wrote the last row.
    expect(loadJobFiles(db, job.id).build!.workflow.nodes).toHaveLength(5);

    // Rosa is told what was already checked and what is on the owner's list.
    const [rosa] = inputs(m, "submit_qa");
    expect(rosa).toContain("Kai's check of every step (already done in code; do not raise these again)");
    expect(rosa).toContain("4 steps were checked against the owner's real n8n");
    expect(rosa).toContain("REPLACE_WITH_EVENT_SLUG");
  });

  it("sends Kai back at most twice, then goes on with what is left on the owner's list", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    useHandoverTools(fakeN8n().tools);
    // Kai never fixes it.
    const m = fakeModel(team([BROKEN_BUILD, BROKEN_BUILD, BROKEN_BUILD]));
    await finish(db, job.id, m);

    expect(m.requests.filter((r) => r.tool === "submit_workflow")).toHaveLength(3); // the build and two passes
    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });
    const h = getFlow(db, job.id).handover!;
    expect(h.passes).toBe(2);
    // What Kai did not settle is now the owner's, with the clicks.
    expect(h.owner!.some((o) => o.includes('"Post New Lead"') && o.includes('choose "Slack account"'))).toBe(true);
    expect(h.owner!.some((o) => o.includes('"dataSourceId" is not chosen'))).toBe(true);
  });

  it("checks again after Rosa sent the build back, with a fresh count of passes", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    useHandoverTools(fakeN8n().tools);
    const m = fakeModel(team([fixedBuild(), fixedBuild()], [SAMPLE_QA_FAIL, SAMPLE_QA_PASS]));
    await finish(db, job.id, m);

    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });
    expect(m.requests.map((r) => r.tool).slice(2, 6)).toEqual(["submit_workflow", "submit_qa", "submit_workflow", "submit_qa"]);
    expect(listEvents(db, job.id).filter((e) => e.type === "check")).toHaveLength(2);
    expect(getFlow(db, job.id).handover).toMatchObject({ pending: false, passes: 0 });
    // Rosa's fixes still reach Kai in round 2.
    expect(inputs(m, "submit_workflow")[1]).toContain("QA round 1 FAILED");
  });

  it("never stops a job: when n8n breaks in the middle of the check, the build alone is checked", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    const n8n = fakeN8n();
    n8n.tools.validateNodes = async () => { throw new Error("n8n did not answer within 30 seconds."); };
    n8n.tools.lookup = async () => { throw new Error("n8n did not answer within 30 seconds."); };
    useHandoverTools(n8n.tools);
    const m = fakeModel(team([fixedBuild()]));
    await finish(db, job.id, m);
    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });
    expect(getFlow(db, job.id).handover!.notChecked!.join(" ")).toContain("n8n did not answer within 30 seconds");
  });
});

describe("the build step with Kai's check, and no line to n8n", () => {
  it("costs no extra call to Kai, still writes the owner's list, and says n8n was not asked", async () => {
    const db = openDb(":memory:");
    const { job, dir } = approvedJob(db);
    useHandoverTools(null);
    const m = fakeModel(team([SAMPLE_BUILD]));
    await finish(db, job.id, m);

    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });
    expect(m.requests.filter((r) => r.tool === "submit_workflow")).toHaveLength(1);
    const [kai] = inputs(m, "submit_workflow");
    expect(kai).not.toContain("The owner's saved logins in n8n, read just now");
    const h = getFlow(db, job.id).handover!;
    expect(h).toMatchObject({ pending: false, passes: 0, live: false, steps: 4, owner: [] });
    expect(h.notChecked![0]).toContain("N8N_MCP_TOKEN is not set");
    expect(fs.readFileSync(path.join(dir, "you-must-do-this.md"), "utf8")).toContain("Could not be checked");
    expect(inputs(m, "submit_qa")[0]).toContain("the owner's n8n was not asked");
  });

  it("uses no line to n8n at all when the token is not in .env", () => {
    const before = process.env.N8N_MCP_TOKEN;
    delete process.env.N8N_MCP_TOKEN;
    try {
      expect(handoverTools()).toBeNull();
    } finally {
      if (before !== undefined) process.env.N8N_MCP_TOKEN = before;
    }
  });
});

describe("what Kai is told before he builds", () => {
  it("reads the owner's saved logins, and nothing when n8n cannot be asked", async () => {
    expect(await gatherKaiFacts(null, fakeN8n().tools)).toEqual({ logins: LOGINS });
    expect(await gatherKaiFacts(null, null)).toEqual({ logins: null });
    expect(await gatherKaiFacts(null, fakeN8n({ logins: new Error("down") }).tools)).toEqual({ logins: null });
  });

  it("only ever reads from n8n: the check uses four of the office's six allowed tools, none of which changes anything", () => {
    const used = ["list_credentials", "get_node_types", "validate_node_config", "explore_node_resources"];
    expect(used.every((t) => (MCP_TOOLS as readonly string[]).includes(t))).toBe(true);
    // lib/handover/tables.ts (n8n's own data tables, 2026-12-08) reads through the public API: names, columns and who uses a table.
    const source = ["check", "run", "tables"].map((f) => fs.readFileSync(path.join(process.cwd(), `lib/handover/${f}.ts`), "utf8")).join("\n");
    expect(source).not.toMatch(/execute_workflow|startTestRun|updateWorkflow|createWorkflow|deleteTestWorkflow|callTool/);
  });
});

describe("rebuilding a finished job", () => {
  it("runs the same check after Kai rebuilds, and sends what it finds back to him", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    useHandoverTools(null);
    await finish(db, job.id, fakeModel(team([SAMPLE_BUILD])));

    useHandoverTools(fakeN8n().tools);
    const m = fakeModel({ submit_workflow: [out("submit_workflow", BROKEN_BUILD), out("submit_workflow", fixedBuild())], submit_qa: [out("submit_qa", SAMPLE_QA_PASS)] });
    const result = await rebuildWorkflow(db, job.id, m.streamer);
    expect(result.ok).toBe(true);
    expect(m.requests.map((r) => r.tool)).toEqual(["submit_workflow", "submit_workflow", "submit_qa"]);
    expect(inputs(m, "submit_workflow")[1]).toContain("Your check of every step found these");
    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });
    expect(getFlow(db, job.id).handover).toMatchObject({ pending: false, live: true });
    expect(getFlow(db, job.id).handover!.owner).toHaveLength(1);
  });
});
