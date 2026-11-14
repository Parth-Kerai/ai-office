import { describe, expect, it } from "vitest";
import { CHEER_SECONDS, cheerStrength, cheersForOwnPart, newParty, partyOnJob, partyOnRest, partyOnTake } from "@/lib/studio/choreo";
import { liveFeed, momentFeed } from "@/lib/studio/live";
import { RUNS_ASKED, newRunsMemo, readRecentRuns, runLines, runState, sampleRuns, whenLabel } from "@/lib/studio/runs";
import type { N8nExecution } from "@/lib/n8n-client";

// ---------- "Recent n8n runs" on the wall screens ----------

const exec = (id: string, over: Partial<N8nExecution> = {}): N8nExecution => ({ id, status: "success", mode: "trigger", startedAt: `2026-11-14T0${id}:00:00.000Z`, workflowId: "w1", ...over });

/** A stand-in for n8n that counts what it is asked. It can only be read: it has no other functions. */
function fakeN8n(executions: N8nExecution[], workflows: Array<{ id: string; name: string }>, pageSize = 100) {
  const calls = { executions: 0, workflows: 0, asked: [] as unknown[] };
  return {
    calls,
    client: {
      async listExecutions(q: object) {
        calls.executions += 1;
        calls.asked.push(q);
        return { data: executions };
      },
      async listWorkflows(q: { limit?: number; cursor?: string } = {}) {
        calls.workflows += 1;
        const from = Number(q.cursor ?? 0);
        const page = workflows.slice(from, from + pageSize);
        return { data: page as never, nextCursor: from + pageSize < workflows.length ? String(from + pageSize) : null };
      },
    },
  };
}

describe("3D office: recent n8n runs", () => {
  it("says what n8n says about a run, and guesses nothing", () => {
    expect(runState({ status: "success" })).toBe("ok");
    expect(runState({ status: "error" })).toBe("failed");
    expect(runState({ status: "crashed" })).toBe("failed");
    expect(runState({ status: "running" })).toBe("running");
    expect(runState({ status: "new" })).toBe("running");
    expect(runState({ status: "waiting" })).toBe("waiting");
    expect(runState({ status: "canceled" })).toBe("stopped");
    expect(runState({ status: "unknown" })).toBe("unknown");
    expect(runState({ status: "something n8n adds later" })).toBe("unknown");
    // older runs carry no status, only "finished"
    expect(runState({ finished: true })).toBe("ok");
    expect(runState({ finished: false, stoppedAt: "2026-11-14T01:00:00Z" })).toBe("failed");
    expect(runState({ finished: false })).toBe("running");
  });

  it("lists the runs newest first, with the workflow's name and whether it was started by hand", () => {
    const names = new Map([["w1", "Booking confirmations"], ["w2", "[TEST] Booking confirmations"]]);
    const lines = runLines([exec("1"), exec("3", { status: "error" }), exec("2", { workflowId: "w2", mode: "manual" }), exec("0", { workflowId: "gone" })], names);
    expect(lines.map((l) => [l.id, l.workflow, l.state, l.manual])).toEqual([
      ["3", "Booking confirmations", "failed", false],
      ["2", "[TEST] Booking confirmations", "ok", true],
      ["1", "Booking confirmations", "ok", false],
      ["0", "A workflow that is no longer in n8n", "ok", false],
    ]);
  });

  it("a line carries nothing but the name, the status and the start time", () => {
    const [line] = runLines([{ ...exec("1"), data: { resultData: { error: { message: "secret detail" }, lastNodeExecuted: "Send email" } } }], new Map([["w1", "Flow"]]));
    expect(Object.keys(line).sort()).toEqual(["id", "manual", "startedAt", "state", "workflow"]);
    expect(JSON.stringify(line)).not.toContain("secret detail");
  });

  it("asks n8n for the run list without the runs' data, and reads the workflow names only now and then", async () => {
    const n8n = fakeN8n([exec("1"), exec("2")], [{ id: "w1", name: "Booking confirmations" }]);
    const memo = newRunsMemo();
    const t0 = 1_000_000;
    const first = await readRecentRuns(n8n.client, memo, t0);
    expect(first.map((l) => l.workflow)).toEqual(["Booking confirmations", "Booking confirmations"]);
    expect(n8n.calls).toMatchObject({ executions: 1, workflows: 1 });
    expect(n8n.calls.asked[0]).toEqual({ limit: RUNS_ASKED });

    // a second tab a moment later: the same answer, no new call
    expect(await readRecentRuns(n8n.client, memo, t0 + 5_000)).toBe(first);
    expect(n8n.calls).toMatchObject({ executions: 1, workflows: 1 });

    // a minute later: the runs are asked again, the names are still fresh
    await readRecentRuns(n8n.client, memo, t0 + 60_000);
    expect(n8n.calls).toMatchObject({ executions: 2, workflows: 1 });

    // after ten minutes the names are read again (a renamed workflow shows up)
    await readRecentRuns(n8n.client, memo, t0 + 11 * 60_000);
    expect(n8n.calls).toMatchObject({ executions: 3, workflows: 2 });
  });

  it("a run of a workflow it has not seen makes it read the names again, but at most once a minute", async () => {
    const workflows = [{ id: "w1", name: "Old flow" }];
    const executions = [exec("1")];
    const n8n = fakeN8n(executions, workflows);
    const memo = newRunsMemo();
    await readRecentRuns(n8n.client, memo, 1_000_000);
    workflows.push({ id: "w9", name: "Brand new flow" });
    executions.push(exec("5", { workflowId: "w9" }));
    const soon = await readRecentRuns(n8n.client, memo, 1_000_000 + 40_000);
    expect(soon[0].workflow).toBe("A workflow that is no longer in n8n");
    expect(n8n.calls.workflows).toBe(1);
    const later = await readRecentRuns(n8n.client, memo, 1_000_000 + 100_000);
    expect(later[0].workflow).toBe("Brand new flow");
    expect(n8n.calls.workflows).toBe(2);
  });

  it("reads every page of workflow names, and asks for no names when there are no runs", async () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ id: `w${i}`, name: `Flow ${i}` }));
    const paged = fakeN8n([exec("1", { workflowId: "w4" })], many, 2);
    expect((await readRecentRuns(paged.client, newRunsMemo(), 1_000_000))[0].workflow).toBe("Flow 4");
    expect(paged.calls.workflows).toBe(3);

    const empty = fakeN8n([], many);
    expect(await readRecentRuns(empty.client, newRunsMemo(), 1_000_000)).toEqual([]);
    expect(empty.calls).toMatchObject({ executions: 1, workflows: 0 });
  });

  it("an error from n8n is passed on and nothing stale is marked as fresh", async () => {
    const memo = newRunsMemo();
    const broken = { listExecutions: async () => { throw new Error("n8n did not answer within 20 seconds."); }, listWorkflows: async () => ({ data: [] as never, nextCursor: null }) };
    await expect(readRecentRuns(broken, memo, 1_000_000)).rejects.toThrow("did not answer");
    expect(memo.at).toBe(0);
  });

  it("says when a run started: the time for today's runs (Sydney), the date for older ones", () => {
    const now = new Date("2026-11-14T03:30:00Z"); // 2:30 pm in Sydney
    expect(whenLabel("2026-11-14T03:12:00Z", now)).toBe("2:12 pm");
    expect(whenLabel("2026-11-13T12:59:00Z", now)).toBe("13 Nov"); // 11:59 pm the evening before
    expect(whenLabel("2026-11-13T13:01:00Z", now)).toBe("12:01 am"); // just after midnight in Sydney: today
    expect(whenLabel(null, now)).toBe("");
    expect(whenLabel("not a date", now)).toBe("");
  });

  it("the feed carries the runs to the screens; without an answer yet the list is empty", () => {
    const base = { clients: [], runs: [], jobId: null, live: null, hana: null };
    expect(liveFeed(base).n8nRuns).toEqual({ list: [], note: null });
    const runs = { list: runLines([exec("1")], new Map([["w1", "Flow"]])), note: null };
    expect(liveFeed({ ...base, n8nRuns: runs }).n8nRuns).toBe(runs);
    expect(momentFeed("building").n8nRuns.list).toEqual([]);
  });

  it("the sample runs are made up, newest first, and counted back from now", () => {
    const now = Date.parse("2026-11-14T03:30:00Z");
    const sample = sampleRuns(now);
    expect(sample.note).toBeNull();
    expect(sample.list.length).toBeGreaterThanOrEqual(5);
    const times = sample.list.map((l) => Date.parse(l.startedAt!));
    expect(times[0]).toBe(now - 2 * 60_000);
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(sample.list.some((l) => l.state === "failed")).toBe(true);
    expect(sample.list.every((l) => l.id.startsWith("sample-"))).toBe(true);
  });
});

// ---------- the team's cheer for a finished job ----------

describe("3D office: cheering", () => {
  it("a cheer is strong at first, fades, and is over for good after a few seconds", () => {
    expect(cheerStrength(0)).toBe(1);
    expect(cheerStrength(1.5)).toBe(1);
    expect(cheerStrength(CHEER_SECONDS - 0.5)).toBeCloseTo(0.5);
    expect(CHEER_SECONDS).toBeLessThanOrEqual(4);
    for (const t of [CHEER_SECONDS, CHEER_SECONDS + 0.01, 10, 600, 86_400]) expect(cheerStrength(t)).toBe(0);
    // someone who has not cheered (the page was opened on a finished job) does not start by themselves
    expect(cheerStrength(-100)).toBe(0);
    expect(cheerStrength(Number.NaN)).toBe(0);
    let prev = 1;
    for (let t = 0; t <= CHEER_SECONDS + 1; t += 0.05) {
      expect(cheerStrength(t)).toBeLessThanOrEqual(prev);
      prev = cheerStrength(t);
    }
  });

  it("when the job finishes, nobody cheers until Sam has taken the folder; then the team cheers once", () => {
    const party = newParty();
    // the job is still being worked on: people cheer for their own part as before
    partyOnJob(party, false);
    expect(party).toEqual({ n: 0, held: false });

    // the job finishes: Priya still has the folder, Sam gets up to fetch it
    partyOnJob(party, true);
    expect(party.held).toBe(true);
    for (let frame = 0; frame < 300; frame++) partyOnRest(party, true, false); // Sam is walking
    expect(party).toEqual({ n: 0, held: true });

    // Sam takes the folder at Priya's desk: the cheer
    partyOnTake(party, true, "sam", "sam");
    expect(party).toEqual({ n: 1, held: false });

    // he carries it back, sits down, and the finished job stays on screen: no second cheer
    for (let frame = 0; frame < 3000; frame++) partyOnRest(party, true, frame > 600);
    expect(party).toEqual({ n: 1, held: false });
  });

  it("someone cheers for their own finished part, but not for an answer in the chat, and not before Sam has the finished folder", () => {
    const party = newParty();
    expect(cheersForOwnPart("done", party, false)).toBe(true);
    expect(cheersForOwnPart("done", undefined, false)).toBe(true);
    // they were only typing an answer in the chat, and their mood goes back to "done"
    expect(cheersForOwnPart("done", party, true)).toBe(false);
    expect(cheersForOwnPart("idle", party, false)).toBe(false);
    expect(cheersForOwnPart("working", party, false)).toBe(false);
    partyOnJob(party, true);
    expect(cheersForOwnPart("done", party, false)).toBe(false);
    partyOnTake(party, true, "sam", "sam");
    expect(cheersForOwnPart("done", party, false)).toBe(true);
  });

  it("handing the job on during the work is not a reason for the whole team to cheer", () => {
    const party = newParty();
    partyOnTake(party, false, "arjun", "arjun");
    partyOnTake(party, false, "lena", "lena");
    expect(party.n).toBe(0);
    // the job finished while Priya was still fetching the folder from Omar: her take is not the cheer either
    partyOnJob(party, true);
    partyOnTake(party, true, "priya", "sam");
    expect(party).toEqual({ n: 0, held: true });
    partyOnTake(party, true, "sam", "sam");
    expect(party.n).toBe(1);
  });

  it("opening a job that is already finished: the folder lies on Sam's desk and nobody cheers", () => {
    const party = newParty();
    partyOnJob(party, true);
    partyOnRest(party, true, true); // the folder jumps into place
    expect(party).toEqual({ n: 0, held: false });
    // looking at another job and coming back does not start a cheer either
    partyOnJob(party, false);
    partyOnRest(party, false, true);
    partyOnJob(party, true);
    partyOnRest(party, true, true);
    expect(party.n).toBe(0);
  });
});
