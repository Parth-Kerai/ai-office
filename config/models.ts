/** All model names live here. Change a model in one place only. */
export const MODELS = {
  /** Workers: Maya, Arjun, Kai, Rosa, Omar, Priya, Leo */
  worker: "claude-sonnet-5-5",
  /** Lena (Architect) and Sam (Office Manager) */
  senior: "claude-opus-5-5",
  /** Cheap checks (key test, classification, quick validations) */
  cheap: "claude-haiku-5-5",
} as const;

export type ModelTier = keyof typeof MODELS;
export type ModelId = (typeof MODELS)[ModelTier];

/**
 * USD per 1M tokens, Anthropic first-party API list prices (checked 2026-11).
 * cacheWrite = 5-minute cache write (1.25x input); cacheRead = cache hit.
 * Haiku 5.5 prices apply to prompts up to 100K tokens ($0.50 / $2.50 beyond);
 * its cache rates follow the standard 1.25x / 0.1x multipliers.
 * Update here if Anthropic changes prices.
 */
export const PRICING: Record<string, { input: number; output: number; cacheWrite: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
};

export interface UsageLike {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

/**
 * Cost of one API response in USD. Unknown model (e.g. a safety fallback we
 * have no price for) is priced as Opus 5.5, the most expensive model we use,
 * so the cost cap errs on the safe side.
 */
export function costUsd(model: string, u: UsageLike): number {
  const p = PRICING[model] ?? PRICING["claude-opus-5-5"];
  return (
    (u.input_tokens * p.input +
      u.output_tokens * p.output +
      (u.cache_creation_input_tokens ?? 0) * p.cacheWrite +
      (u.cache_read_input_tokens ?? 0) * p.cacheRead) /
    1_000_000
  );
}
