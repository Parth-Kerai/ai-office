import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { agentMessages, boardRows, chatTimeLabel, mayaMessages, mayaTarget, raisedCap, sameGroup, sseReader, stampMs, type ChatMessage } from "@/lib/studio/chat";

const src = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

describe("3D office: Maya's conversation as bubbles", () => {
  it("keeps who said what, in order, with the time each message was written", () => {
    const bubbles = mayaMessages([
      { id: 1, role: "user", text: "A yoga studio wants booking confirmations.", createdAt: "2026-11-14T03:00:00.000Z" },
      { id: 2, role: "assistant", text: "Thanks. Two questions:", questions: ["How many bookings a day?", "Which email do they send from?"], createdAt: "2026-11-14T03:00:20.000Z" },
    ]);
    expect(bubbles.map((b) => [b.id, b.from])).toEqual([[1, "owner"], [2, "agent"]]);
    expect(bubbles[0].at).toBe(Date.parse("2026-11-14T03:00:00.000Z"));
    expect(bubbles[1].text).toBe("Thanks. Two questions:\n\n1. How many bookings a day?\n2. Which email do they send from?");
  });

  it("marks the message that carried the brief, and shows questions even without other text", () => {
    const bubbles = mayaMessages([
      { id: 3, role: "assistant", text: "", questions: ["Who gets the summary?"], createdAt: "2026-11-14T03:01:00.000Z" },
      { id: 4, role: "assistant", text: "Here is the brief.", briefSubmitted: true, createdAt: "2026-11-14T03:02:00.000Z" },
      { id: 5, role: "assistant", text: "  ", createdAt: "2026-11-14T03:03:00.000Z" },
    ]);
    expect(bubbles).toHaveLength(2);
    expect(bubbles[0].text).toBe("1. Who gets the summary?");
    expect(bubbles[1]).toMatchObject({ text: "Here is the brief.", note: "Brief submitted" });
  });

  it("reads both kinds of stored time, and gives up on a damaged one", () => {
    expect(stampMs("2026-11-14T03:12:00.000Z")).toBe(Date.parse("2026-11-14T03:12:00.000Z"));
    expect(stampMs("2026-11-14 03:12:00")).toBe(Date.parse("2026-11-14T03:12:00.000Z")); // SQLite's own stamp is UTC
    expect(stampMs("yesterday")).toBeNull();
    expect(stampMs(null)).toBeNull();
  });

  it("an agent's chat has no times, and empty messages are left out", () => {
    expect(agentMessages([{ id: 1, role: "user", text: "Why two triggers?" }, { id: 2, role: "assistant", text: "One per path." }, { id: 3, role: "assistant", text: " " }])).toEqual([
      { id: 1, from: "owner", text: "Why two triggers?", at: null },
      { id: 2, from: "agent", text: "One per path.", at: null },
    ]);
  });
});

describe("3D office: times and groups in the chat", () => {
  const now = Date.parse("2026-11-14T03:30:00Z"); // 2:30 pm in Sydney
  it("shows the time for today's messages and the date as well for older ones", () => {
    expect(chatTimeLabel(Date.parse("2026-11-14T03:12:00Z"), now)).toBe("2:12 pm");
    expect(chatTimeLabel(Date.parse("2026-11-12T22:05:00Z"), now)).toBe("13 Nov, 9:05 am");
    expect(chatTimeLabel(null, now)).toBe("");
  });

  it("groups messages from the same person within five minutes", () => {
    const m = (from: "agent" | "owner", minute: number | null): ChatMessage => ({ id: 1, from, text: "x", at: minute === null ? null : now + minute * 60_000 });
    expect(sameGroup(m("owner", 0), m("owner", 4))).toBe(true);
    expect(sameGroup(m("owner", 0), m("owner", 6))).toBe(false);
    expect(sameGroup(m("owner", 0), m("agent", 1))).toBe(false);
    expect(sameGroup(m("agent", null), m("agent", null))).toBe(true);
    expect(sameGroup(m("agent", null), m("agent", 1))).toBe(false);
    expect(sameGroup(undefined, m("agent", 1))).toBe(false);
  });
});

describe("3D office: an answer that arrives piece by piece", () => {
  it("gives each event once it is complete, however the pieces are cut", () => {
    const read = sseReader<{ type: string; delta?: string }>();
    const whole = 'data: {"type":"text","delta":"Hel"}\n\ndata: {"type":"text","delta":"lo"}\n\ndata: {"type":"done"}\n\n';
    const seen: string[] = [];
    for (let i = 0; i < whole.length; i += 7) for (const e of read(whole.slice(i, i + 7))) seen.push(e.delta ?? e.type);
    expect(seen).toEqual(["Hel", "lo", "done"]);
  });

  it("skips a damaged line and keeps the rest; an unfinished event waits for its end", () => {
    const read = sseReader<{ type: string }>();
    expect(read('data: {broken\n\ndata: {"type":"text"}\n\ndata: {"type":"do')).toEqual([{ type: "text" }]);
    expect(read('ne"}\n\n')).toEqual([{ type: "done" }]);
    expect(read(": keep-alive\n\n")).toEqual([]);
  });
});

describe("3D office: what Maya's chat is for", () => {
  it("no job in focus: the first message starts a new job", () => {
    expect(mayaTarget(null)).toEqual({ kind: "new" });
  });

  it("at intake and at the brief review Maya is still talking about the job", () => {
    expect(mayaTarget({ id: "j1", stage: "intake", status: "active" })).toEqual({ kind: "talking", jobId: "j1", briefReady: false, paused: false });
    expect(mayaTarget({ id: "j1", stage: "brief_review", status: "waiting" })).toEqual({ kind: "talking", jobId: "j1", briefReady: true, paused: false });
    expect(mayaTarget({ id: "j1", stage: "intake", status: "paused" })).toMatchObject({ kind: "talking", paused: true });
  });

  it("once the team has the job, the conversation can only be read", () => {
    expect(mayaTarget({ id: "j1", stage: "build_qa", status: "active" })).toEqual({ kind: "handed", jobId: "j1", stageLabel: "Build + QA" });
    expect(mayaTarget({ id: "j1", stage: "done", status: "done" }).kind).toBe("handed");
  });

  it("raises a paused job's cap the way the 2D office does", () => {
    expect(raisedCap(2)).toBe(4);
    expect(raisedCap(2.5)).toBe(5);
    expect(raisedCap(4)).toBe(6);
  });
});

describe("3D office: the jobs board", () => {
  const job = (id: string, stage: string, created_at: string, over: object = {}) => ({ id, title: `Job ${id}`, stage, status: "active", cost_usd: 0.4, cost_cap_usd: 2, created_at, ...over });
  it("lists every job of every client, unfinished first, newest first, with the one in focus marked", () => {
    const rows = boardRows(
      [
        { name: "Calm Yoga", jobs: [job("a", "done", "2026-11-10"), job("b", "build_qa", "2026-11-12")] },
        { name: "Harbour Dental", jobs: [job("c", "intake", "2026-11-13"), job("d", "done", "2026-11-11")] },
      ],
      "b",
    );
    expect(rows.map((r) => r.id)).toEqual(["c", "b", "d", "a"]);
    expect(rows.find((r) => r.id === "b")).toMatchObject({ client: "Calm Yoga", stageLabel: "Build + QA", active: true, done: false, cost: 0.4, cap: 2 });
    expect(rows.filter((r) => r.active)).toHaveLength(1);
  });

  it("shows which jobs are paused or waiting for the owner", () => {
    const [paused, waiting] = boardRows([{ name: "C", jobs: [job("p", "build_qa", "2", { status: "paused" }), job("w", "brief_review", "1", { status: "waiting" })] }], null);
    expect(paused).toMatchObject({ paused: true, waiting: false, active: false });
    expect(waiting).toMatchObject({ paused: false, waiting: true });
    expect(boardRows([], null)).toEqual([]);
  });
});

// The owner's rule for all 3D work: the real office builds automations exactly as on main.
describe("3D office: the real chat uses the office's own addresses, unchanged", () => {
  const chats = src("components/studio/Chats.tsx");
  it("talks to Maya and the agents only through the addresses the 2D office uses", () => {
    const addresses = [...chats.matchAll(/[`"](\/api\/[^`"]*)[`"]/g)].map((m) => m[1].replace(/\$\{[^}]+\}/g, "*"));
    expect([...new Set(addresses)].sort()).toEqual(["/api/jobs", "/api/jobs/*/agents/*/chat", "/api/jobs/*/approve-brief", "/api/jobs/*/cap", "/api/jobs/*/maya"]);
  });

  it("the 3D office's code never reaches into the agents, the pipeline, the n8n push or the packages", () => {
    const files = ["components/studio/Chats.tsx", "components/studio/ChatPanel.tsx", "components/studio/AgentCard.tsx", "components/studio/StudioPreview.tsx", "lib/studio/chat.ts"];
    for (const file of files) {
      // "import type" lines bring no code with them (they only describe what the office's addresses answer): tests/studio-hana.test.ts checks those.
      const code = src(file).split("\n").filter((l) => !l.startsWith("import type ")).join("\n");
      const imports = [...code.matchAll(/from "(@\/lib\/[^"]+)"/g)].map((m) => m[1]);
      for (const from of imports) {
        expect(from, `${file} imports ${from}`).toMatch(/^@\/lib\/(studio\/|job-state$|voice$|office-view$)/);
      }
    }
  });
});
