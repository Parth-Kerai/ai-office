import { z } from "zod";

/** Maya asks at most 3 questions per turn. */
export const AskQuestionsSchema = z.object({
  questions: z
    .array(z.string().trim().min(5).max(400))
    .min(1)
    .max(3)
    .describe("1 to 3 short, specific questions for the owner, most important first."),
});
export type AskQuestions = z.infer<typeof AskQuestionsSchema>;

const AppSchema = z.object({
  name: z.string().trim().min(1).describe('App or system, e.g. "Google Sheets", "Shopify", "Tally".'),
  purpose: z.string().trim().min(1).describe("What the automation does with it (read orders, send email, ...)."),
  clientHasAccount: z
    .enum(["yes", "no", "unknown"])
    .describe("Whether the client already has an account/API access for this app."),
});

/** The brief handed to Arjun. Always written in English. */
export const BriefSchema = z.object({
  clientName: z.string().trim().min(1).max(120).describe("The client's business name."),
  jobTitle: z.string().trim().min(3).max(90).describe('Short job title, e.g. "Website leads to CRM + WhatsApp alert".'),
  businessType: z.string().trim().min(1).describe("What the business does, size if known."),
  problem: z.string().trim().min(10).describe("The problem in 2-4 plain sentences."),
  currentProcess: z.array(z.string().trim().min(1)).min(1).describe("Today's manual steps, in order."),
  desiredOutcome: z.string().trim().min(10).describe("What should happen after the automation, in plain words."),
  trigger: z.string().trim().min(1).describe("What starts the process (form submitted, new email, every morning at 9, ...)."),
  apps: z.array(AppSchema).min(1).describe("Every app/system involved."),
  dataInvolved: z.array(z.string().trim().min(1)).min(1).describe("Data fields that move through the process."),
  volume: z.string().trim().min(1).describe('How often / how many, e.g. "about 25 per day". Say "unknown" if not given.'),
  dataSensitivity: z.string().trim().min(1).describe('Personal or sensitive data involved, or "none".'),
  edgeCases: z.array(z.string().trim().min(1)).describe("Unusual situations the automation must handle (duplicates, missing fields, out-of-hours, ...). Empty if none known."),
  whoGetsNotified: z.array(z.string().trim().min(1)).describe("Who must be told what, and how (e.g. 'Receptionist by email when a request arrives'). Empty if nobody."),
  constraints: z.array(z.string().trim().min(1)).describe("Budget, deadlines, must-use tools, language, compliance. Empty if none."),
  successCriteria: z.array(z.string().trim().min(1)).min(1).describe("How the owner will know it works."),
  assumptions: z.array(z.string().trim().min(1)).describe("Things you assumed and the owner did not confirm. Empty if none."),
  openQuestions: z.array(z.string().trim().min(1)).describe("Things still unknown that later agents should check. Empty if none."),
});
export type Brief = z.infer<typeof BriefSchema>;

/** JSON Schema for a tool's input_schema (the API does not need $schema). */
export function toolInputSchema(schema: z.ZodType): { type: "object"; [k: string]: unknown } {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest as { type: "object"; [k: string]: unknown };
}

/** Readable list of Zod issues, sent back to the model on a retry. */
export function formatZodError(err: z.ZodError): string {
  return err.issues
    .map((i) => `- ${i.path.length ? i.path.join(".") : "(root)"}: ${i.message}`)
    .join("\n");
}
