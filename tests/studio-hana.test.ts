import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chooseOfficeView, parseOfficeViewPref, startsIn3d, whenSlow, type DeviceCaps } from "@/lib/office-view";
import {
  OTHER_CLIENT, checkNote, closedLabel, diffCell, diffPath, kindLabel, matchesFilter, ownerLine, recheckNote, stepLine, stepSpeech, summaryLine, toneOf, watchingLine,
} from "@/lib/studio/hana";

const src = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
const addresses = (text: string) => [...new Set([...text.matchAll(/[`"](\/api\/[^`"]*)[`"]/g)].map((m) => m[1].replace(/\$\{[^}]+\}/g, "*")))].sort();

describe("3D office: the words on Hana's cards (the 2D office's words)", () => {
  it("names the kind of problem, and falls back to n8n's own word for a new kind", () => {
    expect(kindLabel("failed")).toBe("Failed run");
    expect(kindLabel("ai_http")).toBe("AI by HTTP Request");
    expect(kindLabel("something_new")).toBe("something_new");
  });
  it("red is a failure, blue is advice, everything else a warning", () => {
    expect([toneOf("red"), toneOf("blue"), toneOf("amber"), toneOf("")]).toEqual(["red", "blue", "amber", "amber"]);
  });
  it("says why a card is closed", () => {
    expect(closedLabel("fixed_by_hana", "resolved")).toBe("fixed by Hana");
    expect(closedLabel("taught", "resolved")).toBe("fixed by you");
    expect(closedLabel("removed", "resolved")).toBe("workflow no longer in n8n");
    expect(closedLabel("recovered", "resolved")).toBe("closed by itself");
    expect(closedLabel(null, "ignored")).toBe("ignored");
  });
  it("says whose workflow it is", () => {
    expect(ownerLine({ client: null, job: null })).toBe("Not built by the office");
    expect(ownerLine({ client: { name: "Calm Yoga" }, job: { title: "Bookings", part: "main" } })).toBe("Calm Yoga · Bookings");
    expect(ownerLine({ client: { name: "Calm Yoga" }, job: { title: "Bookings", part: "error_workflow" } })).toBe("Calm Yoga · Bookings (its error workflow)");
  });
  it("names the step, and the real cause when the run ended somewhere else", () => {
    expect(stepLine({ node: null, context: null })).toBeNull();
    expect(stepLine({ node: "Send email", context: null })).toBe("Step: Send email");
    expect(stepLine({ node: "Read sheet", context: { endedAt: "Stop and Error", service: "Google Sheets" } })).toBe("Real cause: Read sheet · the run ended at: Stop and Error · Google Sheets");
    expect(stepLine({ node: "Send email", context: { endedAt: "Send email" } })).toBe("Step: Send email");
  });
  it("shows a fix line by line: what the value was and what it becomes", () => {
    const line = { path: "parameters.sendTo", before: "={{ $json.email }}", after: "={{ $json.body.email }}" };
    expect([diffCell(line, "before"), diffCell(line, "after"), diffPath(line.path)]).toEqual(["={{ $json.email }}", "={{ $json.body.email }}", "sendTo"]);
    expect(diffCell({ path: "parameters.options", before: null, after: { retry: 3 } }, "before")).toBe("(not set)");
    expect(diffCell({ path: "parameters.options", before: null, after: { retry: 3 } }, "after")).toBe('{"retry":3}');
    // the one change that is not a setting: switching a switched-off step back on
    const on = { path: "switchedOn", before: false, after: true };
    expect([diffCell(on, "before"), diffCell(on, "after"), diffPath(on.path)]).toEqual(["switched off", "switched on", "switched on or off"]);
  });
  it("sums up a check in one sentence", () => {
    expect(checkNote({ ok: true, workflows: 6, liveWorkflows: 2, testWorkflows: 1, officeWorkflows: 1, clients: 1, created: 1, advice: 0, recovered: 0 }))
      .toBe("Checked 6 workflows (2 switched on, 1 [TEST] copies; 1 built here for 1 client): 1 new problem, 0 new advice, 0 recovered.");
    expect(checkNote({ ok: true, workflows: 6, liveWorkflows: 2, officeWorkflows: 3, clients: 2, created: 2, recovered: 1, behind: 2 }))
      .toBe("Checked 6 workflows (2 switched on, 0 [TEST] copies; 3 built here for 2 clients): 2 new problems, 0 new advice, 1 recovered. 2 older failed runs still to read: they are read at the next checks.");
    expect(checkNote({ ok: false, error: "n8n did not answer" })).toBe("Check failed: n8n did not answer");
  });
  it("sums up for Sam", () => {
    expect(summaryLine(0, { red: 0, amber: 0 })).toBe("No open problems.");
    expect(summaryLine(3, { red: 1, amber: 2 })).toBe("3 open problems: 1 failure, 2 warnings.");
    expect(watchingLine({ officeWorkflows: 1, clients: 1 })).toBe("Watching 1 workflow built here for 1 client, plus the others in your n8n.");
  });
  it("reads a step aloud in order, and reports what “Did it work?” found", () => {
    expect(stepSpeech({ title: "Open the step", where: "n8n", change: "Click it", why: "It stopped here" }, 1)).toBe("Step 2. Open the step. n8n. Click it. It stopped here");
    expect(recheckNote({ state: "fixed", detail: "The newest run was clean." })).toBe("✓ It worked. The newest run was clean. Hana saved this as a lesson.");
    expect(recheckNote({ state: "still_failing", detail: "The newest run failed again." })).toBe("The newest run failed again.");
  });
});

describe("3D office: Hana's filters", () => {
  const office = { client: { id: "c1" }, job: { id: "j1" } };
  const other = { client: null, job: null };
  it("with no filter everything is shown", () => {
    expect([matchesFilter(office, "", ""), matchesFilter(other, "", "")]).toEqual([true, true]);
  });
  it("one client, or the workflows the office did not build", () => {
    expect([matchesFilter(office, "c1", ""), matchesFilter(office, "c2", ""), matchesFilter(other, "c1", "")]).toEqual([true, false, false]);
    expect([matchesFilter(other, OTHER_CLIENT, ""), matchesFilter(office, OTHER_CLIENT, "")]).toEqual([true, false]);
  });
  it("then one of that client's jobs", () => {
    expect([matchesFilter(office, "c1", "j1"), matchesFilter(office, "c1", "j2")]).toEqual([true, false]);
  });
});

// The owner's rule for all 3D work, and Hana's own safety rules.
describe("3D office: Hana's and the settings' buttons use the office's own addresses, unchanged", () => {
  const hana = src("components/studio/HanaWork.tsx");
  const settings = src("components/studio/SettingsPanel.tsx");

  it("Hana's panel calls only the addresses the 2D office's Hana panel calls", () => {
    expect(addresses(hana)).toEqual(["/api/hana/check", "/api/hana/handoffs/*", "/api/hana/issues/*/*"]);
    const twoD = addresses(src("components/HanaPanel.tsx") + src("components/AgentPanel.tsx"));
    for (const a of addresses(hana)) expect(twoD, `${a} is not used by the 2D office`).toContain(a);
  });
  it("sends the same data: an action name in the address, and the same two task requests", () => {
    expect(hana).toContain("body: JSON.stringify(body ?? {})");
    expect(hana).toContain("JSON.stringify({ startRedesignJob: true })");
    expect(hana).toContain("JSON.stringify({ done: true })");
    expect(hana).toContain('fetch("/api/hana/check", { method: "POST" })');
    // every action the 2D panel can ask for, and no other
    const actions = (text: string) => [...new Set([...text.matchAll(/run\("([a-z-]+)"/g)].map((m) => m[1]))].sort();
    expect(actions(hana)).toEqual(actions(src("components/HanaPanel.tsx")));
    expect(actions(hana)).toEqual(["approve", "diagnose", "fix", "ignore", "raise-cap", "recheck", "reopen", "rollback", "teach", "test"]);
  });
  it("the two actions that change a real workflow ask first, every time", () => {
    for (const action of ["approve", "rollback"]) {
      const at = hana.indexOf(`if (action === "${action}") {`);
      expect(at, `${action} must go through a question`).toBeGreaterThan(-1);
      expect(hana.slice(at, at + 420)).toContain("return onConfirm(");
    }
    // nothing sends a request except `send`, and `send` is only reached through `run` or a "yes"
    expect(hana.match(/await call\(/g)).toHaveLength(1);
  });
  it("Approve stays switched off until the office says the test passed", () => {
    expect(hana).toContain("disabled={busy !== null || !fix.canApprove}");
  });
  it("has no way to switch a workflow on, to publish or to delete one", () => {
    for (const file of [hana, settings]) expect(file).not.toMatch(/activate|publish|delete/i);
  });
  it("the settings call only the addresses the 2D office's Settings page calls", () => {
    expect(addresses(settings)).toEqual(["/api/n8n/import", "/api/n8n/test", "/api/n8n/workflows", "/api/settings/job-cap", "/api/settings/test-keys"]);
    const twoD = addresses(src("components/SettingsClient.tsx") + src("components/ExamplesSection.tsx"));
    for (const a of addresses(settings)) expect(twoD).toContain(a);
  });
  it("the settings never receive a key's value: only whether it is set", () => {
    const page = src("app/preview/office/page.tsx");
    expect(page).toContain("keyStatus(process.env)");
    expect(page).not.toMatch(/process\.env\.[A-Z_]+/); // no single variable is read by the page itself
    expect(settings).not.toMatch(/process\.env/);
    expect(settings).toContain("Values are never shown here");
  });
  it("the new files never reach into the agents, the pipeline, Hana's own code or the n8n client", () => {
    for (const file of ["components/studio/HanaWork.tsx", "components/studio/SettingsPanel.tsx", "components/studio/OfficeViewGate.tsx", "lib/studio/hana.ts", "components/studio/AgentCard.tsx", "components/studio/StudioPreview.tsx"]) {
      const text = src(file);
      // `import type` lines bring no code with them: they only describe the shape of what the office's address answers
      const code = text.split("\n").filter((l) => !l.startsWith("import type ")).join("\n");
      const imports = [...code.matchAll(/from "(@\/lib\/[^"]+)"/g)].map((m) => m[1]);
      for (const from of imports) expect(from, `${file} imports ${from}`).toMatch(/^@\/lib\/(studio\/|job-state$|voice$|office-view$)/);
      const types = [...text.matchAll(/^import type .* from "(@\/lib\/[^"]+)"/gm)].map((m) => m[1]);
      for (const from of types) expect(from, `${file} takes types from ${from}`).toMatch(/^@\/lib\/(studio\/|hana\/service$|office-view$)/);
    }
  });
});

describe("Office view: which office the app opens in", () => {
  const good: DeviceCaps = { webgl: true, softwareRenderer: false, cores: 8, memoryGb: 8 };
  it("the classic 2D office is the default, and with it the start page never moves", () => {
    expect(parseOfficeViewPref(null)).toBe("2d");
    expect(startsIn3d("2d", good)).toBe(false);
    expect(startsIn3d(parseOfficeViewPref("anything else"), good)).toBe(false);
  });
  it("with 3D or Automatic chosen, the start page opens the 3D office on a computer that can show it", () => {
    expect(startsIn3d("3d", good)).toBe(true);
    expect(startsIn3d("auto", good)).toBe(true);
  });
  it("/?view=2d always shows the 2D office: that is the 3D office's way back", () => {
    expect(startsIn3d("3d", good, { askedFor2d: true })).toBe(false);
    expect(startsIn3d("auto", good, { askedFor2d: true })).toBe(false);
  });
  it("without WebGL, or after the 3D office failed in this tab, the 2D office is used whatever was chosen", () => {
    expect(startsIn3d("3d", { ...good, webgl: false })).toBe(false);
    expect(startsIn3d("3d", good, { failed: "The graphics card stopped the 3D view." })).toBe(false);
    expect(startsIn3d("auto", good, { failed: "x" })).toBe(false);
  });
  it("Automatic stays in 2D on a slow computer, and after 3D ran slowly in this tab; a firm 3D choice does not", () => {
    expect(startsIn3d("auto", { ...good, softwareRenderer: true })).toBe(false);
    expect(startsIn3d("auto", good, { slowThisSession: true })).toBe(false);
    expect(startsIn3d("3d", good, { slowThisSession: true })).toBe(true);
    expect(chooseOfficeView("auto", good, { slowThisSession: true }).fallbackReason).toMatch(/slowly/);
  });
  it("when the 3D office runs slowly: Automatic switches by itself, the other choices ask", () => {
    expect([whenSlow("auto"), whenSlow("3d"), whenSlow("2d")]).toEqual(["switch", "ask", "ask"]);
  });
  it("the start page has the gate and nothing else new", () => {
    const page = src("app/page.tsx");
    expect(page).toContain("<OfficeViewGate />");
    expect(page).toContain("<OfficeApp clients={clients} runs={runs} />");
    // the gate reads the choice first and leaves at once when it is 2D
    const gate = src("components/studio/OfficeViewGate.tsx");
    expect(gate).toContain('if (pref === "2d") return;');
    expect(addresses(gate)).toEqual([]);
  });
});
