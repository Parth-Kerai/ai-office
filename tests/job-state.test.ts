import { describe, expect, it } from "vitest";
import { canSpend, isMayaStage, transition, TransitionError, type JobState } from "@/lib/job-state";

const base: JobState = { stage: "intake", status: "active", cost_usd: 0, cost_cap_usd: 2 };

describe("job state machine", () => {
  it("intake → brief_review (waiting) → requirements on approval", () => {
    const a = transition(base, { type: "brief_submitted" });
    expect(a).toMatchObject({ stage: "brief_review", status: "waiting" });
    const b = transition(a, { type: "brief_approved" });
    expect(b).toMatchObject({ stage: "requirements", status: "active" });
  });

  it("lets the owner keep talking to Maya during brief review (to request changes)", () => {
    const review = transition(base, { type: "brief_submitted" });
    expect(transition(review, { type: "owner_message" })).toMatchObject({ stage: "brief_review", status: "active" });
    expect(transition(review, { type: "brief_submitted" }).stage).toBe("brief_review");
  });

  it("rejects approving with no brief, and Maya messages after intake", () => {
    expect(() => transition(base, { type: "brief_approved" })).toThrow(TransitionError);
    const req = { ...base, stage: "requirements" as const };
    expect(() => transition(req, { type: "owner_message" })).toThrow(TransitionError);
    expect(() => transition(req, { type: "brief_submitted" })).toThrow(TransitionError);
    expect(isMayaStage("intake")).toBe(true);
    expect(isMayaStage("brief_review")).toBe(true);
    expect(isMayaStage("requirements")).toBe(false);
  });

  it("pauses the job when cost reaches the cap", () => {
    const a = transition(base, { type: "cost_added", usd: 1.5 });
    expect(a).toMatchObject({ status: "active", cost_usd: 1.5 });
    const b = transition(a, { type: "cost_added", usd: 0.6 });
    expect(b.status).toBe("paused");
    expect(b.cost_usd).toBeCloseTo(2.1);
    expect(canSpend(b).ok).toBe(false);
    expect(() => transition(b, { type: "owner_message" })).toThrow(TransitionError);
  });

  it("ignores negative costs", () => {
    expect(transition(base, { type: "cost_added", usd: -5 }).cost_usd).toBe(0);
  });

  it("raising the cap un-pauses, but only to a higher cap and at most $50", () => {
    const paused = { ...base, cost_usd: 2.1, status: "paused" as const };
    expect(transition(paused, { type: "cap_raised", newCapUsd: 4 })).toMatchObject({ cost_cap_usd: 4, status: "waiting" });
    // still over the new cap → stays paused
    expect(transition({ ...paused, cost_usd: 5 }, { type: "cap_raised", newCapUsd: 4 }).status).toBe("paused");
    expect(() => transition(paused, { type: "cap_raised", newCapUsd: 2 })).toThrow(TransitionError);
    expect(() => transition(paused, { type: "cap_raised", newCapUsd: 51 })).toThrow(TransitionError);
  });

  it("refuses spending on finished jobs", () => {
    expect(canSpend({ ...base, status: "done" }).ok).toBe(false);
    expect(canSpend(base).ok).toBe(true);
  });
});
