import { describe, expect, it } from "vitest";
import { AGENTS, JOB_STAGES, type AgentId } from "@/config/agents";
import { FOOTPRINT, PIPELINE, ROOMS, ROOM_BY_ID, seatOf } from "@/lib/studio/building";
import { HURRY_SPEED, WALK_SPEED, motionAt, planFetch } from "@/lib/studio/choreo";
import { MOMENTS, REPLAY_SECONDS, defaultJobId, hanaFeed, holderOf, liveFeed, momentFeed, replayFeed, stageProgress } from "@/lib/studio/live";
import { allPairs, deskRect, folderSpot, routeLength, routeToDesk, visitSpot } from "@/lib/studio/paths";

// ---------- walking routes ----------

type Rect = { x0: number; x1: number; z0: number; z1: number };
/** Does the line from a to b pass through the rectangle (seen from above)? */
function crosses(a: number[], b: number[], r: Rect): boolean {
  let t0 = 0;
  let t1 = 1;
  for (const [p, d, lo, hi] of [[a[0], b[0] - a[0], r.x0, r.x1], [a[2], b[2] - a[2], r.z0, r.z1]]) {
    if (Math.abs(d) < 1e-9) {
      if (p <= lo || p >= hi) return false;
    } else {
      const u = (lo - p) / d;
      const v = (hi - p) / d;
      t0 = Math.max(t0, Math.min(u, v));
      t1 = Math.min(t1, Math.max(u, v));
      if (t0 >= t1) return false;
    }
  }
  return true;
}
const roomRect = (id: AgentId, shrink = 0.05): Rect => {
  const r = ROOM_BY_ID[id];
  return { x0: r.x - r.w / 2 + shrink, x1: r.x + r.w / 2 - shrink, z0: r.z - r.d / 2 + shrink, z1: r.z + r.d / 2 - shrink };
};

describe("3D office: walking routes", () => {
  it("there is a way from every chair to every other desk", () => {
    expect(allPairs()).toHaveLength(90);
    for (const [from, to] of allPairs()) {
      const route = routeToDesk(from, to);
      expect(route[0], `${from} to ${to}`).toEqual(seatOf(from));
      expect(route[route.length - 1], `${from} to ${to}`).toEqual(visitSpot(to));
      expect(routeLength(route), `${from} to ${to}`).toBeGreaterThan(3);
      expect(routeLength(route), `${from} to ${to}`).toBeLessThan(80);
    }
  });

  it("nobody walks through a room that is not theirs or their host's", () => {
    for (const [from, to] of allPairs()) {
      const route = routeToDesk(from, to);
      for (const other of ROOMS.map((r) => r.id).filter((id) => id !== from && id !== to)) {
        for (let i = 1; i < route.length; i++) {
          expect(crosses(route[i - 1], route[i], roomRect(other)), `${from} to ${to} through ${other}'s room at step ${i}`).toBe(false);
        }
      }
    }
  });

  it("nobody walks through a desk: people leave their chair to the side, visitors stop in front", () => {
    for (const [from, to] of allPairs()) {
      const route = routeToDesk(from, to);
      for (let i = 1; i < route.length; i++) {
        // the first step leaves the own chair sideways, behind the desk; after that the desk must stay clear
        if (i > 1) expect(crosses(route[i - 1], route[i], deskRect(from)), `${from}'s own desk, on the way to ${to}`).toBe(false);
        expect(crosses(route[i - 1], route[i], deskRect(to)), `${to}'s desk, visited by ${from}`).toBe(false);
      }
    }
  });

  it("the floor only changes height on stairs: no jumps, and every step is on the building", () => {
    for (const [from, to] of allPairs()) {
      const route = routeToDesk(from, to);
      for (let i = 1; i < route.length; i++) {
        const [a, b] = [route[i - 1], route[i]];
        const flat = Math.hypot(b[0] - a[0], b[2] - a[2]);
        const rise = Math.abs(b[1] - a[1]);
        if (rise > 0) expect(rise / flat, `${from} to ${to}: a slope steeper than stairs`).toBeLessThan(0.75);
        expect(b[0]).toBeGreaterThan(FOOTPRINT.x0);
        expect(b[0]).toBeLessThan(FOOTPRINT.x1);
        expect(b[2]).toBeGreaterThan(FOOTPRINT.z0);
        expect(b[2]).toBeLessThan(FOOTPRINT.z1 + 1.3); // the landing of Sam's stairs
      }
    }
  });

  it("neighbours on the terrace are a short walk apart; the folder lies on the desk, in front of its owner", () => {
    expect(routeLength(routeToDesk("lena", "arjun"))).toBeLessThan(17);
    expect(routeLength(routeToDesk("kai", "lena"))).toBeLessThan(17);
    for (const a of AGENTS) {
      const [sx, sy, sz] = seatOf(a.id);
      const [fx, fy, fz] = folderSpot(a.id);
      expect(fy - sy).toBeCloseTo(0.775, 3);
      expect(fz).toBeGreaterThan(sz + 0.3);
      expect(Math.abs(fx - sx)).toBeLessThan(0.8);
    }
  });
});

// ---------- fetching the folder ----------

describe("3D office: fetching the job folder", () => {
  it("starts and ends seated at the own desk, facing the viewer", () => {
    const plan = planFetch("arjun", "maya");
    for (const t of [0, plan.seconds, plan.seconds + 5]) {
      expect(motionAt(plan, t)).toMatchObject({ pos: seatOf("arjun"), heading: 0, stand: 0, carrying: false });
    }
    expect(motionAt(plan, plan.seconds + 1).phase).toBe("done");
  });

  it("walks to the other desk, takes the folder there, and carries it all the way back", () => {
    const plan = planFetch("lena", "arjun");
    const phases: string[] = [];
    let tookAt: number[] | null = null;
    for (let t = 0; t <= plan.seconds + 0.2; t += 0.05) {
      const m = motionAt(plan, t);
      if (phases[phases.length - 1] !== m.phase) phases.push(m.phase);
      if (m.carrying && !tookAt) tookAt = m.pos;
      if (m.phase === "out") expect(m.carrying).toBe(false);
      if (m.phase === "back") expect(m.carrying).toBe(true);
    }
    expect(phases).toEqual(["stand", "out", "take", "back", "sit", "done"]);
    expect(tookAt).toEqual(visitSpot("arjun"));
  });

  it("never jumps: each moment is a small step from the one before, for every pair", () => {
    for (const [who, from] of allPairs()) {
      const plan = planFetch(who, from);
      let prev = motionAt(plan, 0);
      for (let t = 0.05; t <= plan.seconds + 0.05; t += 0.05) {
        const m = motionAt(plan, t);
        const step = Math.hypot(m.pos[0] - prev.pos[0], m.pos[1] - prev.pos[1], m.pos[2] - prev.pos[2]);
        expect(step, `${who} fetching from ${from} at ${t.toFixed(2)} s`).toBeLessThan(WALK_SPEED * 0.05 + 0.02);
        expect(Math.abs(m.stand - prev.stand)).toBeLessThan(0.2);
        prev = m;
      }
    }
  });

  it("hurrying is faster and covers the same ground", () => {
    const calm = planFetch("priya", "omar");
    const fast = planFetch("priya", "omar", HURRY_SPEED);
    expect(fast.seconds).toBeLessThan(calm.seconds * 0.7);
    expect(fast.length).toBe(calm.length);
    expect(calm.seconds).toBeLessThan(60); // even the longest walk in the building takes under a minute
  });
});

// ---------- real data to scene ----------

const client = (jobs: object[]) => [{ id: "c1", name: "Calm Yoga Studio", jobs: jobs as never }];
const job = (stage: string, over: object = {}) => ({ id: "j1", client_id: "c1", title: "Booking confirmations", stage, status: "active", cost_usd: 0.42, cost_cap_usd: 2, created_at: "2026-11-14T01:00:00Z", ...over });
const run = (agent_id: string, status: string, started_at: string, job_id = "j1") => ({ job_id, agent_id, status, started_at });

describe("3D office: who has the job folder", () => {
  it("follows the stage", () => {
    const at = (stage: string) => holderOf(stage, []);
    expect(JOB_STAGES.map(at)).toEqual(["maya", "maya", "arjun", "lena", "lena", "kai", "omar", "priya", "sam"]);
    expect(at("something new")).toBeNull();
  });

  it("goes back and forth between Kai and Rosa during Build + QA", () => {
    const runs = [run("kai", "done", "2026-11-14T01:10:00Z")];
    expect(holderOf("build_qa", runs)).toBe("kai");
    runs.push(run("rosa", "thinking", "2026-11-14T01:12:00Z"));
    expect(holderOf("build_qa", runs)).toBe("rosa");
    runs.push(run("kai", "thinking", "2026-11-14T01:14:00Z"));
    expect(holderOf("build_qa", runs)).toBe("kai");
  });

  it("the job's path through the building is the path of the stages", () => {
    const seen = JOB_STAGES.map((s) => holderOf(s, [])).filter((h, i, all) => h !== all[i - 1]);
    expect(seen).toEqual(["maya", "arjun", "lena", "kai", "omar", "priya", "sam"]);
    for (const id of PIPELINE) expect(ROOM_BY_ID[id]).toBeTruthy();
  });
});

describe("3D office: the scene from real data", () => {
  it("an empty office is quiet: no job, no folder, everyone idle", () => {
    const feed = liveFeed({ clients: [], runs: [], jobId: null, live: null, hana: null });
    expect(feed).toMatchObject({ mode: "live", job: null, holder: null, copy: null, waiting: [], jobs: [], nodes: [] });
    expect(new Set(Object.values(feed.moods))).toEqual(new Set(["idle"]));
    expect(feed.hana.alert).toBe("clear");
  });

  it("shows the job, its cost, who is working, who is done and who has the folder", () => {
    const feed = liveFeed({
      clients: client([job("build_qa")]), jobId: "j1", live: { gate: null, question: null, error: null }, hana: null, nodes: ["Webhook", "Save to sheet"],
      runs: [run("maya", "done", "T1"), run("arjun", "done", "T2"), run("lena", "done", "T3"), run("kai", "thinking", "T4"), run("kai", "done", "T0", "other-job")],
    });
    expect(feed.job).toMatchObject({ title: "Booking confirmations", client: "Calm Yoga Studio", stageLabel: "Build + QA", cost: 0.42, cap: 2, paused: false });
    expect(feed.moods).toMatchObject({ maya: "done", arjun: "done", lena: "done", kai: "working", rosa: "idle" });
    expect(feed.says.kai).toBe("Building the workflow…");
    expect(feed.holder).toBe("kai");
    expect(feed.hasWork.sort()).toEqual(["arjun", "hana", "kai", "lena", "maya"]);
    expect(feed.nodes).toEqual(["Webhook", "Save to sheet"]);
  });

  it("only the chosen job's runs count", () => {
    const feed = liveFeed({ clients: client([job("requirements")]), jobId: "j1", live: null, hana: null, runs: [run("kai", "error", "T9", "other-job")] });
    expect(feed.moods.kai).toBe("idle");
  });

  it("marks who is waiting for the owner: brief, architecture, a question, a stuck QA", () => {
    const waitingAt = (stage: string, live: object = {}) =>
      liveFeed({ clients: client([job(stage)]), jobId: "j1", runs: [], hana: null, live: { gate: null, question: null, error: null, ...live } }).waiting;
    expect(waitingAt("brief_review")).toEqual(["maya"]);
    expect(waitingAt("architecture_review")).toEqual(["lena"]);
    expect(waitingAt("build_qa", { gate: "qa_stuck" })).toEqual(["rosa"]);
    const asked = liveFeed({ clients: client([job("security")]), jobId: "j1", runs: [run("omar", "thinking", "T1")], hana: null, live: { gate: null, question: { agentId: "omar", question: "Which data is kept?" }, error: null } });
    expect(asked.waiting).toEqual(["omar"]);
    expect(asked.says.omar).toBe("Has a question for you");
  });

  it("a failed agent looks worried, and a paused job is flagged", () => {
    const feed = liveFeed({
      clients: client([job("build_qa", { status: "paused" })]), jobId: "j1", runs: [run("kai", "thinking", "T1")], hana: null,
      live: { gate: null, question: null, error: { agentId: "kai", message: "The model did not answer" } },
    });
    expect(feed.moods.kai).toBe("problem");
    expect(feed.job?.paused).toBe(true);
  });

  it("Leo gets a copy of the folder while Priya has the original, and Sam holds the finished job", () => {
    const at = (stage: string) => liveFeed({ clients: client([job(stage)]), jobId: "j1", runs: [], live: null, hana: null });
    expect(at("docs_proposal")).toMatchObject({ holder: "priya", copy: "leo" });
    expect(at("done")).toMatchObject({ holder: "sam", copy: "leo" });
    expect(at("security")).toMatchObject({ holder: "omar", copy: null });
  });

  it("Hana's light, counts and open problems come from her overview; advice is left out", () => {
    const hana = {
      light: "red" as const, counts: { red: 1, amber: 2 }, watching: { officeWorkflows: 7 }, lastCheck: "2026-11-14T02:00:00Z",
      open: [
        { workflowName: "Inbox sorter", message: "The Gmail login has expired", severity: "red" },
        { workflowName: "Old flow", message: "Calls an AI model by HTTP Request", severity: "blue" },
      ],
    };
    expect(hanaFeed(hana)).toEqual({ alert: "red", red: 1, amber: 2, watching: 7, lastCheck: "2026-11-14T02:00:00Z", lines: ["Inbox sorter: The Gmail login has expired"] });
    expect(hanaFeed({ ...hana, light: "green", counts: { red: 0, amber: 0 }, open: [] }).alert).toBe("clear");
    expect(liveFeed({ clients: [], runs: [], jobId: null, live: null, hana }).says.hana).toBe("1 live problem");
  });

  it("Sam's wall lists the jobs, unfinished ones first, with how far each has come", () => {
    const feed = liveFeed({
      clients: client([job("done", { id: "old", title: "Old job" }), job("architecture", { id: "j1" }), job("intake", { id: "new", title: "New job" })]),
      jobId: "j1", runs: [], live: null, hana: null,
    });
    expect(feed.jobs.map((j) => [j.title, j.done, j.active])).toEqual([["Booking confirmations", false, true], ["New job", false, false], ["Old job", true, false]]);
    expect(feed.jobs[0].progress).toBeCloseTo(stageProgress("architecture"));
    expect(stageProgress("intake")).toBe(0);
    expect(stageProgress("done")).toBe(1);
  });

  it("looks at the newest unfinished job when none was picked", () => {
    expect(defaultJobId([])).toBeNull();
    expect(defaultJobId([{ jobs: [{ id: "a", stage: "done", created_at: "3" }, { id: "b", stage: "security", created_at: "1" }, { id: "c", stage: "intake", created_at: "2" }] }])).toBe("c");
    expect(defaultJobId([{ jobs: [{ id: "a", stage: "done", created_at: "1" }, { id: "b", stage: "done", created_at: "2" }] }])).toBe("b");
  });
});

describe("3D office: sample moments and the sample job", () => {
  it("every sample moment is a complete scene", () => {
    for (const m of MOMENTS) {
      const feed = momentFeed(m);
      expect(feed.mode).toBe("sample");
      for (const a of AGENTS) {
        expect(feed.moods[a.id], `${m}: ${a.id}`).toBeTruthy();
        expect(feed.says[a.id].length, `${m}: ${a.id}`).toBeGreaterThan(3);
      }
    }
    expect(momentFeed("quiet")).toMatchObject({ job: null, holder: null });
    expect(momentFeed("problem").hana.alert).toBe("red");
    expect(momentFeed("finished")).toMatchObject({ holder: "sam", copy: "leo" });
  });

  it("the sample job visits every station in order, its cost only grows, and it ends finished with Sam", () => {
    const holders: (AgentId | null)[] = [];
    let cost = 0;
    for (let t = 0; t <= REPLAY_SECONDS + 5; t += 0.5) {
      const feed = replayFeed(t);
      if (holders[holders.length - 1] !== feed.holder) holders.push(feed.holder);
      expect(feed.job!.cost).toBeGreaterThanOrEqual(cost);
      cost = feed.job!.cost;
    }
    expect(holders).toEqual(["maya", "arjun", "lena", "kai", "rosa", "kai", "rosa", "omar", "priya", "sam"]);
    expect(replayFeed(REPLAY_SECONDS + 100)).toMatchObject({ finished: true, holder: "sam", copy: "leo" });
    expect(replayFeed(REPLAY_SECONDS + 100).job!.stage).toBe("done");
    expect(replayFeed(0).finished).toBe(false);
  });

  it("each step of the sample job is long enough to walk over, take the folder and get back", () => {
    let t = 0;
    let prev = replayFeed(0);
    let since = 0;
    for (t = 0.5; t <= REPLAY_SECONDS; t += 0.5) {
      const feed = replayFeed(t);
      if (feed.holder !== prev.holder && prev.holder && feed.holder && !feed.finished) {
        const plan = planFetch(feed.holder, prev.holder);
        // how long this holder keeps the folder
        let keep = 0;
        while (replayFeed(t + keep).holder === feed.holder && t + keep < REPLAY_SECONDS) keep += 0.5;
        expect(keep, `${feed.holder} fetching from ${prev.holder} needs ${plan.seconds.toFixed(0)} s`).toBeGreaterThan(plan.seconds);
        since = t;
      }
      prev = feed;
    }
    expect(since).toBeGreaterThan(0);
  });
});
