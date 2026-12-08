import { AGENT_BY_ID, STAGE_LABEL, type AgentId, type JobStage } from "../config/agents";
import type { ModelStreamer } from "./agents/llm";
import { jobStateOf, runAgent, type OfficeEvent, type RunResult } from "./agents/runner";
import { FINALIZE, SPECS, buildInput, loadJobFiles, type InputExtra } from "./agents/team";
import { MAX_HANDOVER_PASSES, itemsForKai } from "./handover/check";
import { checkEveryStep, closeCheck, gatherKaiFacts } from "./handover/run";
import {
  addEvent, closeStaleRuns, costByAgent, getClient, getFlow, getJob, insertRun, listEvents, setFlow, updateJob, updateRun,
  type DB, type JobFlowState,
} from "./db";
import { MAX_QA_LOOPS, TransitionError, canSpend, isPipelineStage, transition, type JobEvent } from "./job-state";
import { loadCatalog } from "./knowledge";
import { writeJobFile } from "./project-files";
import { validateWorkflows } from "./validator";
import { qaPassed } from "./schemas/team";

/** Questions one agent may ask the owner per job, so a job can't stall on questions. */
export const MAX_QUESTIONS_PER_AGENT = 2;

// ---------- in-memory hub: which jobs are running, and who is listening ----------

type Listener = (e: OfficeEvent) => void;
const hub = (globalThis as unknown as { __aiOfficeHub?: { running: Set<string>; subs: Map<string, Set<Listener>> } }).__aiOfficeHub ??= {
  running: new Set<string>(),
  subs: new Map<string, Set<Listener>>(),
};

export function subscribe(jobId: string, fn: Listener): () => void {
  let set = hub.subs.get(jobId);
  if (!set) hub.subs.set(jobId, (set = new Set()));
  set.add(fn);
  return () => {
    set.delete(fn);
    if (set.size === 0) hub.subs.delete(jobId);
  };
}

export function publish(jobId: string, e: OfficeEvent): void {
  for (const fn of hub.subs.get(jobId) ?? []) {
    try {
      fn(e);
    } catch {
      /* a closed stream must not break the pipeline */
    }
  }
}

export const isRunning = (jobId: string) => hub.running.has(jobId);

/**
 * Marks a job as being worked on by something beside the pipeline (the
 * self-fix loop), so no other action starts on it meanwhile. Returns the
 * function that releases it, or null when the job is already being worked on.
 */
export function holdJob(jobId: string): (() => void) | null {
  if (hub.running.has(jobId)) return null;
  hub.running.add(jobId);
  return () => hub.running.delete(jobId);
}

// ---------- helpers ----------

function apply(db: DB, jobId: string, e: JobEvent): void {
  const next = transition(jobStateOf(db, jobId), e);
  updateJob(db, jobId, { stage: next.stage, status: next.status });
}

function patchFlow(db: DB, jobId: string, fn: (f: JobFlowState) => void): void {
  const f = getFlow(db, jobId);
  fn(f);
  setFlow(db, jobId, f);
}

/** job-log.json: everything that happened, with cost per agent. */
export function writeJobLog(db: DB, jobId: string): void {
  const job = getJob(db, jobId);
  if (!job) return;
  const client = getClient(db, job.client_id)!;
  const log = {
    jobId, title: job.title, client: client.name, stage: job.stage, status: job.status,
    costUsd: Number(job.cost_usd.toFixed(6)), costCapUsd: job.cost_cap_usd,
    costByAgent: costByAgent(db, jobId).map((c) => ({ ...c, cost_usd: Number(c.cost_usd.toFixed(6)) })),
    events: listEvents(db, jobId).map((e) => ({ at: e.created_at, agent: e.agent_id, type: e.type, message: e.message })),
    writtenAt: new Date().toISOString(),
  };
  try {
    writeJobFile(client.slug, jobId, "job-log.json", JSON.stringify(log, null, 2) + "\n");
  } catch {
    /* draft client slug etc.: the log stays in the database */
  }
}

/** Records a non-output result on the job. Returns true if the pipeline may continue. */
function settle(db: DB, jobId: string, agentId: AgentId, r: RunResult<unknown>): boolean {
  if (r.kind === "output") return true;
  if (r.kind === "question") {
    patchFlow(db, jobId, (f) => {
      f.question = { agentId, question: r.question };
      f.questionsAsked[agentId] = (f.questionsAsked[agentId] ?? 0) + 1;
    });
    apply(db, jobId, { type: "question_asked" });
    return false;
  }
  if (r.kind === "paused") {
    updateJob(db, jobId, { status: "paused" });
    addEvent(db, jobId, "sam", "paused", r.message);
    return false;
  }
  patchFlow(db, jobId, (f) => {
    f.error = { agentId, message: r.message };
  });
  apply(db, jobId, { type: "agent_failed" });
  return false;
}

// ---------- the pipeline ----------

/** Runs agents from the job's current stage until a gate, question, failure, pause, or the end. */
export async function runPipeline(db: DB, jobId: string, streamer: ModelStreamer): Promise<void> {
  if (hub.running.has(jobId)) return;
  hub.running.add(jobId);
  const pub = (e: OfficeEvent) => publish(jobId, e);
  const samRun = insertRun(db, { job_id: jobId, agent_id: "sam", status: "thinking", summary: "Running the pipeline…" });
  let stopNote = "Stopped.";

  const run = <K extends "arjun" | "lena" | "kai" | "rosa" | "omar" | "priya" | "leo">(
    agent: K,
    doing: string,
    finalize: (data: never) => ReturnType<(typeof FINALIZE)[K]>,
    extra: InputExtra = {},
  ) => {
    const flow = getFlow(db, jobId);
    return runAgent({
      db, jobId, streamer, publish: pub, doing,
      spec: SPECS[agent] as never,
      input: buildInput(db, agent, loadJobFiles(db, jobId), extra),
      allowQuestion: (flow.questionsAsked[agent] ?? 0) < MAX_QUESTIONS_PER_AGENT,
      finalize: finalize as never,
    }) as Promise<RunResult<unknown>>;
  };

  try {
    for (;;) {
      const job = getJob(db, jobId);
      if (!job) return;
      const flow = getFlow(db, jobId);
      if (job.status === "done") { stopNote = "Job done."; break; }
      if (!isPipelineStage(job.stage)) { stopNote = `Waiting at "${STAGE_LABEL[job.stage as JobStage] ?? job.stage}".`; break; }
      if (flow.gate || flow.question || job.status !== "active") { stopNote = "Waiting for you."; break; }
      const spend = canSpend(jobStateOf(db, jobId));
      if (!spend.ok) {
        updateJob(db, jobId, { status: "paused" });
        addEvent(db, jobId, "sam", "paused", spend.reason);
        stopNote = "Paused by the cost cap.";
        break;
      }

      const files = loadJobFiles(db, jobId);
      const hasNotes = (a: string) => (flow.notes[a]?.length ?? 0) > 0;

      // Each stage needs the earlier agents' work (missing on Phase 1 demo jobs).
      const missing =
        !files.brief ? "an approved brief"
        : job.stage !== "requirements" && !files.requirements ? "requirements"
        : ["build_qa", "security", "docs_proposal"].includes(job.stage) && !files.architecture ? "an architecture"
        : ["security", "docs_proposal"].includes(job.stage) && !files.build ? "a built workflow"
        : null;
      if (missing) {
        settle(db, jobId, "sam", { kind: "failed", message: `This job has no ${missing} from the team, so it can't continue. (Demo jobs can't be run; start a new job with Maya.)` });
        stopNote = `Missing ${missing}.`;
        break;
      }

      if (job.stage === "requirements") {
        const r = await run("arjun", "Writing requirements", (d) => FINALIZE.arjun(loadJobFiles(db, jobId), d), {
          previousOutput: hasNotes("arjun") ? files.requirements : undefined,
        });
        if (!settle(db, jobId, "arjun", r)) { stopNote = "Stopped at requirements."; break; }
        apply(db, jobId, { type: "requirements_done" });
        continue;
      }

      if (job.stage === "architecture") {
        const r = await run("lena", "Designing the workflow", (d) => FINALIZE.lena(loadJobFiles(db, jobId), d), {
          previousOutput: hasNotes("lena") ? files.architecture : undefined,
        });
        if (!settle(db, jobId, "lena", r)) { stopNote = "Stopped at architecture."; break; }
        apply(db, jobId, { type: "architecture_done" });
        patchFlow(db, jobId, (f) => { f.gate = "architecture"; });
        addEvent(db, jobId, "sam", "gate", "Architecture ready. Waiting for the owner's approval.");
        stopNote = "Architecture is waiting for your approval.";
        break;
      }

      if (job.stage === "build_qa") {
        const round = flow.qaLoops + 1;
        if (!flow.rosaPending && !flow.handover?.pending) {
          // Kai is told the owner's real saved logins, and gets the exact definition of every planned kind of step.
          const facts = await gatherKaiFacts(files.architecture, undefined, { db, jobId });
          const k = await run("kai", round === 1 ? "Building the workflow" : `Fixing the workflow (round ${round})`, (d) => FINALIZE.kai(loadJobFiles(db, jobId), d), { qaRound: round, facts });
          if (!settle(db, jobId, "kai", k)) { stopNote = "Stopped at build."; break; }
          patchFlow(db, jobId, (f) => { f.handover = { ...(f.handover ?? {}), pending: true, passes: 0 }; });
          continue; // re-check cap/status before the check
        }
        if (!flow.rosaPending) {
          // Kai's check of every step (in code, free). What it finds and Kai can settle with the real lists goes back to him, at most twice.
          const passes = flow.handover?.passes ?? 0;
          const { report, runId } = await checkEveryStep(db, jobId, pub);
          if (itemsForKai(report).length > 0 && passes < MAX_HANDOVER_PASSES) {
            closeCheck(db, jobId, runId, report, false, pub);
            const facts = await gatherKaiFacts(files.architecture, undefined, { db, jobId });
            const k = await run("kai", `Filling in what the check found (pass ${passes + 1})`, (d) => FINALIZE.kai(loadJobFiles(db, jobId), d), { handover: report, facts });
            if (!settle(db, jobId, "kai", k)) { stopNote = "Stopped at build."; break; }
            patchFlow(db, jobId, (f) => { f.handover = { ...(f.handover ?? {}), pending: true, passes: passes + 1 }; });
            continue; // the check runs again on what Kai changed
          }
          closeCheck(db, jobId, runId, report, true, pub);
          patchFlow(db, jobId, (f) => { f.rosaPending = true; });
          continue; // re-check cap/status before Rosa
        }
        // Rosa's deterministic checks run in code first; her LLM review only runs if they pass.
        const validation = validateWorkflows({ workflow: files.build!.workflow, errorWorkflow: files.build!.errorWorkflow }, loadCatalog());
        if (!validation.ok) {
          const fin = FINALIZE.rosaAutoFail(files, round, validation);
          insertRun(db, {
            job_id: jobId, agent_id: "rosa", status: "done", summary: fin.summary, output_md: fin.md,
            output_json: JSON.stringify(fin.json, null, 2), finished_at: new Date().toISOString(),
          });
          addEvent(db, jobId, "rosa", "done", fin.summary);
          pub({ type: "agent", agentId: "rosa", status: "done", message: `Rosa: ${fin.summary}` });
        } else {
          const q = await run("rosa", `Reviewing the workflow (round ${round})`, (d) => FINALIZE.rosa(loadJobFiles(db, jobId), d, round, validation), { qaRound: round });
          if (!settle(db, jobId, "rosa", q)) { stopNote = "Stopped at QA."; break; }
        }
        patchFlow(db, jobId, (f) => { f.rosaPending = false; });
        const qa = loadJobFiles(db, jobId).qa!;
        if (qaPassed(qa)) {
          apply(db, jobId, { type: "qa_passed" });
          continue;
        }
        patchFlow(db, jobId, (f) => { f.qaLoops = round; });
        if (round >= MAX_QA_LOOPS) {
          patchFlow(db, jobId, (f) => { f.gate = "qa_stuck"; });
          apply(db, jobId, { type: "qa_stuck" });
          addEvent(db, jobId, "sam", "gate", `QA failed ${MAX_QA_LOOPS} rounds. Asking the owner.`);
          stopNote = `Kai and Rosa didn't converge in ${MAX_QA_LOOPS} rounds. Your call.`;
          break;
        }
        continue;
      }

      if (job.stage === "security") {
        const r = await run("omar", "Reviewing security", (d) => FINALIZE.omar(loadJobFiles(db, jobId), d));
        if (!settle(db, jobId, "omar", r)) { stopNote = "Stopped at security."; break; }
        apply(db, jobId, { type: "security_done" });
        continue;
      }

      if (job.stage === "docs_proposal") {
        const [p, l] = await Promise.all([
          run("priya", "Writing the client documents", (d) => FINALIZE.priya(loadJobFiles(db, jobId), d)),
          run("leo", "Writing the proposal", (d) => FINALIZE.leo(loadJobFiles(db, jobId), d)),
        ]);
        const okP = settle(db, jobId, "priya", p);
        const okL = settle(db, jobId, "leo", l);
        if (!okP || !okL) { stopNote = "Stopped at documents."; break; }
        // A cap crossing during the last calls must not block finishing: the work is done.
        updateJob(db, jobId, { status: "active" });
        apply(db, jobId, { type: "docs_done" });
        addEvent(db, jobId, "sam", "done", "Job done. Package saved.");
        stopNote = "Job done. Package saved.";
        break;
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    patchFlow(db, jobId, (f) => { f.error = { agentId: "sam", message }; });
    try { apply(db, jobId, { type: "agent_failed" }); } catch { /* keep the original error */ }
    stopNote = `Pipeline error: ${message}`;
  } finally {
    hub.running.delete(jobId);
    const j = getJob(db, jobId);
    updateRun(db, samRun, {
      status: j?.status === "done" ? "done" : getFlow(db, jobId).error ? "error" : "waiting",
      summary: stopNote, finished_at: new Date().toISOString(),
    });
    writeJobLog(db, jobId);
    pub({ type: "job", message: stopNote });
  }
}

/** Fire-and-forget start; errors are recorded on the job by runPipeline itself. */
export function startPipeline(db: DB, jobId: string, streamer: ModelStreamer): void {
  void runPipeline(db, jobId, streamer);
}

// ---------- owner actions ----------

export class ActionError extends Error {}

function guard<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof TransitionError) throw new ActionError(err.message);
    throw err;
  }
}

/** Approve / Request changes at a gate (architecture review, or QA stuck after 3 rounds). */
export function gateDecision(db: DB, jobId: string, streamer: ModelStreamer, d: { action: "approve" | "changes"; text?: string }): void {
  if (isRunning(jobId)) throw new ActionError("The team is still working on this job.");
  const flow = getFlow(db, jobId);
  const text = d.text?.trim() ?? "";
  if (d.action === "changes" && text.length < 3) throw new ActionError("Say what should change.");

  if (flow.gate === "architecture") {
    if (d.action === "approve") {
      guard(() => apply(db, jobId, { type: "architecture_approved" }));
      patchFlow(db, jobId, (f) => { f.gate = null; f.qaLoops = 0; f.rosaPending = false; });
      addEvent(db, jobId, "owner", "approve", "Architecture approved.");
      return startPipeline(db, jobId, streamer);
    }
    addEvent(db, jobId, "owner", "changes", `Requested changes: ${text}`);
    void routeChangeRequest(db, jobId, streamer, text);
    return;
  }

  if (flow.gate === "qa_stuck") {
    if (d.action === "approve") {
      guard(() => apply(db, jobId, { type: "qa_decision", accept: true }));
      patchFlow(db, jobId, (f) => { f.gate = null; });
      addEvent(db, jobId, "owner", "approve", "Accepted the workflow with open QA issues.");
    } else {
      guard(() => apply(db, jobId, { type: "qa_decision", accept: false }));
      patchFlow(db, jobId, (f) => {
        f.gate = null; f.qaLoops = 0; f.rosaPending = false;
        (f.notes.kai ??= []).push(`Owner guidance after QA failed ${MAX_QA_LOOPS} rounds: ${text}`);
      });
      addEvent(db, jobId, "owner", "changes", `Guidance for Kai: ${text}`);
    }
    return startPipeline(db, jobId, streamer);
  }
  throw new ActionError("This job isn't waiting for a decision.");
}

/** Sam decides whether a change request goes to Arjun or Lena, then the pipeline resumes there. */
async function routeChangeRequest(db: DB, jobId: string, streamer: ModelStreamer, text: string): Promise<void> {
  if (hub.running.has(jobId)) return;
  hub.running.add(jobId);
  let routed: "arjun" | "lena" | null = null;
  try {
    const files = loadJobFiles(db, jobId);
    const r = await runAgent({
      db, jobId, streamer, publish: (e) => publish(jobId, e), doing: "Routing your change request",
      spec: SPECS.sam, allowQuestion: false,
      input: [
        `Job: ${files.jobTitle} (client: ${files.clientName}). The owner reviewed the architecture and asked for changes.`,
        `## Owner's change request\n${text}`,
        `## Current requirements (summary)\n${files.requirements?.userStories.map((s) => `- ${s.id}: ${s.iWant}`).join("\n") ?? "(none)"}`,
        `## Current architecture (summary)\n${files.architecture?.overview ?? "(none)"}\nSteps: ${files.architecture?.steps.map((s) => `${s.name} [${s.nodeType}]`).join(" → ") ?? ""}`,
      ].join("\n\n"),
      finalize: (d) => ({ summary: `Sent your change request to ${AGENT_BY_ID[d.target].name}: ${d.reason}`, md: null, json: d }),
    });
    if (r.kind !== "output") {
      settle(db, jobId, "sam", r);
      return;
    }
    routed = r.data.target;
    patchFlow(db, jobId, (f) => {
      f.gate = null;
      (f.notes[r.data.target] ??= []).push(`Change request at architecture review: ${r.data.instruction} (owner's words: "${text}")`);
      if (r.data.target === "arjun") (f.notes.lena ??= []).push(`The requirements were revised after this owner request; redesign to match them: "${text}"`);
    });
    apply(db, jobId, { type: "changes_requested", target: r.data.target });
  } catch (err) {
    patchFlow(db, jobId, (f) => { f.error = { agentId: "sam", message: err instanceof Error ? err.message : String(err) }; });
  } finally {
    hub.running.delete(jobId);
    publish(jobId, { type: "job", message: routed ? `Change request sent to ${AGENT_BY_ID[routed].name}.` : "Could not route the change request." });
  }
  if (routed) await runPipeline(db, jobId, streamer);
}

/** The owner answers an agent's question; the pipeline resumes with that agent. */
export function answerQuestion(db: DB, jobId: string, streamer: ModelStreamer, answer: string): void {
  if (isRunning(jobId)) throw new ActionError("The team is still working on this job.");
  const flow = getFlow(db, jobId);
  if (!flow.question) throw new ActionError("No agent is waiting for an answer on this job.");
  const { agentId, question } = flow.question;
  guard(() => apply(db, jobId, { type: "question_answered" }));
  patchFlow(db, jobId, (f) => {
    (f.notes[agentId] ??= []).push(`You asked: "${question}" The owner answered: "${answer.trim()}"`);
    f.question = null;
  });
  addEvent(db, jobId, "owner", "answer", `Answered ${AGENT_BY_ID[agentId as AgentId]?.name ?? agentId}: ${answer.trim()}`);
  startPipeline(db, jobId, streamer);
}

/**
 * Leo writes the proposal again (for example after the price list changed).
 * Works on a finished job too; the cost cap still applies.
 */
export async function redoProposal(db: DB, jobId: string, streamer: ModelStreamer): Promise<string> {
  if (isRunning(jobId)) throw new ActionError("The team is still working on this job.");
  const files = loadJobFiles(db, jobId);
  if (!files.brief || !files.requirements || !files.architecture) throw new ActionError("Leo needs the brief, requirements and architecture first.");
  hub.running.add(jobId);
  try {
    const r = await runAgent({
      db, jobId, streamer, publish: (e) => publish(jobId, e), doing: "Rewriting the proposal",
      spec: SPECS.leo, allowQuestion: false, evenWhenDone: true,
      input: buildInput(db, "leo", files),
      finalize: (d) => FINALIZE.leo(loadJobFiles(db, jobId), d),
    });
    if (r.kind === "output") return "Proposal rewritten with the current price list.";
    throw new ActionError(r.kind === "question" ? r.question : r.message);
  } finally {
    hub.running.delete(jobId);
    writeJobLog(db, jobId);
    publish(jobId, { type: "job", message: "Proposal updated." });
  }
}

/** Continue after a failure, a restart, or a raised cost cap. */
export function resumeJob(db: DB, jobId: string, streamer: ModelStreamer): void {
  if (isRunning(jobId)) throw new ActionError("The team is already working on this job.");
  const job = getJob(db, jobId);
  if (!job) throw new ActionError("Job not found.");
  if (!isPipelineStage(job.stage)) throw new ActionError("Nothing to resume at this stage.");
  const flow = getFlow(db, jobId);
  if (flow.gate || flow.question) throw new ActionError("This job is waiting for your decision or answer, not a resume.");
  closeStaleRuns(db, jobId);
  guard(() => apply(db, jobId, { type: "resumed" }));
  patchFlow(db, jobId, (f) => { f.error = null; });
  addEvent(db, jobId, "owner", "resume", "Resumed the job.");
  startPipeline(db, jobId, streamer);
}
