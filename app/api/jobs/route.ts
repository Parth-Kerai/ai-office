import { createDraftJob, getDb } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Starts a new job (client named later from Maya's brief). */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return forbidden();
  const { job } = createDraftJob(getDb());
  return Response.json({ jobId: job.id });
}
