import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FinalMessage, ModelStreamer, StreamRequest } from "@/lib/agents/llm";
import { createClient, createJob, getFlow, getJob, insertRun, listEvents, listRuns, openDb, setFlow, updateJob, type DB, type JobFlowState } from "@/lib/db";
import { officeRecord } from "@/lib/job-delete";
import { CHANGE_HELP, changeLine } from "@/lib/job-tools";
import { pushJobToN8n } from "@/lib/n8n-jobs";
import { createN8nClient } from "@/lib/n8n-client";
import { gateDecision, holdJob, isRunning, runPipeline } from "@/lib/orchestrator";
import { loadJobFiles } from "@/lib/agents/team";
import { ChangeError, startChange, type ChangeDeps } from "@/lib/self-fix/change";
import { buildHash } from "@/lib/self-fix/finish";
import { buildTested } from "@/lib/self-fix/proven";
import { SAMPLE_ARCHITECTURE, SAMPLE_BRIEF, SAMPLE_BUILD, SAMPLE_DOCS, SAMPLE_PROPOSAL, SAMPLE_QA_FAIL, SAMPLE_QA_PASS, SAMPLE_REQUIREMENTS, SAMPLE_SECURITY, SAMPLE_WORKFLOW } from "./fixtures";

/**
 * "Fix or change this job" (the owner's request of 2026-11-15): the owner
 * types a note on a finished job; Kai changes his current build with it,
 * Rosa reviews, and then "Test and fix" runs by itself.
 */

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-change-"));
  process.env.PROJECTS_DIR = tmp;
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  delete process.env.PROJECTS_DIR;
});

// ---------- fake model, as in the orchestrator tests ----------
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
const build = (workflow: unknown) => ({ ...SAMPLE_BUILD, workflow, credentialPlaceholders: [] });
const said = (req: StreamRequest) => String((req.messages[0] as { content: unknown }).content);

/** A job taken through the whole pipeline, so it is "done". */
async function finishedJob(db: DB) {
  const client = createClient(db, "Green Leaf Cafe");
  const job = createJob(db, client.id, SAMPLE_BRIEF.jobTitle);
  insertRun(db, { job_id: job.id, agent_id: "maya", status: "done", output_json: JSON.stringify(SAMPLE_BRIEF), finished_at: new Date().toISOString() });
  updateJob(db, job.id, { stage: "requirements", status: "active" });
  const m = fakeModel({
    submit_requirements: [out("submit_requirements", SAMPLE_REQUIREMENTS)], submit_architecture: [out("submit_architecture", SAMPLE_ARCHITECTURE)],
    submit_workflow: [out("submit_workflow", build(SAMPLE_WORKFLOW))], submit_qa: [out("submit_qa", SAMPLE_QA_PASS)], submit_security: [out("submit_security", SAMPLE_SECURITY)],
    submit_docs: [out("submit_docs", SAMPLE_DOCS)], submit_proposal: [out("submit_proposal", SAMPLE_PROPOSAL)],
  });
  await runPipeline(db, job.id, m.streamer);
  gateDecision(db, job.id, m.streamer, { action: "approve" });
  for (let i = 0; i < 400 && isRunning(job.id); i++) await new Promise((r) => setTimeout(r, 5));
  expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });
  return { job, client };
}

/** The changed build: the alert's text now carries the phone number. */
const CHANGED = { ...SAMPLE_WORKFLOW, nodes: SAMPLE_WORKFLOW.nodes.map((x) => (x.name === "Kitchen Alert" ? { ...x, parameters: { text: "={{ $json.items }} {{ $json.phone }}" } } : x)) };
const NOTE = "Add the customer's phone number to the kitchen alert.";
/** The once-per-job test questions as they were asked and answered about the first build (it has one kind of message step). */
const ANSWERED: Partial<JobFlowState> = {
  testAsk: { askedAt: "x", writes: [], messages: [{ nodeType: "n8n-nodes-base.telegram", app: "Telegram", steps: ["Kitchen Alert"], param: null, login: null, choices: [], mode: "id" }] },
  testSetup: { answeredAt: "x", allowWrites: false, testChannels: [] },
};
function deps(over: Partial<ChangeDeps> = {}) {
  const tested: string[] = [];
  const d: ChangeDeps = {
    client: {} as never, mcp: {} as never, ownerEmail: "owner@example.com", tools: null,
    // "Test and fix" has its own tests (tests/self-fix.test.ts): here it is only seen to be started, on a job that is free again.
    test: async (_db, jobId) => {
      tested.push(`${jobId} running=${isRunning(jobId)}`);
    },
    ...over,
  };
  return { d, tested };
}

describe("Fix or change this job", () => {
  it("Kai changes his current build with the owner's note, Rosa reviews with it, and then the tests start by themselves", async () => {
    const db = openDb(":memory:");
    const { job } = await finishedJob(db);
    setFlow(db, job.id, { ...getFlow(db, job.id), ...ANSWERED });
    const before = getJob(db, job.id)!.cost_usd;
    const m = fakeModel({ submit_workflow: [out("submit_workflow", build(CHANGED))], submit_qa: [out("submit_qa", SAMPLE_QA_PASS)] });
    const { d, tested } = deps();

    const going = startChange(db, job.id, m.streamer, `  ${NOTE}  `, d);
    // At once: the job is held (both offices show the team working), and the request is on the job.
    expect(isRunning(job.id)).toBe(true);
    expect(getFlow(db, job.id).change).toMatchObject({ note: NOTE, status: "rebuilding" });
    const end = await going;

    expect(m.requests.map((q) => q.tool)).toEqual(["submit_workflow", "submit_qa"]);
    // Kai is given his own build to change, not a blank page, and told to keep the rest.
    const kai = said(m.requests[0]);
    expect(kai).toContain("The owner asks for a fix or change to this finished job. Make exactly this change in your build below and keep everything else as it is");
    expect(kai).toContain(NOTE);
    expect(kai).toContain("your previous workflow.json");
    expect(kai).toContain("Green Leaf Cafe: orders to sheet");
    // Rosa is told what the owner asked for.
    expect(said(m.requests[1])).toContain(`Check that the build does it, and cover it in your tests: ${NOTE}`);

    expect(end).toMatchObject({ note: NOTE, status: "testing" });
    expect(tested).toEqual([`${job.id} running=false`]); // "Test and fix" was started once, with the job free for it to hold
    expect(isRunning(job.id)).toBe(false);
    // A tool beside the pipeline: still done, only Kai and Rosa ran, and it cost money on the job.
    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });
    expect(getJob(db, job.id)!.cost_usd).toBeGreaterThan(before);
    expect(listRuns(db, job.id).filter((x) => ["omar", "priya", "leo"].includes(x.agent_id))).toHaveLength(3);
    // The note is kept with the job, for Kai and for Rosa, and the answers to the test questions still stand.
    const flow = getFlow(db, job.id);
    expect(flow.notes.kai.at(-1)).toContain(NOTE);
    expect(flow.notes.rosa.at(-1)).toContain(NOTE);
    expect(flow.testSetup).toBeDefined();
    expect(listEvents(db, job.id).some((e) => e.type === "change" && e.message.includes(NOTE))).toBe(true);
    expect(changeLine(flow.change, false)).toBeNull(); // the "Test and fix" card says how the tests ended
  });

  it("no test runs when the change does not pass Rosa's review", async () => {
    const db = openDb(":memory:");
    const { job } = await finishedJob(db);
    setFlow(db, job.id, { ...getFlow(db, job.id), ...ANSWERED });
    const m = fakeModel({ submit_workflow: [1, 2, 3].map(() => out("submit_workflow", build(CHANGED))), submit_qa: [1, 2, 3].map(() => out("submit_qa", SAMPLE_QA_FAIL)) });
    const { d, tested } = deps();
    const end = await startChange(db, job.id, m.streamer, NOTE, d);
    expect(end.status).toBe("rebuild_failed");
    expect(end.summary).toContain("Pickup time missing");
    expect(tested).toEqual([]);
    expect(isRunning(job.id)).toBe(false);
    expect(changeLine(end, false)).toMatchObject({ tone: "bad" });
    expect(changeLine(end, false)!.text).toContain("No test was run");
    expect(changeLine(end, true)).toBeNull(); // while the team works, the bar shows the progress line instead
  });

  it("asks before testing when the changed build has a step the test questions never covered", async () => {
    const db = openDb(":memory:");
    const { job } = await finishedJob(db);
    // The questions were answered when the build had no message step at all.
    setFlow(db, job.id, { ...getFlow(db, job.id), testAsk: { askedAt: "x", writes: [], messages: [] }, testSetup: { answeredAt: "x", allowWrites: false, testChannels: [] } });
    const m = fakeModel({ submit_workflow: [out("submit_workflow", build(CHANGED))], submit_qa: [out("submit_qa", SAMPLE_QA_PASS)] });
    const { d, tested } = deps();
    const end = await startChange(db, job.id, m.streamer, NOTE, d);
    expect(end.status).toBe("needs_answers");
    expect(end.summary).toContain("open Rosa's panel and press “Test and fix”");
    expect(tested).toEqual([]);
    const flow = getFlow(db, job.id);
    expect(flow.testSetup).toBeUndefined(); // the old answers do not cover the new step: asked, never assumed
    expect(flow.testAsk!.messages.map((x) => x.nodeType)).toEqual(["n8n-nodes-base.telegram"]);
    expect(changeLine(end, false)).toMatchObject({ tone: "warn" });
  });

  it("refuses, before anything is paid for, a job that is not finished, a job the team is working on, and an empty note", async () => {
    const db = openDb(":memory:");
    const { job } = await finishedJob(db);
    const m = fakeModel({});
    const { d } = deps();
    expect(() => startChange(db, job.id, m.streamer, "  ", d)).toThrow(/Say what is wrong/);
    expect(() => startChange(db, job.id, m.streamer, "x".repeat(2001), d)).toThrow(/under 2000 characters/);
    expect(() => startChange(db, "nope", m.streamer, NOTE, d)).toThrow(ChangeError);
    const release = holdJob(job.id)!;
    expect(() => startChange(db, job.id, m.streamer, NOTE, d)).toThrow(/still working on this job/);
    release();
    updateJob(db, job.id, { stage: "build_qa", status: "active" });
    expect(() => startChange(db, job.id, m.streamer, NOTE, d)).toThrow(/once it is finished/);
    expect(m.requests).toEqual([]);
    expect(getFlow(db, job.id).change).toBeUndefined();
    expect(isRunning(job.id)).toBe(false);
  });

  it("says a stop plainly, and frees the job", async () => {
    const db = openDb(":memory:");
    const { job } = await finishedJob(db);
    const { d, tested } = deps({ rebuild: async () => { throw new Error("The AI service did not answer."); } });
    const end = await startChange(db, job.id, fakeModel({}).streamer, NOTE, d);
    expect(end).toMatchObject({ status: "failed", summary: "The AI service did not answer." });
    expect(tested).toEqual([]);
    expect(isRunning(job.id)).toBe(false);
    expect(changeLine(end, false)!.text).toContain("Your change stopped: The AI service did not answer.");
    // A change that was cut off by a restart is said too.
    expect(changeLine({ note: NOTE, at: "x", status: "rebuilding", summary: "" }, false)!.text).toContain("stopped when the app was restarted");
  });

  it("tells the owner what a change costs and what it does not redo", () => {
    expect(CHANGE_HELP).toContain("This costs money");
    expect(CHANGE_HELP).toContain("The security review, the guides and the proposal are not redone");
    expect(CHANGE_HELP).toContain("Your real workflow in n8n is only changed at the finish line");
  });
});

describe("Push again: the first copy stays on the job's record", () => {
  it("so that a later delete can list every workflow the office made", async () => {
    const db = openDb(":memory:");
    const { job } = await finishedJob(db);
    let made = 0;
    const store: Record<string, unknown> = {};
    const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/credentials")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if ((init?.method ?? "GET") === "POST") {
        const id = `wf${++made}`;
        store[id] = { id, active: false, versionId: `v-${id}`, ...JSON.parse(String(init!.body)) };
        return new Response(JSON.stringify(store[id]), { status: 200 });
      }
      return new Response(JSON.stringify(store[url.pathname.split("/").pop()!]), { status: 200 });
    }) as typeof fetch;
    const client = createN8nClient({ baseUrl: "https://n8n.example.test", apiKey: "k", fetchImpl: impl, retries: 0 });
    await pushJobToN8n(db, job.id, client);
    expect(getFlow(db, job.id).earlierPushes).toBeUndefined();
    await pushJobToN8n(db, job.id, client);
    const flow = getFlow(db, job.id);
    expect(flow.n8n!.workflowId).toBe("wf2");
    expect(flow.earlierPushes).toMatchObject([{ workflowId: "wf1", errorWorkflowId: null }]);
    expect(officeRecord(flow)).toEqual([{ id: "wf2", kind: "workflow" }, { id: "wf1", kind: "earlier" }]);
  });
});

describe("a change that fails is not left as the job's build (found in the review of 2026-11-15)", () => {
  const src = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");

  it("puts the workflow, the test plan and the notes back as they were when the change does not pass Rosa's review", async () => {
    const db = openDb(":memory:");
    const { job, client } = await finishedJob(db);
    setFlow(db, job.id, { ...getFlow(db, job.id), ...ANSWERED });
    const before = loadJobFiles(db, job.id);
    const dir = path.join(tmp, client.slug, job.id);
    const m = fakeModel({ submit_workflow: [1, 2, 3].map(() => out("submit_workflow", build(CHANGED))), submit_qa: [1, 2, 3].map(() => out("submit_qa", SAMPLE_QA_FAIL)) });
    const end = await startChange(db, job.id, m.streamer, NOTE, deps().d);

    expect(end.status).toBe("rebuild_failed");
    expect(end.summary).toContain("The workflow is back as it was before your change.");
    // The job's build is the one from before, in the office and in the folder that becomes the package.
    const after = loadJobFiles(db, job.id);
    expect(after.build!.workflow).toEqual(before.build!.workflow);
    expect(JSON.stringify(after.build)).not.toContain("$json.phone");
    expect(fs.readFileSync(path.join(dir, "workflow.json"), "utf8")).not.toContain("$json.phone");
    // Rosa's test plan is the one that passed, not the failed review.
    expect(after.qa).toEqual(before.qa);
    expect(after.qa!.issues.some((i) => i.severity === "major")).toBe(false);
    // The note of the change that did not happen is not carried into later builds.
    expect(getFlow(db, job.id).notes.kai ?? []).toEqual([]);
    expect(getFlow(db, job.id).notes.rosa ?? []).toEqual([]);
    // Nothing is deleted: the three attempts are still in Kai's history, and the log says what was done.
    const kaiRuns = listRuns(db, job.id).filter((r) => r.agent_id === "kai");
    // (each attempt is there twice: Kai's build, and his check of it, which carries the build too)
    expect(kaiRuns.filter((r) => (r.output_json ?? "").includes("$json.phone")).length).toBeGreaterThanOrEqual(3);
    expect(kaiRuns[0].output_json).not.toContain("$json.phone");
    expect(kaiRuns[0].summary).toBe("The change you asked for did not pass Rosa's review, so the workflow is back as it was before it.");
    expect(listEvents(db, job.id).some((e) => e.type === "restore")).toBe(true);
    expect(getJob(db, job.id)).toMatchObject({ stage: "done", status: "done" });
  });

  it("also puts it back when the change stops in the middle, and leaves a change that passed review alone", async () => {
    const db = openDb(":memory:");
    const { job } = await finishedJob(db);
    setFlow(db, job.id, { ...getFlow(db, job.id), ...ANSWERED });
    const before = loadJobFiles(db, job.id).build!;
    // Kai builds, then the AI service fails before Rosa has reviewed anything.
    const m = fakeModel({ submit_workflow: [out("submit_workflow", build(CHANGED))] });
    const end = await startChange(db, job.id, m.streamer, NOTE, deps().d);
    expect(end.status).toBe("rebuild_failed");
    expect(loadJobFiles(db, job.id).build!.workflow).toEqual(before.workflow);

    // A change that passed review stays, whatever the tests do afterwards (the tests have their own rules).
    const ok = fakeModel({ submit_workflow: [out("submit_workflow", build(CHANGED))], submit_qa: [out("submit_qa", SAMPLE_QA_PASS)] });
    const good = await startChange(db, job.id, ok.streamer, NOTE, deps({ test: async () => { throw new Error("n8n did not answer"); } }).d);
    expect(good.status).toBe("failed");
    expect(good.summary).toBe("n8n did not answer");
    expect(JSON.stringify(loadJobFiles(db, job.id).build)).toContain("$json.phone");
  });

  it("knows whether the job's build is the one its tests passed on, and Push asks first when it is not", async () => {
    const db = openDb(":memory:");
    const { job } = await finishedJob(db);
    // Never tested by the office: Push works as it always did.
    expect(buildTested(db, job.id)).toBe("never");
    const flow = getFlow(db, job.id);
    const going = { startedAt: "x", finishedAt: "x", spentUsd: 0, limitUsd: 1.5, now: "", tries: [], ownerSteps: [], notTested: [], summary: "" };
    setFlow(db, job.id, { ...flow, selfFix: { ...going, status: "passed", passedBuild: buildHash(loadJobFiles(db, job.id).build!) } });
    expect(buildTested(db, job.id)).toBe("passed");
    setFlow(db, job.id, { ...flow, selfFix: { ...going, status: "stopped" } });
    expect(buildTested(db, job.id)).toBe("not_passed");
    // Passed, but the build changed afterwards.
    setFlow(db, job.id, { ...flow, selfFix: { ...going, status: "passed", passedBuild: "another build" } });
    expect(buildTested(db, job.id)).toBe("not_passed");
    // A change that never reached the tests.
    setFlow(db, job.id, { ...flow, change: { note: NOTE, at: "x", status: "needs_answers", summary: "" } });
    expect(buildTested(db, job.id)).toBe("not_passed");

    // The server refuses such a push unless the owner said "anyway"; both offices ask, and send that word only then.
    const route = src("app/api/jobs/[id]/push/route.ts");
    expect(route).toContain('if (buildTested(db, id) === "not_passed" && body?.untested !== true)');
    expect(route.indexOf("buildTested(db, id)")).toBeLessThan(route.indexOf("pushJobToN8n(db, id"));
    for (const file of ["components/N8nPanels.tsx", "components/studio/Work.tsx"]) {
      const card = src(file);
      expect(card, file).toContain('const untested = live.tested === "not_passed";');
      // (Since 2026-12-08 the same request can also carry the owner's yes to saving with things still open: tests/save-gate.test.ts.)
      expect(card, file).toContain("post(`/api/jobs/${jobId}/push`, saveFlags(untested, unfilled))");
      expect(card, file).toContain("This build has not passed its tests.");
    }
    expect(src("components/N8nPanels.tsx")).toContain("if (untested && !window.confirm(");
    expect(src("components/studio/Work.tsx")).toContain('yes: "Push anyway", danger: true, onYes: push');
    // The bar under a finished job says it too, where the package is downloaded.
    for (const file of ["components/TeamBar.tsx", "components/studio/Work.tsx"]) expect(src(file), file).toContain("The build in this package has not passed its tests");
  });
});
