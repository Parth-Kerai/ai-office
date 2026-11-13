/**
 * Recognises an HTTP Request step that calls an AI model directly.
 *
 * The owner's rule (2026-11-13): AI steps use n8n's built-in AI nodes (a
 * Basic LLM Chain or AI Agent with a chat model sub-node) and a saved AI
 * login, never a raw HTTP Request. A raw call needs its own Header Auth login
 * with the key in it, and the office's test copies switch it off (it is an
 * HTTP call that is not a plain read), so it can never be test-run.
 *
 * Used by Rosa's validator (a failed check) and by Hana (advice). Pure.
 */

const HTTP_REQUEST = "n8n-nodes-base.httpRequest";

/** Addresses of AI model services. A subdomain of one of these counts too. */
const AI_HOSTS = [
  "generativelanguage.googleapis.com", "aiplatform.googleapis.com", "api.openai.com", "openai.azure.com", "api.anthropic.com",
  "api.mistral.ai", "api.groq.com", "api.cohere.ai", "api.cohere.com", "openrouter.ai", "api.deepseek.com", "api.x.ai",
  "api.perplexity.ai", "api.together.xyz", "api.together.ai", "api.fireworks.ai",
];

/** The shape of a "write me an answer" call, whoever hosts the model (also self-hosted and OpenAI-compatible services). */
const AI_PATHS = /\/v\d+(beta)?\/(chat\/completions|completions|embeddings)\b|:(generateContent|streamGenerateContent)\b/i;

/** The AI service an HTTP Request step calls (its host), or null when it is not an AI model call. */
export function aiHttpCall(node: { type?: unknown; parameters?: unknown }): string | null {
  if (node.type !== HTTP_REQUEST) return null;
  const url = String((node.parameters as { url?: unknown } | undefined)?.url ?? "").trim().replace(/^=/, "");
  if (!url) return null;
  const host = /^(?:\{\{.*?\}\})?\s*https?:\/\/([^/\s?#{}]+)/i.exec(url)?.[1]?.toLowerCase() ?? null;
  if (host && AI_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return host;
  if (AI_PATHS.test(url)) return host ?? "an AI model service";
  return null;
}

/** What to use instead, in one sentence (the same words in the validator, in Kai's feedback and on Hana's card). */
export const USE_AI_NODES =
  "Use n8n's built-in AI nodes instead: a Basic LLM Chain (or an AI Agent) with a chat model sub-node, for example Google Gemini Chat Model, and the owner's saved AI login.";
