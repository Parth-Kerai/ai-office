import type { ModelStreamer } from "../agents/llm";
import type { OfficeEvent } from "../agents/runner";
import { loadJobFiles } from "../agents/team";
import { addEvent, getFlow, getJob, setFlow, type DB, type JobFlowState } from "../db";
import { CHANGE_NOTE_MAX, CHANGE_NOTE_MIN, type ChangeState } from "../job-tools";
import { holdJob, publish } from "../orchestrator";
import { rebuildWorkflow } from "../rebuild";
import { finishJob } from "./finish";
import { needsAnswers, prepareAsk, runSelfFix, type SelfFixDeps } from "./loop";
import { putBack, snapshot } from "./proven";

/**
 * "Fix or change this job" (the owner's request of 2026-11-15): the owner
 * types what is wrong or what should change on a FINISHED job. Kai changes
 * his current build with that note, Rosa reviews it and writes her tests
 * again (`rebuildWorkflow`, at most 3 rounds), and then "Test and fix" runs
 * by itself (`runSelfFix`), ending at the finish line.
 *
 * It only strings together what already exists, so every rule of those parts
 * holds unchanged: the job stays "done", nothing is pushed, only a
 * switched-off [TEST] copy is run, the job's cost cap and the loop's own
 * limit apply, and the real workflow is only changed by the finish line's
 * own rules (never one that is switched on or was changed by hand, without
 * the owner's yes). Omar, Priya and Leo are not rerun.
 */

export class ChangeError extends Error {}

const patch = (db: DB, jobId: string, fn: (f: JobFlowState) => void): JobFlowState => {
  const f = getFlow(db, jobId);
  fn(f);
  setFlow(db, jobId, f);
  return f;
};

/**
 * "Test and fix", and when every test passes, the finish line with neither
 * flag: that can only change a real workflow that is switched off and
 * untouched since the office saved it. Anything else waits for the owner.
 */
export async function testThenFinish(db: DB, jobId: string, streamer: ModelStreamer, deps: SelfFixDeps): Promise<void> {
  const state = await runSelfFix(db, jobId, streamer, deps);
  if (state.status !== "passed") return;
  const finish = await finishJob(db, jobId, deps.client);
  publish(jobId, { type: "job", message: finish.status === "applied" ? "The tested build is in your real workflow. Your go-live list is ready." : "All tests pass. The real workflow was not changed: see the finish line." });
}

export interface ChangeDeps extends SelfFixDeps {
  /** Test hooks: the two parts this strings together. */
  rebuild?: typeof rebuildWorkflow;
  test?: typeof testThenFinish;
}

/**
 * Starts a change. Throws a ChangeError, before anything is paid for, when
 * it cannot start. Otherwise the work runs on in the server and the returned
 * promise ends with where it stands (also kept on the job as `flow.change`).
 */
export function startChange(db: DB, jobId: string, streamer: ModelStreamer, rawNote: string, deps: ChangeDeps): Promise<ChangeState> {
  const note = rawNote.trim();
  if (note.length < CHANGE_NOTE_MIN) throw new ChangeError("Say what is wrong or what you want changed.");
  if (note.length > CHANGE_NOTE_MAX) throw new ChangeError(`Keep the note under ${CHANGE_NOTE_MAX} characters.`);
  const job = getJob(db, jobId);
  if (!job) throw new ChangeError("Job not found.");
  if (job.status !== "done") throw new ChangeError("A job can be fixed or changed this way once it is finished. This job is still with the team.");
  const files = loadJobFiles(db, jobId);
  if (!files.build || !files.qa) throw new ChangeError("This job has no build and test plan yet.");
  const release = holdJob(jobId);
  if (!release) throw new ChangeError("The team is still working on this job.");

  // What the job goes back to if the change does not pass Rosa's review: its build, its test plan and its notes.
  const before = snapshot(db, jobId);
  let reviewed = false;
  const backAsItWas = (): boolean => {
    try {
      return before ? putBack(db, jobId, before, "The change you asked for did not pass Rosa's review, so the workflow is back as it was before it.") : false;
    } catch {
      return false;
    }
  };
  const at = new Date().toISOString();
  const set = (status: ChangeState["status"], summary: string): ChangeState => patch(db, jobId, (f) => { f.change = { note, at, status, summary }; }).change!;
  const pub = (e: OfficeEvent) => publish(jobId, e);
  let held = true;
  const free = () => {
    if (held) release();
    held = false;
  };
  set("rebuilding", "");
  addEvent(db, jobId, "owner", "change", `Asked for a fix or change: "${note}"`);

  return (async () => {
    try {
      pub({ type: "job", message: "Kai is changing the workflow as you asked…" });
      const day = at.slice(0, 10);
      const r = await (deps.rebuild ?? rebuildWorkflow)(db, jobId, streamer, {
        change: note, held: true, publish: pub,
        notes: {
          kai: `Change request on the finished job (${day}): ${note}`,
          rosa: `The owner asked for this change on the finished job (${day}). Check that the build does it, and cover it in your tests: ${note}`,
        },
      });
      if (!r.ok) {
        // A build Rosa rejected is not left as the job's build: Push and the package would carry it.
        const restored = backAsItWas();
        pub({ type: "job", message: `The change did not pass Rosa's review. No test was run.${restored ? " The workflow is back as it was before." : ""}` });
        return set("rebuild_failed", `${r.summary}${restored ? " The workflow is back as it was before your change." : ""}`);
      }
      reviewed = true;

      // The once-per-job test questions were asked about the old build. A new step that writes into a real place, or a
      // new kind of message step, was never covered by the owner's answers: it is asked, never assumed.
      const before = getFlow(db, jobId);
      const ask = await prepareAsk(db, jobId, deps.tools);
      const newWrites = ask.writes.length > 0 && !(before.testAsk && before.testAsk.writes.length > 0);
      const newMessages = ask.messages.some((m) => !before.testAsk?.messages.some((o) => o.nodeType === m.nodeType));
      if (before.testSetup && (newWrites || newMessages)) patch(db, jobId, (f) => { delete f.testSetup; });
      if (needsAnswers(getFlow(db, jobId))) {
        const msg = "The workflow was changed and passed Rosa's review. Before it is tested, the office has a question about what tests may write and where test messages may go: open Rosa's panel and press “Test and fix”.";
        pub({ type: "job", message: msg });
        return set("needs_answers", msg);
      }

      set("testing", r.summary);
      free(); // "Test and fix" holds the job itself from here
      await (deps.test ?? testThenFinish)(db, jobId, streamer, deps);
      return getFlow(db, jobId).change!;
    } catch (err) {
      const why = err instanceof Error ? err.message : "error";
      // Stopped in the middle of the rebuild: whatever Kai had made so far was never reviewed.
      const restored = !reviewed && backAsItWas();
      pub({ type: "job", message: `The change stopped: ${why}` });
      return set("failed", `${why}${restored ? " The workflow is back as it was before your change." : ""}`);
    } finally {
      free();
    }
  })();
}
