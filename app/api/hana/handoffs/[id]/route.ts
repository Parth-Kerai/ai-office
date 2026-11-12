import { z } from "zod";
import { getDb } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";
import { setHandoffDone } from "@/lib/hana/handoffs";

export const dynamic = "force-dynamic";

const Body = z.object({ done: z.boolean() });

/** Marks a task Hana handed to another agent as done (or open again). Changes nothing in n8n. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const body = Body.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  if (!setHandoffDone(getDb(), id, body.data.done)) return Response.json({ error: "Task not found." }, { status: 404 });
  return Response.json({ ok: true });
}
