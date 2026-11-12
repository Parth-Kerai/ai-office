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
