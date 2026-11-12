import type { JobStage } from "../config/agents";

/**
 * Job state machine. Pure functions, no I/O, so it can be unit-tested.
 * Phase 2 covers intake -> brief_review -> requirements. Later phases add
 * their transitions here.
 */

export type JobStatus = "active" | "paused" | "waiting" | "done" | "failed";

export interface JobState {
  stage: JobStage;
  status: JobStatus;
  cost_usd: number;
  cost_cap_usd: number;
}

export type JobEvent =
  | { type: "brief_submitted" }
  | { type: "brief_approved" }
  | { type: "owner_message" }
  | { type: "agent_failed" }
  | { type: "cost_added"; usd: number }
  | { type: "cap_raised"; newCapUsd: number };

export class TransitionError extends Error {}

/** Stages where the main chat talks to Maya about this job. */
export function isMayaStage(stage: string): boolean {
  return stage === "intake" || stage === "brief_review";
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

export function transition(s: JobState, e: JobEvent): JobState {
  switch (e.type) {
    case "owner_message":
      if (!isMayaStage(s.stage)) throw new TransitionError(`Maya only handles intake; job is at "${s.stage}".`);
      if (s.status === "paused") throw new TransitionError("Job is paused by the cost cap.");
      // Owner replied (or asked for brief changes): Maya is working.
      return { ...s, status: "active" };

    case "brief_submitted":
      if (!isMayaStage(s.stage)) throw new TransitionError(`Cannot submit a brief at stage "${s.stage}".`);
      return { ...s, stage: "brief_review", status: "waiting" };

    case "brief_approved":
      if (s.stage !== "brief_review") throw new TransitionError("There is no brief waiting for approval.");
      return { ...s, stage: "requirements", status: "active" };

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
