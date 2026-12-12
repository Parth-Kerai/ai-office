import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { JobLive } from "@/components/TeamBar";
import {
  agentOrSam, capAfterRaise, costTotal, jobNeed, latestWork, logWho, prettyJson, testButton, testRows, type DocRun, type LiveJob, type WorkJob,
} from "@/lib/studio/work";

const src = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

// The 3D office's picture of a job's state must stay the 2D office's: each must fit the other, or the typecheck fails.
const sameShape = (a: JobLive, b: LiveJob): [LiveJob, JobLive] => [a, b];
void sameShape;

const job = (over: Partial<WorkJob> = {}): WorkJob => ({ id: "j1", title: "Booking confirmations", stage: "build_qa", status: "active", cost_usd: 0.4, cost_cap_usd: 2, ...over });
const live = (over: Partial<LiveJob> = {}): LiveJob => ({
  job: { id: "j1", stage: "build_qa", status: "active", cost_usd: 0.4, cost_cap_usd: 2, title: "Booking confirmations" },
  running: false, gate: null, question: null, error: null, qaLoops: 0, events: [], costs: [], folder: "C:\\projects\\calm-yoga\\j1",
  hasBuild: false, hasFiles: false, proposal: null, n8n: null, testRun: null, testable: { ok: false, reason: "Kai hasn't built a workflow yet." },
  payloads: [], ownerEmailSet: true, testSheetSet: true, ...over,
});

describe("3D office: what a job needs from the owner (the 2D office's rules)", () => {
  it("while Maya has the job, her chat is where it continues", () => {
    expect(jobNeed(job({ stage: "intake" }), null, null)).toEqual({ kind: "maya", briefReady: false, paused: false });
    expect(jobNeed(job({ stage: "brief_review" }), live(), null)).toEqual({ kind: "maya", briefReady: true, paused: false });
    expect(jobNeed(job({ stage: "brief_review", status: "paused" }), live(), null)).toMatchObject({ kind: "maya", paused: true });
  });
  it("says it is still reading until the job's state has arrived", () => {
    expect(jobNeed(job(), null, null)).toEqual({ kind: "loading" });
  });
  it("shows the team's newest line while they work, before anything else", () => {
    expect(jobNeed(job(), live({ running: true }), "Kai is building the workflow")).toEqual({ kind: "running", message: "Kai is building the workflow" });
    expect(jobNeed(job(), live({ running: true }), null)).toEqual({ kind: "running", message: "The team is working…" });
    // even with a gate set, a running team comes first
    expect(jobNeed(job(), live({ running: true, gate: "architecture" }), null).kind).toBe("running");
  });
  it("a paused job offers the next cap, and the team carries on afterwards only when nothing else waits", () => {
    expect(jobNeed(job({ status: "paused", cost_usd: 2.01 }), live(), null)).toEqual({ kind: "paused", cap: 2, spent: 2.01, nextCap: 4, thenResume: true });
    expect(jobNeed(job({ status: "paused" }), live({ gate: "architecture" }), null)).toMatchObject({ kind: "paused", thenResume: false });
    expect(jobNeed(job({ status: "paused" }), live({ question: { agentId: "kai", question: "Which sheet?" } }), null)).toMatchObject({ kind: "paused", thenResume: false });
    expect(jobNeed(job({ status: "paused", stage: "architecture_review" }), live(), null)).toMatchObject({ kind: "paused", thenResume: false });
    expect(capAfterRaise(2)).toBe(4);
    expect(capAfterRaise(2.5)).toBe(5);
  });
  it("an agent's question comes before a gate", () => {
    const need = jobNeed(job(), live({ question: { agentId: "kai", question: "Which sheet?" }, gate: "qa_stuck" }), null);
    expect(need).toEqual({ kind: "question", agent: "kai", who: "Kai", question: "Which sheet?" });
  });
  it("the two approval steps name whose work to read", () => {
    expect(jobNeed(job({ stage: "architecture_review" }), live({ gate: "architecture" }), null)).toEqual({ kind: "gate", gate: "architecture", agent: "lena", qaLoops: 0 });
    expect(jobNeed(job(), live({ gate: "qa_stuck", qaLoops: 3 }), null)).toEqual({ kind: "gate", gate: "qa_stuck", agent: "rosa", qaLoops: 3 });
  });
  it("a failure names the agent, or Sam when it is nobody in particular", () => {
    expect(jobNeed(job(), live({ error: { agentId: "omar", message: "The AI service did not answer." } }), null)).toEqual({ kind: "error", agent: "omar", who: "Omar", message: "The AI service did not answer." });
    expect(jobNeed(job(), live({ error: { agentId: "pipeline", message: "Stopped." } }), null)).toMatchObject({ kind: "error", agent: "sam", who: "The team" });
    expect(agentOrSam("nobody")).toBe("sam");
  });
  it("a finished job offers its downloads", () => {
    const done = jobNeed(job({ stage: "done", status: "done" }), live({ proposal: { tierIsCurrent: true }, n8n: null }), null);
    expect(done).toEqual({ kind: "done", folder: "C:\\projects\\calm-yoga\\j1", hasProposal: true, pushed: false });
  });
  it("a pipeline stage with nobody working can be continued", () => {
    expect(jobNeed(job({ stage: "security" }), live(), null)).toEqual({ kind: "stalled" });
  });
  it("an approval stage with its gate already cleared needs nothing", () => {
    expect(jobNeed(job({ stage: "architecture_review" }), live(), null)).toEqual({ kind: "none" });
  });
});

const run = (over: Partial<DocRun>): DocRun => ({ id: "r", agent_id: "kai", status: "done", summary: null, error: null, output_md: null, output_json: null, input_tokens: 0, output_tokens: 0, cost_usd: 0, started_at: "2026-11-14T03:00:00.000Z", ...over });

describe("3D office: an agent's latest work", () => {
  it("is nothing when the agent has not worked on the job", () => {
    expect(latestWork([])).toBeNull();
  });
  it("shows the newest run's summary with the newest document that exists", () => {
    const latest = latestWork([
      run({ id: "r3", status: "error", summary: null, error: "Kai's answer did not fit the schema." }),
      run({ id: "r2", summary: "Workflow built: 12 nodes.", output_md: "# Build", output_json: "{\"workflow\":{}}" }),
      run({ id: "r1", summary: "First try.", output_md: "# Old" }),
    ]);
    expect(latest).toEqual({ status: "error", summary: null, error: "Kai's answer did not fit the schema.", md: "# Build", json: "{\"workflow\":{}}" });
  });
  it("a run that is still going has no document yet", () => {
    expect(latestWork([run({ status: "thinking" })])).toEqual({ status: "thinking", summary: null, error: null, md: null, json: null });
  });
  it("lays JSON out to be read, and leaves other text alone", () => {
    expect(prettyJson("{\"a\":[1,2]}")).toBe("{\n  \"a\": [\n    1,\n    2\n  ]\n}");
    expect(prettyJson("not json")).toBe("not json");
  });
});

describe("3D office: Rosa's tests and Sam's log", () => {
  const tr = { workflowId: "w", url: "https://n8n.example/workflow/w", webhookPath: "p", changes: [], createdAt: "2026-11-14T03:00:00.000Z" };
  it("lists nothing before a [TEST] copy exists", () => {
    expect(testRows(live({ payloads: [{ fileName: "happy.json", description: "A normal booking" }] }))).toEqual([]);
  });
  it("lists Rosa's sample payloads for a webhook workflow, with each result", () => {
    const rows = testRows(live({
      payloads: [{ fileName: "happy.json", description: "A normal booking" }, { fileName: "no-email.json", description: "The email is missing" }],
      testRun: { ...tr, trigger: "webhook", results: { "happy.json": { status: "pass", message: "Finished without errors; 9 nodes ran.", executionId: "5", failedNode: null, nodesRun: [], at: "" } } },
    }));
    expect(rows).toEqual([
      { fileName: "happy.json", description: "A normal booking", status: "pass", message: "Finished without errors; 9 nodes ran." },
      { fileName: "no-email.json", description: "The email is missing", status: null, message: "The email is missing" },
    ]);
    expect(testButton("webhook")).toBe("Send");
  });
  it("a manual workflow has one test: the run started in n8n", () => {
    const rows = testRows(live({ payloads: [{ fileName: "happy.json", description: "x" }], testRun: { ...tr, trigger: "manual", results: {} } }));
    expect(rows.map((r) => r.fileName)).toEqual(["manual-run"]);
    expect(testButton("manual")).toBe("Check result");
  });
  it("adds up the cost per agent, and names who wrote a log line", () => {
    expect(costTotal([{ agent_id: "kai", calls: 2, input_tokens: 1, output_tokens: 1, cost_usd: 0.25 }, { agent_id: "rosa", calls: 1, input_tokens: 1, output_tokens: 1, cost_usd: 0.125 }])).toBeCloseTo(0.375);
    expect(logWho("owner")).toBe("You");
    expect(logWho("lena")).toBe("Lena");
    expect(logWho("pipeline")).toBe("pipeline");
  });
});

// The owner's rule for all 3D work: the real office builds automations exactly as on main.
describe("3D office: the buttons use the office's own addresses, unchanged", () => {
  const work = src("components/studio/Work.tsx");
  const addresses = (text: string) => [...new Set([...text.matchAll(/[`"](\/(?:api|print)\/[^`"]*)[`"]/g)].map((m) => m[1].replace(/\$\{[^}]+\}/g, "*")))].sort();

  it("calls only the addresses the 2D office's buttons call", () => {
    // `${base}` is "/api/jobs/<id>": the job bar's addresses are written with it, as in the 2D office's TeamBar.
    const all = addresses(work.replaceAll("${base}", "/api/jobs/*"));
    expect(all).toEqual([
      "/api/jobs/*", // the base itself
      "/api/jobs/*/answer", "/api/jobs/*/cap", "/api/jobs/*/check", "/api/jobs/*/gate", "/api/jobs/*/package", "/api/jobs/*/proposal-pdf", "/api/jobs/*/push",
      // "/tables": "Create missing tables" on Kai's card (the owner's request of 2026-12-08), the twin of the 2D card's button.
      "/api/jobs/*/redo-proposal", "/api/jobs/*/resume", "/api/jobs/*/tables", "/api/jobs/*/test-run", "/print/proposal/*",
    ]);
  });

  it("every one of them is an address a 2D office component already uses", () => {
    const twoD = ["components/TeamBar.tsx", "components/N8nPanels.tsx", "components/ExportPanels.tsx"].map(src).join("\n").replaceAll("${base}", "/api/jobs/*");
    const known = new Set(addresses(twoD));
    for (const a of addresses(work.replaceAll("${base}", "/api/jobs/*"))) expect(known.has(a), `${a} is not used by the 2D office`).toBe(true);
  });

  it("sends the same data with each request as the 2D office does", () => {
    for (const body of ['{ action: "approve" }', '{ action: "changes", text }', "{ text }", "{ capUsd: need.nextCap }", '{ action: "create" }', '{ action: "run", test: t.fileName }']) {
      expect(work, `Work.tsx should send ${body}`).toContain(body);
    }
    // Leo's "Redo proposal" is sent without a body, exactly as the 2D button sends it.
    expect(work).toContain("fetch(`/api/jobs/${jobId}/redo-proposal`, { method: \"POST\" })");
  });

  it("never switches a workflow on, and has no address for it", () => {
    expect(work).not.toMatch(/activate|publish/i);
  });

  it("the new files never reach into the agents, the pipeline, the n8n push or the packages", () => {
    for (const file of ["components/studio/Work.tsx", "components/studio/AgentCard.tsx", "components/studio/StudioPreview.tsx", "lib/studio/work.ts"]) {
      // "import type" lines bring no code with them: tests/studio-hana.test.ts checks where those may come from.
      const code = src(file).split("\n").filter((l) => !l.startsWith("import type ")).join("\n");
      const imports = [...code.matchAll(/from "(@\/lib\/[^"]+)"/g)].map((m) => m[1]);
      // `save-words` is the wording both offices share for saving a workflow to n8n; it imports nothing itself (checked below).
      for (const from of imports) expect(from, `${file} imports ${from}`).toMatch(/^@\/lib\/(studio\/|job-state$|voice$|office-view$|save-words$)/);
      expect(src(file), `${file} must not import 2D office components`).not.toMatch(/from "(@\/components\/|\.\.\/)(TeamBar|N8nPanels|ExportPanels|AgentPanel|HanaPanel)"/);
    }
    // The one shared file outside lib/studio brings nothing with it.
    expect(src("lib/save-words.ts")).not.toMatch(/^\s*import\s|require\(/m);
  });

  it("the page reads the documents with the office's own read, for one job, and writes nothing", () => {
    const page = src("app/preview/office/page.tsx");
    expect(page).toContain("listRuns(db, focusId)");
    expect(page).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/);
    const imports = [...page.matchAll(/from "(@\/lib\/[^"]+)"/g)].map((m) => m[1]);
    // the database read, which job to open on, (step C3) which keys are set, and the limits of the spending cap
    // for new jobs (a pure file that imports nothing): what the 2D pages read too
    expect(imports.sort()).toEqual(["@/lib/db", "@/lib/job-cap", "@/lib/key-checks", "@/lib/studio/live"]);
    expect(src("lib/job-cap.ts")).not.toMatch(/^\s*import\s|require\(/m);
  });
});
