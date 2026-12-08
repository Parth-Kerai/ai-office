import { z } from "zod";
import { TIER_IDS } from "../../config/pricing";
import { catalogTypes, loadCatalog } from "../knowledge";
import { checkWorkflow, type Wf } from "../workflow-checks";

const str = (min = 1) => z.string().trim().min(min);
const list = (min = 0) => z.array(str()).min(min);
/**
 * No hard length limit: a summary that runs long is shortened for display
 * (clipSummary) instead of failing validation, which would make the agent
 * redo its whole output (a $0.45 retry for Lena in the Phase 6 run).
 */
const summary = str(10).describe("One or two sentences (under 300 characters) for the status line: what you produced.");

/** Shortens a status-line summary at a word boundary. */
export function clipSummary(text: string, max = 300): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 40)).trimEnd()}…`;
}

// ---------- shared: any agent may ask the owner instead of submitting ----------

export const AskOwnerSchema = z.object({
  question: str(10).max(600).describe("One specific question for the owner that blocks your work. Include the options you see."),
});

// ---------- Arjun: requirements ----------

export const RequirementsSchema = z.object({
  summary,
  userStories: z
    .array(
      z.object({
        id: z.string().regex(/^US\d+$/).describe('"US1", "US2", ...'),
        asA: str(),
        iWant: str(),
        soThat: str(),
        acceptanceCriteria: list(1).describe("Testable statements. Each can be checked as true/false on the finished workflow."),
      }),
    )
    .min(1),
  outOfScope: list().describe("Things this job will NOT do, so nobody expects them."),
  roi: z.object({
    hoursSavedPerMonth: z.number().nonnegative().describe("Estimated staff hours saved per month."),
    hourlyCost: z.number().nonnegative().describe("Assumed cost of one staff hour, in `currency`."),
    currency: z.string().regex(/^[A-Z]{3}$/).describe('ISO code, e.g. "INR" or "USD".'),
    assumptions: list(1).describe("Every number you assumed (minutes per task, working days, hourly cost). The owner did not confirm these."),
  }),
  risks: list().describe("Things that could make this job harder than it looks."),
});
export type Requirements = z.infer<typeof RequirementsSchema>;

// ---------- Lena: architecture ----------

export const ArchitectureSchema = z
  .object({
    summary,
    overview: str(20).describe("How the automation works, in 3-6 plain sentences."),
    mermaid: z
      .string()
      .trim()
      .regex(/^(flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/, 'Must start with "flowchart LR" or "flowchart TD".')
      .describe("Mermaid flowchart source only (no ``` fences). Use simple ids and quoted labels."),
    steps: z
      .array(
        z.object({
          order: z.number().int().positive(),
          name: str().describe("The n8n node name Kai should use. Unique."),
          nodeType: str().describe("Exact node type from the catalog, e.g. n8n-nodes-base.googleSheets."),
          operation: z.string().nullable().describe('resource/operation if the node has them, e.g. "sheet / append". Otherwise null.'),
          purpose: str(),
          dataIn: str().describe("Which fields it needs and where they come from."),
          dataOut: str().describe("What it produces for later steps."),
          onError: str().describe("What happens if this step fails (retry, continue, notify, stop)."),
        }),
      )
      .min(2),
    credentials: z.array(
      z.object({
        app: str(),
        usedBySteps: list(1),
        clientMustDo: str().describe("Plain-English: what the client has to create or connect for this credential."),
      }),
    ),
    errorHandling: str(10).describe("Overall approach: Error Trigger workflow, or continue-on-fail plus a notification step. Who is notified and how."),
    separateErrorWorkflow: z.boolean().describe("true if error handling is a second workflow started by an Error Trigger."),
    retries: str().describe("Which steps retry, how many times, with what wait."),
    logging: str().describe("What is logged, and where."),
    aiAgent: z.object({ needed: z.boolean(), reason: str() }).describe("Whether any part needs an n8n AI Agent node, and why / why not."),
    cannotReliablyAutomate: list().describe("Anything in the requirements that cannot be automated reliably. Empty if none."),
    assumptions: list(),
  })
  .superRefine((a, ctx) => {
    const known = catalogTypes();
    a.steps.forEach((s, i) => {
      if (!known.has(s.nodeType)) {
        ctx.addIssue({ code: "custom", path: ["steps", i, "nodeType"], message: `"${s.nodeType}" is not in the node catalog. Use a catalog node (n8n-nodes-base.httpRequest for apps without a node), or list it under cannotReliablyAutomate.` });
      }
    });
    const names = a.steps.map((s) => s.name);
    if (new Set(names).size !== names.length) ctx.addIssue({ code: "custom", path: ["steps"], message: "Step names must be unique." });
    const catalog = loadCatalog();
    if (!a.steps.some((s) => catalog.find((c) => c.type === s.nodeType)?.isTrigger)) {
      ctx.addIssue({ code: "custom", path: ["steps"], message: "The plan needs a trigger node as its first step." });
    }
  });
export type Architecture = z.infer<typeof ArchitectureSchema>;

// ---------- Kai: n8n workflow ----------

const WfNodeSchema = z.looseObject({
  id: str().describe("Unique id (any unique string, e.g. a UUID)."),
  name: str(),
  type: str(),
  typeVersion: z.number().positive(),
  position: z.tuple([z.number(), z.number()]),
  parameters: z.record(z.string(), z.unknown()),
  credentials: z.record(z.string(), z.object({ id: z.string().optional(), name: str() })).optional(),
});
const ConnectionsSchema = z.record(
  z.string(),
  z.record(z.string(), z.array(z.array(z.object({ node: str(), type: str(), index: z.number().int().nonnegative() })))),
);
export const WorkflowJsonSchema = z.object({
  name: str(),
  nodes: z.array(WfNodeSchema).min(2),
  connections: ConnectionsSchema,
  settings: z.looseObject({}).describe('Workflow settings. Use {"executionOrder": "v1"}.'),
});

function refineWorkflow(wf: z.infer<typeof WorkflowJsonSchema> | null, path: string, ctx: z.RefinementCtx, requireSticky: boolean) {
  if (!wf) return;
  for (const issue of checkWorkflow(wf as unknown as Wf, loadCatalog(), { requireStickyNote: requireSticky })) {
    ctx.addIssue({ code: "custom", path: [path], message: issue.message });
  }
}

/** What a cell of a data table's first row may hold. */
const TableCellSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/** The columns n8n gives every data table itself: a build never declares or writes them. */
const TABLE_SYSTEM_COLUMNS = ["id", "createdat", "updatedat"];

/**
 * One of n8n's own data tables that the workflow uses (the owner's rule of
 * 2026-12-08). Kai declares it; the office makes it in the owner's n8n when
 * the workflow is saved there, if it does not exist yet (lib/handover/setup.ts).
 */
export const DataTableSchema = z.object({
  name: str().max(100).describe("The table's exact name: the same text, capitals and spaces in every Data Table step that uses it."),
  columns: z
    .array(
      z.object({
        name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, "A column name starts with a letter and has only letters, numbers and _ (no spaces).").max(63).describe("The exact column name, with the capitals every step writes."),
        type: z.enum(["string", "number", "boolean", "date"]),
      }),
    )
    .min(1)
    .describe("Every column the workflow reads or writes. Not id, createdAt or updatedAt: n8n makes those itself."),
  firstRows: z
    .array(z.record(z.string(), TableCellSchema))
    .max(50)
    .default([])
    .describe("Rows the table must hold before the workflow's first run (a settings row, a starting counter): column name to value. Usually empty. Never a real person's data."),
});
export type DataTableSpec = z.infer<typeof DataTableSchema>;

export const BuildSchema = z
  .object({
    summary,
    workflow: WorkflowJsonSchema.describe("The main n8n workflow."),
    errorWorkflow: WorkflowJsonSchema.nullable().describe("Separate error-handling workflow (starts with an Error Trigger), or null if errors are handled inside the main workflow."),
    credentialPlaceholders: z.array(
      z.object({
        credentialType: str().describe('n8n credential type key used in the node\'s "credentials", e.g. gmailOAuth2.'),
        placeholderName: str().describe('The placeholder credential name used in the JSON, e.g. "Gmail (client)".'),
        usedByNodes: list(1),
      }),
    ),
    uncertain: list().describe("Parameters or behaviours you are NOT sure about and Rosa/the owner should check in n8n. Be honest; empty only if you are sure."),
    generatedSecrets: z
      .array(
        z.object({
          webhookNode: str().describe("Name of the Webhook node whose caller must send the secret."),
          sentAs: z.enum(["query", "header"]).describe('How the caller sends it: in the address ("query", e.g. ?token=...) or as a request header.'),
          name: str().describe('The query parameter or header name, e.g. "token".'),
        }),
      )
      .default([])
      .describe('Only when the workflow itself checks a secret the caller sends (a token in a webhook address). Write the secret as the exact text REPLACE_WITH_GENERATED_SECRET wherever the workflow compares it; the office makes the real value. One entry per webhook that expects it.'),
    dataTables: z
      .array(DataTableSchema)
      .max(20)
      .default([])
      .describe("Only when the workflow uses n8n's own data tables (Data Table steps): every table it uses, with its exact columns. The office makes a table that does not exist yet when the workflow is saved to n8n, and fills its ID into every step that names it. Empty when the workflow uses no data table."),
  })
  .superRefine((b, ctx) => {
    refineWorkflow(b.workflow, "workflow", ctx, true);
    refineWorkflow(b.errorWorkflow, "errorWorkflow", ctx, false);
    const seen = new Set<string>();
    b.dataTables.forEach((t, i) => {
      const key = t.name.toLowerCase();
      if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["dataTables", i, "name"], message: `The table "${t.name}" is declared twice. Declare each table once.` });
      seen.add(key);
      // "[TEST]" is how the office names the tables of its own test copies.
      if (/^\[test\]/i.test(t.name)) ctx.addIssue({ code: "custom", path: ["dataTables", i, "name"], message: 'A table name must not start with "[TEST]": the office uses that for its own test tables.' });
      const columns = new Set<string>();
      t.columns.forEach((c, k) => {
        const name = c.name.toLowerCase();
        if (TABLE_SYSTEM_COLUMNS.includes(name)) ctx.addIssue({ code: "custom", path: ["dataTables", i, "columns", k, "name"], message: `Do not declare the column "${c.name}": n8n makes id, createdAt and updatedAt itself.` });
        if (columns.has(name)) ctx.addIssue({ code: "custom", path: ["dataTables", i, "columns", k, "name"], message: `The column "${c.name}" is declared twice in the table "${t.name}" (names that differ only in capitals count as the same).` });
        columns.add(name);
      });
      t.firstRows.forEach((row, r) => {
        const unknown = Object.keys(row).filter((k) => !t.columns.some((c) => c.name === k));
        if (unknown.length) ctx.addIssue({ code: "custom", path: ["dataTables", i, "firstRows", r], message: `A first row of the table "${t.name}" names ${unknown.map((u) => `"${u}"`).join(", ")}, which ${unknown.length === 1 ? "is not one of its columns" : "are not columns of it"}. Use the exact column names.` });
      });
    });
  });
export type Build = z.infer<typeof BuildSchema>;

// ---------- Rosa: QA review ----------

export const QaSchema = z.object({
  summary,
  criteria: z
    .array(
      z.object({
        storyId: str(),
        criterion: str(),
        status: z.enum(["met", "partly", "not_met", "cannot_tell"]),
        evidence: str().describe("Which node(s) satisfy it, or what is missing."),
      }),
    )
    .min(1),
  issues: z.array(
    z.object({
      severity: z.enum(["blocker", "major", "minor"]).describe("blocker/major = Kai must fix before delivery. minor = note only."),
      nodeName: z.string().nullable(),
      problem: str(),
      fix: str().describe("Specific instruction for Kai."),
    }),
  ),
  testCases: z
    .array(
      z.object({
        id: z.string().regex(/^T\d+$/),
        title: str(),
        kind: z.enum(["happy_path", "edge_case", "error_case"]),
        payloadFile: z.string().nullable().describe("fileName of the payload this test uses, or null."),
        mustRunNodes: z
          .array(z.string())
          .default([])
          .describe("Exact names of nodes that must run successfully for this test to pass (e.g. the confirmation email node on the happy path). Empty if not applicable."),
        steps: list(1),
        expected: str(),
      }),
    )
    .min(2),
  payloads: z.array(
    z.object({
      fileName: z.string().regex(/^[a-z0-9][a-z0-9-]*\.json$/).describe('e.g. "happy-path.json"'),
      description: str(),
      payload: z
        .record(z.string(), z.unknown())
        .describe('What the trigger of the workflow is given. Webhook: exactly the JSON the caller sends as the request body, e.g. {"name": "Test Patient", "email": "test@example.com"}; do NOT wrap it in "body", "headers" or "query": n8n adds those itself. Form Trigger: the fields of the form, by their labels. Chat Trigger: {"chatInput": "<the message>"}. Any other trigger: ONE item exactly as the trigger step hands it on. Fake data only; example.com emails.'),
    }),
  ),
});
export type Qa = z.infer<typeof QaSchema>;

// ---------- Rosa: why a real test run failed (the self-fix loop) ----------

export const DiagnosisSchema = z.object({
  summary,
  step: z.string().nullable().describe("The exact name of the step where it went wrong (where the cause is, not only where the run ended). Null if no single step."),
  cause: str(15).describe("The true cause in plain English, for a non-developer: what the step received, what it compared or sent, and why that stopped the run. No guesses: only what the run's data and the office's facts show."),
  basedOn: z
    .array(z.string())
    .default([])
    .describe('The facts your cause rests on, each copied word for word from the evidence or from "What the office checked at this step". If a fact you would need was not checked, write "Not checked: ..." instead of assuming it.'),
  fixBy: z
    .enum(["kai", "owner", "test_data"])
    .describe('"kai": the build is wrong and Kai can correct it. "owner": only a person can fix it (signing in, choosing an account or workspace, a password, a payment, app permissions, sharing an item with the login). "test_data": the workflow is right and the sample data of this test does not fit it.'),
  fixForKai: z.string().describe('For "kai": the exact change, naming the step and the setting ("In \'Only Discovery Calls\', compare ... with ..."). Otherwise "".'),
  ownerSteps: list().describe('For "owner": the exact clicks, one per entry, starting with where ("In n8n: Credentials, open ..."). Otherwise empty.'),
  dataFix: z.string().default("").describe('For "test_data": what the sample data must be instead so this test can run to its end (for example "the booking ID must be one that is not in the database yet"). Otherwise "".'),
  cannotYet: z
    .object({
      title: str(8).describe("A short name for the thing the office cannot do yet, written for any app."),
      now: str(15).describe("What happens today because of it, in general words (no client, workflow or person names)."),
      upgrade: str(15).describe("The upgrade you suggest so the office can handle it next time."),
    })
    .nullable()
    .default(null)
    .describe("Only when this run shows something the office itself cannot handle yet and that is NOT an ordinary fix for Kai, a task for the owner or unfit sample data: for example a kind of step or data the tests cannot run or judge. Otherwise null."),
  lesson: z
    .object({
      problem: str(10).describe("What was seen, written for any app (no client, workflow or person names)."),
      cause: str(10).describe("Why it happens, in general."),
      fix: str(10).describe("What to check or do next time, in general."),
    })
    .describe("What the office should remember from this, so it applies to any app."),
});
export type Diagnosis = z.infer<typeof DiagnosisSchema>;

/** Code decides the verdict: any blocker or major issue fails the build. */
export function qaPassed(qa: Qa): boolean {
  return !qa.issues.some((i) => i.severity === "blocker" || i.severity === "major");
}

// ---------- Omar: security ----------

export const SECURITY_AREAS = [
  "personal_data", "least_privilege_credentials", "rate_limits", "webhook_authentication", "api_downtime", "secrets", "other",
] as const;
const REQUIRED_AREAS = SECURITY_AREAS.filter((a) => a !== "other");

export const SecuritySchema = z
  .object({
    summary,
    items: z.array(
      z.object({
        area: z.enum(SECURITY_AREAS),
        status: z.enum(["pass", "fix", "not_applicable"]),
        finding: str(),
        recommendation: z.string().describe('What to change (for "fix"), or "" if none.'),
      }),
    ),
  })
  .superRefine((s, ctx) => {
    for (const area of REQUIRED_AREAS) {
      if (!s.items.some((i) => i.area === area)) ctx.addIssue({ code: "custom", path: ["items"], message: `Missing a finding for area "${area}".` });
    }
  });
export type Security = z.infer<typeof SecuritySchema>;

// ---------- Priya: documentation ----------

export const DocsSchema = z.object({
  summary,
  setupGuideMd: str(200).describe("setup-guide.md for the client: plain English, numbered steps. Markdown."),
  handoverMd: str(200).describe("handover.md: what was built, how it works, limits, who to contact, how to change it. Markdown."),
  videoScriptMd: str(200).describe("3-minute walkthrough video script with rough timestamps. Markdown."),
});
export type Docs = z.infer<typeof DocsSchema>;

// ---------- Leo: proposal ----------

export const ProposalSchema = z.object({
  summary,
  tier: z.enum(TIER_IDS).describe("Setup fee tier that fits this job's complexity."),
  tierReason: str(),
  recommendCarePlan: z.boolean(),
  problem: str(20).describe("The client's problem in their own terms. 1 short paragraph."),
  solution: str(20).describe("What we will build, in plain English. No node names."),
  deliverables: list(2),
  timeline: z.array(z.object({ milestone: str(), when: str().describe('e.g. "Day 1-2". Relative, not calendar dates.') })).min(2),
  clientPaysSeparately: z
    .array(z.object({ item: str(), note: str().describe("What it is for. No prices unless the brief gave them.") }))
    .describe("OTHER third-party costs the client pays directly (paid apps, SMS credits, ...). The app already lists n8n hosting and AI API usage: don't repeat them. Empty if none."),
  assumptions: list(),
});
export type Proposal = z.infer<typeof ProposalSchema>;

// ---------- Sam: routing a change request ----------

export const RouteSchema = z.object({
  target: z.enum(["arjun", "lena"]).describe("arjun = the requirements/scope must change. lena = only the design must change."),
  instruction: str(5).describe("The owner's request restated as a clear instruction for that agent."),
  reason: str(),
});
export type Route = z.infer<typeof RouteSchema>;
