import { z } from "zod";
import { anthropicStreamer } from "@/lib/agents/llm";
import { getDb } from "@/lib/db";
import { forbidden, isSameOrigin } from "@/lib/http";
import { HanaError, TEACH_LANGUAGES, diagnoseIssue, teachSteps, type TeachLang } from "@/lib/hana/diagnose";
import { FixError, approveFix, prepareFix, recheckIssue, rollbackFix, testFix } from "@/lib/hana/fix";
import { routeIssue } from "@/lib/hana/handoffs";
import { issueView } from "@/lib/hana/service";
import { getIssue, updateIssue } from "@/lib/hana/store";
import { N8nError, n8nFromEnv } from "@/lib/n8n-client";
import { TestRunError, ownerTestEmail } from "@/lib/n8n-jobs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ACTIONS = ["diagnose", "teach", "fix", "test", "approve", "rollback", "recheck", "ignore", "reopen", "raise-cap"] as const;
const Body = z.object({ lang: z.enum(Object.keys(TEACH_LANGUAGES) as [TeachLang, ...TeachLang[]]).optional() });

/** One action at a time per issue. */
const busy = new Set<string>();

/**
 * Everything the owner can do with one issue. "approve" and "rollback" are
 * the only actions that change a live n8n workflow, and both are explicit
 * button clicks by the owner.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string; action: string }> }) {
  if (!isSameOrigin(req)) return forbidden();
  const { id, action } = await ctx.params;
  if (!(ACTIONS as readonly string[]).includes(action)) return Response.json({ error: "Unknown action." }, { status: 404 });
  const db = getDb();
  const issue = getIssue(db, id);
  if (!issue) return Response.json({ error: "Issue not found." }, { status: 404 });
  const body = Body.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  if (busy.has(id)) return Response.json({ error: "Hana is still working on this issue." }, { status: 409 });

  busy.add(id);
  try {
    let extra: Record<string, unknown> = {};
    switch (action as (typeof ACTIONS)[number]) {
      case "diagnose":
        await diagnoseIssue(db, id, n8nFromEnv(), anthropicStreamer);
        break;
      case "teach":
        extra = { lang: body.data.lang ?? "en-IN", steps: await teachSteps(db, id, body.data.lang ?? "en-IN", anthropicStreamer) };
        break;
      case "fix":
        await prepareFix(db, id, n8nFromEnv(), ownerTestEmail());
        break;
      case "test":
        extra = { result: await testFix(db, id, n8nFromEnv(), ownerTestEmail()) };
        break;
      case "approve":
        await approveFix(db, id, n8nFromEnv());
        break;
      case "rollback":
        await rollbackFix(db, id, n8nFromEnv());
        break;
      case "recheck":
        extra = { recheck: await recheckIssue(db, id, n8nFromEnv()) };
        break;
      case "ignore":
        // "Known / ignore": the card is put away and stays away, even when the problem is seen again.
        updateIssue(db, id, { status: "ignored", resolved_how: "ignored" });
        break;
      case "reopen":
        updateIssue(db, id, { status: "open", resolved_how: null });
        break;
      case "raise-cap":
        if (issue.cost_cap_usd >= 10) throw new HanaError("The cap for one issue can't go above $10.");
        updateIssue(db, id, { cost_cap_usd: issue.cost_cap_usd + 2 });
        break;
    }
    // Pass work to the right agent (Omar, Lena and Kai, Priya) for the issue as it now stands.
    const handedTo = routeIssue(db, id).map((h) => h.to);
    return Response.json({ ok: true, issue: issueView(db, getIssue(db, id)!), handedTo, ...extra });
  } catch (err) {
    if (err instanceof HanaError || err instanceof FixError || err instanceof TestRunError) return Response.json({ error: err.message, issue: issueView(db, getIssue(db, id)!) }, { status: 409 });
    if (err instanceof N8nError) return Response.json({ error: err.message, issue: issueView(db, getIssue(db, id)!) }, { status: 502 });
    throw err;
  } finally {
    busy.delete(id);
  }
}
