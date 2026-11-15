/**
 * npm run check:triggers
 * Can the office start a [TEST] run for each kind of trigger by itself?
 * Free (no AI call). It creates throwaway workflows named "[TEST] Trigger
 * check ..." (switched off), starts each one, reads the run and deletes the
 * workflow again. Nothing is sent and nothing is written anywhere: the only
 * step with a login is a READ of your mailbox's label names (no email is read or sent).
 *
 *  1. Form Trigger, started with form data
 *  2. Chat Trigger, started with a chat message
 *  3. Schedule Trigger, started directly
 *  4. An app trigger with sample data in its place (n8n's test with pinned
 *     data): does a later step with a login run for real, or is it faked?
 *  5. The same with a stand-in start step in the copy (the fallback)
 *
 * The token is never printed. Add --verbose to see n8n's raw answers.
 */
import { randomBytes } from "node:crypto";
import { config } from "dotenv";
import { mcpFromEnv, mcpTokenSet, pinShapes, startTestRun, testWithPins, MCP_TOKEN_HELP, type N8nMcp, type RunStart } from "../lib/n8n-mcp";
import { n8nFromEnv, pushAndVerify, type N8nClient, type N8nExecution, type N8nWorkflowInput } from "../lib/n8n-client";

config({ path: ".env", quiet: true });

const verbose = process.argv.includes("--verbose");
const results: Array<{ ok: boolean | null }> = [];
const say = (part: string, ok: boolean | null, detail: string) => {
  results.push({ ok });
  console.log(`  ${ok === null ? "SKIPPED" : ok ? "OK     " : "FAILED "}  ${part}`);
  for (const line of detail.split("\n")) console.log(`           ${line}`);
};
const why = (err: unknown) => (err instanceof Error ? err.message : String(err));
const short = (v: unknown, n = 700) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s.length > n ? `${s.slice(0, n)}...` : s; };
const mark = randomBytes(4).toString("hex");
const SETTINGS = { executionOrder: "v1", availableInMCP: true, saveManualExecutions: true, saveDataSuccessExecution: "all", saveDataErrorExecution: "all" };

async function waitForRun(client: N8nClient, id: string): Promise<N8nExecution | null> {
  for (let i = 0; i < 30; i++) {
    try {
      const ex = await client.getExecution(id);
      if (ex.status && !["running", "new", "waiting"].includes(ex.status)) return ex;
    } catch {
      /* the run may not be saved yet */
    }
    await new Promise((r) => setTimeout(r, 1_500));
  }
  return null;
}
const outOf = (ex: N8nExecution | null, node: string): unknown => {
  const run = (ex?.data?.resultData?.runData as Record<string, Array<{ data?: { main?: Array<Array<{ json?: unknown }> | null> }; error?: { message?: string } }>> | undefined)?.[node]?.[0];
  return run?.error ? { error: run.error.message } : (run?.data?.main?.[0] ?? []).map((i) => i.json);
};
const ranNodes = (ex: N8nExecution | null) => Object.keys((ex?.data?.resultData?.runData as Record<string, unknown> | undefined) ?? {});

async function withThrowaway(client: N8nClient, wf: N8nWorkflowInput, body: (id: string) => Promise<void>, part: string) {
  let id: string | null = null;
  try {
    id = (await pushAndVerify(client, wf)).id;
    await body(id);
  } catch (err) {
    say(part, false, why(err));
  } finally {
    if (id) {
      try {
        const gone = await client.deleteTestWorkflow(id);
        console.log(`           Clean-up: the throwaway workflow was ${gone ? "deleted" : "already gone"}.`);
      } catch (err) {
        console.log(`           Clean-up FAILED: delete "${wf.name}" (${id}) in n8n yourself. ${why(err)}`);
      }
    }
  }
}

const echo = (name: string, fields: Record<string, string>, at: [number, number]) => ({
  id: `echo-${name.toLowerCase().replace(/\W+/g, "-")}`, name, type: "n8n-nodes-base.set", typeVersion: 3.4, position: at,
  parameters: { mode: "manual", assignments: { assignments: Object.entries(fields).map(([k, v], i) => ({ id: `a${i}`, name: k, type: "string", value: v })) }, options: {} },
});
const link = (...names: string[]) => Object.fromEntries(names.slice(0, -1).map((n, i) => [n, { main: [[{ node: names[i + 1], type: "main", index: 0 }]] }]));

/** Starts a run through execute_workflow and reports what the trigger handed on. */
async function directStart(mcp: N8nMcp, client: N8nClient, part: string, wf: N8nWorkflowInput, trigger: string, start: RunStart, proof: (ex: N8nExecution) => boolean, what: string) {
  await withThrowaway(client, wf, async (id) => {
    const runId = await startTestRun(mcp, client, id, { triggerNodeName: trigger, ...start });
    const ex = await waitForRun(client, runId);
    if (!ex) return say(part, false, `Run ${runId} was started, but had not finished after 45 seconds.`);
    say(part, ex.status === "success" && proof(ex), `Run ${runId} ended "${ex.status}"; ${what}: ${proof(ex) ? "yes" : "NO"}.\nThe trigger handed on: ${short(outOf(ex, trigger), 500)}`);
  }, part);
}

console.log("\nTrigger check: can the office start a [TEST] run for every kind of trigger? (the token is never shown)\n");
if (!mcpTokenSet()) {
  console.log(`  N8N_MCP_TOKEN is not set in .env.\n\n  ${MCP_TOKEN_HELP}\n`);
  process.exit(1);
}
const mcp = mcpFromEnv();
const client = n8nFromEnv();

// 1. Form Trigger
await directStart(mcp, client, "1. Form Trigger, started with form data", {
  name: "[TEST] Trigger check form",
  nodes: [
    { id: "t-form", name: "Check Form", type: "n8n-nodes-base.formTrigger", typeVersion: 2.6, position: [0, 0], parameters: { authentication: "none", formTitle: "Trigger check", formDescription: "", formFields: { values: [{ fieldLabel: "Name", fieldType: "text", requiredField: true }, { fieldLabel: "Message", fieldType: "textarea", requiredField: false }] }, responseMode: "onReceived", options: { path: `office-check-${mark}` } } },
    echo("Echo", { got: "={{ $json.Name }}" }, [220, 0]),
  ],
  connections: link("Check Form", "Echo"), settings: SETTINGS,
} as N8nWorkflowInput, "Check Form", { form: { Name: `name-${mark}`, Message: "hello" } }, (ex) => JSON.stringify(outOf(ex, "Echo")).includes(`name-${mark}`), "the next step received the form's fields");

// 2. Chat Trigger
await directStart(mcp, client, "2. Chat Trigger, started with a chat message", {
  name: "[TEST] Trigger check chat",
  nodes: [
    { id: "t-chat", name: "Check Chat", type: "@n8n/n8n-nodes-langchain.chatTrigger", typeVersion: 1.5, position: [0, 0], parameters: { public: false, options: {} } },
    echo("Echo", { output: "={{ $json.chatInput }}" }, [220, 0]),
  ],
  connections: link("Check Chat", "Echo"), settings: SETTINGS,
} as N8nWorkflowInput, "Check Chat", { chat: `chat-${mark}` }, (ex) => JSON.stringify(outOf(ex, "Echo")).includes(`chat-${mark}`), "the next step received the message");

// 3. Schedule Trigger
await directStart(mcp, client, "3. Schedule Trigger, started directly", {
  name: "[TEST] Trigger check schedule",
  nodes: [
    { id: "t-sched", name: "Check Schedule", type: "n8n-nodes-base.scheduleTrigger", typeVersion: 1.4, position: [0, 0], parameters: { rule: { interval: [{ field: "days", daysInterval: 1, triggerAtHour: 3, triggerAtMinute: 0 }] } } },
    echo("Echo", { got: `ran-${mark}` }, [220, 0]),
  ],
  connections: link("Check Schedule", "Echo"), settings: SETTINGS,
} as N8nWorkflowInput, "Check Schedule", {}, (ex) => JSON.stringify(outOf(ex, "Echo")).includes(`ran-${mark}`), "the next step ran");

// 4 and 5. An app trigger, and a later step with a login that only READS (the mailbox's label names).
const logins = await mcp.listCredentials().catch(() => []);
const gmail = logins.find((l) => l.type === "gmailOAuth2");
if (!gmail) {
  say("4. An app trigger with sample data in its place", null, "Needs a Gmail login in your n8n to try it with.");
} else {
  // A step with a login that only READS, and whose real answer cannot be mistaken for a faked one: the mailbox's own labels.
  const readStep = {
    id: "t-read", name: "Read Labels", type: "n8n-nodes-base.gmail", typeVersion: 2.2, position: [440, 0] as [number, number],
    parameters: { resource: "label", operation: "getAll", authentication: "oAuth2", returnAll: false, limit: 50 },
    credentials: { [gmail.type]: { id: gmail.id, name: gmail.name } },
  };  const after = echo("After Read", { subject: "={{ $('Check Mail').first().json.subject }}", rows: "={{ $input.all().length }}", names: "={{ $input.all().map((i) => i.json.name).join(\",\").slice(0, 200) }}" }, [660, 0]);
  const sample = { id: `mail-${mark}`, subject: `Sample ${mark}`, from: "sample@example.com", snippet: "A sample email" };

  const part4 = "4. An app trigger (Gmail) with sample data in its place: n8n's test with pinned data";
  await withThrowaway(client, {
    name: "[TEST] Trigger check app trigger",
    nodes: [
      { id: "t-mail", name: "Check Mail", type: "n8n-nodes-base.gmailTrigger", typeVersion: 1.4, position: [0, 0], parameters: { pollTimes: { item: [{ mode: "everyDay", hour: 3, minute: 0 }] }, authentication: "oAuth2", event: "messageReceived", simple: true, filters: {}, options: {} } }, // no login: the trigger is faked
      echo("Keep", { subject: "={{ $json.subject }}" }, [220, 0]),
      readStep, after,
      { ...echo("Must Stay Off", { ran: "yes" }, [880, 0]), disabled: true },
    ],
    connections: link("Check Mail", "Keep", "Read Labels", "After Read", "Must Stay Off"), settings: SETTINGS,
  } as N8nWorkflowInput, async (id) => {
    const shapes = await pinShapes(mcp, client, id);
    const wants = short(shapes, verbose ? 6000 : 900);
    const sh = shapes as { nodeSchemasToGenerate?: Record<string, unknown>; nodesWithoutSchema?: string[] };
    console.log(`           n8n says these steps can be given sample data: ${[...Object.keys(sh.nodeSchemasToGenerate ?? {}), ...(sh.nodesWithoutSchema ?? [])].join(", ") || "(none named)"}`);
    if (verbose) console.log(`           prepare_workflow_pin_data answered: ${wants}`);

    // a) Sample data for the trigger ONLY: does the step with a login run for real?
    let onlyTrigger = "";
    let real = false;
    try {
      const t = await testWithPins(mcp, client, id, { triggerNodeName: "Check Mail", pinData: { "Check Mail": [{ json: sample }] }, timeoutSeconds: 90 });
      if (verbose) console.log(`           test_workflow (trigger only) answered: ${short(t.raw, 3000)}`);
      const ex = t.runId ? await waitForRun(client, t.runId) : null;
      const out = ex ? outOf(ex, "After Read") : null;
      const read = ex ? outOf(ex, "Read Labels") : null;
      // n8n lists a switched-off step in a run and passes the data through it untouched; it "ran" only if its own value is there.
      const offOut = JSON.stringify(outOf(ex, "Must Stay Off"));
      const offRan = offOut.includes(`"ran":"yes"`);
      console.log(`           What came out of the switched-off step: ${short(offOut, 160)}`);
      real = ex?.status === "success" && JSON.stringify(out).includes(`Sample ${mark}`) && /INBOX/.test(JSON.stringify(read)) && !offRan;
      console.log(`           The trigger had no login, and a step that was switched off ${offRan ? "RAN ANYWAY" : "stayed off"}.`);
      onlyTrigger = `run ${t.runId ?? "(no id given)"} ended "${ex?.status ?? "unknown"}"; steps that ran: ${ranNodes(ex).join(", ") || "none"}.\nThe step with a login gave: ${short(read, 400)}\nThe last step saw: ${short(out, 400)}\nn8n's own answer: ${short(t.raw, 500)}`;
    } catch (err) {
      onlyTrigger = `n8n refused it: ${why(err)}`;
    }
    // b) Sample data for the trigger AND the step with a login (what n8n's description says is needed).
    let both = "";
    try {
      const t = await testWithPins(mcp, client, id, { triggerNodeName: "Check Mail", pinData: { "Check Mail": [{ json: sample }], "Read Labels": [{ json: { faked: `fake-${mark}` } }] }, timeoutSeconds: 90 });
      const ex = t.runId ? await waitForRun(client, t.runId) : null;
      both = `run ${t.runId ?? "(no id given)"} ended "${ex?.status ?? "unknown"}"; the step with a login gave: ${short(ex ? outOf(ex, "Read Labels") : null, 300)}; n8n's own answer: ${short(t.raw, 400)}`;
    } catch (err) {
      both = `n8n refused it: ${why(err)}`;
    }
    say(part4, real ? true : null, `a) Sample data for the trigger only: ${onlyTrigger}\nb) Sample data for the trigger and the step with a login: ${both}\n${real ? "The step with a login ran FOR REAL after a faked trigger." : "With only the trigger faked, the step with a login did NOT plainly run for real: see above."}`);
  }, part4);

  // 5. The fallback: a start step the office can press, and a stand-in that carries the trigger's name and the sample data.
  const part5 = "5. The same workflow with a stand-in start step (fallback): runs like today's tests";
  await withThrowaway(client, {
    name: "[TEST] Trigger check stand-in",
    nodes: [
      { id: "t-start", name: "[TEST setup] Start", type: "n8n-nodes-base.manualTrigger", typeVersion: 1, position: [-220, 0], parameters: {} },
      { id: "t-mail", name: "Check Mail", type: "n8n-nodes-base.code", typeVersion: 2, position: [0, 0], parameters: { mode: "runOnceForAllItems", language: "javaScript", jsCode: `return ${JSON.stringify([{ json: sample }])};` } },
      echo("Keep", { subject: "={{ $json.subject }}" }, [220, 0]),
      readStep, after,
    ],
    connections: link("[TEST setup] Start", "Check Mail", "Keep", "Read Labels", "After Read"), settings: SETTINGS,
  } as N8nWorkflowInput, async (id) => {
    const runId = await startTestRun(mcp, client, id, { triggerNodeName: "[TEST setup] Start" });
    const ex = await waitForRun(client, runId);
    const out = ex ? outOf(ex, "After Read") : null;
    const read = ex ? outOf(ex, "Read Labels") : null;
    const ok = ex?.status === "success" && JSON.stringify(out).includes(`Sample ${mark}`) && /INBOX/.test(JSON.stringify(read));
    say(part5, ok, `Run ${runId} ended "${ex?.status ?? "not finished"}"; steps that ran: ${ranNodes(ex).join(", ")}.\nThe step with a login gave: ${short(read, 400)}\nThe last step saw: ${short(out, 400)}`);
  }, part5);
}

const failed = results.filter((r) => r.ok === false).length;
console.log(failed ? `\n${failed} part${failed === 1 ? "" : "s"} failed.\n` : "\nNothing failed.\n");
process.exit(failed ? 1 : 0);
