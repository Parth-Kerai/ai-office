import type { JobStage } from "../config/agents";

/**
 * Job state machine. Pure functions, no I/O, so it can be unit-tested.
 *
 * Pipeline: intake (Maya) → brief_review [gate] → requirements (Arjun) →
 * architecture (Lena) → architecture_review [gate] → build_qa (Kai ↔ Rosa,
 * max 3 rounds) → security (Omar) → docs_proposal (Priya + Leo) → done.
 */

export type JobStatus = "active" | "paused" | "waiting" | "done" | "failed";

export interface JobState {
  stage: JobStage;
  status: JobStatus;
  cost_usd: number;
  cost_cap_usd: number;
}

export type JobEvent =
  // intake
  | { type: "owner_message" }
  | { type: "brief_submitted" }
  | { type: "brief_approved" }
  // pipeline
  | { type: "requirements_done" }
  | { type: "architecture_done" }
  | { type: "architecture_approved" }
  | { type: "changes_requested"; target: "arjun" | "lena" }
  | { type: "qa_passed" }
  | { type: "qa_stuck" }
  | { type: "qa_decision"; accept: boolean }
  | { type: "security_done" }
  | { type: "docs_done" }
  // interruptions
  | { type: "question_asked" }
  | { type: "question_answered" }
  | { type: "agent_failed" }
  | { type: "resumed" }
  | { type: "cost_added"; usd: number }
  | { type: "cap_raised"; newCapUsd: number };

export class TransitionError extends Error {}

/** Kai ↔ Rosa rounds before the owner is asked. */
export const MAX_QA_LOOPS = 3;

/** Stages where the main chat talks to Maya about this job. */
export function isMayaStage(stage: string): boolean {
  return stage === "intake" || stage === "brief_review";
}

/** Stages Sam's pipeline runs agents in. */
export function isPipelineStage(stage: string): boolean {
  return ["requirements", "architecture", "build_qa", "security", "docs_proposal"].includes(stage);
}

export function isOverCap(s: Pick<JobState, "cost_usd" | "cost_cap_usd">): boolean {
  return s.cost_usd >= s.cost_cap_usd;
}

/** Can an agent call the API for this job right now? */
export function canSpend(s: JobState): { ok: true } | { ok: false; reason: string } {
  if (s.status === "paused" || isOverCap(s)) {
    return {
      ok: false,
      reason: `Job paused: cost $${s.cost_usd.toFixed(2)} reached the $${s.cost_cap_usd.toFixed(2)} cap. Raise the cap to continue.`,
    };
  }
  if (s.status === "done") return { ok: false, reason: "This job is finished." };
  return { ok: true };
}

function need(s: JobState, stage: JobStage, what: string): void {
  if (s.stage !== stage) throw new TransitionError(`Cannot ${what}: job is at "${s.stage}", not "${stage}".`);
}

export function transition(s: JobState, e: JobEvent): JobState {
  switch (e.type) {
    case "owner_message":
      if (!isMayaStage(s.stage)) throw new TransitionError(`Maya only handles intake; job is at "${s.stage}".`);
      if (s.status === "paused") throw new TransitionError("Job is paused by the cost cap.");
      return { ...s, status: "active" };

    case "brief_submitted":
      if (!isMayaStage(s.stage)) throw new TransitionError(`Cannot submit a brief at stage "${s.stage}".`);
      return { ...s, stage: "brief_review", status: "waiting" };

    case "brief_approved":
      if (s.stage !== "brief_review") throw new TransitionError("There is no brief waiting for approval.");
      return { ...s, stage: "requirements", status: "active" };

    case "requirements_done":
      need(s, "requirements", "finish requirements");
      return { ...s, stage: "architecture" };

    case "architecture_done":
      need(s, "architecture", "finish the architecture");
      return { ...s, stage: "architecture_review", status: "waiting" };

    case "architecture_approved":
      need(s, "architecture_review", "approve the architecture");
      return { ...s, stage: "build_qa", status: "active" };

    case "changes_requested":
      need(s, "architecture_review", "request changes");
      return { ...s, stage: e.target === "arjun" ? "requirements" : "architecture", status: "active" };

    case "qa_passed":
      need(s, "build_qa", "pass QA");
      return { ...s, stage: "security" };

    case "qa_stuck":
      need(s, "build_qa", "stop the QA loop");
      return { ...s, status: "waiting" };

    case "qa_decision":
      need(s, "build_qa", "decide on QA");
      // accept = deliver as is (go on to security); otherwise Kai tries again with guidance.
      return e.accept ? { ...s, stage: "security", status: "active" } : { ...s, status: "active" };

    case "security_done":
      need(s, "security", "finish the security review");
      return { ...s, stage: "docs_proposal" };

    case "docs_done":
      need(s, "docs_proposal", "finish the documents");
      return { ...s, stage: "done", status: "done" };

    case "question_asked":
      return { ...s, status: "waiting" };

    case "question_answered":
    case "resumed":
      if (s.status === "done") throw new TransitionError("This job is finished.");
      if (isOverCap(s)) throw new TransitionError("Job is over its cost cap. Raise the cap first.");
      return { ...s, status: "active" };

    case "agent_failed":
      // Stay on the same stage so the owner can retry.
      return { ...s, status: "waiting" };

    case "cost_added": {
      const cost_usd = s.cost_usd + Math.max(0, e.usd);
      const next = { ...s, cost_usd };
      return isOverCap(next) && s.status !== "done" ? { ...next, status: "paused" } : next;
    }

    case "cap_raised": {
      if (!(e.newCapUsd > s.cost_cap_usd)) throw new TransitionError("New cap must be higher than the current cap.");
      if (e.newCapUsd > 50) throw new TransitionError("Cap above $50 is not allowed from the app.");
      const next = { ...s, cost_cap_usd: e.newCapUsd };
      return next.status === "paused" && !isOverCap(next) ? { ...next, status: "waiting" } : next;
    }
  }
}
