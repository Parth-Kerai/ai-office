import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { AGENT_BY_ID, type JobStage } from "../../config/agents";
import { MODELS, costUsd } from "../../config/models";
import { renderBriefMd } from "../brief-md";
import {
  addMessage, assignClientName, getClient, getJob, insertRun, listMessages, recordUsage, updateJob, updateRun,
  type DB, type MessageRow,
} from "../db";
import { canSpend, isMayaStage, transition, type JobState, type JobStatus } from "../job-state";
import { writeJobFile } from "../project-files";
import { AskQuestionsSchema, BriefSchema, formatZodError, toolInputSchema, type Brief } from "../schemas/maya";
import { describeApiError, type ContentBlockParam, type FinalMessage, type MessageParam, type ModelStreamer, type ToolDef } from "./llm";

const AGENT = "maya";

export type MayaEvent =
  | { type: "status"; status: "thinking" }
  | { type: "text"; delta: string }
  /** First attempt was invalid; the UI should clear the streamed text. */
  | { type: "retry"; reason: string }
  | { type: "questions"; questions: string[] }
  | { type: "brief"; brief: Brief; md: string; clientName: string; jobTitle: string }
  | { type: "error"; message: string }
  | { type: "done"; turnCostUsd: number; job: { stage: string; status: string; cost_usd: number; cost_cap_usd: number } };

export const MAYA_TOOLS: ToolDef[] = [
  {
    name: "ask_questions",
    description:
      "Ask the owner 1 to 3 questions about facts still missing from the brief. Ends your turn; the owner's answer arrives in the next message.",
    input_schema: toolInputSchema(AskQuestionsSchema),
  },
  {
    name: "submit_brief",
    description:
      "Submit the complete brief (in English) once you know enough. It is shown to the owner for approval. Call again with the full corrected brief if the owner asks for changes.",
    input_schema: toolInputSchema(BriefSchema),
  },
];

let cachedPrompt: string | null = null;
export function mayaSystemPrompt(): string {
  cachedPrompt ??= fs.readFileSync(path.join(process.cwd(), "agents", "maya.md"), "utf8");
  return cachedPrompt;
}

// ---------- conversation storage ----------

interface StoredAssistant {
  content: ContentBlockParam[];
  /** tool_result to send for each tool_use in this message, in the next user turn. */
  toolResults: Array<{ tool_use_id: string; content: string; is_error: boolean }>;
}
interface StoredUser {
  content: ContentBlockParam[];
}

/**
 * Assistant content to replay on later turns. Blocks are kept unchanged
 * (thinking blocks included), except after a mid-output safety fallback:
 * thinking/tool_use blocks before the last `fallback` block are dropped, as
 * the API requires; the `fallback` block itself stays where it was.
 */
export function replayableContent(blocks: FinalMessage["content"]): ContentBlockParam[] {
  const boundary = blocks.map((b) => b.type as string).lastIndexOf("fallback");
  const keep = blocks.filter((b, i) => {
    if (i >= boundary) return true;
    return b.type === "text";
  });
  return keep as unknown as ContentBlockParam[];
}

function parseStored<T>(row: MessageRow): T | null {
  if (!row.api_json) return null;
  try {
    return JSON.parse(row.api_json) as T;
  } catch {
    return null;
  }
}

/** tool_results owed by the last stored message, if it is an assistant turn. */
function pendingToolResults(rows: MessageRow[]): ContentBlockParam[] {
  const last = rows.at(-1);
  if (!last || last.role !== "assistant") return [];
  const stored = parseStored<StoredAssistant>(last);
  return (stored?.toolResults ?? []).map((r) => ({
    type: "tool_result" as const,
    tool_use_id: r.tool_use_id,
    content: r.content,
    is_error: r.is_error,
  }));
}

/** Rebuild the API conversation from stored rows (append-only, deterministic). */
export function buildHistory(rows: MessageRow[]): MessageParam[] {
  const out: MessageParam[] = [];
  for (const row of rows) {
    if (row.role === "system") continue;
    const stored = parseStored<StoredUser | StoredAssistant>(row);
    const content = stored?.content ?? [{ type: "text" as const, text: row.content }];
    out.push({ role: row.role, content });
  }
  return out;
}

function addUserTurn(db: DB, jobId: string, text: string, hidden: boolean): void {
  const rows = listMessages(db, jobId, AGENT);
  const content: ContentBlockParam[] = [...pendingToolResults(rows), { type: "text", text }];
  addMessage(db, { job_id: jobId, agent_id: AGENT, role: "user", content: text, api_json: { content } satisfies StoredUser, hidden });
}

// ---------- chat view for the UI ----------

export interface ChatItem {
  id: number;
  role: "user" | "assistant";
  text: string;
  questions?: string[];
  briefSubmitted?: boolean;
  createdAt: string;
}

export function chatView(rows: MessageRow[]): ChatItem[] {
  const items: ChatItem[] = [];
  for (const row of rows) {
    if (row.hidden || row.role === "system") continue;
    const item: ChatItem = { id: row.id, role: row.role, text: row.content, createdAt: row.created_at };
    if (row.role === "assistant") {
      const stored = parseStored<StoredAssistant>(row);
      for (const b of stored?.content ?? []) {
        if (b.type !== "tool_use") continue;
        if (b.name === "ask_questions") {
          const p = AskQuestionsSchema.safeParse(b.input);
          if (p.success) item.questions = p.data.questions;
        }
        if (b.name === "submit_brief") item.briefSubmitted = true;
      }
    }
    items.push(item);
  }
  return items;
}

// ---------- one turn ----------

type Outcome =
  | { kind: "questions"; questions: string[] }
  | { kind: "brief"; brief: Brief }
  | { kind: "invalid"; reason: string };

/** Decide what Maya's message means, and what tool_results to owe for it. */
export function interpretReply(msg: Pick<FinalMessage, "content" | "stop_reason">): {
  outcome: Outcome;
  toolResults: StoredAssistant["toolResults"];
} {
  const content = replayableContent(msg.content as FinalMessage["content"]);
  const uses = content.filter((b): b is Extract<ContentBlockParam, { type: "tool_use" }> => b.type === "tool_use");
  const toolResults: StoredAssistant["toolResults"] = [];

  if (msg.stop_reason === "max_tokens") {
    for (const u of uses) toolResults.push({ tool_use_id: u.id, content: "Your reply was cut off (too long). Try again, more concisely.", is_error: true });
    return { outcome: { kind: "invalid", reason: "Reply was cut off (max_tokens)." }, toolResults };
  }
  if (uses.length === 0) {
    return {
      outcome: { kind: "invalid", reason: "You must end your turn by calling ask_questions or submit_brief." },
      toolResults,
    };
  }

  let outcome: Outcome | null = null;
  for (const u of uses) {
    if (outcome) {
      toolResults.push({ tool_use_id: u.id, content: "Ignored: call only one tool per turn.", is_error: true });
      continue;
    }
    const schema: z.ZodType | null =
      u.name === "ask_questions" ? AskQuestionsSchema : u.name === "submit_brief" ? BriefSchema : null;
    if (!schema) {
      outcome = { kind: "invalid", reason: `Unknown tool "${u.name}". Use ask_questions or submit_brief.` };
      toolResults.push({ tool_use_id: u.id, content: outcome.reason, is_error: true });
      continue;
    }
    const parsed = schema.safeParse(u.input);
    if (!parsed.success) {
      outcome = { kind: "invalid", reason: `Invalid ${u.name} input:\n${formatZodError(parsed.error)}` };
      toolResults.push({ tool_use_id: u.id, content: `${outcome.reason}\nFix these and call ${u.name} again.`, is_error: true });
      continue;
    }
    if (u.name === "ask_questions") {
      outcome = { kind: "questions", questions: (parsed.data as z.infer<typeof AskQuestionsSchema>).questions };
      toolResults.push({ tool_use_id: u.id, content: "Questions shown to the owner. Their reply follows.", is_error: false });
    } else {
      outcome = { kind: "brief", brief: parsed.data as Brief };
      toolResults.push({ tool_use_id: u.id, content: "Brief saved and shown to the owner for approval. Their reply follows.", is_error: false });
    }
  }
  return { outcome: outcome!, toolResults };
}

function jobState(db: DB, jobId: string): JobState {
  const j = getJob(db, jobId)!;
  return { stage: j.stage as JobStage, status: j.status as JobStatus, cost_usd: j.cost_usd, cost_cap_usd: j.cost_cap_usd };
}

export interface MayaTurnInput {
  db: DB;
  jobId: string;
  text: string;
  streamer: ModelStreamer;
  emit: (e: MayaEvent) => void;
  signal?: AbortSignal;
}

/** One owner message → Maya's reply (questions or a brief). At most one retry on invalid output. */
export async function runMayaTurn({ db, jobId, text, streamer, emit, signal }: MayaTurnInput): Promise<void> {
  const job = getJob(db, jobId);
  if (!job) return emit({ type: "error", message: "Job not found." });
  if (!isMayaStage(job.stage)) return emit({ type: "error", message: "This job is past intake. Start a new job to talk to Maya." });
  const spend = canSpend(jobState(db, jobId));
  if (!spend.ok) return emit({ type: "error", message: spend.reason });

  const startState = transition(jobState(db, jobId), { type: "owner_message" });
  updateJob(db, jobId, { status: startState.status });
  addUserTurn(db, jobId, text, false);

  const runId = insertRun(db, { job_id: jobId, agent_id: AGENT, status: "thinking", summary: "Reading your message…" });
  emit({ type: "status", status: "thinking" });
  let turnCost = 0;

  const fail = (message: string) => {
    updateRun(db, runId, { status: "error", error: message, summary: "Something went wrong.", finished_at: new Date().toISOString() });
    const s = transition(jobState(db, jobId), { type: "agent_failed" });
    updateJob(db, jobId, { status: getJob(db, jobId)!.status === "paused" ? "paused" : s.status });
    emit({ type: "error", message });
  };

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const msg = await streamer.stream(
        {
          model: MODELS[AGENT_BY_ID.maya.tier],
          system: mayaSystemPrompt(),
          tools: MAYA_TOOLS,
          messages: buildHistory(listMessages(db, jobId, AGENT)),
          effort: "medium",
          signal,
        },
        (delta) => emit({ type: "text", delta }),
      );

      const u = msg.usage;
      const cost = costUsd(msg.model, u);
      turnCost += cost;
      recordUsage(db, {
        job_id: jobId, agent_id: AGENT, run_id: runId, model: msg.model,
        input_tokens: u.input_tokens, output_tokens: u.output_tokens,
        cache_read_tokens: u.cache_read_input_tokens ?? 0, cache_write_tokens: u.cache_creation_input_tokens ?? 0,
        cost_usd: cost,
      });
      const afterCost = transition(jobState(db, jobId), { type: "cost_added", usd: cost });
      updateJob(db, jobId, { cost_usd: afterCost.cost_usd, status: afterCost.status });

      if (msg.stop_reason === "refusal") {
        addMessage(db, { job_id: jobId, agent_id: AGENT, role: "assistant", content: "", api_json: { content: replayableContent(msg.content), toolResults: [] }, hidden: true });
        return fail("Maya's safety filter declined this message. Rephrase it and send again.");
      }

      const { outcome, toolResults } = interpretReply(msg);
      const content = replayableContent(msg.content);
      const visibleText = content
        .filter((b): b is Extract<ContentBlockParam, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("")
        .trim();
      addMessage(db, {
        job_id: jobId, agent_id: AGENT, role: "assistant", content: visibleText,
        api_json: { content, toolResults } satisfies StoredAssistant,
        hidden: outcome.kind === "invalid",
      });

      if (outcome.kind === "invalid") {
        if (attempt === 1) return fail(`Maya's reply didn't pass validation twice. Last problem: ${outcome.reason}`);
        const again = canSpend(jobState(db, jobId));
        if (!again.ok) return fail(again.reason);
        emit({ type: "retry", reason: outcome.reason });
        // Pending tool_results (with the error) are attached to this hidden turn.
        addUserTurn(db, jobId, `[System] Your last reply was not valid: ${outcome.reason}\nReply again following the rules.`, true);
        continue;
      }

      if (outcome.kind === "questions") {
        updateRun(db, runId, {
          status: "waiting",
          summary: `Asked ${outcome.questions.length} question${outcome.questions.length > 1 ? "s" : ""}. Waiting for your answer.`,
          finished_at: new Date().toISOString(),
        });
        const s = jobState(db, jobId);
        updateJob(db, jobId, { status: s.status === "paused" ? "paused" : "waiting" });
        emit({ type: "questions", questions: outcome.questions });
      } else {
        const brief = outcome.brief;
        const client = assignClientName(db, jobId, brief.clientName);
        const md = renderBriefMd(brief);
        const json = JSON.stringify(brief, null, 2);
        writeJobFile(client.slug, jobId, "brief.json", json + "\n");
        writeJobFile(client.slug, jobId, "brief.md", md);
        const s = transition(jobState(db, jobId), { type: "brief_submitted" });
        updateJob(db, jobId, { title: brief.jobTitle, stage: s.stage, status: getJob(db, jobId)!.status === "paused" ? "paused" : s.status });
        updateRun(db, runId, {
          status: "done",
          summary: "Brief ready. Waiting for your approval.",
          output_md: md,
          output_json: json,
          finished_at: new Date().toISOString(),
        });
        emit({ type: "brief", brief, md, clientName: getClient(db, getJob(db, jobId)!.client_id)!.name, jobTitle: brief.jobTitle });
      }
      break;
    }
  } catch (err) {
    return fail(describeApiError(err));
  }

  const j = getJob(db, jobId)!;
  emit({ type: "done", turnCostUsd: turnCost, job: { stage: j.stage, status: j.status, cost_usd: j.cost_usd, cost_cap_usd: j.cost_cap_usd } });
}
