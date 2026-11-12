import { describe, expect, it } from "vitest";
import { costUsd } from "@/config/models";
import { renderBriefMd } from "@/lib/brief-md";
import { AskQuestionsSchema, BriefSchema, toolInputSchema } from "@/lib/schemas/maya";
import { SAMPLE_BRIEF } from "./fixtures";


describe("Maya schemas", () => {
  it("accepts 1-3 questions and rejects 0 or 4", () => {
    expect(AskQuestionsSchema.safeParse({ questions: ["What app do they use?"] }).success).toBe(true);
    expect(AskQuestionsSchema.safeParse({ questions: [] }).success).toBe(false);
    expect(AskQuestionsSchema.safeParse({ questions: ["Question one?", "Question two?", "Question 3?", "Question 4?"] }).success).toBe(false);
  });

  it("validates a full brief and rejects a missing field", () => {
    expect(BriefSchema.safeParse(SAMPLE_BRIEF).success).toBe(true);
    const { trigger: _t, ...noTrigger } = SAMPLE_BRIEF;
    expect(BriefSchema.safeParse(noTrigger).success).toBe(false);
    expect(BriefSchema.safeParse({ ...SAMPLE_BRIEF, apps: [{ name: "X", purpose: "y", clientHasAccount: "maybe" }] }).success).toBe(false);
  });

  it("produces tool JSON schemas without $schema", () => {
    const s = toolInputSchema(BriefSchema);
    expect(s.type).toBe("object");
    expect(s).not.toHaveProperty("$schema");
    expect((s.required as string[]).length).toBeGreaterThan(10);
  });
});

describe("brief.md", () => {
  it("renders every section from the JSON", () => {
    const md = renderBriefMd(BriefSchema.parse(SAMPLE_BRIEF));
    expect(md).toContain("# Brief: Green Leaf Cafe");
    expect(md).toContain("1. Order email arrives");
    expect(md).toContain("| Telegram | Kitchen alert | access unknown |");
    expect(md).toContain("## Constraints\n_None._");
    expect(md).toContain("- Does the kitchen already use Telegram?");
  });
});

describe("cost", () => {
  it("prices tokens per model, including cache reads/writes", () => {
    expect(costUsd("claude-sonnet-5-5", { input_tokens: 1_000_000, output_tokens: 0 })).toBeCloseTo(2);
    expect(costUsd("claude-sonnet-5-5", { input_tokens: 0, output_tokens: 1_000_000 })).toBeCloseTo(10);
    expect(
      costUsd("claude-sonnet-5-5", { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000 }),
    ).toBeCloseTo(0.1 + 2.5);
    expect(costUsd("claude-opus-5-5", { input_tokens: 1_000_000, output_tokens: 1_000_000 })).toBeCloseTo(24);
  });

  it("prices an unknown model as the most expensive one we use", () => {
    expect(costUsd("some-new-model", { input_tokens: 1_000_000, output_tokens: 0 })).toBeCloseTo(4);
  });
});
