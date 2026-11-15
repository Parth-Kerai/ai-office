/**
 * Key checks shared by `npm run check:keys` and the Settings page.
 * Never returns or logs key values; only OK/FAILED plus a plain-English fix.
 */
import Anthropic from "@anthropic-ai/sdk";
import { MODELS } from "../config/models";

export type KeyName = "ANTHROPIC_API_KEY" | "N8N_API_KEY" | "N8N_MCP_TOKEN" | "OPENAI_API_KEY";

export interface KeyCheckResult {
  name: KeyName;
  required: boolean;
  ok: boolean;
  detail: string;
}

type Env = Record<string, string | undefined>;

/** Tolerate accidental spaces or quotes around values pasted into .env */
export function cleanValue(v: string | undefined): string {
  return (v ?? "").trim().replace(/^["']|["']$/g, "");
}

export function n8nBaseUrl(env: Env = process.env): string {
  return cleanValue(env.N8N_BASE_URL).replace(/\/+$/, "") || "http://localhost:5678";
}

/** Which keys are set. Booleans only, never values. */
export function keyStatus(env: Env = process.env) {
  return {
    ANTHROPIC_API_KEY: cleanValue(env.ANTHROPIC_API_KEY).length > 0,
    N8N_API_KEY: cleanValue(env.N8N_API_KEY).length > 0,
    N8N_MCP_TOKEN: cleanValue(env.N8N_MCP_TOKEN).length > 0,
    OPENAI_API_KEY: cleanValue(env.OPENAI_API_KEY).length > 0,
    N8N_BASE_URL: n8nBaseUrl(env),
    OWNER_TEST_EMAIL: cleanValue(env.OWNER_TEST_EMAIL).length > 0,
    TEST_SHEET_ID: cleanValue(env.TEST_SHEET_ID).length > 0,
  };
}

export async function checkAnthropic(env: Env = process.env): Promise<KeyCheckResult> {
  const name = "ANTHROPIC_API_KEY";
  const key = cleanValue(env.ANTHROPIC_API_KEY);
  if (!key) {
    return { name, required: true, ok: false, detail: "Not set. Run notepad .env and paste your key after ANTHROPIC_API_KEY=" };
  }
  const client = new Anthropic({ apiKey: key, timeout: 30_000, maxRetries: 1 });
  try {
    await client.messages.create({
      model: MODELS.cheap,
      max_tokens: 64,
      messages: [{ role: "user", content: "Reply with OK." }],
    });
    return { name, required: true, ok: true, detail: `Test call to ${MODELS.cheap} succeeded.` };
  } catch (err) {
    let detail = "Unexpected error. Check your internet connection and try again.";
    if (err instanceof Anthropic.AuthenticationError) {
      detail = "Key rejected. Create a new key at console.anthropic.com > API Keys and paste it again (no spaces or quotes).";
    } else if (err instanceof Anthropic.PermissionDeniedError) {
      detail = "Key lacks permission for this model. Check the key's workspace in console.anthropic.com.";
    } else if (err instanceof Anthropic.RateLimitError) {
      detail = "Rate limited. Wait a minute and try again.";
    } else if (err instanceof Anthropic.APIConnectionError) {
      detail = "Could not reach api.anthropic.com. Check your internet connection, VPN or firewall.";
    } else if (err instanceof Anthropic.APIError) {
      detail =
        err.status === 402 || /credit|billing/i.test(err.message)
          ? "No credit on the account. Add credit at console.anthropic.com > Billing."
          : `API error ${err.status ?? ""} (${err.type ?? "unknown"}). Try again in a minute.`;
    }
    return { name, required: true, ok: false, detail };
  }
}

export async function checkN8n(env: Env = process.env, fetchImpl: typeof fetch = fetch): Promise<KeyCheckResult> {
  const name = "N8N_API_KEY";
  const base = n8nBaseUrl(env);
  const key = cleanValue(env.N8N_API_KEY);
  if (!key) {
    return { name, required: true, ok: false, detail: "Not set. In n8n go to Settings > n8n API > Create an API key, then paste it into .env." };
  }
  try {
    const res = await fetchImpl(`${base}/api/v1/workflows?limit=1`, {
      headers: { "X-N8N-API-KEY": key, accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return { name, required: true, ok: true, detail: `Connected to n8n at ${base}.` };
    if (res.status === 401 || res.status === 403) {
      return { name, required: true, ok: false, detail: `n8n rejected the key (HTTP ${res.status}). Create a new key in n8n (Settings > n8n API) for the instance at ${base}.` };
    }
    if (res.status === 404) {
      return { name, required: true, ok: false, detail: `n8n API not found at ${base}/api/v1. Check N8N_BASE_URL in .env.` };
    }
    return { name, required: true, ok: false, detail: `n8n returned HTTP ${res.status}. Check that your n8n instance is healthy.` };
  } catch {
    return { name, required: true, ok: false, detail: `Could not reach ${base}. Check N8N_BASE_URL and your internet connection (or start local n8n: docker start n8n).` };
  }
}

export async function checkOpenAI(env: Env = process.env, fetchImpl: typeof fetch = fetch): Promise<KeyCheckResult> {
  const name = "OPENAI_API_KEY";
  const key = cleanValue(env.OPENAI_API_KEY);
  if (!key) {
    return { name, required: false, ok: true, detail: "Not set (optional). Browser voice input will be used." };
  }
  try {
    const res = await fetchImpl("https://api.openai.com/v1/models", {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return { name, required: false, ok: true, detail: "Key works. High-quality voice is available." };
    if (res.status === 401) return { name, required: false, ok: false, detail: "Key rejected. Create a new key at platform.openai.com > API keys, or leave it empty." };
    return { name, required: false, ok: false, detail: `OpenAI returned HTTP ${res.status}. Optional, so you can continue.` };
  } catch {
    return { name, required: false, ok: false, detail: "Could not reach api.openai.com. Optional, so you can continue." };
  }
}

/**
 * n8n's MCP access token: lets Kai's check ask the owner's n8n for real
 * logins, definitions and lists. Optional: without it the check reads the
 * build alone. The test only connects and counts the tools (free, a read).
 */
export async function checkMcp(env: Env = process.env, fetchImpl?: typeof fetch): Promise<KeyCheckResult> {
  const name = "N8N_MCP_TOKEN";
  const token = cleanValue(env.N8N_MCP_TOKEN);
  if (!token) {
    return { name, required: false, ok: true, detail: "Not set (optional). Kai's check of every step then cannot ask your n8n for real logins, IDs and names." };
  }
  try {
    const { createN8nMcp } = await import("./n8n-mcp");
    const tools = await createN8nMcp({ baseUrl: n8nBaseUrl(env), token, fetchImpl, timeoutMs: 15_000 }).listTools();
    return { name, required: false, ok: true, detail: `Connected to n8n's MCP access at ${n8nBaseUrl(env)} (${tools.length} tools offered).` };
  } catch (err) {
    return { name, required: false, ok: false, detail: err instanceof Error ? err.message : "Could not connect to n8n's MCP access." };
  }
}

export async function checkAllKeys(env: Env = process.env): Promise<KeyCheckResult[]> {
  return Promise.all([checkAnthropic(env), checkN8n(env), checkMcp(env), checkOpenAI(env)]);
}
