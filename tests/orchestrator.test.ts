import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FinalMessage, ModelStreamer, StreamRequest } from "@/lib/agents/llm";
import { chatWithAgent } from "@/lib/agents/chat";
import {
  costByAgent, createClient, createJob, getFlow, getJob, insertRun, listEvents, listMessages, listRuns, openDb, updateJob, type DB,
} from "@/lib/db";
import { ActionError, answerQuestion, gateDecision, isRunning, resumeJob, runPipeline } from "@/lib/orchestrator";
import {
  SAMPLE_ARCHITECTURE, SAMPLE_BRIEF, SAMPLE_BUILD, SAMPLE_DOCS, SAMPLE_PROPOSAL, SAMPLE_QA_FAIL, SAMPLE_QA_PASS, SAMPLE_REQUIREMENTS, SAMPLE_SECURITY,
} from "./fixtures";

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-orch-"));
  process.env.PROJECTS_DIR = tmp;
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  delete process.env.PROJECTS_DIR;
});

let n = 0;
type Reply = { tool: string; input: unknown } | { text: string } | { throw: string };

/** Fake model: replies are queued per submit tool, so parallel agents get the right one. */
function fakeModel(queues: Record<string, Reply[]>) {
  const requests: Array<StreamRequest & { tool: string }> = [];
  const streamer: ModelStreamer = {
    async stream(req, onText) {
      const tool = req.tools[0]?.name ?? "chat";
      requests.push({ ...structuredClone({ ...req, signal: undefined }), tool });
      const r = queues[tool]?.shift();
      if (!r) throw new Error(`fake model: nothing queued for ${tool}`);
      if ("throw" in r) throw new Error(r.throw);
      const content = "text" in r ? [{ type: "text", text: r.text, citations: null }] : [{ type: "tool_use", id: `toolu_${++n}`, name: r.tool, input: r.input }];
      if ("text" in r) onText(r.text);
      return {
        id: `msg_${++n}`, type: "message", role: "assistant", model: req.model, content,
        stop_reason: "text" in r ? "end_turn" : "tool_use", stop_sequence: null,
        usage: { input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      } as unknown as FinalMessage;
    },
  };
  return { streamer, requests, queues };
}

const out = (tool: string, input: unknown): Reply => ({ tool, input });
const happy = () => ({
  submit_requirements: [out("submit_requirements", SAMPLE_REQUIREMENTS)],
  submit_architecture: [out("submit_architecture", SAMPLE_ARCHITECTURE)],
  submit_workflow: [out("submit_workflow", SAMPLE_BUILD)],
  submit_qa: [out("submit_qa", SAMPLE_QA_PASS)],
  submit_security: [out("submit_security", SAMPLE_SECURITY)],
  submit_docs: [out("submit_docs", SAMPLE_DOCS)],
  submit_proposal: [out("submit_proposal", SAMPLE_PROPOSAL)],
});

/** A job whose brief Maya has delivered and the owner approved. */
function approvedJob(db: DB) {
  const client = createClient(db, "Green Leaf Cafe");
  const job = createJob(db, client.id, SAMPLE_BRIEF.jobTitle);
  insertRun(db, { job_id: job.id, agent_id: "maya", status: "done", output_json: JSON.stringify(SAMPLE_BRIEF), finished_at: new Date().toISOString() });
  updateJob(db, job.id, { stage: "requirements", status: "active" });
  return { job, dir: path.join(tmp, client.slug, job.id) };
}

async function idle(jobId: string) {
  for (let i = 0; i < 400 && isRunning(jobId); i++) await new Promise((r) => setTimeout(r, 5));
  expect(isRunning(jobId)).toBe(false);
}

describe("pipeline", () => {
  it("runs Arjun → Lena, stops at the architecture gate, then finishes after approval", async () => {
    const db = openDb(":memory:");
    const { job, dir } = approvedJob(db);
    const m = fakeModel(happy());

    await runPipeline(db, job.id, m.streamer);
    expect(getJob(db, job.id)).toMatchObject({ stage: "architecture_review", status: "waiting" });
    expect(getFlow(db, job.id).gate).toBe("architecture");
    expect(m.requests.map((r) => r.tool)).toEqual(["submit_requirements", "submit_architecture"]);
    expect(fs.existsSync(path.join(dir, "requirements.md"))).toBe(true);
    expect(fs.readFileSync(path.join(dir, "architecture.md"), "utf8")).toContain("```mermaid");

    // ROI is multiplied in code: 30 h × INR 200
    expect(fs.readFileSync(path.join(dir, "requirements.md"), "utf8")).toContain("INR 6,000 per month");

    gateDecision(db, job.id, m.streamer, { action: "approve" });
    await idle(job.id);

    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });
    for (const f of ["workflow.json", "build-notes.md", "test-plan.md", "test-payloads/happy-path.json", "security-review.md", "setup-guide.md", "handover.md", "video-script.md", "proposal.md", "job-log.json"]) {
      expect(fs.existsSync(path.join(dir, f)), f).toBe(true);
    }
    expect(fs.existsSync(path.join(dir, "error-workflow.json"))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "workflow.json"), "utf8")).nodes).toHaveLength(5);

    // Priya and Leo ran after Omar; order of the rest is fixed.
    const order = m.requests.map((r) => r.tool);
    expect(order.slice(0, 5)).toEqual(["submit_requirements", "submit_architecture", "submit_workflow", "submit_qa", "submit_security"]);
    expect(order.slice(5).sort()).toEqual(["submit_docs", "submit_proposal"]);

    // Models: Lena on Opus, workers on Sonnet.
    expect(m.requests.find((r) => r.tool === "submit_architecture")!.model).toBe("claude-opus-5-5");
    expect(m.requests.find((r) => r.tool === "submit_workflow")!.model).toBe("claude-sonnet-5-5");

    // Cost per agent: Sonnet call = $0.007, Opus call = $0.014
    const costs = Object.fromEntries(costByAgent(db, job.id).map((c) => [c.agent_id, c.cost_usd]));
    expect(costs.arjun).toBeCloseTo(0.007, 6);
    expect(costs.lena).toBeCloseTo(0.014, 6);
    expect(getJob(db, job.id)!.cost_usd).toBeCloseTo(0.007 * 6 + 0.014, 6);

    const log = JSON.parse(fs.readFileSync(path.join(dir, "job-log.json"), "utf8"));
    expect(log.status).toBe("done");
    expect(log.costByAgent.length).toBe(7);
    expect(log.events.some((e: { message: string }) => e.message === "Architecture approved.")).toBe(true);

    // Proposal prices come from config/pricing.ts, not from the model.
    const proposal = fs.readFileSync(path.join(dir, "proposal.md"), "utf8");
    expect(proposal).toContain("**Setup fee (Starter workflow):** A$750");
    expect(proposal).toContain("A$250 per month");
    expect(proposal).toContain("**n8n hosting:**");
    expect(proposal).toContain("**AI API usage:**");
    expect(proposal).toContain("50% upfront to start, 50% on delivery.");
  });

  it("gives each agent only the files it needs", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    const m = fakeModel(happy());
    await runPipeline(db, job.id, m.streamer);
    gateDecision(db, job.id, m.streamer, { action: "approve" });
    await idle(job.id);
    const input = (tool: string) => String(m.requests.find((r) => r.tool === tool)!.messages[0].content);

    expect(input("submit_requirements")).toContain("brief.json");
    expect(input("submit_requirements")).not.toContain("Node catalog");
    expect(input("submit_architecture")).toContain("Node catalog");
    expect(input("submit_workflow")).toContain("architecture.json");
    expect(input("submit_workflow")).toContain("# n8n-nodes-base.googleSheets"); // parameter docs for planned nodes only
    expect(input("submit_workflow")).not.toContain("# n8n-nodes-base.webhook");
    // The owner's rule of 2026-11-15: Kai fills in every value the brief states, so he is given the brief.
    expect(input("submit_workflow")).toContain("brief.json");
    expect(input("submit_qa")).toContain("workflow.json");
    expect(input("submit_proposal")).toContain("price list tiers");
    expect(input("submit_proposal")).not.toContain("workflow.json");
  });

  it("loops Kai ↔ Rosa and sends Rosa's fixes back to Kai", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    const q = happy();
    q.submit_workflow.push(out("submit_workflow", SAMPLE_BUILD));
    q.submit_qa = [out("submit_qa", SAMPLE_QA_FAIL), out("submit_qa", SAMPLE_QA_PASS)];
    const m = fakeModel(q);
    await runPipeline(db, job.id, m.streamer);
    gateDecision(db, job.id, m.streamer, { action: "approve" });
    await idle(job.id);

    expect(getJob(db, job.id)!.stage).toBe("done");
    const kai = m.requests.filter((r) => r.tool === "submit_workflow");
    expect(kai).toHaveLength(2);
    expect(String(kai[1].messages[0].content)).toContain("Pickup time missing");
    expect(String(kai[1].messages[0].content)).toContain("your previous workflow.json");
    expect(getFlow(db, job.id).qaLoops).toBe(1);
  });

  it("stops after 3 failed QA rounds and asks the owner; guidance resets the loop", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    const q = happy();
    q.submit_workflow = Array.from({ length: 4 }, () => out("submit_workflow", SAMPLE_BUILD));
    q.submit_qa = [out("submit_qa", SAMPLE_QA_FAIL), out("submit_qa", SAMPLE_QA_FAIL), out("submit_qa", SAMPLE_QA_FAIL), out("submit_qa", SAMPLE_QA_PASS)];
    const m = fakeModel(q);
    await runPipeline(db, job.id, m.streamer);
    gateDecision(db, job.id, m.streamer, { action: "approve" });
    await idle(job.id);

    expect(getJob(db, job.id)).toMatchObject({ stage: "build_qa", status: "waiting" });
    expect(getFlow(db, job.id)).toMatchObject({ gate: "qa_stuck", qaLoops: 3 });
    expect(m.requests.filter((r) => r.tool === "submit_qa")).toHaveLength(3);

    expect(() => gateDecision(db, job.id, m.streamer, { action: "changes", text: "" })).toThrow(ActionError);
    gateDecision(db, job.id, m.streamer, { action: "changes", text: "Put the pickup time first" });
    await idle(job.id);
    expect(getJob(db, job.id)!.stage).toBe("done");
    const lastKai = m.requests.filter((r) => r.tool === "submit_workflow").at(-1)!;
    expect(String(lastKai.messages[0].content)).toContain("Put the pickup time first");
  });

  it("lets the owner deliver as is when QA is stuck", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    const q = happy();
    q.submit_workflow = Array.from({ length: 3 }, () => out("submit_workflow", SAMPLE_BUILD));
    q.submit_qa = Array.from({ length: 3 }, () => out("submit_qa", SAMPLE_QA_FAIL));
    const m = fakeModel(q);
    await runPipeline(db, job.id, m.streamer);
    gateDecision(db, job.id, m.streamer, { action: "approve" });
    await idle(job.id);
    gateDecision(db, job.id, m.streamer, { action: "approve" });
    await idle(job.id);
    expect(getJob(db, job.id)!.stage).toBe("done");
  });

  it("routes a change request through Sam to Arjun, then redoes requirements and architecture", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    const q = {
      ...happy(),
      submit_requirements: [out("submit_requirements", SAMPLE_REQUIREMENTS), out("submit_requirements", SAMPLE_REQUIREMENTS)],
      submit_architecture: [out("submit_architecture", SAMPLE_ARCHITECTURE), out("submit_architecture", SAMPLE_ARCHITECTURE)],
      submit_route: [out("submit_route", { target: "arjun", instruction: "Add a daily summary email story.", reason: "New feature" })],
    };
    const m = fakeModel(q);
    await runPipeline(db, job.id, m.streamer);
    gateDecision(db, job.id, m.streamer, { action: "changes", text: "Also send a daily summary" });
    await idle(job.id);

    expect(getJob(db, job.id)).toMatchObject({ stage: "architecture_review", status: "waiting" });
    expect(m.requests.map((r) => r.tool)).toEqual(["submit_requirements", "submit_architecture", "submit_route", "submit_requirements", "submit_architecture"]);
    expect(m.requests[2].model).toBe("claude-opus-5-5"); // Sam
    const arjun2 = String(m.requests[3].messages[0].content);
    expect(arjun2).toContain("Add a daily summary email story.");
    expect(arjun2).toContain("Your previous version");
    expect(String(m.requests[4].messages[0].content)).toContain("Also send a daily summary");
  });

  it("pauses for an agent's question and resumes with the owner's answer", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    const q = happy();
    q.submit_requirements = [out("ask_owner", { question: "Should refunds be in scope or left out?" }), out("submit_requirements", SAMPLE_REQUIREMENTS)];
    const m = fakeModel(q);
    await runPipeline(db, job.id, m.streamer);

    expect(getJob(db, job.id)).toMatchObject({ stage: "requirements", status: "waiting" });
    expect(getFlow(db, job.id).question).toMatchObject({ agentId: "arjun" });
    expect(listRuns(db, job.id).find((r) => r.agent_id === "arjun")!.status).toBe("waiting");
    expect(() => resumeJob(db, job.id, m.streamer)).toThrow(ActionError);

    answerQuestion(db, job.id, m.streamer, "Leave refunds out");
    await idle(job.id);
    expect(getFlow(db, job.id).question).toBeNull();
    expect(getJob(db, job.id)!.stage).toBe("architecture_review");
    expect(String(m.requests[1].messages[0].content)).toContain("Leave refunds out");
  });

  it("stops offering ask_owner after two questions from the same agent", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    const ask = out("ask_owner", { question: "Which of the two options do you want?" });
    const m = fakeModel({ ...happy(), submit_requirements: [ask, ask, out("submit_requirements", SAMPLE_REQUIREMENTS)] });
    await runPipeline(db, job.id, m.streamer);
    answerQuestion(db, job.id, m.streamer, "A");
    await idle(job.id);
    answerQuestion(db, job.id, m.streamer, "B");
    await idle(job.id);
    const arjun = m.requests.filter((r) => r.tool === "submit_requirements");
    expect(arjun.map((r) => r.tools.map((t) => t.name))).toEqual([
      ["submit_requirements", "ask_owner"], ["submit_requirements", "ask_owner"], ["submit_requirements"],
    ]);
  });

  it("retries invalid output once with the error, then surfaces the failure; Try again resumes", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    const bad = out("submit_requirements", { ...SAMPLE_REQUIREMENTS, userStories: [] });
    const m = fakeModel({ ...happy(), submit_requirements: [bad, bad, out("submit_requirements", SAMPLE_REQUIREMENTS)] });
    await runPipeline(db, job.id, m.streamer);

    expect(m.requests).toHaveLength(2);
    const retry = m.requests[1].messages;
    expect(retry.map((x) => x.role)).toEqual(["user", "assistant", "user"]);
    expect(JSON.stringify(retry[2].content)).toContain("userStories");
    expect(getJob(db, job.id)).toMatchObject({ stage: "requirements", status: "waiting" });
    expect(getFlow(db, job.id).error).toMatchObject({ agentId: "arjun" });

    resumeJob(db, job.id, m.streamer);
    await idle(job.id);
    expect(getFlow(db, job.id).error).toBeNull();
    expect(getJob(db, job.id)!.stage).toBe("architecture_review");
  });

  it("does not rebuild with Kai when Rosa's call failed and the owner retries", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    const q = happy();
    q.submit_qa = [{ throw: "network down" }, out("submit_qa", SAMPLE_QA_PASS)];
    const m = fakeModel(q);
    await runPipeline(db, job.id, m.streamer);
    gateDecision(db, job.id, m.streamer, { action: "approve" });
    await idle(job.id);
    expect(getFlow(db, job.id).error).toMatchObject({ agentId: "rosa", message: "network down" });
    resumeJob(db, job.id, m.streamer);
    await idle(job.id);
    expect(getJob(db, job.id)!.stage).toBe("done");
    expect(m.requests.filter((r) => r.tool === "submit_workflow")).toHaveLength(1);
  });

  it("pauses at the cost cap, and continues after the cap is raised", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    updateJob(db, job.id, { cost_cap_usd: 0.005 }); // Arjun's call ($0.007) crosses it
    const m = fakeModel(happy());
    await runPipeline(db, job.id, m.streamer);
    expect(m.requests).toHaveLength(1);
    expect(getJob(db, job.id)).toMatchObject({ stage: "architecture", status: "paused" });
    expect(() => resumeJob(db, job.id, m.streamer)).toThrow(/cap/);

    updateJob(db, job.id, { cost_cap_usd: 5, status: "waiting" });
    resumeJob(db, job.id, m.streamer);
    await idle(job.id);
    expect(getJob(db, job.id)!.stage).toBe("architecture_review");
  });

  it("refuses to run a job that lacks earlier work (Phase 1 demo jobs)", async () => {
    const db = openDb(":memory:");
    const client = createClient(db, "Demo");
    const job = createJob(db, client.id, "Demo job");
    updateJob(db, job.id, { stage: "build_qa", status: "active" });
    const m = fakeModel({});
    await runPipeline(db, job.id, m.streamer);
    expect(m.requests).toHaveLength(0);
    expect(getFlow(db, job.id).error?.message).toMatch(/approved brief/);
  });

  it("rejects decisions when no gate is open, and logs every step", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    const m = fakeModel(happy());
    expect(() => gateDecision(db, job.id, m.streamer, { action: "approve" })).toThrow(ActionError);
    await runPipeline(db, job.id, m.streamer);
    const types = listEvents(db, job.id).map((e) => `${e.agent_id}:${e.type}`);
    expect(types).toEqual(["arjun:start", "arjun:done", "lena:start", "lena:done", "sam:gate"]);
  });
});

describe("direct chat with an agent", () => {
  it("answers from the agent's own output, stores the chat, and charges the job", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    const m = fakeModel({ ...happy(), chat: [{ text: "US2 covers the kitchen alert." }] });
    await runPipeline(db, job.id, m.streamer);
    const before = getJob(db, job.id)!.cost_usd;

    const events: Array<{ type: string }> = [];
    await chatWithAgent({ db, jobId: job.id, agentId: "arjun", text: "Which story covers alerts?", streamer: m.streamer, emit: (e) => events.push(e) });

    expect(events.map((e) => e.type)).toEqual(["text", "done"]);
    const req = m.requests.at(-1)!;
    expect(req.tools).toEqual([]);
    expect(String(req.messages[0].content)).toContain("Your latest output for this job");
    expect(req.system).toContain("Direct chat with the owner");
    expect(listMessages(db, job.id, "arjun").map((x) => x.role)).toEqual(["user", "assistant"]);
    expect(getJob(db, job.id)!.cost_usd).toBeGreaterThan(before);
    // Chat must not change the agent's status bubble (no new run).
    expect(listRuns(db, job.id).filter((r) => r.agent_id === "arjun")).toHaveLength(1);
  });

  it("refuses to chat when the job is over its cost cap", async () => {
    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    updateJob(db, job.id, { cost_usd: 3, cost_cap_usd: 2 }); // over its cap (new jobs start at the owner's setting, US$10)
    const m = fakeModel({});
    const events: Array<{ type: string; message?: string }> = [];
    await chatWithAgent({ db, jobId: job.id, agentId: "kai", text: "hi", streamer: m.streamer, emit: (e) => events.push(e) });
    expect(events[0]).toMatchObject({ type: "error" });
    expect(m.requests).toHaveLength(0);
  });
});

describe("long summaries", () => {
  it("accepts a summary over 300 characters without a retry, and clips it for the status line", async () => {
    const { clipSummary } = await import("@/lib/schemas/team");
    const long = "Requirements for the order workflow. " + "It covers every edge case in the brief in detail. ".repeat(9);
    expect(long.length).toBeGreaterThan(400);

    const db = openDb(":memory:");
    const { job } = approvedJob(db);
    const m = fakeModel({ ...happy(), submit_requirements: [out("submit_requirements", { ...SAMPLE_REQUIREMENTS, summary: long })] });
    await runPipeline(db, job.id, m.streamer);

    expect(m.requests.filter((r) => r.tool === "submit_requirements")).toHaveLength(1); // no costly redo
    const shown = listRuns(db, job.id).find((r) => r.agent_id === "arjun")!.summary!;
    expect(shown.length).toBeLessThanOrEqual(300);
    expect(shown.endsWith("…")).toBe(true);
    expect(clipSummary("Short one.")).toBe("Short one.");
    expect(clipSummary("x".repeat(500)).length).toBeLessThanOrEqual(300);
    expect(clipSummary("x".repeat(500)).endsWith("…")).toBe(true);
  });
});
