import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FinalMessage, ModelStreamer, StreamRequest } from "@/lib/agents/llm";
import { createClient, createJob, insertRun, openDb, updateJob } from "@/lib/db";
import { addLesson, countLessons, lessonsFor, lessonsForSteps, ready, relatedLessons, type LessonRow } from "@/lib/hana/store";
import { KNOWN_LESSONS, KNOWN_LESSONS_FROM, saveKnownLessons } from "@/lib/handover/lessons";
import { useHandoverTools } from "@/lib/handover/run";
import { gateDecision, isRunning, runPipeline } from "@/lib/orchestrator";
import { SAMPLE_ARCHITECTURE, SAMPLE_BRIEF, SAMPLE_BUILD, SAMPLE_DOCS, SAMPLE_PROPOSAL, SAMPLE_QA_PASS, SAMPLE_REQUIREMENTS, SAMPLE_SECURITY } from "./fixtures";

/**
 * The owner's request of 2026-12-08, point 7: "Save this as a general lesson
 * for Hana." A build had reached n8n with empty settings; what was learned is
 * kept in Hana's list in words for any app, and read by Kai and Rosa before
 * they work on a workflow that uses such a step.
 */

const TABLE = "n8n-nodes-base.dataTable";
const WEBHOOK = "n8n-nodes-base.webhook";
const DRIVE = "n8n-nodes-base.googleDrive";
const src = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");
const all = (db: ReturnType<typeof openDb>) => ready(db).prepare("SELECT * FROM hana_lessons ORDER BY rowid").all() as LessonRow[];
const known = (errorType: string, nodeType: string | null) => KNOWN_LESSONS.find((l) => l.errorType === errorType && l.nodeType === nodeType)!;

describe('the lessons the office knows by heart (the owner: "Save this as a general lesson for Hana")', () => {
  it("covers each thing that went wrong: no table, no file, no login, steps switched off, a secret to type, a table another workflow uses", () => {
    expect(KNOWN_LESSONS.map((l) => `${l.errorType}|${l.nodeType ?? "-"}`)).toEqual([
      `placeholder|${TABLE}`,
      `shared_resource|${TABLE}`,
      `placeholder|${DRIVE}`,
      `credentials|${DRIVE}`,
      "credentials|-",
      `disabled_step|${WEBHOOK}`,
      `webhook|${WEBHOOK}`,
    ]);
    expect(known("placeholder", TABLE).fix).toContain("its exact columns (capitals included)");
    expect(known("shared_resource", TABLE).fix).toContain("A table that any other workflow uses is never filled in");
    expect(known("credentials", DRIVE).fix).toContain("never guess");
    expect(known("disabled_step", WEBHOOK).fix).toContain("carries the reason on the step itself");
    expect(known("webhook", WEBHOOK).fix).toContain("A secret is letters and numbers only.");
  });

  it("each one is written for any workflow: no client, workflow, step or person names, no ID, and every part filled in", () => {
    for (const l of KNOWN_LESSONS) {
      const tag = `${l.errorType}|${l.nodeType ?? "-"}`;
      for (const part of [l.problem, l.cause, l.fix]) {
        expect(part.length, tag).toBeGreaterThan(30);
        expect(part.endsWith("."), tag).toBe(true);
        // A name of a step, a workflow or a table would be in quotes; a lesson names kinds of thing only.
        expect(part, tag).not.toMatch(/["“”]/);
        expect(part, tag).not.toMatch(/Sunrise|BrightPath|Dental|Timesheet|Parth/i);
        // Nothing that looks like an ID in n8n, a stand-in or a secret.
        expect(part, tag).not.toMatch(/\b[A-Za-z0-9]{16,}\b/);
        expect(part, tag).not.toMatch(/REPLACE_|\[TEST\]/);
      }
    }
    // No two say the same thing.
    expect(new Set(KNOWN_LESSONS.map((l) => l.problem)).size).toBe(KNOWN_LESSONS.length);
    expect(new Set(KNOWN_LESSONS.map((l) => `${l.cause}|${l.fix}`)).size).toBe(KNOWN_LESSONS.length);
    expect(KNOWN_LESSONS_FROM).not.toMatch(/Sunrise|BrightPath|Dental|Timesheet|Parth/i);
  });

  it("is tagged the way Hana's list is read: a kind of error she or the check knows, and a kind of step from the owner's n8n", () => {
    // Hana's kinds of error (lib/hana/detect.ts), and the two tags of Kai's check.
    const errorTypes = [
      "credentials", "quota", "wrong_resource", "bad_expression", "field_mismatch", "external_service", "node_config", "silent", "no_output", "unknown",
      "access", "webhook", "disabled_step", "placeholder", "setup", "slow", "shared_resource", "column_mapping",
    ];
    const catalog = new Set((JSON.parse(src("knowledge/n8n-node-catalog.json")) as { nodes: Array<{ type: string }> }).nodes.map((n) => n.type));
    for (const l of KNOWN_LESSONS) {
      expect(errorTypes, l.problem).toContain(l.errorType);
      if (l.nodeType !== null) expect(catalog.has(l.nodeType), l.nodeType).toBe(true);
    }
    // A lesson that is "too vague" for Hana to reuse on another kind of step would never be shown: none is tagged so.
    for (const l of KNOWN_LESSONS) expect(["unknown", "silent", "no_output"]).not.toContain(l.errorType);
  });

  it("is saved once, into Hana's list and nowhere else; saving again changes nothing, and no other lesson is touched", () => {
    const db = openDb(":memory:");
    const other = addLesson(ready(db), {
      signature: `node_config|${TABLE}`, problem: "A step wrote into the wrong column.", cause: "The column was given by position.", fix: "Give the column by its name.",
      how_fixed: "fixed_by_office", workflow_name: "Some workflow", client_name: "Some client",
    });
    const first = saveKnownLessons(db);
    expect(first).toEqual({ added: KNOWN_LESSONS.map((l) => l.problem), alreadyThere: 0 });
    expect(countLessons(db)).toBe(KNOWN_LESSONS.length + 1);

    const rows = all(db);
    expect(rows[0]).toEqual(other);
    expect(rows.slice(1).map((r) => ({ signature: r.signature, error_type: r.error_type, node_type: r.node_type, problem: r.problem, cause: r.cause, fix: r.fix }))).toEqual(
      KNOWN_LESSONS.map((l) => ({ signature: `${l.errorType}|${l.nodeType ?? "-"}`, error_type: l.errorType, node_type: l.nodeType, problem: l.problem, cause: l.cause, fix: l.fix })),
    );
    // Filed under what happened, never under a client.
    for (const r of rows.slice(1)) expect(r).toMatchObject({ how_fixed: "fixed_by_office", workflow_name: KNOWN_LESSONS_FROM, client_name: null });

    // The command can be run again at any time.
    expect(saveKnownLessons(db)).toEqual({ added: [], alreadyThere: KNOWN_LESSONS.length });
    expect(all(db)).toEqual(rows);
  });

  it("is what Kai and Rosa are given for the kinds of step a workflow uses", () => {
    const db = openDb(":memory:");
    saveKnownLessons(db);
    const given = (...types: string[]) => lessonsForSteps(db, types).map((l) => l.problem).sort();
    expect(given(TABLE)).toEqual([known("placeholder", TABLE).problem, known("shared_resource", TABLE).problem].sort());
    expect(given(WEBHOOK)).toEqual([known("disabled_step", WEBHOOK).problem, known("webhook", WEBHOOK).problem].sort());
    expect(given(DRIVE)).toEqual([known("placeholder", DRIVE).problem, known("credentials", DRIVE).problem].sort());
    // A workflow that uses none of those kinds of step is given none of them.
    expect(given("n8n-nodes-base.gmail", "n8n-nodes-base.code", "n8n-nodes-base.telegram")).toEqual([]);
    // The one about the office's own test copies is nothing a builder can act on: no kind of step brings it up.
    const everyKind = (JSON.parse(src("knowledge/n8n-node-catalog.json")) as { nodes: Array<{ type: string }> }).nodes.map((n) => n.type);
    const forEverything = lessonsForSteps(db, everyKind, 100).map((l) => l.problem);
    expect(forEverything).toHaveLength(KNOWN_LESSONS.length - 1);
    expect(forEverything).not.toContain(known("credentials", null).problem);
  });

  it("is what Hana finds when she looks at a problem of that kind, on the same kind of step or on another", () => {
    const db = openDb(":memory:");
    saveKnownLessons(db);
    // The same kind of error on the same kind of step.
    expect(lessonsFor(db, { category: "placeholder", node_type: TABLE }).map((l) => l.problem)).toEqual([known("placeholder", TABLE).problem]);
    expect(lessonsFor(db, { category: "disabled_step", node_type: WEBHOOK }).map((l) => l.problem)).toEqual([known("disabled_step", WEBHOOK).problem]);
    // The same kind of error on another kind of step: a step of any app with no saved login, or with nothing chosen.
    expect(relatedLessons(db, { category: "credentials", node_type: "n8n-nodes-base.gmail" }).map((l) => l.problem).sort()).toEqual(
      [known("credentials", DRIVE).problem, known("credentials", null).problem].sort(),
    );
    expect(relatedLessons(db, { category: "placeholder", node_type: "n8n-nodes-base.notion" }).map((l) => l.problem).sort()).toEqual(
      [known("placeholder", TABLE).problem, known("placeholder", DRIVE).problem].sort(),
    );
  });

  it("reaches Kai through the real pipeline, before he builds a workflow that uses such a step", async () => {
    const db = openDb(":memory:");
    saveKnownLessons(db);
    const client = createClient(db, "Known Lessons Cafe");
    const job = createJob(db, client.id, SAMPLE_BRIEF.jobTitle);
    insertRun(db, { job_id: job.id, agent_id: "maya", status: "done", output_json: JSON.stringify(SAMPLE_BRIEF), finished_at: new Date().toISOString() });
    updateJob(db, job.id, { stage: "requirements", status: "active" });
    useHandoverTools(null);
    // Lena's plan keeps the orders in one of n8n's own data tables as well.
    const plan = {
      ...SAMPLE_ARCHITECTURE,
      steps: [
        ...SAMPLE_ARCHITECTURE.steps,
        { order: 5, name: "Keep Order", nodeType: TABLE, operation: "row / insert", purpose: "Keep the order in a table", dataIn: "parsed fields", dataOut: "row", onError: "retry 3 times" },
      ],
    };
    const requests: Array<StreamRequest & { tool: string }> = [];
    const queues: Record<string, unknown[]> = {
      submit_requirements: [SAMPLE_REQUIREMENTS], submit_architecture: [plan], submit_workflow: [SAMPLE_BUILD], submit_qa: [SAMPLE_QA_PASS],
      submit_security: [SAMPLE_SECURITY], submit_docs: [SAMPLE_DOCS], submit_proposal: [SAMPLE_PROPOSAL],
    };
    let n = 0;
    const streamer: ModelStreamer = {
      async stream(req) {
        const tool = req.tools[0]?.name ?? "chat";
        requests.push({ ...structuredClone({ ...req, signal: undefined }), tool });
        if (!queues[tool]?.length) throw new Error(`fake model: nothing queued for ${tool}`);
        return {
          id: `msg_${++n}`, type: "message", role: "assistant", model: req.model,
          content: [{ type: "tool_use", id: `toolu_${++n}`, name: tool, input: queues[tool].shift() }],
          stop_reason: "tool_use", stop_sequence: null,
          usage: { input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        } as unknown as FinalMessage;
      },
    };
    await runPipeline(db, job.id, streamer);
    gateDecision(db, job.id, streamer, { action: "approve" });
    for (let i = 0; i < 600 && isRunning(job.id); i++) await new Promise((r) => setTimeout(r, 5));

    const kai = String(requests.find((r) => r.tool === "submit_workflow")!.messages[0].content);
    expect(kai).toContain("Lessons from earlier jobs for the kinds of step used here");
    const noTable = known("placeholder", TABLE);
    expect(kai).toContain(`- [dataTable] When: ${noTable.problem}\n  Cause: ${noTable.cause}\n  What to do: ${noTable.fix}`);
    expect(kai).toContain(`- [dataTable] When: ${known("shared_resource", TABLE).problem}`);
    // Only what applies to this plan: it has no webhook and no file step, and the test-copy lesson is never a builder's.
    expect(kai).not.toContain(known("webhook", WEBHOOK).problem);
    expect(kai).not.toContain(known("placeholder", DRIVE).problem);
    expect(kai).not.toContain(known("credentials", null).problem);
    // Where the lessons are filed is not part of what an agent reads.
    expect(kai).not.toContain(KNOWN_LESSONS_FROM);
    // No other agent is given lessons (Rosa's build here uses none of these kinds of step).
    for (const tool of ["submit_requirements", "submit_architecture", "submit_qa", "submit_security", "submit_docs", "submit_proposal"]) {
      expect(String(requests.find((r) => r.tool === tool)!.messages[0].content), tool).not.toContain("Lessons from earlier jobs");
    }
  });

  it("has one command that writes them, which reads .env first and sends nothing anywhere", () => {
    const script = src("scripts/save-lessons.ts");
    expect(script).toMatch(/config\(\{ path: "\.env"/);
    expect(script).toContain("saveKnownLessons(db)");
    expect(script).not.toMatch(/fetch\(|n8n|anthropic/i);
    expect(JSON.parse(src("package.json")).scripts.lessons).toBe("tsx scripts/save-lessons.ts");
    // The list itself changes nothing but Hana's lessons, and only by adding.
    const code = src("lib/handover/lessons.ts");
    expect(code).not.toMatch(/DELETE|UPDATE|fetch\(|n8n-client|n8n-mcp/);
  });
});
