import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const src = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
const addresses = (text: string) => [...new Set([...text.matchAll(/[`"](\/(?:api|print)\/[^`"]*)[`"]/g)].map((m) => m[1].replace(/\$\{[^}]+\}/g, "*")))].sort();

/**
 * "Fix or change this job" and "Delete" in both offices (the owner's request
 * of 2026-11-15). The owner's rule for all 3D work holds: the 3D office is
 * only another place to press the 2D office's buttons.
 */
describe("3D office: the finished job's two tools are the 2D ones, unchanged", () => {
  const card = src("components/studio/JobTools.tsx");
  const twoD = src("components/JobTools.tsx");

  it("both call only the two addresses: the change on “Test and fix”, and the delete", () => {
    expect(addresses(card)).toEqual(["/api/jobs/*/delete", "/api/jobs/*/self-fix"]);
    expect(addresses(twoD)).toEqual(["/api/jobs/*/delete", "/api/jobs/*/self-fix"]);
  });

  it("send the same data with each request", () => {
    for (const body of ['{ action: "change", note }', '{ mode: "office" }', '{ mode: "office_and_n8n", workflows: acting(']) {
      expect(card, `the 3D tools should send ${body}`).toContain(body);
      expect(twoD, `the 2D tools send ${body}`).toContain(body);
    }
    // The list sent is the list shown, and the switched-on ones are the ones warned about.
    for (const text of [card, twoD]) expect(text).toMatch(/workflows: acting\(\w+\.workflows\)\.map\(\(w\) => w\.id\), switchedOn: switchedOn\(\w+\.workflows\)\.map\(\(w\) => w\.id\)/);
  });

  it("use the same words for the questions, from one shared file that reaches into nothing", () => {
    for (const fn of ["officeOnlyQuestion(", "n8nQuestion(", "switchedOnWarning(", "itemLine(", "changeLine(", "deletedMessage(", "CHANGE_HELP"]) {
      expect(card).toContain(fn);
      expect(twoD).toContain(fn);
    }
    expect(src("lib/job-tools.ts")).not.toMatch(/^import /m);
  });

  it("a delete is only ever sent from the yes of a question, and a switched-on workflow gets a second question", () => {
    // 3D: both deletes go through the office's own question, marked as dangerous.
    expect(card.split("remove({").length - 1).toBe(2);
    expect(card).toContain('danger: true, onYes: () => remove({ mode: "office" })');
    expect(card).toContain("const go = () => remove({ mode: \"office_and_n8n\"");
    expect(card).toContain("onYes: switchedOn(p.workflows).length > 0 ? warn : go");
    expect(card).toContain("body: switchedOnWarning(p), yes: \"Archive it anyway\", danger: true, onYes: go");
    // 2D: the browser's own question, twice when a workflow is switched on.
    expect(twoD.split("remove({").length - 1).toBe(2);
    expect(twoD).toContain('if (window.confirm(officeOnlyQuestion(preview))) void remove({ mode: "office" });');
    expect(twoD).toContain("if (!window.confirm(n8nQuestion(preview))) return;");
    expect(twoD).toContain("if (on.length > 0 && !window.confirm(switchedOnWarning(preview))) return;");
    // The n8n choice is not offered when n8n could not be read or there is nothing to remove there.
    for (const text of [card, twoD]) expect(text).toContain("disabled={busy || preview.n8nProblem !== null}");
  });

  it("never switches a workflow on, and brings no code from the agents, the pipeline, the n8n client or the packages", () => {
    expect(card).not.toMatch(/activate|publish/i);
    const code = card.split("\n").filter((l) => !l.startsWith("import type ")).join("\n");
    // The shared words (lib/job-tools.ts, which imports nothing) and the 3D office's own files: nothing else.
    for (const from of [...code.matchAll(/from "(@\/lib\/[^"]+)"/g)].map((m) => m[1])) expect(from).toMatch(/^@\/lib\/(studio\/|job-tools$)/);
    for (const from of [...card.matchAll(/^import type .* from "(@\/lib\/[^"]+)"/gm)].map((m) => m[1])) expect(from).toMatch(/^@\/lib\/studio\//);
    expect(card).not.toMatch(/from "(@\/components\/|\.\.\/)(TeamBar|N8nPanels|ExportPanels|AgentPanel|HanaPanel|SelfFixPanel|JobTools)"/);
  });

  it("sit under a finished job's buttons in both offices", () => {
    const work = src("components/studio/Work.tsx");
    const bar = src("components/TeamBar.tsx");
    expect(work.indexOf("<JobTools")).toBeGreaterThan(work.indexOf("Job log &amp; costs"));
    expect(work.indexOf("<JobTools")).toBeLessThan(work.indexOf('need.kind === "stalled"'));
    expect(bar.indexOf("<JobTools")).toBeGreaterThan(bar.indexOf("Job log &amp; costs"));
    expect(bar.indexOf("<JobTools")).toBeLessThan(bar.indexOf("isPipelineStage(job.stage)) {"));
  });
});

describe("Delete and change: the server holds the rules, not the buttons", () => {
  it("the delete address gives “office only” no line to n8n, and the change is one more action on “Test and fix”", () => {
    const del = src("app/api/jobs/[id]/delete/route.ts");
    expect(del).toContain('body.data.mode === "office" ? null : client().client');
    expect(del).toContain("if (!isSameOrigin(req)) return forbidden();");
    const fix = src("app/api/jobs/[id]/self-fix/route.ts");
    expect(fix).toContain('z.object({ action: z.literal("change"), note: z.string().trim().min(CHANGE_NOTE_MIN).max(CHANGE_NOTE_MAX) })');
    // The change starts only after the same checks as "Test and fix": a finished job, nobody working, the line to n8n and the owner's test email.
    expect(fix.indexOf('body.data.action === "change"')).toBeGreaterThan(fix.indexOf("const ownerEmail = ownerTestEmail();"));
    expect(fix.indexOf('body.data.action === "change"')).toBeGreaterThan(fix.indexOf('if (isRunning(id)) throw'));
  });

  it("the backups folder is never part of the code's history", () => {
    expect(src(".gitignore").split(/\r?\n/)).toContain("/backups");
  });
});
