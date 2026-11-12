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

describe("pipeline transitions (Phase 3)", () => {
  const at = (stage: JobState["stage"], status: JobState["status"] = "active"): JobState => ({ ...base, stage, status });

  it("walks the whole pipeline in order", () => {
    let s = at("requirements");
    s = transition(s, { type: "requirements_done" });
    expect(s.stage).toBe("architecture");
    s = transition(s, { type: "architecture_done" });
    expect(s).toMatchObject({ stage: "architecture_review", status: "waiting" });
    s = transition(s, { type: "architecture_approved" });
    expect(s).toMatchObject({ stage: "build_qa", status: "active" });
    s = transition(s, { type: "qa_passed" });
    expect(s.stage).toBe("security");
    s = transition(s, { type: "security_done" });
    expect(s.stage).toBe("docs_proposal");
    s = transition(s, { type: "docs_done" });
    expect(s).toMatchObject({ stage: "done", status: "done" });
  });

  it("sends change requests back to requirements (Arjun) or architecture (Lena)", () => {
    const review = at("architecture_review", "waiting");
    expect(transition(review, { type: "changes_requested", target: "arjun" })).toMatchObject({ stage: "requirements", status: "active" });
    expect(transition(review, { type: "changes_requested", target: "lena" })).toMatchObject({ stage: "architecture", status: "active" });
  });

  it("handles a stuck QA loop: wait, then deliver as is or try again", () => {
    const stuck = transition(at("build_qa"), { type: "qa_stuck" });
    expect(stuck).toMatchObject({ stage: "build_qa", status: "waiting" });
    expect(transition(stuck, { type: "qa_decision", accept: true })).toMatchObject({ stage: "security", status: "active" });
    expect(transition(stuck, { type: "qa_decision", accept: false })).toMatchObject({ stage: "build_qa", status: "active" });
  });

  it("rejects steps taken at the wrong stage", () => {
    expect(() => transition(at("requirements"), { type: "architecture_approved" })).toThrow(TransitionError);
    expect(() => transition(at("architecture"), { type: "qa_passed" })).toThrow(TransitionError);
    expect(() => transition(at("build_qa"), { type: "docs_done" })).toThrow(TransitionError);
    expect(() => transition(at("security"), { type: "changes_requested", target: "lena" })).toThrow(TransitionError);
  });

  it("questions pause and answers resume; no resume over the cap or after done", () => {
    const asked = transition(at("architecture"), { type: "question_asked" });
    expect(asked).toMatchObject({ stage: "architecture", status: "waiting" });
    expect(transition(asked, { type: "question_answered" }).status).toBe("active");
    expect(() => transition({ ...asked, cost_usd: 2 }, { type: "resumed" })).toThrow(/cap/);
    expect(() => transition(at("done", "done"), { type: "resumed" })).toThrow(TransitionError);
  });
});
