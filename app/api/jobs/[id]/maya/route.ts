import { z } from "zod";
import { anthropicStreamer } from "@/lib/agents/llm";
import { chatView, runMayaTurn, type MayaEvent } from "@/lib/agents/maya";
import { getDb, getJob, listMessages } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Conversation with Maya for this job (hidden system turns excluded). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const db = getDb();
  if (!getJob(db, id)) return Response.json({ error: "Job not found" }, { status: 404 });
  return Response.json({ items: chatView(listMessages(db, id, "maya")) });
}

const Body = z.object({ text: z.string().trim().min(1).max(8000) });

/** One job runs one Maya turn at a time. */
const running = new Set<string>();

/** Sends the owner's message to Maya; streams her reply as Server-Sent Events. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Message is empty or too long (max 8000 characters)." }, { status: 400 });
  const db = getDb();
  if (!getJob(db, id)) return Response.json({ error: "Job not found" }, { status: 404 });
  if (running.has(id)) return Response.json({ error: "Maya is still answering your previous message." }, { status: 409 });

  running.add(id);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const emit = (e: MayaEvent) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
        } catch {
          open = false; // browser went away; the turn still finishes and is saved
        }
      };
      try {
        // Not tied to req.signal on purpose: if the tab closes mid-reply, the
        // turn still completes and is saved, so a reload shows Maya's answer.
        await runMayaTurn({ db, jobId: id, text: parsed.data.text, streamer: anthropicStreamer, emit });
      } finally {
        running.delete(id);
        if (open) controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}
