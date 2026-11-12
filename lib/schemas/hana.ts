import { z } from "zod";

const str = (min = 1) => z.string().trim().min(min);

export const CAUSE_CATEGORIES = [
  "credentials", "quota", "wrong_resource", "bad_expression", "field_mismatch", "external_service", "node_config", "logic", "unknown",
] as const;

/** Causes that are never fixed by editing the workflow: Hana teaches instead. */
export const NEVER_AUTO_FIX = new Set<string>(["credentials", "quota", "external_service"]);

/** "parameters.sheetName.value", "parameters.assignments.assignments[2].value" */
export const PARAMETER_PATH = /^parameters(\.[A-Za-z_][\w-]*|\[\d+\])+$/;

export const ChangeSchema = z.object({
  nodeName: str().describe("Exact name of the step to change."),
  path: z.string().regex(PARAMETER_PATH, 'Must start with "parameters." and use dots and [index], e.g. parameters.sheetName.value').describe("Where inside the step."),
  newValue: z.unknown().describe("The complete new value for that path (string, number, boolean, object or array)."),
  why: str().describe("One plain sentence: why this change fixes the problem."),
});
export type Change = z.infer<typeof ChangeSchema>;

export const DiagnosisSchema = z
  .object({
    cause: str(20).describe("What went wrong and why, in 2-3 short plain-English sentences for a beginner."),
    evidence: str(5).describe("The exact thing in the data that shows it."),
    causeCategory: z.enum(CAUSE_CATEGORIES),
    confidence: z.enum(["low", "medium", "high"]),
    canAutoFix: z.boolean().describe("true only if the fix is a change to step parameters that you are confident about."),
    whyNotAutoFix: z.string().nullable().describe("Why you can't fix it yourself, in plain words. null when canAutoFix is true."),
    fixSummary: str(5).describe("The fix in one plain sentence."),
    changes: z.array(ChangeSchema).max(8).describe("Parameter changes to apply. Empty when canAutoFix is false."),
    teachSteps: z
      .array(
        z.object({
          title: str().describe("Short name of the step, e.g. 'Reconnect the Gmail login'."),
          where: str().describe("Where to click in n8n (or which app to open)."),
          change: str().describe("Exactly what to change or do."),
          why: str().describe("Why this step is needed."),
        }),
      )
      .min(1)
      .max(10),
    howToCheck: str(5).describe("How the owner can tell it worked."),
    prevention: z.string().nullable(),
    needsRedesign: z.boolean().default(false).describe("true when no setting change can fix it: the workflow needs steps added, removed or rearranged, or a different approach. It is then handed to the architect and the builder."),
    redesignBrief: z.string().nullable().default(null).describe("When needsRedesign is true: what has to change in the design, in 1-3 plain sentences. Otherwise null."),
  })
  .superRefine((d, ctx) => {
    if (d.canAutoFix && d.changes.length === 0) ctx.addIssue({ code: "custom", path: ["changes"], message: "canAutoFix is true but there are no changes." });
    if (!d.canAutoFix && d.changes.length > 0) ctx.addIssue({ code: "custom", path: ["changes"], message: "canAutoFix is false, so changes must be empty." });
    if (!d.canAutoFix && !d.whyNotAutoFix?.trim()) ctx.addIssue({ code: "custom", path: ["whyNotAutoFix"], message: "Say why you can't fix it yourself." });
    if (d.needsRedesign && d.canAutoFix) ctx.addIssue({ code: "custom", path: ["needsRedesign"], message: "A redesign is not a parameter change. Set canAutoFix to false when needsRedesign is true." });
    if (d.needsRedesign && !d.redesignBrief?.trim()) ctx.addIssue({ code: "custom", path: ["redesignBrief"], message: "Say what has to change in the design." });
    if (d.canAutoFix && NEVER_AUTO_FIX.has(d.causeCategory)) {
      ctx.addIssue({ code: "custom", path: ["canAutoFix"], message: `A "${d.causeCategory}" problem is never fixed by editing the workflow. Set canAutoFix to false and teach the owner.` });
    }
  });
export type Diagnosis = z.infer<typeof DiagnosisSchema>;

/** Teach-me steps translated for reading aloud. */
export const TranslatedStepsSchema = z.object({
  steps: z.array(z.object({ title: str(), where: str(), change: str(), why: str() })).min(1).max(10),
});
export type TeachStep = z.infer<typeof TranslatedStepsSchema>["steps"][number];
