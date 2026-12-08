import { PRICING_CONFIG } from "../../config/pricing";
import { getClient, getFlow, getJob, latestOutput, type DB } from "../db";
import { exampleNodesFor } from "../examples";
import { TEST_CREDENTIALS } from "../../config/test-run";
import { handoverForKai, type HandoverReport } from "../handover/check";
import { variantOfNode, variantOfPlanStep } from "../handover/definition";
import type { KaiFacts } from "../handover/run";
import { lessonsForSteps, ready } from "../hana/store";
import { catalogSummary, loadCatalog, nodeTypeDocs, type DocVariant } from "../knowledge";
import { removeJobFile, writeJobFile } from "../project-files";
import {
  renderArchitectureMd, renderBuildMd, renderProposalMd, renderRequirementsMd, renderSecurityMd, renderTestPlanMd, roiMonthlySaving,
} from "../render";
import type { Brief } from "../schemas/maya";
import {
  ArchitectureSchema, BuildSchema, DocsSchema, ProposalSchema, QaSchema, RequirementsSchema, RouteSchema, SecuritySchema, qaPassed,
  type Architecture, type Build, type Docs, type Proposal, type Qa, type Requirements, type Route, type Security,
} from "../schemas/team";
import { renderValidationMd, type ValidationReport } from "../validator";
import type { AgentSpec, Finalized } from "./runner";

// ---------- specs ----------

export const SPECS = {
  arjun: {
    id: "arjun", toolName: "submit_requirements", toolDescription: "Submit the complete requirements.",
    schema: RequirementsSchema, effort: "medium", maxTokens: 16_000,
  } satisfies AgentSpec<Requirements>,
  lena: {
    id: "lena", toolName: "submit_architecture", toolDescription: "Submit the complete architecture and node-by-node plan.",
    schema: ArchitectureSchema, effort: "high", maxTokens: 24_000,
  } satisfies AgentSpec<Architecture>,
  kai: {
    id: "kai", toolName: "submit_workflow", toolDescription: "Submit the complete n8n workflow JSON.",
    schema: BuildSchema, effort: "high", maxTokens: 48_000,
  } satisfies AgentSpec<Build>,
  rosa: {
    id: "rosa", toolName: "submit_qa", toolDescription: "Submit the QA review, test cases and sample payloads.",
    schema: QaSchema, effort: "medium", maxTokens: 24_000,
  } satisfies AgentSpec<Qa>,
  omar: {
    id: "omar", toolName: "submit_security", toolDescription: "Submit the security review.",
    schema: SecuritySchema, effort: "medium", maxTokens: 12_000,
  } satisfies AgentSpec<Security>,
  priya: {
    id: "priya", toolName: "submit_docs", toolDescription: "Submit the three client documents.",
    schema: DocsSchema, effort: "medium", maxTokens: 24_000,
  } satisfies AgentSpec<Docs>,
  leo: {
    id: "leo", toolName: "submit_proposal", toolDescription: "Submit the proposal content.",
    schema: ProposalSchema, effort: "medium", maxTokens: 12_000,
  } satisfies AgentSpec<Proposal>,
  sam: {
    id: "sam", toolName: "submit_route", toolDescription: "Submit who should handle the owner's change request.",
    schema: RouteSchema, effort: "low", maxTokens: 4_000,
  } satisfies AgentSpec<Route>,
};

// ---------- the job's files, as each agent sees them ----------

export interface JobFiles {
  jobId: string;
  jobTitle: string;
  clientName: string;
  clientSlug: string;
  brief: Brief | null;
  requirements: Requirements | null;
  architecture: Architecture | null;
  build: Build | null;
  qa: Qa | null;
  security: Security | null;
}

export function loadJobFiles(db: DB, jobId: string): JobFiles {
  const job = getJob(db, jobId)!;
  const client = getClient(db, job.client_id)!;
  return {
    jobId, jobTitle: job.title, clientName: client.name, clientSlug: client.slug,
    brief: latestOutput<Brief>(db, jobId, "maya"),
    requirements: latestOutput<Requirements>(db, jobId, "arjun"),
    architecture: latestOutput<Architecture>(db, jobId, "lena"),
    build: latestOutput<Build>(db, jobId, "kai"),
    qa: latestOutput<Qa>(db, jobId, "rosa"),
    security: latestOutput<Security>(db, jobId, "omar"),
  };
}

const AI_NODE_PREFIX = "@n8n/n8n-nodes-langchain.";
/** Words in a plan that mean "this step asks an AI model for something". */
const AI_WORDS = /gemini|openai|gpt-|anthropic|claude|mistral|\bllm\b|language model|ai model|chat model|generateContent|chat\/completions/i;

const file = (name: string, data: unknown) => `## File: ${name}\n\`\`\`json\n${JSON.stringify(data, null, 1)}\n\`\`\``;
const text = (title: string, body: string) => `## ${title}\n${body}`;

function ownerNotes(db: DB, jobId: string, agentId: string): string {
  const notes = getFlow(db, jobId).notes[agentId] ?? [];
  if (!notes.length) return "";
  return text("Owner instructions (these override the files where they conflict)", notes.map((n, i) => `${i + 1}. ${n}`).join("\n"));
}

const join = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join("\n\n");

/** Node types used by a build (both workflows). */
function usedTypes(b: Build): string[] {
  return [...b.workflow.nodes, ...(b.errorWorkflow?.nodes ?? [])].map((n) => n.type);
}

/** The kinds of step a build uses (type, resource, operation), for the definitions the office fetched itself. */
function usedVariants(b: Build): DocVariant[] {
  return [...b.workflow.nodes, ...(b.errorWorkflow?.nodes ?? [])].map((n) => variantOfNode(n));
}

/**
 * Hana's lessons for the kinds of step a plan or a build uses, read before
 * every build (Kai) and every review (Rosa): what went wrong with such a step
 * in any earlier job, why, and what to do. The owner's rule of 2026-11-15.
 */
function lessonsBlock(db: DB, types: string[]): string {
  let lessons: ReturnType<typeof lessonsForSteps> = [];
  try {
    lessons = lessonsForSteps(ready(db), types);
  } catch {
    return ""; // lessons are a help, never a reason for a build to fail
  }
  if (lessons.length === 0) return "";
  return text(
    "Lessons from earlier jobs for the kinds of step used here (read these first; each one cost a failed test or a wrong build before)",
    lessons.map((l) => `- [${(l.node_type ?? "any step").split(".").pop()}] When: ${l.problem}\n  Cause: ${l.cause}\n  What to do: ${l.fix}`).join("\n"),
  );
}

function paramDocs(types: string[], variants: DocVariant[] = []): string {
  const { docs, missing } = nodeTypeDocs(types, variants);
  return join(
    docs && text("Node parameter definitions (from the owner's n8n; use only these parameter names)", docs),
    missing.length > 0 && text("Nodes with NO parameter definition here", `${missing.join(", ")}\nFor these, use only parameters you are confident about and say so under "uncertain".`),
  );
}

export interface InputExtra {
  qaRound?: number;
  previousOutput?: unknown;
  /** Kai only: what his check of every step found, for a pass that fills it in. */
  handover?: HandoverReport;
  /** Kai only: the owner's real saved logins, read from n8n just before he builds. */
  facts?: KaiFacts;
  /** Kai only (the self-fix loop): a real test run failed and Rosa read the run. */
  repair?: { test: string; tryNo: number; cause: string; instruction: string; evidence: string; lessons: string };
  /** Kai only ("Fix or change this job"): the owner's change request on the finished job. He changes his current build, not a fresh one. */
  change?: { note: string };
  /** Rosa only (the self-fix loop): her sample data did not fit a real run, and she writes it again. */
  dataRewrite?: { test: string; cause: string; dataFix: string };
}

export function buildInput(db: DB, agent: keyof typeof SPECS, f: JobFiles, extra: InputExtra = {}): string {
  const notes = ownerNotes(db, f.jobId, agent);
  const prev = extra.previousOutput ? text("Your previous version (revise it; keep what was fine)", "```json\n" + JSON.stringify(extra.previousOutput, null, 1) + "\n```") : "";

  switch (agent) {
    case "arjun":
      return join(`Job: ${f.jobTitle} (client: ${f.clientName})`, file("brief.json", f.brief), prev, notes);

    case "lena":
      return join(
        `Job: ${f.jobTitle} (client: ${f.clientName})`,
        file("brief.json", f.brief),
        file("requirements.json", f.requirements),
        text("Node catalog (the only node types you may plan with)", catalogSummary()),
        prev,
        notes,
      );

    case "kai": {
      const a = f.architecture!;
      // A plan that calls an AI model gets the built-in AI nodes' definitions and the owner's saved AI logins,
      // whatever node type the plan chose for that step (Kai's rule: never a raw HTTP Request to a model).
      const usesAi = a.steps.some((s) => s.nodeType.startsWith(AI_NODE_PREFIX)) || AI_WORDS.test(JSON.stringify(a.steps));
      const aiTypes = usesAi ? loadCatalog().map((n) => n.type).filter((t) => t.startsWith(AI_NODE_PREFIX)) : [];
      const aiLogins = TEST_CREDENTIALS.filter((c) => c.nodeTypes.some((t) => t.startsWith(AI_NODE_PREFIX)));
      const types = [...a.steps.map((s) => s.nodeType), ...aiTypes, "n8n-nodes-base.stickyNote", ...(a.separateErrorWorkflow ? ["n8n-nodes-base.errorTrigger"] : [])];
      // A pass that fills in what Kai's own check found: the findings come with the real lists, and the build they are about.
      const check = extra.handover;
      const fixes = check
        ? join(
            handoverForKai(check),
            file("your previous workflow.json", check.build.workflow),
            check.build.errorWorkflow ? file("your previous error-workflow.json", check.build.errorWorkflow) : "",
          )
        : extra.repair && f.build
        ? join(
            text(
              `A real test run in n8n did not pass (test "${extra.repair.test}", fix ${extra.repair.tryNo}). Rosa opened the run. Fix exactly this in your build and change nothing else`,
              `The true cause: ${extra.repair.cause}\n\nWhat to change: ${extra.repair.instruction}\n\nWhat the run showed:\n${extra.repair.evidence}`,
            ),
            extra.repair.lessons && text("Lessons from similar problems solved before", extra.repair.lessons),
            file("your previous workflow.json", f.build.workflow),
            f.build.errorWorkflow ? file("your previous error-workflow.json", f.build.errorWorkflow) : "",
          )
        : extra.qaRound && extra.qaRound > 1 && f.qa && f.build
        ? join(
            text(`QA round ${extra.qaRound - 1} FAILED. Rosa's issues to fix`, f.qa.issues.map((i) => `- [${i.severity}]${i.nodeName ? ` (${i.nodeName})` : ""} ${i.problem}\n  Fix: ${i.fix}`).join("\n")),
            file("your previous workflow.json", f.build.workflow),
            f.build.errorWorkflow ? file("your previous error-workflow.json", f.build.errorWorkflow) : "",
          )
        : extra.change && f.build
        ? join(
            text(
              "The owner asks for a fix or change to this finished job. Make exactly this change in your build below and keep everything else as it is (step names, logins, values already filled in)",
              extra.change.note,
            ),
            file("your previous workflow.json", f.build.workflow),
            f.build.errorWorkflow ? file("your previous error-workflow.json", f.build.errorWorkflow) : "",
          )
        : "";
      const logins = extra.facts?.logins ?? null;
      const tables = extra.facts?.tables;
      // In a pass that changes his build he also gets the tables he declared, so they stay as they are.
      const previous = check ? check.build : f.build;
      const declared = fixes && previous?.dataTables?.length ? file("your previous dataTables (keep them unless the change is about a table)", previous.dataTables) : "";
      return join(
        `Job: ${f.jobTitle} (client: ${f.clientName})`,
        file("architecture.json", a),
        text("Acceptance criteria (from requirements.json)", f.requirements!.userStories.map((s) => `${s.id}:\n${s.acceptanceCriteria.map((c) => `- ${c}`).join("\n")}`).join("\n")),
        // The owner's rule (2026-11-15): Kai fills in every value the brief states, so he is given the brief.
        f.brief && file("brief.json (the job details in the client's own words: names, addresses, apps, who is told)", f.brief),
        text("Node catalog (type and typeVersion to use)", catalogSummary()),
        paramDocs(types, a.steps.map(variantOfPlanStep)),
        logins && text(
          "The owner's saved logins in n8n, read just now (these are the ONLY logins that exist: use the exact type, id and name; never invent a login)",
          logins.length ? logins.map((c) => `- "credentials": { "${c.type}": { "id": ${JSON.stringify(c.id)}, "name": ${JSON.stringify(c.name)} } }`).join("\n") : "(none saved yet)",
        ),
        !logins && usesAi && aiLogins.length > 0 && text(
          "The owner's saved AI logins in n8n (use these exact credential types and names on the chat model node)",
          aiLogins.map((c) => `- ${c.nodeTypes.join(", ")}: "credentials": { "${c.credentialType}": { "id": "REPLACE_ME", "name": ${JSON.stringify(c.name)} } }`).join("\n"),
        ),
        tables && text(
          "n8n's own data tables this workflow may use, read just now (the owner's tables that no other workflow uses, and this job's own). Use one of these only when the job details name it, and declare it under dataTables with exactly these columns. Every other table the workflow needs is a new one: declare it, and the office makes it",
          tables.length ? tables.map((t) => `- "${t.name}": ${t.columns.map((c) => `${c.name} (${c.type})`).join(", ") || "(no columns yet)"}`).join("\n") : "(none: declare every table the workflow needs under dataTables)",
        ),
        ((ex) => ex && text("Real nodes from the owner's own workflows (copy their parameter style where it fits)", ex))(exampleNodesFor(types)),
        lessonsBlock(db, types),
        fixes,
        declared,
        notes,
      );
    }

    case "rosa": {
      const b = f.build!;
      return join(
        `Job: ${f.jobTitle} (client: ${f.clientName}). QA round ${extra.qaRound ?? 1}.`,
        file("requirements.json", { userStories: f.requirements!.userStories, outOfScope: f.requirements!.outOfScope }),
        file("architecture.json (plan)", { steps: f.architecture!.steps, errorHandling: f.architecture!.errorHandling, retries: f.architecture!.retries }),
        file("workflow.json", b.workflow),
        b.errorWorkflow ? file("error-workflow.json", b.errorWorkflow) : "",
        // The tables Kai declared: what the Data Table steps read and write, so the review and the sample data fit their columns.
        b.dataTables?.length ? file("data tables Kai declared (n8n's own tables; the office makes each one when the workflow is saved to n8n, with exactly these columns and first rows)", b.dataTables) : "",
        text("Kai is not sure about", b.uncertain.length ? b.uncertain.map((u) => `- ${u}`).join("\n") : "(nothing listed)"),
        text("Automatic checks", "All structural checks already passed in code (valid JSON, catalog node types, unique names, connections, trigger, no secrets, expression references, no unconnected nodes, sticky notes, error handling). Review the logic."),
        ((h) => h?.checkedAt && text(
          "Kai's check of every step (already done in code; do not raise these again)",
          [
            h.live ? `${h.steps} steps were checked against the owner's real n8n: logins, setting names, and that every channel, database, sheet and field the steps point at exists. ${h.confirmed ?? 0} values were confirmed.` : `${h.steps} steps were checked from the build alone; the owner's n8n was not asked.`,
            h.owner?.length ? `On the owner's "You must do this" list (expected, not a defect):\n${h.owner.map((o) => `- ${o}`).join("\n")}` : "Nothing is left on the owner's list.",
            h.notChecked?.length ? `Could not be checked:\n${h.notChecked.map((o) => `- ${o}`).join("\n")}` : "",
          ].filter(Boolean).join("\n"),
        ))(getFlow(db, f.jobId).handover),
        paramDocs(usedTypes(b), usedVariants(b)),
        lessonsBlock(db, usedTypes(b)),
        extra.dataRewrite && text(
          "Your sample data did not fit a real run: write your test cases and sample data again",
          `The test "${extra.dataRewrite.test}" was really run in n8n and could not reach its end, although the workflow did the right thing.\n` +
            `Why: ${extra.dataRewrite.cause}\n` +
            (extra.dataRewrite.dataFix ? `What the data must be instead: ${extra.dataRewrite.dataFix}\n` : "") +
            "Review the build as usual, and write ALL test cases and payloads again so that every test can run to its end, any number of times, against a real place that keeps what earlier runs wrote: " +
            "every ID of a new thing contains {{RUN}}, tests that belong together share an ID, and a payload that needs a record comes after the payload that creates it.",
        ),
        notes,
      );
    }

    case "omar": {
      const b = f.build!;
      return join(
        `Job: ${f.jobTitle} (client: ${f.clientName})`,
        file("brief.json (relevant parts)", { businessType: f.brief?.businessType, dataInvolved: f.brief?.dataInvolved, dataSensitivity: f.brief?.dataSensitivity, volume: f.brief?.volume, apps: f.brief?.apps }),
        file("architecture.json (relevant parts)", { overview: f.architecture!.overview, credentials: f.architecture!.credentials, errorHandling: f.architecture!.errorHandling, retries: f.architecture!.retries, logging: f.architecture!.logging }),
        file("workflow.json", b.workflow),
        b.errorWorkflow ? file("error-workflow.json", b.errorWorkflow) : "",
        notes,
      );
    }

    case "priya": {
      const b = f.build!;
      return join(
        `Job: ${f.jobTitle} (client: ${f.clientName})`,
        file("brief.json (relevant parts)", { clientName: f.brief?.clientName, businessType: f.brief?.businessType, desiredOutcome: f.brief?.desiredOutcome, apps: f.brief?.apps }),
        file("architecture.json (relevant parts)", { overview: f.architecture!.overview, credentials: f.architecture!.credentials, errorHandling: f.architecture!.errorHandling, cannotReliablyAutomate: f.architecture!.cannotReliablyAutomate }),
        file("workflow.json", b.workflow),
        b.errorWorkflow ? file("error-workflow.json", b.errorWorkflow) : "No separate error workflow.",
        file("build notes", { credentialPlaceholders: b.credentialPlaceholders, uncertain: b.uncertain }),
        f.qa ? file("test-plan (cases)", { passed: qaPassed(f.qa), testCases: f.qa.testCases, payloads: f.qa.payloads.map((p) => p.fileName) }) : "",
        f.security ? file("security-review (items to fix)", f.security.items.filter((i) => i.status === "fix")) : "",
        notes,
      );
    }

    case "leo":
      return join(
        `Job: ${f.jobTitle} (client: ${f.clientName})`,
        file("brief.json (relevant parts)", { clientName: f.brief?.clientName, businessType: f.brief?.businessType, problem: f.brief?.problem, desiredOutcome: f.brief?.desiredOutcome, apps: f.brief?.apps, constraints: f.brief?.constraints }),
        file("requirements.json (relevant parts)", {
          stories: f.requirements!.userStories.map((s) => `${s.id}: ${s.iWant}`),
          outOfScope: f.requirements!.outOfScope,
          roiEstimate: { ...f.requirements!.roi, estimatedMonthlySaving: roiMonthlySaving(f.requirements!.roi) },
        }),
        file("architecture.json (relevant parts)", {
          overview: f.architecture!.overview, nodeCount: f.architecture!.steps.length, apps: f.architecture!.credentials.map((c) => c.app),
          aiAgent: f.architecture!.aiAgent, separateErrorWorkflow: f.architecture!.separateErrorWorkflow, cannotReliablyAutomate: f.architecture!.cannotReliablyAutomate,
        }),
        f.security ? file("security-review (open fixes)", f.security.items.filter((i) => i.status === "fix").map((i) => i.finding)) : "",
        file("price list tiers (choose one; the app inserts the amounts)", {
          setupFeeTiers: PRICING_CONFIG.setupFeeTiers.map((t) => ({ id: t.id, label: t.label, description: t.description })),
          monthlyCarePlan: { label: PRICING_CONFIG.monthlyCarePlan.label, description: PRICING_CONFIG.monthlyCarePlan.description },
          alwaysListedAsClientPaysSeparately: PRICING_CONFIG.clientPaysSeparately.map((c) => c.item),
          paymentTerms: PRICING_CONFIG.paymentTerms,
        }),
        notes,
      );

    case "sam":
      return ""; // Sam's input is built by the orchestrator (routing a change request).
  }
}

// ---------- turning valid output into stored runs + files ----------

const json = (v: unknown) => JSON.stringify(v, null, 2) + "\n";

export const FINALIZE = {
  arjun(f: JobFiles, r: Requirements): Finalized {
    const md = renderRequirementsMd(r, f.clientName);
    writeJobFile(f.clientSlug, f.jobId, "requirements.md", md);
    writeJobFile(f.clientSlug, f.jobId, "requirements.json", json(r));
    return { summary: r.summary, md, json: r };
  },
  lena(f: JobFiles, a: Architecture): Finalized {
    const md = renderArchitectureMd(a, f.clientName);
    writeJobFile(f.clientSlug, f.jobId, "architecture.md", md);
    writeJobFile(f.clientSlug, f.jobId, "architecture.json", json(a));
    return { summary: a.summary, md, json: a };
  },
  kai(f: JobFiles, b: Build): Finalized {
    writeJobFile(f.clientSlug, f.jobId, "workflow.json", json(b.workflow));
    if (b.errorWorkflow) writeJobFile(f.clientSlug, f.jobId, "error-workflow.json", json(b.errorWorkflow));
    else removeJobFile(f.clientSlug, f.jobId, "error-workflow.json");
    const md = renderBuildMd(b);
    writeJobFile(f.clientSlug, f.jobId, "build-notes.md", md);
    return { summary: b.summary, md, json: b };
  },
  rosa(f: JobFiles, q: Qa, round: number, validation?: ValidationReport): Finalized {
    const md = renderTestPlanMd(q, round) + (validation ? `\n${renderValidationMd(validation)}` : "");
    writeJobFile(f.clientSlug, f.jobId, "test-plan.md", md);
    removeJobFile(f.clientSlug, f.jobId, "test-payloads");
    for (const p of q.payloads) writeJobFile(f.clientSlug, f.jobId, `test-payloads/${p.fileName}`, json(p.payload));
    const bad = q.issues.filter((i) => i.severity !== "minor").length;
    return { summary: qaPassed(q) ? `QA round ${round} passed. ${q.summary}` : `QA round ${round} failed: ${bad} issue${bad > 1 ? "s" : ""} sent back to Kai.`, md, json: q };
  },
  /** The code validator failed: no LLM review; its findings go straight back to Kai. */
  rosaAutoFail(f: JobFiles, round: number, validation: ValidationReport): Finalized {
    const issues = validation.checks
      .filter((c) => !c.passed)
      .flatMap((c) => c.details.map((d) => ({ severity: "blocker" as const, nodeName: null, problem: d, fix: `Fix so that this check passes: ${c.label}.` })));
    const q: Qa = { summary: "Automatic checks failed, so the review stopped before the logic check.", criteria: [], issues, testCases: [], payloads: [] } as unknown as Qa;
    const md = `# Test plan

**QA review ${round}: FAILED automatic checks (sent back to Kai)**

` + renderValidationMd(validation);
    writeJobFile(f.clientSlug, f.jobId, "test-plan.md", md);
    return { summary: `QA round ${round} failed the automatic checks: ${issues.length} problem${issues.length > 1 ? "s" : ""} sent back to Kai.`, md, json: q };
  },
  omar(f: JobFiles, s: Security): Finalized {
    const md = renderSecurityMd(s);
    writeJobFile(f.clientSlug, f.jobId, "security-review.md", md);
    return { summary: s.summary, md, json: s };
  },
  priya(f: JobFiles, d: Docs): Finalized {
    writeJobFile(f.clientSlug, f.jobId, "setup-guide.md", d.setupGuideMd);
    writeJobFile(f.clientSlug, f.jobId, "handover.md", d.handoverMd);
    writeJobFile(f.clientSlug, f.jobId, "video-script.md", d.videoScriptMd);
    const md = [d.setupGuideMd, d.handoverMd, d.videoScriptMd].join("\n\n---\n\n");
    return { summary: d.summary, md, json: { files: ["setup-guide.md", "handover.md", "video-script.md"] } };
  },
  leo(f: JobFiles, p: Proposal): Finalized {
    const md = renderProposalMd(p, f.clientName, f.jobTitle);
    writeJobFile(f.clientSlug, f.jobId, "proposal.md", md);
    return { summary: p.summary, md, json: p };
  },
};
