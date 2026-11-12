import Anthropic from "@anthropic-ai/sdk";
import { cleanValue } from "../key-checks";

export type MessageParam = Anthropic.Beta.BetaMessageParam;
export type ContentBlockParam = Anthropic.Beta.BetaContentBlockParam;
export type FinalMessage = Anthropic.Beta.BetaMessage;
export type ToolDef = Anthropic.Beta.BetaTool;

export interface StreamRequest {
  model: string;
  system: string;
  tools: ToolDef[];
  messages: MessageParam[];
  effort: "low" | "medium" | "high" | "xhigh";
  maxTokens?: number;
  signal?: AbortSignal;
}

/** The one thing agents need from the model. Swapped for a fake in tests. */
export interface ModelStreamer {
  stream(req: StreamRequest, onText: (delta: string) => void): Promise<FinalMessage>;
}

let client: Anthropic | null = null;

function getClient(): Anthropic {
  const apiKey = cleanValue(process.env.ANTHROPIC_API_KEY);
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set. Add it to .env (see Settings).");
  // SDK retries 408/409/429/5xx and connection errors with exponential backoff.
  client ??= new Anthropic({ apiKey, timeout: 180_000, maxRetries: 3 });
  return client;
}

/**
 * Real implementation: streaming Messages API, adaptive thinking (default),
 * cached system prompt, and server-side refusal fallback so a false-positive
 * safety decline is retried on another model instead of failing the job.
 */
export const anthropicStreamer: ModelStreamer = {
  async stream(req, onText) {
    const stream = getClient().beta.messages.stream(
      {
        model: req.model,
        max_tokens: req.maxTokens ?? 16_000,
        system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
        ...(req.tools.length ? { tools: req.tools, tool_choice: { type: "auto" as const } } : {}),
        messages: req.messages,
        output_config: { effort: req.effort },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      },
      { signal: req.signal },
    );
    stream.on("text", (delta) => onText(delta));
    return stream.finalMessage();
  },
};

/** Plain-English message for errors shown in the UI. Never includes key values. */
export function describeApiError(err: unknown): string {
  if (err instanceof Anthropic.APIUserAbortError) return "Stopped.";
  if (err instanceof Anthropic.AuthenticationError) return "Anthropic rejected the API key. Check ANTHROPIC_API_KEY in .env (Settings → Test keys).";
  if (err instanceof Anthropic.PermissionDeniedError) return "This API key can't use the model. Check its workspace in console.anthropic.com.";
  if (err instanceof Anthropic.RateLimitError) return "Anthropic rate limit hit (after retries). Wait a minute and send again.";
  if (err instanceof Anthropic.APIConnectionTimeoutError) return "The request to Anthropic timed out (after retries). Send again.";
  if (err instanceof Anthropic.APIConnectionError) return "Could not reach Anthropic. Check your internet connection.";
  if (err instanceof Anthropic.BadRequestError) return `Anthropic rejected the request: ${err.message}`;
  if (err instanceof Anthropic.APIError) return `Anthropic API error ${err.status ?? ""}. Try again in a minute.`;
  if (err instanceof Error) return err.message;
  return "Unexpected error.";
}
