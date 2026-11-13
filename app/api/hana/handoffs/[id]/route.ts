import { z } from "zod";
import { getDb } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";
import { HandoffError, setHandoffDone, startRedesignJob } from "@/lib/hana/handoffs";

export const dynamic = "force-dynamic";

const Body = z.union([z.object({ done: z.boolean() }), z.object({ startRedesignJob: z.literal(true) })]);

/**
 * Marks a task Hana handed to another agent as done (or open again), or turns
 * a redesign task into a new job ("Start redesign job": it only creates the
 * job; the owner then runs it through the normal pipeline). Changes nothing in n8n.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id } = await ctx.params;
  const body = Body.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  if ("startRedesignJob" in body.data) {
    try {
      return Response.json({ ok: true, job: startRedesignJob(getDb(), id) });
    } catch (err) {
      if (err instanceof HandoffError) return Response.json({ error: err.message }, { status: 409 });
      throw err;
    }
  }
  if (!setHandoffDone(getDb(), id, body.data.done)) return Response.json({ error: "Task not found." }, { status: 404 });
  return Response.json({ ok: true });
}
