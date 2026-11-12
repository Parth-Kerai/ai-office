import type { Brief } from "./schemas/maya";

const list = (items: string[], empty = "_None._") =>
  items.length ? items.map((i) => `- ${i}`).join("\n") : empty;

/** brief.md is generated from brief.json, so the two can never disagree. */
export function renderBriefMd(b: Brief): string {
  const access = { yes: "has access", no: "no account yet", unknown: "access unknown" } as const;
  return [
    `# Brief: ${b.clientName}`,
    "",
    `**Job:** ${b.jobTitle}  `,
    `**Business:** ${b.businessType}`,
    "",
    "## Problem",
    b.problem,
    "",
    "## Current process",
    b.currentProcess.map((s, i) => `${i + 1}. ${s}`).join("\n"),
    "",
    "## Desired outcome",
    b.desiredOutcome,
    "",
    "## Trigger",
    b.trigger,
    "",
    "## Apps involved",
    "| App | Used for | Client access |",
    "| --- | --- | --- |",
    ...b.apps.map((a) => `| ${cell(a.name)} | ${cell(a.purpose)} | ${access[a.clientHasAccount]} |`),
    "",
    "## Data involved",
    list(b.dataInvolved),
    "",
    "## Volume",
    b.volume,
    "",
    "## Data sensitivity",
    b.dataSensitivity,
    "",
    "## Edge cases",
    list(b.edgeCases),
    "",
    "## Who gets notified",
    list(b.whoGetsNotified),
    "",
    "## Constraints",
    list(b.constraints),
    "",
    "## Success criteria",
    list(b.successCriteria),
    "",
    "## Assumptions (not confirmed by the owner)",
    list(b.assumptions),
    "",
    "## Open questions",
    list(b.openQuestions),
    "",
  ].join("\n");
}

function cell(s: string) {
  return s.replace(/\|/g, "\\|").replace(/\n/g, " ");
}
