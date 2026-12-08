import { PRICING_CONFIG, money, pricingIsSet } from "../config/pricing";
import type { Architecture, Build, Proposal, Qa, Requirements, Security } from "./schemas/team";
import { qaPassed } from "./schemas/team";

const bullets = (items: string[], empty = "_None._") => (items.length ? items.map((i) => `- ${i}`).join("\n") : empty);
const cell = (s: string) => String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");

/** hours x hourly cost, computed in code (never trust model arithmetic). */
export function roiMonthlySaving(r: Requirements["roi"]): number {
  return Math.round(r.hoursSavedPerMonth * r.hourlyCost);
}

export function renderRequirementsMd(r: Requirements, clientName: string): string {
  const saving = roiMonthlySaving(r.roi);
  return [
    `# Requirements: ${clientName}`,
    "",
    "## User stories",
    ...r.userStories.flatMap((s) => [
      "",
      `### ${s.id}`,
      `As ${s.asA}, I want ${s.iWant}, so that ${s.soThat}.`,
      "",
      "**Acceptance criteria**",
      ...s.acceptanceCriteria.map((c) => `- [ ] ${c}`),
    ]),
    "",
    "## Out of scope",
    bullets(r.outOfScope),
    "",
    "## ROI estimate",
    `- Hours saved per month: **${r.roi.hoursSavedPerMonth}**`,
    `- Assumed cost per staff hour: **${r.roi.currency} ${r.roi.hourlyCost.toLocaleString("en-IN")}**`,
    `- Estimated saving: **${r.roi.currency} ${saving.toLocaleString("en-IN")} per month** (hours × hourly cost)`,
    "",
    "**Assumptions (not confirmed by the client):**",
    bullets(r.roi.assumptions),
    "",
    "## Risks",
    bullets(r.risks),
    "",
  ].join("\n");
}

export function renderArchitectureMd(a: Architecture, clientName: string): string {
  return [
    `# Architecture: ${clientName}`,
    "",
    a.overview,
    "",
    "## Flow",
    "```mermaid",
    a.mermaid,
    "```",
    "",
    "## Node-by-node plan",
    "| # | Node name | Node type | Operation | Purpose | On error |",
    "| --- | --- | --- | --- | --- | --- |",
    ...[...a.steps]
      .sort((x, y) => x.order - y.order)
      .map((s) => `| ${s.order} | ${cell(s.name)} | \`${s.nodeType}\` | ${cell(s.operation ?? "-")} | ${cell(s.purpose)} | ${cell(s.onError)} |`),
    "",
    "### Data in / out",
    ...[...a.steps].sort((x, y) => x.order - y.order).map((s) => `- **${s.name}**: needs ${s.dataIn} → produces ${s.dataOut}`),
    "",
    "## Credentials the client must create",
    a.credentials.length
      ? ["| App | Used by | What the client must do |", "| --- | --- | --- |", ...a.credentials.map((c) => `| ${cell(c.app)} | ${cell(c.usedBySteps.join(", "))} | ${cell(c.clientMustDo)} |`)].join("\n")
      : "_None._",
    "",
    "## Error handling",
    a.errorHandling,
    "",
    `Separate error workflow: **${a.separateErrorWorkflow ? "yes" : "no"}**`,
    "",
    "## Retries",
    a.retries,
    "",
    "## Logging",
    a.logging,
    "",
    "## AI Agent node",
    `**${a.aiAgent.needed ? "Needed" : "Not needed"}.** ${a.aiAgent.reason}`,
    "",
    "## Cannot be reliably automated",
    bullets(a.cannotReliablyAutomate),
    "",
    "## Assumptions",
    bullets(a.assumptions),
    "",
  ].join("\n");
}

export function renderBuildMd(b: Build): string {
  const nodeTable = (wf: Build["workflow"]) =>
    ["| Node | Type | Version |", "| --- | --- | --- |", ...wf.nodes.map((n) => `| ${cell(n.name)} | \`${n.type}\` | ${n.typeVersion} |`)].join("\n");
  return [
    `# Workflow: ${b.workflow.name}`,
    "",
    b.summary,
    "",
    `## Main workflow (${b.workflow.nodes.length} nodes) → workflow.json`,
    nodeTable(b.workflow),
    "",
    ...(b.errorWorkflow
      ? [`## Error workflow (${b.errorWorkflow.nodes.length} nodes) → error-workflow.json`, nodeTable(b.errorWorkflow), ""]
      : ["## Error workflow", "_Errors are handled inside the main workflow._", ""]),
    // n8n's own data tables the workflow uses: the office makes each one that does not exist yet when the workflow is saved to n8n.
    ...(b.dataTables?.length
      ? [
          "## Data tables",
          "_The office makes each table that does not exist yet when you save the workflow to n8n, with exactly these columns._",
          ...b.dataTables.map((t) => `- "${t.name}": ${t.columns.map((c) => `${c.name} (${c.type})`).join(", ")}${t.firstRows?.length ? `. ${t.firstRows.length} first row${t.firstRows.length === 1 ? "" : "s"}.` : ""}`),
          "",
        ]
      : []),
    "## Credential placeholders",
    b.credentialPlaceholders.length
      ? b.credentialPlaceholders.map((c) => `- \`${c.credentialType}\` as "${c.placeholderName}" (used by ${c.usedByNodes.join(", ")})`).join("\n")
      : "_None._",
    "",
    "## Kai is not sure about",
    bullets(b.uncertain),
    "",
  ].join("\n");
}

export function renderTestPlanMd(q: Qa, loop: number): string {
  const icon = { met: "✅", partly: "🟡", not_met: "❌", cannot_tell: "❓" } as const;
  return [
    "# Test plan",
    "",
    `**QA review ${loop}: ${qaPassed(q) ? "PASSED" : "FAILED (sent back to Kai)"}**`,
    "",
    "> This review read the workflow JSON. It did not run the workflow in n8n. Run the test cases below before delivery.",
    "",
    "## Acceptance criteria",
    "| Story | Criterion | Status | Evidence |",
    "| --- | --- | --- | --- |",
    ...q.criteria.map((c) => `| ${cell(c.storyId)} | ${cell(c.criterion)} | ${icon[c.status]} ${c.status.replace("_", " ")} | ${cell(c.evidence)} |`),
    "",
    "## Issues",
    q.issues.length
      ? q.issues.map((i) => `- **${i.severity.toUpperCase()}**${i.nodeName ? ` (${i.nodeName})` : ""}: ${i.problem}\n  - Fix: ${i.fix}`).join("\n")
      : "_None._",
    "",
    "## Test cases",
    ...q.testCases.flatMap((t) => [
      "",
      `### ${t.id}: ${t.title} (${t.kind.replace("_", " ")})`,
      t.payloadFile ? `Payload: \`test-payloads/${t.payloadFile}\`` : "",
      ...t.steps.map((s, i) => `${i + 1}. ${s}`),
      "",
      `**Expected:** ${t.expected}`,
    ]),
    "",
    "## Sample payloads",
    q.payloads.length ? q.payloads.map((p) => `- \`test-payloads/${p.fileName}\`: ${p.description}`).join("\n") : "_None._",
    "",
  ].join("\n");
}

export function renderSecurityMd(s: Security): string {
  const label = { pass: "✅ PASS", fix: "🔧 FIX", not_applicable: "➖ N/A" } as const;
  const fixes = s.items.filter((i) => i.status === "fix");
  return [
    "# Security review",
    "",
    `**${fixes.length === 0 ? "No fixes required." : `${fixes.length} item${fixes.length > 1 ? "s" : ""} to fix before delivery.`}**`,
    "",
    "| Area | Result | Finding | Recommendation |",
    "| --- | --- | --- | --- |",
    ...s.items.map((i) => `| ${i.area.replace(/_/g, " ")} | ${label[i.status]} | ${cell(i.finding)} | ${cell(i.recommendation || "-")} |`),
    "",
  ].join("\n");
}

/** False when the proposal names a setup-fee tier that is not in the current price list. */
export function proposalTierIsCurrent(p: Pick<Proposal, "tier">): boolean {
  return PRICING_CONFIG.setupFeeTiers.some((t) => t.id === p.tier);
}

export function renderProposalMd(p: Proposal, clientName: string, jobTitle: string): string {
  // A proposal written against an older price list can name a tier that no longer exists.
  const tier = PRICING_CONFIG.setupFeeTiers.find((t) => t.id === p.tier);
  const care = PRICING_CONFIG.monthlyCarePlan;
  return [
    `# Proposal: ${jobTitle}`,
    "",
    `**Prepared for:** ${clientName}`,
    "",
    "## The problem",
    p.problem,
    "",
    "## Our solution",
    p.solution,
    "",
    "## What you get",
    bullets(p.deliverables),
    "",
    "## Timeline",
    "| Milestone | When |",
    "| --- | --- |",
    // "Day 1-2" must not wrap in the narrow column: non-breaking hyphen and spaces.
    ...p.timeline.map((t) => `| ${cell(t.milestone)} | ${cell(t.when).replace(/-/g, "\u2011").replace(/ /g, "\u00a0")} |`),
    "",
    "## Investment",
    ...(pricingIsSet() ? [] : ["> ⚠️ Prices are not set yet. Fill in `config/pricing.ts`, then ask Leo to redo the proposal.", ""]),
    tier
      ? `- **Setup fee (${tier.label}):** ${money(tier.setupFee)}`
      : "- **Setup fee:** to be confirmed (the price list changed after this proposal was written; redo the proposal)",
    `- **${care.label}${p.recommendCarePlan ? " (recommended)" : " (optional)"}:** ${money(care.monthlyFee)} per month. ${care.description}`,
    "",
    "## You pay separately (directly to the providers)",
    ...[...PRICING_CONFIG.clientPaysSeparately, ...p.clientPaysSeparately].map((c) => `- **${c.item}:** ${c.note}`),
    "",
    "## Payment terms",
    PRICING_CONFIG.paymentTerms,
    "",
    "## Assumptions",
    bullets(p.assumptions),
    "",
  ].join("\n");
}
