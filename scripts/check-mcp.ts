/**
 * npm run check:mcp
 * Step 0 of the self-fix work: can the office itself use n8n's MCP access?
 * Free (no AI call). Parts 1-5 only read. Part 6 runs only with --run-test:
 * it creates ONE throwaway workflow named "[TEST] Office connection check"
 * (a webhook and one Set step: no app, no login, switched off), starts it,
 * reads the run and deletes the workflow again.
 *
 * The token is never printed.
 */
import { randomBytes } from "node:crypto";
import { config } from "dotenv";
import { MCP_TOKEN_HELP, MCP_TOOLS, mcpFromEnv, mcpTokenSet, startTestRun, type N8nMcp } from "../lib/n8n-mcp";
import { n8nFromEnv, pushAndVerify, type N8nClient, type N8nExecution } from "../lib/n8n-client";

config({ path: ".env", quiet: true });

const runTest = process.argv.includes("--run-test");
const results: Array<{ part: string; ok: boolean | null; detail: string }> = [];
const say = (part: string, ok: boolean | null, detail: string) => {
  results.push({ part, ok, detail });
  console.log(`  ${ok === null ? "SKIPPED" : ok ? "OK     " : "FAILED "}  ${part}`);
  console.log(`           ${detail}`);
};
const why = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Probes for "look up a real list": the first one the owner has a login for is used. */
const LOOKUPS = [
  { app: "Slack channels", nodeType: "n8n-nodes-base.slack", version: 2.7, methodName: "getChannels", credentialTypes: ["slackOAuth2Api", "slackApi"], params: (t: string) => ({ resource: "message", operation: "post", select: "channel", authentication: t === "slackOAuth2Api" ? "oAuth2" : "accessToken" }) },
  { app: "Notion data sources", nodeType: "n8n-nodes-base.notion", version: 3, methodName: "getDataSources", credentialTypes: ["notionApi", "notionOAuth2Api"], params: (t: string) => ({ resource: "databasePage", operation: "create", authentication: t === "notionOAuth2Api" ? "oAuth2" : "apiKey" }) },
] as const;

async function readOnlyParts(mcp: N8nMcp) {
  // 1. Connect and see which tools this token offers.
  let toolNames: string[] = [];
  try {
    const hello = await mcp.connect();
    const tools = await mcp.listTools();
    toolNames = tools.map((t) => t.name);
    const missing = MCP_TOOLS.filter((t) => !toolNames.includes(t));
    say("1. Connect to n8n's MCP address", missing.length === 0,
      `Connected (${hello.serverName} ${hello.serverVersion}, MCP ${hello.protocolVersion}). n8n offers ${tools.length} tools; the office uses ${MCP_TOOLS.length}.` +
      (missing.length ? ` Missing: ${missing.join(", ")}.` : " All of them are there."));
  } catch (err) {
    say("1. Connect to n8n's MCP address", false, why(err));
    return false;
  }

  // 2. The owner's saved logins (names and types only).
  let logins: Array<{ id: string; name: string; type: string }> = [];
  try {
    logins = await mcp.listCredentials();
    say("2. Read your saved logins", logins.length > 0, `${logins.length} saved login${logins.length === 1 ? "" : "s"} (id, name and type only; n8n never sends a secret).`);
  } catch (err) {
    say("2. Read your saved logins", false, why(err));
  }

  // 3. The definition of a step type the office has no file for.
  try {
    const def = await mcp.nodeDefinitions([{ nodeId: "n8n-nodes-base.notion", resource: "databasePage", operation: "create" }]);
    const loginTypes = [...(/interface Credentials \{([^}]*)\}/.exec(def)?.[1] ?? "").matchAll(/(\w+):/g)].map((m) => m[1]);
    const choosers = [...def.matchAll(/@searchListMethod (\w+)/g)].map((m) => m[1]);
    say("3. Read a step's exact definition (Notion, create a page)", def.length > 200,
      `${def.length} characters. Login types it accepts: ${loginTypes.join(", ") || "none found"}. Choosers with a real lookup: ${[...new Set(choosers)].join(", ") || "none found"}.`);
  } catch (err) {
    say("3. Read a step's exact definition", false, why(err));
  }

  // 4. n8n's own check of a step: one broken step must be refused, one good step accepted.
  try {
    const checked = await mcp.validateNodes([
      { name: "broken", type: "n8n-nodes-base.slack", typeVersion: 2.7, parameters: { resource: "message", operation: "post", select: "channel", channelId: { __rl: true, mode: "name", value: "general" }, messageType: "text" } },
      { name: "good", type: "n8n-nodes-base.slack", typeVersion: 2.7, parameters: { resource: "message", operation: "post", select: "channel", channelId: { __rl: true, mode: "name", value: "general" }, messageType: "text", text: "hello" } },
    ]);
    const broken = checked.find((c) => c.name === "broken");
    const good = checked.find((c) => c.name === "good");
    say("4. Check a step's settings", broken?.valid === false && good?.valid === true,
      `A step with its message text missing was ${broken?.valid === false ? `refused ("${broken.errors[0] ?? ""}")` : "NOT refused"}; the same step filled in was ${good?.valid ? "accepted" : "NOT accepted"}.`);
  } catch (err) {
    say("4. Check a step's settings", false, why(err));
  }

  // 5. Look up a real list in a connected account.
  const probe = LOOKUPS.map((l) => ({ l, login: logins.find((c) => (l.credentialTypes as readonly string[]).includes(c.type)) })).find((x) => x.login);
  if (!probe?.login) {
    say("5. Look up a real list in a connected app", null, "No Slack or Notion login in your n8n to try it with.");
  } else {
    try {
      const found = await mcp.lookup({
        nodeType: probe.l.nodeType, version: probe.l.version, methodName: probe.l.methodName, methodType: "listSearch",
        credentialType: probe.login.type, credentialId: probe.login.id, currentNodeParameters: probe.l.params(probe.login.type),
      });
      say("5. Look up a real list in a connected app", found.length > 0, `${probe.l.app} through your login "${probe.login.name}": ${found.length} found${found.length ? ` (${found.slice(0, 5).map((f) => f.name).join(", ")}${found.length > 5 ? ", ..." : ""})` : ""}.`);
    } catch (err) {
      say("5. Look up a real list in a connected app", false, why(err));
    }
  }
  return true;
}

async function waitForRun(client: N8nClient, id: string): Promise<N8nExecution | null> {
  for (let i = 0; i < 20; i++) {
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

async function testRunPart(mcp: N8nMcp, client: N8nClient) {
  const part = "6. Start a [TEST] run without clicking Execute";
  const mark = randomBytes(4).toString("hex");
  let id: string | null = null;
  try {
    const made = await pushAndVerify(client, {
      name: "[TEST] Office connection check",
      nodes: [
        { id: "check-webhook", name: "Check Webhook", type: "n8n-nodes-base.webhook", typeVersion: 2.2, position: [0, 0], parameters: { httpMethod: "POST", path: `office-check-${mark}`, authentication: "none", responseMode: "onReceived", options: {} } },
        { id: "check-echo", name: "Echo", type: "n8n-nodes-base.set", typeVersion: 3.4, position: [220, 0], parameters: { mode: "manual", assignments: { assignments: [{ id: "a1", name: "ping", type: "string", value: "={{ $json.body?.ping ?? '' }}" }] }, options: {} } },
      ],
      connections: { "Check Webhook": { main: [[{ node: "Echo", type: "main", index: 0 }]] } },
      settings: { executionOrder: "v1", availableInMCP: true, saveManualExecutions: true, saveDataSuccessExecution: "all", saveDataErrorExecution: "all" },
    });
    id = made.id;
    const runId = await startTestRun(mcp, client, id, { triggerNodeName: "Check Webhook", webhook: { method: "POST", body: { ping: mark } } });
    const ex = await waitForRun(client, runId);
    const echoed = JSON.stringify(ex?.data?.resultData?.runData?.Echo ?? "").includes(mark);
    say(part, ex?.status === "success" && echoed,
      ex ? `Run ${runId} ended "${ex.status}"; the Set step ${echoed ? "received the data the office sent" : "did NOT receive the data the office sent"}.` : `Run ${runId} was started, but had not finished after 30 seconds.`);
  } catch (err) {
    say(part, false, why(err));
  } finally {
    if (id) {
      try {
        const gone = await client.deleteTestWorkflow(id);
        console.log(`           Clean-up: the throwaway workflow was ${gone ? "deleted" : "already gone"}.`);
      } catch (err) {
        console.log(`           Clean-up FAILED: delete "[TEST] Office connection check" (${id}) in n8n yourself. ${why(err)}`);
      }
    }
  }
}

console.log("\nn8n MCP connection check (the token is never shown)\n");
if (!mcpTokenSet()) {
  console.log("  N8N_MCP_TOKEN is not set in .env.\n");
  console.log(`  ${MCP_TOKEN_HELP}\n`);
  process.exit(1);
}
const mcp = mcpFromEnv();
const connected = await readOnlyParts(mcp);
if (!connected) {
  console.log("\nThe office could not connect, so the other parts were not tried.\n");
  process.exit(1);
}
if (runTest) await testRunPart(mcp, n8nFromEnv());
else say("6. Start a [TEST] run without clicking Execute", null, "Not tried. It creates and deletes one throwaway [TEST] workflow in your n8n: npm run check:mcp -- --run-test");

const failed = results.filter((r) => r.ok === false).length;
console.log(failed ? `\n${failed} part${failed === 1 ? "" : "s"} failed.\n` : "\nNothing failed.\n");
process.exit(failed ? 1 : 0);
