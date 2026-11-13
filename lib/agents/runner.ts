import fs from "node:fs";
import path from "node:path";
import type { z } from "zod";
import { AGENT_BY_ID, type AgentId, type JobStage } from "../../config/agents";
import { MODELS, costUsd } from "../../config/models";
import { addEvent, getJob, insertRun, recordUsage, updateJob, updateRun, type DB } from "../db";
import { canSpend, isOverCap, transition, type JobState, type JobStatus } from "../job-state";
import { AskOwnerSchema, clipSummary } from "../schemas/team";
import { formatZodError, toolInputSchema } from "../schemas/maya";
import { describeApiError, type ContentBlockParam, type FinalMessage, type MessageParam, type ModelStreamer, type ToolDef } from "./llm";
import { replayableContent } from "./maya";

/** Progress events published to the UI over SSE. */
export type OfficeEvent =
  | { type: "agent"; agentId: AgentId; status: "thinking" | "waiting" | "done" | "error"; message: string }
  | { type: "job"; message: string };

export interface AgentSpec<T> {
  id: AgentId;
  toolName: string;
  toolDescription: string;
  schema: z.ZodType<T>;
  effort: "low" | "medium" | "high" | "xhigh";
  maxTokens: number;
}

export interface Finalized {
  summary: string;
  md: string | null;
  json: unknown;
}

export type RunResult<T> =
  | { kind: "output"; data: T; runId: string }
  | { kind: "question"; question: string }
  | { kind: "paused"; message: string }
  | { kind: "failed"; message: string };

const promptCache = new Map<string, string>();
function readAgentFile(name: string): string {
  if (process.env.NODE_ENV === "production" && promptCache.has(name)) return promptCache.get(name)!;
  const text = fs.readFileSync(path.join(/*turbopackIgnore: true*/ process.cwd(), "agents", `${name}.md`), "utf8");
  promptCache.set(name, text);
  return text;
}

/** agents/<id>.md only (the role), used for direct chat. */
export function agentRolePrompt(id: AgentId): string {
  return readAgentFile(id);
}

/** agents/<id>.md + the shared office rules. */
export function agentSystemPrompt(id: AgentId): string {
  return `${readAgentFile(id)}\n\n${readAgentFile("_shared")}`;
}

export function jobStateOf(db: DB, jobId: string): JobState {
  const j = getJob(db, jobId)!;
  return { stage: j.stage as JobStage, status: j.status as JobStatus, cost_usd: j.cost_usd, cost_cap_usd: j.cost_cap_usd };
}

/** Adds a call's cost to the job; pauses the job if that crosses the cap. */
export function chargeJob(
  db: DB,
  jobId: string,
  agentId: string,
  runId: string | null,
  msg: Pick<FinalMessage, "model" | "usage">,
): number {
  const u = msg.usage;
  const cost = costUsd(msg.model, u);
  recordUsage(db, {
    job_id: jobId, agent_id: agentId, run_id: runId, model: msg.model,
    input_tokens: u.input_tokens, output_tokens: u.output_tokens,
    cache_read_tokens: u.cache_read_input_tokens ?? 0, cache_write_tokens: u.cache_creation_input_tokens ?? 0,
    cost_usd: cost,
  });
  const after = transition(jobStateOf(db, jobId), { type: "cost_added", usd: cost });
  updateJob(db, jobId, { cost_usd: after.cost_usd, status: after.status });
  return cost;
}

type ToolUse = Extract<ContentBlockParam, { type: "tool_use" }>;

/**
 * Runs one agent once: a single model call (plus at most one retry when the
 * output fails validation). The agent must end by calling its submit tool,
 * or `ask_owner` when allowed.
 */
export async function runAgent<T>(opts: {
  db: DB;
  jobId: string;
  spec: AgentSpec<T>;
  /** The files/context Sam hands this agent. */
  input: string;
  allowQuestion: boolean;
  /** Allow a run on a finished job (redoing one document). The cost cap still applies. */
  evenWhenDone?: boolean;
  /** Label for the status line, e.g. "Building the workflow (round 2)". */
  doing: string;
  streamer: ModelStreamer;
  publish: (e: OfficeEvent) => void;
  /** Turns valid output into the stored run (and writes the job files). */
  finalize: (data: T) => Finalized;
}): Promise<RunResult<T>> {
  const { db, jobId, spec, streamer, publish } = opts;
  const name = AGENT_BY_ID[spec.id].name;

  const maySpend = () => {
    const s = jobStateOf(db, jobId);
    if (opts.evenWhenDone && s.status === "done" && !isOverCap(s)) return { ok: true as const };
    return canSpend(opts.evenWhenDone && s.status === "done" ? { ...s, status: "paused" } : s);
  };
  const spend = maySpend();
  if (!spend.ok) return { kind: "paused", message: spend.reason };

  const runId = insertRun(db, { job_id: jobId, agent_id: spec.id, status: "thinking", summary: `${opts.doing}…` });
  addEvent(db, jobId, spec.id, "start", opts.doing);
  publish({ type: "agent", agentId: spec.id, status: "thinking", message: `${name}: ${opts.doing}…` });

  const end = (status: "waiting" | "done" | "error", summary: string, extra: Partial<{ output_md: string | null; output_json: string; error: string }> = {}) => {
    updateRun(db, runId, { status, summary, finished_at: new Date().toISOString(), ...extra });
    addEvent(db, jobId, spec.id, status, summary);
    publish({ type: "agent", agentId: spec.id, status, message: `${name}: ${summary}` });
  };

  const tools: ToolDef[] = [{ name: spec.toolName, description: spec.toolDescription, input_schema: toolInputSchema(spec.schema) }];
  if (opts.allowQuestion) {
    tools.push({
      name: "ask_owner",
      description: "Ask the agency owner one blocking question instead of submitting. The job pauses until they answer.",
      input_schema: toolInputSchema(AskOwnerSchema),
    });
  }

  const messages: MessageParam[] = [{ role: "user", content: opts.input }];

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const msg = await streamer.stream(
        { model: MODELS[AGENT_BY_ID[spec.id].tier], system: agentSystemPrompt(spec.id), tools, messages, effort: spec.effort, maxTokens: spec.maxTokens },
        () => {},
      );
      chargeJob(db, jobId, spec.id, runId, msg);

      if (msg.stop_reason === "refusal") {
        const m = `${name}'s safety filter declined this job's content.`;
        end("error", m, { error: m });
        return { kind: "failed", message: m };
      }

      const content = replayableContent(msg.content);
      const uses = content.filter((b): b is ToolUse => b.type === "tool_use");
      const results: Array<{ type: "tool_result"; tool_use_id: string; content: string; is_error: boolean }> = [];
      let problem: string | null = null;
      let good: { kind: "output"; data: T } | { kind: "question"; question: string } | null = null;

      if (msg.stop_reason === "max_tokens") {
        problem = "Your reply was cut off because it was too long. Submit again, more concisely.";
      } else if (uses.length === 0) {
        problem = `You must finish by calling ${spec.toolName}${opts.allowQuestion ? " (or ask_owner)" : ""}.`;
      }
      for (const u of uses) {
        if (good || (problem && msg.stop_reason === "max_tokens")) {
          results.push({ type: "tool_result", tool_use_id: u.id, content: problem ?? "Ignored: call only one tool.", is_error: true });
          continue;
        }
        const schema: z.ZodType | null = u.name === spec.toolName ? spec.schema : u.name === "ask_owner" && opts.allowQuestion ? AskOwnerSchema : null;
        if (!schema) {
          problem = `Unknown tool "${u.name}". Call ${spec.toolName}.`;
          results.push({ type: "tool_result", tool_use_id: u.id, content: problem, is_error: true });
          continue;
        }
        const parsed = schema.safeParse(u.input);
        if (!parsed.success) {
          problem = `Invalid ${u.name} input:\n${formatZodError(parsed.error)}`;
          results.push({ type: "tool_result", tool_use_id: u.id, content: `${problem}\nFix every item and call ${u.name} again with the complete input.`, is_error: true });
          continue;
        }
        good = u.name === "ask_owner"
          ? { kind: "question", question: (parsed.data as z.infer<typeof AskOwnerSchema>).question }
          : { kind: "output", data: parsed.data as T };
      }

      if (good?.kind === "question") {
        end("waiting", `Asked you: ${good.question}`);
        return good;
      }
      if (good?.kind === "output") {
        const fin = opts.finalize(good.data);
        end("done", clipSummary(fin.summary), { output_md: fin.md, output_json: JSON.stringify(fin.json, null, 2) });
        return { kind: "output", data: good.data, runId };
      }

      // Invalid: one retry with the error, then surface it.
      if (attempt === 1) {
        const m = `${name}'s output failed validation twice. Last problem: ${problem}`;
        end("error", "Output failed validation twice.", { error: m });
        return { kind: "failed", message: m };
      }
      const again = maySpend();
      if (!again.ok) {
        end("error", "Paused by the cost cap.", { error: again.reason });
        return { kind: "paused", message: again.reason };
      }
      addEvent(db, jobId, spec.id, "retry", `Output invalid, retrying once: ${problem!.slice(0, 300)}`);
      publish({ type: "agent", agentId: spec.id, status: "thinking", message: `${name}: fixing invalid output…` });
      messages.push({ role: "assistant", content });
      messages.push({ role: "user", content: [...results, { type: "text", text: `Your last reply was not valid: ${problem}` }] });
    }
  } catch (err) {
    const m = describeApiError(err);
    end("error", "Something went wrong.", { error: m });
    return { kind: "failed", message: m };
  }
  return { kind: "failed", message: "Unexpected end of agent run." };
}
