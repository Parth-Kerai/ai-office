import { z } from "zod";
import { AGENT_BY_ID, type AgentId } from "@/config/agents";
import { chatWithAgent, type ChatEvent } from "@/lib/agents/chat";
import { anthropicStreamer } from "@/lib/agents/llm";
import { getDb, getFlow, getJob, listMessages } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";
import { ActionError, answerQuestion } from "@/lib/orchestrator";
import { sseFromTask } from "@/lib/sse";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string; agent: string }> };

function resolve(id: string, agent: string) {
  const db = getDb();
  if (!getJob(db, id)) return { error: Response.json({ error: "Job not found" }, { status: 404 }) };
  if (!(agent in AGENT_BY_ID) || agent === "maya") {
    return { error: Response.json({ error: "Unknown agent (Maya uses the main chat)." }, { status: 404 }) };
  }
  return { db, agentId: agent as AgentId };
}

/** Direct chat history with one agent for this job. */
export async function GET(_req: Request, ctx: Ctx) {
  const { id, agent } = await ctx.params;
  const r = resolve(id, agent);
  if ("error" in r) return r.error;
  const items = listMessages(r.db, id, r.agentId)
    .filter((m) => !m.hidden && m.role !== "system")
    .map((m) => ({ id: m.id, role: m.role, text: m.content }));
  return Response.json({ items });
}

const Body = z.object({ text: z.string().trim().min(1).max(4000) });
const busy = new Set<string>();

/**
 * Sends a message to an agent. If that agent is waiting for the owner's
 * answer, the message is the answer and the pipeline resumes (JSON reply).
 * Otherwise the agent replies in a text/event-stream.
 */
export async function POST(req: Request, ctx: Ctx) {
  if (!isSameOrigin(req)) return forbidden();
  const { id, agent } = await ctx.params;
  const r = resolve(id, agent);
  if ("error" in r) return r.error;
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Message is empty or too long." }, { status: 400 });

  if (getFlow(r.db, id).question?.agentId === r.agentId) {
    try {
      answerQuestion(r.db, id, anthropicStreamer, body.data.text);
      return Response.json({ answered: true });
    } catch (err) {
      if (err instanceof ActionError) return Response.json({ error: err.message }, { status: 409 });
      throw err;
    }
  }

  const key = `${id}:${r.agentId}`;
  if (busy.has(key)) return Response.json({ error: "Still answering your previous message." }, { status: 409 });
  busy.add(key);
  return sseFromTask<ChatEvent>(
    (emit) => chatWithAgent({ db: r.db, jobId: id, agentId: r.agentId, text: body.data.text, streamer: anthropicStreamer, emit }),
    () => busy.delete(key),
  );
}
