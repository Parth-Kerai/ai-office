import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FinalMessage, ModelStreamer, StreamRequest } from "@/lib/agents/llm";
import { buildHistory, chatView, interpretReply, replayableContent, runMayaTurn, type MayaEvent } from "@/lib/agents/maya";
import { createDraftJob, createClient, getClient, getJob, listMessages, listRuns, openDb, updateJob, type DB } from "@/lib/db";
import { SAMPLE_BRIEF } from "./fixtures";

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-test-"));
  process.env.PROJECTS_DIR = tmp;
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  delete process.env.PROJECTS_DIR;
});

let n = 0;
function reply(
  content: Array<Record<string, unknown>>,
  opts: { stop?: string; inTok?: number; outTok?: number; model?: string } = {},
): FinalMessage {
  return {
    id: `msg_${++n}`,
    type: "message",
    role: "assistant",
    model: opts.model ?? "claude-sonnet-5-5",
    content,
    stop_reason: opts.stop ?? "tool_use",
    stop_sequence: null,
    usage: { input_tokens: opts.inTok ?? 1000, output_tokens: opts.outTok ?? 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  } as unknown as FinalMessage;
}
const text = (t: string) => ({ type: "text", text: t, citations: null });
const tool = (name: string, input: unknown) => ({ type: "tool_use", id: `toolu_${++n}`, name, input });

/** Fake model: returns queued replies and records each request. */
function fakeModel(replies: FinalMessage[]) {
  const requests: StreamRequest[] = [];
  const streamer: ModelStreamer = {
    async stream(req, onText) {
      requests.push(structuredClone({ ...req, signal: undefined }));
      const r = replies.shift();
      if (!r) throw new Error("fake model: no reply queued");
      for (const b of r.content) if (b.type === "text") onText(b.text);
      return r;
    },
  };
  return { streamer, requests };
}

async function turn(db: DB, jobId: string, msg: string, streamer: ModelStreamer) {
  const events: MayaEvent[] = [];
  await runMayaTurn({ db, jobId, text: msg, streamer, emit: (e) => events.push(e) });
  return events;
}

describe("Maya turn", () => {
  it("asks questions, then writes a brief and renames the draft client", async () => {
    const db = openDb(":memory:");
    const { job } = createDraftJob(db);
    const m = fakeModel([
      reply([text("Thanks! A few questions."), tool("ask_questions", { questions: ["What is the cafe called?", "How many orders a day?"] })]),
      reply([text("Here is the brief."), tool("submit_brief", SAMPLE_BRIEF)]),
    ]);

    const e1 = await turn(db, job.id, "My client is a cafe drowning in email orders", m.streamer);
    expect(e1.map((e) => e.type)).toEqual(["status", "text", "questions", "done"]);
    expect(getJob(db, job.id)).toMatchObject({ stage: "intake", status: "waiting" });
    expect(listRuns(db, job.id)[0]).toMatchObject({ agent_id: "maya", status: "waiting" });

    const e2 = await turn(db, job.id, "Green Leaf Cafe, about 60 a day", m.streamer);
    expect(e2.some((e) => e.type === "brief")).toBe(true);

    // The 2nd request replays the 1st exchange and answers its tool_use first.
    const second = m.requests[1].messages;
    expect(second.map((x) => x.role)).toEqual(["user", "assistant", "user"]);
    const lastUser = second[2].content as Array<{ type: string; tool_use_id?: string; is_error?: boolean }>;
    expect(lastUser[0]).toMatchObject({ type: "tool_result", is_error: false });
    expect(lastUser[1]).toMatchObject({ type: "text", text: "Green Leaf Cafe, about 60 a day" });

    const j = getJob(db, job.id)!;
    expect(j).toMatchObject({ stage: "brief_review", status: "waiting", title: SAMPLE_BRIEF.jobTitle });
    const client = getClient(db, j.client_id)!;
    expect(client).toMatchObject({ name: "Green Leaf Cafe", slug: "green-leaf-cafe" });

    const dir = path.join(tmp, "green-leaf-cafe", job.id);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "brief.json"), "utf8")).clientName).toBe("Green Leaf Cafe");
    expect(fs.readFileSync(path.join(dir, "brief.md"), "utf8")).toContain("# Brief: Green Leaf Cafe");

    const run = listRuns(db, job.id)[0];
    expect(run.status).toBe("done");
    expect(run.output_md).toContain("Green Leaf Cafe");
    // 2 calls × (1000 in, 200 out) on Sonnet 5.5 = 2 × (0.002 + 0.002)
    expect(j.cost_usd).toBeCloseTo(0.008, 6);

    const view = chatView(listMessages(db, job.id, "maya"));
    expect(view.map((v) => v.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(view[1].questions).toHaveLength(2);
    expect(view[3].briefSubmitted).toBe(true);
  });

  it("moves the job to an existing client with the same name", async () => {
    const db = openDb(":memory:");
    const existing = createClient(db, "Green Leaf Cafe");
    const { job, client: draft } = createDraftJob(db);
    await turn(db, job.id, "brief please", fakeModel([reply([tool("submit_brief", SAMPLE_BRIEF)])]).streamer);
    expect(getJob(db, job.id)!.client_id).toBe(existing.id);
    expect(getClient(db, draft.id)).toBeUndefined();
  });

  it("retries once with the validation error, hiding the bad attempt", async () => {
    const db = openDb(":memory:");
    const { job } = createDraftJob(db);
    const four = { questions: ["Question one?", "Question two?", "Question three?", "Question four?"] };
    const m = fakeModel([
      reply([text("Questions!"), tool("ask_questions", four)]),
      reply([text("Sorry, fewer questions."), tool("ask_questions", { questions: ["Question one?"] })]),
    ]);
    const events = await turn(db, job.id, "hello", m.streamer);
    expect(events.map((e) => e.type)).toEqual(["status", "text", "retry", "text", "questions", "done"]);

    // Retry request carries the Zod error as an is_error tool_result.
    const retryMsgs = m.requests[1].messages;
    const errTurn = retryMsgs.at(-1)!.content as Array<{ type: string; is_error?: boolean; content?: string }>;
    expect(errTurn[0]).toMatchObject({ type: "tool_result", is_error: true });
    expect(errTurn[0].content).toContain("questions");

    const view = chatView(listMessages(db, job.id, "maya"));
    expect(view.map((v) => v.text)).toEqual(["hello", "Sorry, fewer questions."]);
  });

  it("surfaces the error after a second invalid reply", async () => {
    const db = openDb(":memory:");
    const { job } = createDraftJob(db);
    const m = fakeModel([reply([text("no tool")], { stop: "end_turn" }), reply([text("still no tool")], { stop: "end_turn" })]);
    const events = await turn(db, job.id, "hi", m.streamer);
    const err = events.find((e) => e.type === "error");
    expect(err && err.type === "error" && err.message).toMatch(/validation twice/);
    expect(listRuns(db, job.id)[0].status).toBe("error");
    expect(getJob(db, job.id)!.status).toBe("waiting");
  });

  it("does not call the model when the job is over its cost cap, and pauses when a reply crosses it", async () => {
    const db = openDb(":memory:");
    const { job } = createDraftJob(db);
    updateJob(db, job.id, { cost_cap_usd: 0.003 });
    const m = fakeModel([reply([tool("ask_questions", { questions: ["What is the business?"] })])]);
    await turn(db, job.id, "hi", m.streamer); // costs $0.004 → over the cap
    expect(getJob(db, job.id)!.status).toBe("paused");

    const m2 = fakeModel([]);
    const events = await turn(db, job.id, "more", m2.streamer);
    expect(m2.requests).toHaveLength(0);
    expect(events[0]).toMatchObject({ type: "error" });
    expect((events[0] as { message: string }).message).toMatch(/cap/);
  });

  it("reports API failures in plain words and keeps the job usable", async () => {
    const db = openDb(":memory:");
    const { job } = createDraftJob(db);
    const broken: ModelStreamer = { stream: async () => { throw new Error("network down"); } };
    const events = await turn(db, job.id, "hi", broken);
    expect(events.at(-1)).toMatchObject({ type: "error", message: "network down" });
    // next turn works and the history stays valid (two user turns in a row are allowed)
    const m = fakeModel([reply([tool("ask_questions", { questions: ["What is the business?"] })])]);
    await turn(db, job.id, "hi again", m.streamer);
    expect(m.requests[0].messages.map((x) => x.role)).toEqual(["user", "user"]);
  });

  it("refuses to run after intake", async () => {
    const db = openDb(":memory:");
    const { job } = createDraftJob(db);
    updateJob(db, job.id, { stage: "requirements" });
    const m = fakeModel([]);
    const events = await turn(db, job.id, "hi", m.streamer);
    expect(events).toEqual([{ type: "error", message: expect.stringMatching(/past intake/) }]);
  });
});

describe("conversation replay", () => {
  it("drops thinking/tool_use before a mid-output fallback block, keeps the block and text", () => {
    const blocks = [
      { type: "thinking", thinking: "", signature: "a" },
      { type: "text", text: "partial " },
      { type: "tool_use", id: "t1", name: "ask_questions", input: {} },
      { type: "fallback", from: { model: "x" }, to: { model: "y" } },
      { type: "thinking", thinking: "", signature: "b" },
      { type: "text", text: "rest" },
    ] as unknown as FinalMessage["content"];
    expect(replayableContent(blocks).map((b) => b.type)).toEqual(["text", "fallback", "thinking", "text"]);
  });

  it("keeps every block when there was no fallback", () => {
    const blocks = [{ type: "thinking", thinking: "", signature: "a" }, { type: "text", text: "hi" }] as unknown as FinalMessage["content"];
    expect(replayableContent(blocks)).toHaveLength(2);
  });

  it("treats a cut-off reply as invalid", () => {
    const r = interpretReply({ content: [tool("ask_questions", { questions: ["Q?"] })] as never, stop_reason: "max_tokens" });
    expect(r.outcome.kind).toBe("invalid");
    expect(r.toolResults[0].is_error).toBe(true);
  });

  it("answers a second tool call in the same reply with an error result", () => {
    const r = interpretReply({
      content: [tool("ask_questions", { questions: ["What is the business?"] }), tool("submit_brief", SAMPLE_BRIEF)] as never,
      stop_reason: "tool_use",
    });
    expect(r.outcome.kind).toBe("questions");
    expect(r.toolResults.map((t) => t.is_error)).toEqual([false, true]);
  });

  it("rebuilds plain-text rows that have no stored API content", () => {
    const h = buildHistory([{ id: 1, job_id: "j", agent_id: "maya", role: "user", content: "hi", api_json: null, hidden: 0, created_at: "" }]);
    expect(h).toEqual([{ role: "user", content: [{ type: "text", text: "hi" }] }]);
  });
});
