import type { ModelStreamer } from "./agents/llm";
import { runAgent, type OfficeEvent, type RunResult } from "./agents/runner";
import { FINALIZE, SPECS, buildInput, loadJobFiles, type InputExtra } from "./agents/team";
import { addEvent, getFlow, getJob, insertRun, setFlow, type DB } from "./db";
import { MAX_HANDOVER_PASSES, itemsForKai } from "./handover/check";
import { checkEveryStep, closeCheck, gatherKaiFacts } from "./handover/run";
import { MAX_QA_LOOPS } from "./job-state";
import { loadCatalog } from "./knowledge";
import { isRunning, writeJobLog } from "./orchestrator";
import { qaPassed } from "./schemas/team";
import { validateWorkflows } from "./validator";

/**
 * Rebuilds the workflow of a FINISHED job: Kai builds again from the same
 * brief, requirements and architecture, and Rosa checks it, exactly as in the
 * build step of the pipeline (her automatic checks first, at most 3 rounds).
 *
 * For when a building rule changed after a job was delivered. It is a tool
 * beside the pipeline, not part of it: the job stays "done", nothing is
 * pushed to n8n, and the job's cost cap still applies. The security review,
 * the guides and the proposal are NOT redone here.
 *
 * Run it with: npm run rebuild:job -- <job id>
 */

export class RebuildError extends Error {}

export interface RebuildResult {
  ok: boolean;
  rounds: number;
  summary: string;
  costUsd: number;
}

export async function rebuildWorkflow(
  db: DB,
  jobId: string,
  streamer: ModelStreamer,
  opts: {
    notes?: { kai?: string; rosa?: string };
    publish?: (e: OfficeEvent) => void;
    /** "Fix or change this job": the owner's change request. Kai changes his current build with it instead of building afresh. */
    change?: string;
    /** The caller already holds the job (lib/self-fix/change.ts), so "the team is working" is this very rebuild. */
    held?: boolean;
  } = {},
): Promise<RebuildResult> {
  const job = getJob(db, jobId);
  if (!job) throw new RebuildError("Job not found.");
  if (job.status !== "done") throw new RebuildError("Only a finished job can be rebuilt this way. A job that is still running goes through the normal steps.");
  if (!opts.held && isRunning(jobId)) throw new RebuildError("The team is still working on this job.");
  const first = loadJobFiles(db, jobId);
  if (!first.brief || !first.requirements || !first.architecture) throw new RebuildError("Kai needs the brief, requirements and architecture first.");

  const publish = opts.publish ?? (() => {});
  const before = job.cost_usd;
  // The owner's instruction for this rebuild is kept with the job, like any other owner instruction.
  if (opts.notes?.kai || opts.notes?.rosa) {
    const flow = getFlow(db, jobId);
    if (opts.notes.kai) (flow.notes.kai ??= []).push(opts.notes.kai);
    if (opts.notes.rosa) (flow.notes.rosa ??= []).push(opts.notes.rosa);
    setFlow(db, jobId, flow);
  }
  addEvent(db, jobId, "owner", "rebuild", opts.change ? "Asked Kai to change the workflow of this finished job." : "Asked Kai to rebuild the workflow of this finished job.");

  const stop = (r: RunResult<unknown>): string | null => (r.kind === "output" ? null : r.kind === "question" ? r.question : r.message);
  let summary = "";
  let rounds = 0;
  let ok = false;
  try {
    for (let round = 1; round <= MAX_QA_LOOPS; round++) {
      rounds = round;
      const kai = async (doing: string, extra: InputExtra) =>
        (await runAgent({
          db, jobId, streamer, publish, doing,
          spec: SPECS.kai as never, allowQuestion: false, evenWhenDone: true,
          input: buildInput(db, "kai", loadJobFiles(db, jobId), { ...extra, facts: await gatherKaiFacts(first.architecture, undefined, { db, jobId }) }),
          finalize: ((d: never) => FINALIZE.kai(loadJobFiles(db, jobId), d)) as never,
        })) as RunResult<unknown>;
      let kaiStopped = stop(await kai(
        round === 1 ? (opts.change ? "Changing the workflow as you asked" : "Rebuilding the workflow") : `Fixing the workflow (round ${round})`,
        { qaRound: round, ...(round === 1 && opts.change ? { change: { note: opts.change } } : {}) },
      ));
      // Kai's check of every step, as in the pipeline's build step: what it finds goes back to him at most twice.
      for (let pass = 0; !kaiStopped; pass++) {
        const { report, runId } = await checkEveryStep(db, jobId, publish);
        const fill = itemsForKai(report).length > 0 && pass < MAX_HANDOVER_PASSES;
        closeCheck(db, jobId, runId, report, !fill, publish);
        if (!fill) break;
        kaiStopped = stop(await kai(`Filling in what the check found (pass ${pass + 1})`, { handover: report }));
      }
      if (kaiStopped) { summary = `Kai stopped: ${kaiStopped}`; break; }

      // Rosa's automatic checks run in code first; her review only runs if they pass.
      const files = loadJobFiles(db, jobId);
      const validation = validateWorkflows({ workflow: files.build!.workflow, errorWorkflow: files.build!.errorWorkflow }, loadCatalog());
      if (!validation.ok) {
        const fin = FINALIZE.rosaAutoFail(files, round, validation);
        insertRun(db, { job_id: jobId, agent_id: "rosa", status: "done", summary: fin.summary, output_md: fin.md, output_json: JSON.stringify(fin.json, null, 2), finished_at: new Date().toISOString() });
        addEvent(db, jobId, "rosa", "done", fin.summary);
        summary = fin.summary;
      } else {
        const q = (await runAgent({
          db, jobId, streamer, publish, doing: `Reviewing the rebuilt workflow (round ${round})`,
          spec: SPECS.rosa as never, allowQuestion: false, evenWhenDone: true,
          input: buildInput(db, "rosa", files, { qaRound: round }),
          finalize: ((d: never) => FINALIZE.rosa(loadJobFiles(db, jobId), d, round, validation)) as never,
        })) as RunResult<unknown>;
        const rosaStopped = stop(q);
        if (rosaStopped) { summary = `Rosa stopped: ${rosaStopped}`; break; }
      }
      const qa = loadJobFiles(db, jobId).qa!;
      if (qaPassed(qa)) {
        ok = true;
        summary = `Rebuilt and passed QA in round ${round}. ${qa.summary}`;
        break;
      }
      summary = `QA round ${round} failed: ${qa.issues.filter((i) => i.severity !== "minor").map((i) => i.problem).join(" | ").slice(0, 600)}`;
    }
  } finally {
    addEvent(db, jobId, "sam", "rebuild", ok ? `${summary} The copy pushed to n8n earlier is the old build: use "Push again" for a new one.` : `Rebuild did not finish cleanly. ${summary}`);
    writeJobLog(db, jobId);
  }
  return { ok, rounds, summary, costUsd: Number(((getJob(db, jobId)?.cost_usd ?? before) - before).toFixed(4)) };
}
