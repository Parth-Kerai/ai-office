import { FINALIZE, loadJobFiles } from "../agents/team";
import { addEvent, getFlow, insertRun, setFlow, type DB, type JobFlowState } from "../db";
import type { Build, Qa } from "../schemas/team";
import { buildHash } from "./finish";

/**
 * The job's build is whatever Kai made last, also when that attempt was
 * rejected: a change that failed Rosa's review, or fixes that did not make a
 * test pass (found in the review of 2026-11-15). "Push to my n8n" and the
 * package would then carry a build nobody proved. Two things keep that from
 * happening:
 *
 *  - `putBack`: when a change or a fix clearly failed, the job gets back the
 *    build (and Rosa's test plan, the owner's notes and Kai's check) it had
 *    before that attempt. The failed attempt stays in Kai's history.
 *  - `buildTested`: whether the job's build is the one its tests passed on.
 *    Push asks first when it is not, and both offices say so.
 */

export interface Snapshot {
  build: Build;
  qa: Qa | null;
  notes: JobFlowState["notes"];
  handover: JobFlowState["handover"];
}

/** The job as it stands, to go back to if what comes next fails. */
export function snapshot(db: DB, jobId: string): Snapshot | null {
  const files = loadJobFiles(db, jobId);
  if (!files.build) return null;
  const flow = getFlow(db, jobId);
  return structuredClone({ build: files.build, qa: files.qa, notes: flow.notes, handover: flow.handover });
}

/**
 * Gives the job back the build it had before an attempt that failed. Saved
 * as a new run of Kai's that carries that build (the newest run of Kai is
 * always the job's build), and the files in the job's folder are written
 * again. Nothing is deleted: the failed attempt stays in the history.
 * Returns false when there was nothing to put back (the build is the same).
 */
export function putBack(db: DB, jobId: string, before: Snapshot, why: string): boolean {
  const files = loadJobFiles(db, jobId);
  // `qa` null in the snapshot: only the build is put back (the loop keeps sample data Rosa wrote again in between).
  const sameQa = before.qa === null || JSON.stringify(files.qa) === JSON.stringify(before.qa);
  if (files.build && buildHash(files.build) === buildHash(before.build) && sameQa) return false;
  const now = new Date().toISOString();
  let md: string | null = null;
  try {
    md = FINALIZE.kai(files, before.build).md; // writes workflow.json, error-workflow.json and the build notes again
  } catch {
    /* the folder could not be written: the build is still put back in the office */
  }
  insertRun(db, { job_id: jobId, agent_id: "kai", status: "done", summary: why.slice(0, 600), output_md: md, output_json: JSON.stringify(before.build, null, 2), finished_at: now });
  if (before.qa && JSON.stringify(files.qa) !== JSON.stringify(before.qa)) {
    let plan: string | null = null;
    try {
      plan = FINALIZE.rosa(loadJobFiles(db, jobId), before.qa, 1).md; // the test plan and the sample data files
    } catch {
      /* as above */
    }
    insertRun(db, { job_id: jobId, agent_id: "rosa", status: "done", summary: "The test plan is back as it was before the attempt that failed.", output_md: plan, output_json: JSON.stringify(before.qa, null, 2), finished_at: now });
  }
  const flow = getFlow(db, jobId);
  flow.notes = structuredClone(before.notes);
  if (before.handover) flow.handover = structuredClone(before.handover);
  setFlow(db, jobId, flow);
  addEvent(db, jobId, "kai", "restore", why);
  return true;
}

/**
 * Is the job's build the one its tests passed on?
 *  - "passed": the last go of "Test and fix" passed on exactly this build;
 *  - "not_passed": the office tested or changed this job, and this build is not one that passed;
 *  - "never": the office never tested this job by itself (the build went through Rosa's review only).
 */
export type Tested = "passed" | "not_passed" | "never";
export function buildTested(db: DB, jobId: string): Tested {
  const build = loadJobFiles(db, jobId).build;
  const flow = getFlow(db, jobId);
  if (!build || (!flow.selfFix && !flow.change)) return "never";
  return flow.selfFix?.status === "passed" && flow.selfFix.passedBuild === buildHash(build) ? "passed" : "not_passed";
}

export const NOT_TESTED_NOTE = "This build has not passed its tests: the last “Test and fix” did not end with every test passing, or the build changed afterwards. Run “Test and fix” in Rosa's panel first.";
