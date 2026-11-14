import { AGENT_BY_ID, type AgentId } from "@/config/agents";
import { isMayaStage, isPipelineStage } from "@/lib/job-state";

/**
 * The real work in the 3D office (Phase C, step 2): what a job needs from the owner right now, which
 * document an agent's panel shows, and which tests Rosa's card lists.
 *
 * These are the 2D office's own rules (`TeamBar`, `AgentPanel`, `N8nPanels`), written as pure functions
 * so they can be tested. They decide what is shown; they change nothing about how a job runs.
 */

/** One job's live state, as the office's existing address `GET /api/jobs/<id>/state` answers it. */
export interface LiveJob {
  job: { id: string; stage: string; status: string; cost_usd: number; cost_cap_usd: number; title: string };
  running: boolean;
  gate: null | "architecture" | "qa_stuck";
  question: null | { agentId: string; question: string };
  error: null | { agentId: string; message: string };
  qaLoops: number;
  events: Array<{ id: number; agent_id: string; type: string; message: string; created_at: string }>;
  costs: Array<{ agent_id: string; calls: number; input_tokens: number; output_tokens: number; cost_usd: number }>;
  folder: string;
  hasBuild: boolean;
  hasFiles: boolean;
  proposal: null | { tierIsCurrent: boolean };
  n8n: null | { workflowId: string; url: string; errorWorkflowId: string | null; errorUrl: string | null; verified: boolean; pushedAt: string };
  testRun: null | {
    workflowId: string; url: string; trigger: "webhook" | "manual"; webhookPath: string | null; changes: string[]; todo?: string[]; createdAt: string;
    results: Record<string, { status: "pass" | "fail" | "not_run"; message: string; executionId: string | null; failedNode: string | null; nodesRun: string[]; at: string }>;
  };
  testable: { ok: true; trigger: "webhook" | "manual" } | { ok: false; reason: string };
  payloads: Array<{ fileName: string; description: string }>;
  ownerEmailSet: boolean;
  testSheetSet: boolean;
}

/** The job in focus, from the page's list. */
export interface WorkJob {
  id: string;
  title: string;
  stage: string;
  status: string;
  cost_usd: number;
  cost_cap_usd: number;
}

export const agentName = (id: string): string => AGENT_BY_ID[id as AgentId]?.name ?? "The team";
/** The agent whose panel explains a problem: the one named, or Sam when it is nobody in particular. */
export const agentOrSam = (id: string): AgentId => (id in AGENT_BY_ID ? (id as AgentId) : "sam");

/** The 2D office's rule for a paused job: two dollars more, up to the next whole dollar. */
export const capAfterRaise = (cap: number): number => Math.ceil(cap + 2);

/** What the job needs from the owner right now. One of these, checked in this order (the 2D office's order). */
export type JobNeed =
  /** Maya still has the job: her chat is where it continues. */
  | { kind: "maya"; briefReady: boolean; paused: boolean }
  | { kind: "loading" }
  | { kind: "running"; message: string }
  /** Stopped at the cost cap. `thenResume`: after raising the cap the team is told to carry on. */
  | { kind: "paused"; cap: number; spent: number; nextCap: number; thenResume: boolean }
  | { kind: "question"; agent: AgentId | null; who: string; question: string }
  | { kind: "gate"; gate: "architecture" | "qa_stuck"; agent: "lena" | "rosa"; qaLoops: number }
  | { kind: "error"; agent: AgentId; who: string; message: string }
  | { kind: "done"; folder: string; hasProposal: boolean; pushed: boolean }
  /** A pipeline stage with nobody working: the app was restarted in the middle of the job. */
  | { kind: "stalled" }
  | { kind: "none" };

export function jobNeed(job: WorkJob, live: LiveJob | null, liveMessage: string | null): JobNeed {
  if (isMayaStage(job.stage)) return { kind: "maya", briefReady: job.stage === "brief_review", paused: job.status === "paused" };
  if (!live) return { kind: "loading" };
  if (live.running) return { kind: "running", message: liveMessage ?? "The team is working…" };
  if (job.status === "paused") {
    return { kind: "paused", cap: job.cost_cap_usd, spent: job.cost_usd, nextCap: capAfterRaise(job.cost_cap_usd), thenResume: isPipelineStage(job.stage) && !live.gate && !live.question };
  }
  if (live.question) {
    const id = live.question.agentId;
    return { kind: "question", agent: id in AGENT_BY_ID ? (id as AgentId) : null, who: agentName(id), question: live.question.question };
  }
  if (live.gate) return { kind: "gate", gate: live.gate, agent: live.gate === "architecture" ? "lena" : "rosa", qaLoops: live.qaLoops };
  if (live.error) return { kind: "error", agent: agentOrSam(live.error.agentId), who: agentName(live.error.agentId), message: live.error.message };
  if (job.status === "done") return { kind: "done", folder: live.folder, hasProposal: live.proposal !== null, pushed: live.n8n !== null };
  if (isPipelineStage(job.stage)) return { kind: "stalled" };
  return { kind: "none" };
}

// ---------- an agent's documents ----------

/** One run of an agent on the job in focus, with what it wrote. The rows the 2D office reads. */
export interface DocRun {
  id: string;
  agent_id: string;
  status: string;
  summary: string | null;
  error: string | null;
  output_md: string | null;
  output_json: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  started_at: string;
}

/** What the "Latest output" tab shows: the newest run's summary and error, with the newest document that exists. */
export interface LatestWork {
  status: string;
  summary: string | null;
  error: string | null;
  md: string | null;
  json: string | null;
}

/** `runs`: one agent's runs on one job, newest first. */
export function latestWork(runs: DocRun[]): LatestWork | null {
  const newest = runs[0];
  if (!newest) return null;
  const withOutput = runs.find((r) => r.output_md || r.output_json);
  return { status: newest.status, summary: newest.summary, error: newest.error, md: (withOutput ?? newest).output_md, json: (withOutput ?? newest).output_json };
}

/** A workflow or another structured answer, laid out to be read. Text that is not JSON is shown as it is. */
export function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** The name of the file each agent's main document becomes in the job's package. */
export const DOC_FILE: Record<AgentId, string> = {
  maya: "brief.md", arjun: "requirements.md", lena: "architecture.md", kai: "workflow.json", rosa: "test-plan.md",
  omar: "security-review.md", priya: "setup-guide.md", leo: "proposal.md", sam: "job log", hana: "live workflows",
};

// ---------- Rosa's test run ----------

export interface TestRow {
  fileName: string;
  description: string;
  status: "pass" | "fail" | "not_run" | null;
  /** The result's own words once the test has run, otherwise what the test is for. */
  message: string;
}

/** The tests on Rosa's card: her sample payloads for a webhook workflow, or the one manual run. */
export function testRows(live: Pick<LiveJob, "testRun" | "payloads">): TestRow[] {
  const tr = live.testRun;
  if (!tr) return [];
  const tests = tr.trigger === "manual" ? [{ fileName: "manual-run", description: "The run you start in n8n with “Execute workflow”." }] : live.payloads;
  return tests.map((t) => {
    const r = tr.results[t.fileName];
    return { fileName: t.fileName, description: t.description, status: r?.status ?? null, message: r ? r.message : t.description };
  });
}

/** The words on a test's button: a webhook test is sent, a manual run is read. */
export const testButton = (trigger: "webhook" | "manual"): string => (trigger === "webhook" ? "Send" : "Check result");

// ---------- Sam's job log ----------

export const costTotal = (costs: LiveJob["costs"]): number => costs.reduce((sum, c) => sum + c.cost_usd, 0);
export const logWho = (agentId: string): string => (agentId === "owner" ? "You" : (AGENT_BY_ID[agentId as AgentId]?.name ?? agentId));
