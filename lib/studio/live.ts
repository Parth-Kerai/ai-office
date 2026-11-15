import { AGENTS, AGENT_BY_ID, JOB_STAGES, STAGE_LABEL, type AgentId, type AgentStatus, type JobStage } from "@/config/agents";
import { deriveStatuses } from "@/lib/agent-status";
import { NO_RUNS, type RunsFeed } from "./runs";

/**
 * Turns the office's real data into what the 3D scene shows. Pure (no browser, no three.js), so it is tested.
 *
 * It only READS what the 2D office already reads: the job list, the agents' runs, a job's live state
 * and Hana's overview, plus the list of recent n8n runs the owner asked for (`runs.ts`).
 * Nothing here changes a job, calls an AI model or talks to n8n.
 * The same "feed" shape is also produced for the sample moments and the sample job replay,
 * so sample and live data drive the scene through exactly the same code.
 */

export type Mood = "idle" | "working" | "done" | "problem";
export type HanaAlert = "clear" | "amber" | "red";

export interface SceneFeed {
  mode: "live" | "sample";
  job: null | { id: string; title: string; client: string; stage: string; stageLabel: string; cost: number; cap: number; paused: boolean };
  moods: Record<AgentId, Mood>;
  /** One short line per person: what they are doing. */
  says: Record<AgentId, string>;
  /** People who are waiting for the owner (an approval or an answer). */
  waiting: AgentId[];
  /** Who has the job folder on their desk. Null: no job. */
  holder: AgentId | null;
  /** Leo works from a copy of the folder while Priya has the original. */
  copy: AgentId | null;
  /** Agents that have produced something for this job. */
  hasWork: AgentId[];
  hana: { alert: HanaAlert; red: number; amber: number; watching: number; lastCheck: string | null; lines: string[] };
  /** For the wall of jobs in Sam's office. */
  jobs: Array<{ title: string; client: string; stageLabel: string; progress: number; done: boolean; active: boolean }>;
  /** Names of the steps Kai has built, for the big screen in his workshop. */
  nodes: string[];
  /** The newest runs in the owner's n8n, for the "Recent n8n runs" screens. */
  n8nRuns: RunsFeed;
}

const everyone = <T,>(value: (id: AgentId) => T) => Object.fromEntries(AGENTS.map((a) => [a.id, value(a.id)])) as Record<AgentId, T>;

const WORKING_SAYS: Record<AgentId, string> = {
  maya: "Writing the brief…", arjun: "Writing the requirements…", lena: "Designing the workflow…", kai: "Building the workflow…", rosa: "Checking the build…",
  omar: "Reviewing security…", priya: "Writing the guides…", leo: "Writing the proposal…", sam: "Routing your request…", hana: "Checking your workflows…",
};
const DONE_SAYS: Record<AgentId, string> = {
  maya: "Brief ready", arjun: "Requirements ready", lena: "Architecture ready", kai: "Workflow built", rosa: "Checks finished",
  omar: "Review finished", priya: "Guides written", leo: "Proposal ready", sam: "Done", hana: "All checked",
};

export const stageLabel = (stage: string) => STAGE_LABEL[stage as JobStage] ?? stage;
/** How far a job has come, 0 to 1. */
export const stageProgress = (stage: string) => Math.max(0, JOB_STAGES.indexOf(stage as JobStage)) / (JOB_STAGES.length - 1);

/** Who has the job on their desk at each stage. In "Build + QA" it goes back and forth between Kai and Rosa. */
export function holderOf(stage: string, runs: Array<{ agent_id: string; started_at: string }>): AgentId | null {
  switch (stage) {
    case "intake":
    case "brief_review":
      return "maya";
    case "requirements":
      return "arjun";
    case "architecture":
    case "architecture_review":
      return "lena";
    case "build_qa": {
      const pair = runs.filter((r) => r.agent_id === "kai" || r.agent_id === "rosa").sort((a, b) => b.started_at.localeCompare(a.started_at));
      return pair[0]?.agent_id === "rosa" ? "rosa" : "kai";
    }
    case "security":
      return "omar";
    case "docs_proposal":
      return "priya";
    case "done":
      return "sam";
    default:
      return null;
  }
}

const MOOD_OF: Record<AgentStatus, Mood> = { idle: "idle", thinking: "working", waiting: "idle", done: "done", error: "problem" };

interface RunLike { job_id: string; agent_id: string; status: string; started_at: string }
interface JobLike { id: string; client_id: string; title: string; stage: string; status: string; cost_usd: number; cost_cap_usd: number }
interface LiveLike {
  gate: null | string; question: null | { agentId: string; question: string }; error: null | { agentId: string; message: string };
  /** "Test and fix": the office testing a finished job in n8n by itself (what it is doing now, and how the last go ended). */
  selfFix?: { state: null | { status: string; now: string } };
}

/** What Rosa's label says after a go of "Test and fix" that did not pass. */
const TEST_SAYS: Record<string, string> = { needs_owner: "The tests need you", stopped: "Tests not passed", paused: "Tests paused", failed: "Tests stopped" };
export interface HanaLike {
  light: "green" | "amber" | "red";
  counts: { red: number; amber: number };
  watching: { officeWorkflows: number };
  lastCheck: string | null;
  open: Array<{ workflowName: string; message: string; severity: string }>;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

/** Hana's part of the feed. Without data (the first second, or offline) she is shown as all clear. */
export function hanaFeed(hana: HanaLike | null): SceneFeed["hana"] {
  if (!hana) return { alert: "clear", red: 0, amber: 0, watching: 0, lastCheck: null, lines: [] };
  return {
    alert: hana.light === "green" ? "clear" : hana.light,
    red: hana.counts.red,
    amber: hana.counts.amber,
    watching: hana.watching.officeWorkflows,
    lastCheck: hana.lastCheck,
    lines: hana.open.filter((i) => i.severity !== "blue").slice(0, 4).map((i) => clip(`${i.workflowName}: ${i.message}`, 64)),
  };
}

/** The scene for the real office: one job in focus, everyone else's jobs on Sam's wall. */
export function liveFeed(input: {
  clients: Array<{ id: string; name: string; jobs: JobLike[] }>;
  runs: RunLike[];
  jobId: string | null;
  live: LiveLike | null;
  hana: HanaLike | null;
  nodes?: string[];
  n8nRuns?: RunsFeed;
}): SceneFeed {
  const all = input.clients.flatMap((c) => c.jobs.map((job) => ({ job, client: c.name })));
  const current = all.find((x) => x.job.id === input.jobId) ?? null;
  const jobRuns = current ? input.runs.filter((r) => r.job_id === current.job.id) : [];
  const statuses = deriveStatuses(jobRuns);
  const live = current ? input.live : null;
  if (live?.question && live.question.agentId in statuses) statuses[live.question.agentId as AgentId] = "waiting";
  if (live?.error && live.error.agentId in statuses) statuses[live.error.agentId as AgentId] = "error";
  // "Test and fix" is running: Rosa is testing in n8n the whole time, except while Kai is fixing the build.
  // The job's folder stays with Sam: the job is still finished, and moving it would make the team cheer again.
  const testing = live?.selfFix?.state?.status === "running";
  if (testing && statuses.kai !== "thinking") statuses.rosa = "thinking";

  const waiting = new Set<AgentId>(AGENTS.filter((a) => statuses[a.id] === "waiting").map((a) => a.id));
  const stage = current?.job.stage ?? "";
  if (stage === "brief_review") waiting.add("maya");
  if (stage === "architecture_review" || live?.gate === "architecture") waiting.add("lena");
  if (live?.gate === "qa_stuck") waiting.add("rosa");

  const moods = everyone((id) => MOOD_OF[statuses[id]]);
  const says = everyone((id) => {
    if (live?.question?.agentId === id) return "Has a question for you";
    if (live?.error?.agentId === id) return "Something went wrong";
    if (id === "rosa" && live?.gate === "qa_stuck") return "Stuck: needs your decision";
    // While the office tests by itself, Rosa's label is the step she is on, and Kai's says he is fixing.
    if (testing && id === "rosa" && statuses.rosa === "thinking") return clip(live?.selfFix?.state?.now ?? "Testing in n8n…", 46);
    if (testing && id === "kai" && statuses.kai === "thinking") return "Fixing the build…";
    if (id === "rosa" && statuses.rosa === "waiting" && TEST_SAYS[live?.selfFix?.state?.status ?? ""]) return TEST_SAYS[live!.selfFix!.state!.status];
    if (waiting.has(id)) return "Waiting for your approval";
    if (moods[id] === "working") return WORKING_SAYS[id];
    if (moods[id] === "done") return DONE_SAYS[id];
    if (moods[id] === "problem") return "Something went wrong";
    return "Ready when you are";
  });

  const hana = hanaFeed(input.hana);
  if (hana.alert !== "clear") says.hana = hana.red > 0 ? `${hana.red} live ${hana.red === 1 ? "problem" : "problems"}` : `${hana.amber} ${hana.amber === 1 ? "warning" : "warnings"}`;
  else if (input.hana) says.hana = "All clear";

  const jobs = [...all]
    .sort((a, b) => Number(a.job.stage === "done") - Number(b.job.stage === "done"))
    .slice(0, 5)
    .map(({ job, client }) => ({ title: clip(job.title, 30), client: clip(client, 24), stageLabel: stageLabel(job.stage), progress: stageProgress(job.stage), done: job.stage === "done", active: job.id === current?.job.id }));

  return {
    mode: "live",
    job: current && { id: current.job.id, title: current.job.title, client: current.client, stage, stageLabel: stageLabel(stage), cost: current.job.cost_usd, cap: current.job.cost_cap_usd, paused: current.job.status === "paused" },
    moods, says, waiting: [...waiting],
    holder: current ? holderOf(stage, jobRuns) : null,
    copy: current && (stage === "docs_proposal" || stage === "done") ? "leo" : null,
    hasWork: [...new Set<AgentId>([...jobRuns.map((r) => r.agent_id).filter((id): id is AgentId => id in AGENT_BY_ID), "hana"])],
    hana, jobs,
    nodes: input.nodes ?? [],
    n8nRuns: input.n8nRuns ?? NO_RUNS,
  };
}

/** The job the office looks at when none was picked: the newest one that is not finished, else the newest. */
export function defaultJobId(clients: Array<{ jobs: Array<{ id: string; stage: string; created_at?: string }> }>): string | null {
  const jobs = clients.flatMap((c) => c.jobs).sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
  return (jobs.find((j) => j.stage !== "done") ?? jobs[0])?.id ?? null;
}

// ---------- sample data: the same feed, without a real job ----------

const SAMPLE_NODES = ["New booking", "Tidy fields", "Already booked?", "Save to sheet", "Confirm by email", "Tell the owner"];
const SAMPLE_JOBS = (stage: string): SceneFeed["jobs"] => [
  { title: "Booking confirmations", client: "Calm Yoga Studio", stageLabel: stageLabel(stage), progress: stageProgress(stage), done: stage === "done", active: true },
  { title: "Invoice reminders", client: "Harbour Dental", stageLabel: stageLabel("requirements"), progress: stageProgress("requirements"), done: false, active: false },
  { title: "Inbox sorter", client: "Harbor Legal", stageLabel: "Done", progress: 1, done: true, active: false },
];

function sampleFeed(part: {
  stage: string | null; cost: number; working?: AgentId[]; done?: AgentId[]; problem?: AgentId[]; waiting?: AgentId[]; holder: AgentId | null; copy?: AgentId | null;
  says?: Partial<Record<AgentId, string>>; hana?: HanaAlert; nodes?: boolean;
}): SceneFeed {
  const moods = everyone((id): Mood => (part.problem?.includes(id) ? "problem" : part.working?.includes(id) ? "working" : part.done?.includes(id) ? "done" : "idle"));
  const waiting = part.waiting ?? [];
  const alert = part.hana ?? "clear";
  const says = everyone((id) => part.says?.[id] ?? (waiting.includes(id) ? "Waiting for your approval" : moods[id] === "working" ? WORKING_SAYS[id] : moods[id] === "done" ? DONE_SAYS[id] : moods[id] === "problem" ? "Needs your help" : "Ready when you are"));
  if (!part.says?.hana) says.hana = alert === "red" ? "1 live problem" : alert === "amber" ? "1 warning" : "All clear";
  return {
    mode: "sample",
    job: part.stage === null ? null : { id: "sample", title: "Booking confirmations", client: "Calm Yoga Studio", stage: part.stage, stageLabel: stageLabel(part.stage), cost: part.cost, cap: 2, paused: false },
    moods, says, waiting, holder: part.holder, copy: part.copy ?? null,
    hasWork: [...new Set<AgentId>([...(part.done ?? []), ...(part.working ?? []), ...(part.problem ?? []), ...waiting, "hana", ...(part.stage ? (["sam"] as AgentId[]) : [])])],
    hana: {
      alert, red: alert === "red" ? 1 : 0, amber: alert === "amber" ? 1 : 0, watching: 16, lastCheck: null,
      lines: alert === "red" ? ["Inbox sorter: the Gmail login has expired"] : alert === "amber" ? ["Invoice reminders: 3 runs in a row did nothing"] : [],
    },
    jobs: part.stage === null ? [] : SAMPLE_JOBS(part.stage),
    nodes: part.nodes ? SAMPLE_NODES : [],
    n8nRuns: NO_RUNS, // the page adds made-up runs with times counted back from now (`sampleRuns`)
  };
}

export const MOMENTS = ["quiet", "building", "waiting", "problem", "finished"] as const;
export type Moment = (typeof MOMENTS)[number];
export const MOMENT_LABEL: Record<Moment, string> = { quiet: "Quiet office", building: "Kai is building", waiting: "Waiting for you", problem: "A problem", finished: "Job finished" };

/** Fixed sample moments, to look at any state without waiting for it. */
export function momentFeed(moment: Moment): SceneFeed {
  switch (moment) {
    case "quiet":
      return sampleFeed({ stage: null, cost: 0, holder: null });
    case "building":
      return sampleFeed({ stage: "build_qa", cost: 0.42, done: ["maya", "arjun", "lena"], working: ["kai"], holder: "kai", says: { rosa: "Up next: tests" }, nodes: true });
    case "waiting":
      return sampleFeed({ stage: "architecture_review", cost: 0.31, done: ["maya", "arjun"], waiting: ["lena"], holder: "lena", hana: "amber" });
    case "problem":
      return sampleFeed({ stage: "build_qa", cost: 0.68, done: ["maya", "arjun", "lena"], working: ["kai", "hana"], problem: ["rosa"], holder: "kai", says: { kai: "Fixing 2 issues…", rosa: "Found 2 issues" }, hana: "red", nodes: true });
    case "finished":
      return sampleFeed({ stage: "done", cost: 0.85, done: ["maya", "arjun", "lena", "kai", "rosa", "omar", "priya", "leo", "sam"], holder: "sam", copy: "leo", says: { sam: "Package ready to download" }, nodes: true });
  }
}

/** The sample job, step by step: [seconds this step lasts, what the office looks like]. */
const REPLAY: Array<[number, Parameters<typeof sampleFeed>[0]]> = [
  [9, { stage: "intake", cost: 0.01, working: ["maya"], holder: "maya" }],
  [7, { stage: "brief_review", cost: 0.03, waiting: ["maya"], holder: "maya" }],
  [50, { stage: "requirements", cost: 0.06, done: ["maya"], working: ["arjun"], holder: "arjun" }],
  [30, { stage: "architecture", cost: 0.2, done: ["maya", "arjun"], working: ["lena"], holder: "lena" }],
  [8, { stage: "architecture_review", cost: 0.31, done: ["maya", "arjun"], waiting: ["lena"], holder: "lena" }],
  [30, { stage: "build_qa", cost: 0.42, done: ["maya", "arjun", "lena"], working: ["kai"], holder: "kai", nodes: true }],
  [30, { stage: "build_qa", cost: 0.52, done: ["maya", "arjun", "lena", "kai"], working: ["rosa"], holder: "rosa", nodes: true }],
  [30, { stage: "build_qa", cost: 0.6, done: ["maya", "arjun", "lena"], working: ["kai"], problem: ["rosa"], holder: "kai", says: { kai: "Fixing 2 issues…", rosa: "Found 2 issues" }, nodes: true }],
  [30, { stage: "build_qa", cost: 0.68, done: ["maya", "arjun", "lena", "kai"], working: ["rosa"], holder: "rosa", says: { rosa: "Checking again…" }, nodes: true }],
  [30, { stage: "security", cost: 0.74, done: ["maya", "arjun", "lena", "kai", "rosa"], working: ["omar"], holder: "omar", nodes: true }],
  [60, { stage: "docs_proposal", cost: 0.8, done: ["maya", "arjun", "lena", "kai", "rosa", "omar"], working: ["priya", "leo"], holder: "priya", copy: "leo", nodes: true }],
  [1, { stage: "done", cost: 0.85, done: ["maya", "arjun", "lena", "kai", "rosa", "omar", "priya", "leo", "sam"], holder: "sam", copy: "leo", says: { sam: "Package ready to download" }, nodes: true }],
];
export const REPLAY_SECONDS = REPLAY.reduce((sum, [d]) => sum + d, 0);

/** The sample job at a moment of its replay. After the end it stays finished. */
export function replayFeed(seconds: number): SceneFeed & { step: number; finished: boolean } {
  let t = Math.max(0, seconds);
  for (let i = 0; i < REPLAY.length; i++) {
    const [d, part] = REPLAY[i];
    if (t < d || i === REPLAY.length - 1) return { ...sampleFeed(part), step: i, finished: i === REPLAY.length - 1 };
    t -= d;
  }
  return { ...sampleFeed(REPLAY[REPLAY.length - 1][1]), step: REPLAY.length - 1, finished: true };
}
