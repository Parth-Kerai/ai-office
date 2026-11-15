import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { liveFeed } from "@/lib/studio/live";
import { SELF_FIX_TAG, approveQuestion, finishOffer, type FinishState } from "@/lib/studio/work";

const src = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
const addresses = (text: string) => [...new Set([...text.matchAll(/[`"](\/(?:api|print)\/[^`"]*)[`"]/g)].map((m) => m[1].replace(/\$\{[^}]+\}/g, "*")))].sort();

/**
 * Step 5 of the self-fix work: "Test and fix" and the "Finish line" in the
 * 3D office. The owner's rule for all 3D work holds: the 3D office is only
 * another place to press the 2D office's buttons.
 */
describe("3D office: the Test and fix card is the 2D card, unchanged", () => {
  const card = src("components/studio/SelfFix.tsx");
  const twoD = src("components/SelfFixPanel.tsx");

  it("calls only the one address the 2D card calls", () => {
    expect(addresses(card)).toEqual(["/api/jobs/*/self-fix"]);
    expect(addresses(twoD)).toEqual(["/api/jobs/*/self-fix"]);
  });

  it("sends the same data with each request as the 2D card does", () => {
    for (const body of ['{ action: "start" }', '{ action: "raise_limit" }', '{ action: "finish" }', '{ action: "finish", create: true }', '{ action: "finish", approve: true }', '{ action: "rollback" }', 'action: "answer", allowWrites, channels: Object.fromEntries(ask.messages.map((m) => [m.nodeType, channels[m.nodeType] || null]))']) {
      expect(card, `SelfFix.tsx should send ${body}`).toContain(body);
      expect(twoD, `SelfFixPanel.tsx sends ${body}`).toContain(body);
    }
  });

  it("asks first before a real workflow is changed against the safeguards, and before a roll back", () => {
    // Both are only ever sent from the "yes" of the office's own question.
    for (const body of ['{ action: "finish", approve: true }', '{ action: "rollback" }']) {
      const uses = card.split(body).length - 1;
      expect(uses).toBe(1);
      expect(card).toContain(`onYes: () => act(${body})`);
    }
    expect(card).toContain("danger: true");
  });

  it("never switches a workflow on, and brings no code from the agents, the pipeline, the n8n client or the packages", () => {
    expect(card).not.toMatch(/activate|publish/i);
    const code = card.split("\n").filter((l) => !l.startsWith("import type ")).join("\n");
    for (const from of [...code.matchAll(/from "(@\/lib\/[^"]+)"/g)].map((m) => m[1])) expect(from).toMatch(/^@\/lib\/studio\//);
    expect(card).not.toMatch(/from "(@\/components\/|\.\.\/)(TeamBar|N8nPanels|ExportPanels|AgentPanel|HanaPanel|SelfFixPanel)"/);
  });

  it("is shown in Rosa's panel, above testing by hand", () => {
    const work = src("components/studio/Work.tsx");
    expect(work.indexOf("<SelfFixCard")).toBeGreaterThan(0);
    expect(work.indexOf("<SelfFixCard")).toBeLessThan(work.indexOf("<TestRunCard"));
  });
});

describe("3D office: what the finish line offers", () => {
  const base: FinishState = { status: "applied", at: "x", url: "u", created: false, wasLive: false, reasons: [], changes: [], backups: [{ workflowId: "w" }], list: [] };
  it("offers the next step from where it stands, and Roll back only when there is a backup", () => {
    expect(finishOffer(null)).toEqual({ tag: null, button: "apply", rollBack: false });
    expect(finishOffer({ ...base, status: "not_pushed" })).toEqual({ tag: null, button: "create", rollBack: false });
    expect(finishOffer({ ...base, status: "needs_approval" })).toEqual({ tag: ["NOT CHANGED: YOUR YES NEEDED", "warn"], button: "approve", rollBack: false });
    expect(finishOffer(base)).toEqual({ tag: ["IN YOUR REAL WORKFLOW", "ok"], button: null, rollBack: true });
    expect(finishOffer({ ...base, created: true, backups: [] })).toEqual({ tag: ["REAL WORKFLOW CREATED", "ok"], button: null, rollBack: false });
    expect(finishOffer({ ...base, status: "rolled_back" })).toMatchObject({ button: "apply", rollBack: false });
  });
  it("puts the reasons, the changes and the backup into the question, and says when it goes live", () => {
    const q = approveQuestion({ ...base, status: "needs_approval", wasLive: true, reasons: ["It is switched on."], changes: ["The webhook's address changes."] });
    expect(q).toContain("It is switched on.");
    expect(q).toContain("The webhook's address changes.");
    expect(q).toContain("A backup is saved first");
    expect(q).toContain("goes live at once");
    expect(approveQuestion({ ...base, status: "needs_approval" })).not.toContain("goes live");
  });
  it("names every way a go can end", () => {
    expect(Object.keys(SELF_FIX_TAG).sort()).toEqual(["failed", "needs_owner", "passed", "paused", "running", "stopped"]);
    expect(SELF_FIX_TAG.stopped).toEqual(["NOT PASSED", "bad"]);
  });
});

describe("3D office: the scene while the office tests by itself", () => {
  const job = { id: "j1", client_id: "c1", title: "Bookings", stage: "done", status: "done", cost_usd: 2.2, cost_cap_usd: 4 };
  const clients = [{ id: "c1", name: "Calm Yoga", jobs: [job] }];
  const run = (agent_id: string, status: string, started_at: string) => ({ job_id: "j1", agent_id, status, started_at });
  const done = ["maya", "arjun", "lena", "kai", "rosa", "omar", "priya", "leo", "sam"].map((a, i) => run(a, "done", `2026-11-15T01:0${i}:00.000Z`));
  const live = (state: null | { status: string; now: string }) => ({ gate: null, question: null, error: null, selfFix: { state } });
  const feed = (runs: ReturnType<typeof run>[], state: null | { status: string; now: string }) => liveFeed({ clients, runs, jobId: "j1", live: live(state), hana: null });

  it("shows Rosa working, with the step she is on as her label, and leaves the finished job's folder with Sam", () => {
    const f = feed(done, { status: "running", now: 'Running the test "created-with-company.json" in n8n…' });
    expect(f.moods.rosa).toBe("working");
    expect(f.says.rosa).toBe('Running the test "created-with-company.json"…'); // cut to fit the label
    // The job is still finished: the folder does not travel, so nobody cheers again.
    expect(f.holder).toBe("sam");
    expect(f.job?.stage).toBe("done");
    expect(f.moods.kai).toBe("done");
  });

  it("shows Kai working while he fixes the build, and Rosa as she was", () => {
    const f = feed([...done, run("kai", "thinking", "2026-11-15T02:00:00.000Z")], { status: "running", now: "Kai is fixing…" });
    expect(f.moods.kai).toBe("working");
    expect(f.says.kai).toBe("Fixing the build…");
    expect(f.moods.rosa).toBe("done");
  });

  it("says on Rosa's label when the tests need the owner, and is an ordinary finished office otherwise", () => {
    const needs = feed([...done, run("rosa", "waiting", "2026-11-15T02:10:00.000Z")], { status: "needs_owner", now: "" });
    expect(needs.says.rosa).toBe("The tests need you");
    expect(needs.waiting).toContain("rosa");
    const passed = feed([...done, run("rosa", "done", "2026-11-15T02:10:00.000Z")], { status: "passed", now: "" });
    expect(passed.moods.rosa).toBe("done");
    expect(passed.waiting).not.toContain("rosa");
    expect(feed(done, null).moods.rosa).toBe("done");
  });
});
