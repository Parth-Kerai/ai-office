import { AGENT_BY_ID, type AgentId } from "../../config/agents";
import { MODELS } from "../../config/models";
import { addMessage, costByAgent, getJob, latestOutput, listEvents, listMessages, type DB } from "../db";
import { linkOf, officeBuilds } from "../hana/builds";
import { listHandoffs } from "../hana/handoffs";
import { issuesByClient } from "../hana/service";
import { listIssues } from "../hana/store";
import { isOverCap } from "../job-state";
import type { Brief } from "../schemas/maya";
import { describeApiError, type MessageParam, type ModelStreamer } from "./llm";
import { agentRolePrompt, chargeJob, jobStateOf } from "./runner";

export type ChatEvent = { type: "text"; delta: string } | { type: "error"; message: string } | { type: "done" };

const CHAT_RULES = `## Direct chat with the owner

The agency owner has opened your panel to talk to you about this job. Answer their questions about your work: explain choices, point to the exact part of your output, say what you're unsure of.

- Keep replies short and plain. Use the files below as the only facts about this job; if something isn't there, say you don't know.
- You can't change your files from this chat. If the owner wants a change, tell them how: "Request changes" at the approval step sends it to the right person, and after delivery they can start a new job. Don't pretend you made a change.
- Never invent n8n node types, parameters, prices or client facts. Never write secrets.`;

/** Hana's open problems, client by client, and who she has handed work to. */
export function hanaForSam(db: DB): string {
  const open = listIssues(db, "open");
  const builds = officeBuilds(db);
  const handoffs = listHandoffs(db, { status: "open" });
  const lines = ["## Hana's open problems in workflows running in n8n, per client"];
  if (!open.length) lines.push("None.");
  for (const g of issuesByClient(open, builds, handoffs)) {
    if (!g.open) continue;
    lines.push(`### ${g.name}: ${g.open} open (${g.red} failure${g.red === 1 ? "" : "s"}, ${g.amber} warning${g.amber === 1 ? "" : "s"})`);
    for (const i of open.filter((x) => (linkOf(builds, x)?.clientId ?? null) === g.id)) {
      const job = linkOf(builds, i)?.jobTitle;
      lines.push(`- [${i.severity}] ${i.workflow_name}${job ? ` (job: ${job})` : ""}${i.node ? ` / ${i.node}` : ""}: ${i.message} (last seen ${i.last_seen})`);
    }
  }
  if (handoffs.length) {
    lines.push("### Work Hana has handed to other agents (open)");
    for (const h of handoffs) lines.push(`- ${h.to}: ${h.title}${h.client_name ? ` (client: ${h.client_name})` : ""}`);
  }
  return lines.join("\n");
}

function context(db: DB, jobId: string, agentId: AgentId): string {
  const job = getJob(db, jobId)!;
  const parts = [`Job: ${job.title}. Stage: ${job.stage}. Status: ${job.status}.`];
  const brief = latestOutput<Brief>(db, jobId, "maya");
  if (brief && agentId !== "maya") parts.push("## brief.json\n```json\n" + JSON.stringify(brief, null, 1) + "\n```");
  if (agentId === "sam") {
    parts.push("## Job log\n" + listEvents(db, jobId).map((e) => `- ${e.created_at} ${e.agent_id} ${e.type}: ${e.message}`).join("\n"));
    parts.push("## Cost by agent (USD)\n" + costByAgent(db, jobId).map((c) => `- ${c.agent_id}: $${c.cost_usd.toFixed(4)} in ${c.calls} call(s)`).join("\n"));
    parts.push(hanaForSam(db));
  } else {
    const tasks = listHandoffs(db, { status: "open", to: agentId });
    if (tasks.length) {
      parts.push(
        "## Tasks Hana (the Fixer) handed to you, from problems in workflows already running in n8n\n" +
          tasks.map((t) => `### ${t.title}${t.job_id === jobId ? " (this job)" : t.client_name ? ` (client: ${t.client_name})` : ""}\n${t.note}`).join("\n\n"),
      );
    }
    const out = latestOutput<unknown>(db, jobId, agentId);
    parts.push(out ? "## Your latest output for this job\n```json\n" + JSON.stringify(out, null, 1) + "\n```" : "You haven't produced anything for this job yet.");
  }
  return parts.join("\n\n");
}

/** One chat turn with an agent (not Maya: she has the main chat). Streams plain text. */
export async function chatWithAgent(opts: {
  db: DB; jobId: string; agentId: AgentId; text: string; streamer: ModelStreamer; emit: (e: ChatEvent) => void;
}): Promise<void> {
  const { db, jobId, agentId, streamer, emit } = opts;
  const state = jobStateOf(db, jobId);
  if (state.status === "paused" || isOverCap(state)) {
    return emit({ type: "error", message: `This job reached its $${state.cost_cap_usd.toFixed(2)} cost cap. Raise the cap to keep chatting.` });
  }

  const history = listMessages(db, jobId, agentId).filter((m) => !m.hidden && m.role !== "system" && m.content.trim());
  addMessage(db, { job_id: jobId, agent_id: agentId, role: "user", content: opts.text });

  const messages: MessageParam[] = [
    { role: "user", content: `${context(db, jobId, agentId)}\n\n(The owner's messages follow.)` },
    { role: "assistant", content: "Understood. I have the job files in front of me." },
    ...history.map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
    { role: "user", content: opts.text },
  ];

  try {
    const msg = await streamer.stream(
      {
        model: MODELS[AGENT_BY_ID[agentId].tier],
        system: `${agentRolePrompt(agentId)}\n\n${CHAT_RULES}`,
        tools: [], messages, effort: "low", maxTokens: 4_000,
      },
      (delta) => emit({ type: "text", delta }),
    );
    chargeJob(db, jobId, agentId, null, msg);
    if (msg.stop_reason === "refusal") return emit({ type: "error", message: "The safety filter declined this message. Rephrase and try again." });
    const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
    addMessage(db, { job_id: jobId, agent_id: agentId, role: "assistant", content: text || "(no reply)" });
    emit({ type: "done" });
  } catch (err) {
    emit({ type: "error", message: describeApiError(err) });
  }
}
