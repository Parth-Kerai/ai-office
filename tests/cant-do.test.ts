import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { END, KNOWN, START, cantDoFile, listCantDo, noteCantDo, noteNew, renderCantDo, stepKind, syncCantDoFile } from "@/lib/cant-do";
import { openDb } from "@/lib/db";

/**
 * The "Can't do yet" list (the owner's rule of 2026-11-15): what the office
 * cannot handle is counted, something new is added with a suggested upgrade,
 * and the office keeps the list itself in ONE marked section of
 * docs/PROGRESS.md.
 */

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-cantdo-"));
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const AT = new Date("2026-11-15T08:00:00.000Z");
const doc = (body: string, eol = "\n") => ["# Progress", "", "Something before.", "", "## Can't do yet", START, body, END, "", "## Next", "Something after."].join(eol);

describe("Can't do yet: the list itself", () => {
  it("every known limit says what happens today and suggests an upgrade, in words that fit any app", () => {
    const entries = Object.entries(KNOWN);
    expect(entries.length).toBeGreaterThan(20);
    for (const [kind, k] of entries) {
      expect(k.title.length, kind).toBeGreaterThan(10);
      expect(k.now.length, kind).toBeGreaterThan(40);
      expect(k.upgrade.length, kind).toBeGreaterThan(30);
      // No client, job or person: the list is about kinds of things.
      expect(`${k.title} ${k.now} ${k.upgrade}`, kind).not.toMatch(/Sunrise|BrightPath|Dental|Parth/i);
    }
    // The owner's decision of 2026-11-15 is on it.
    expect(KNOWN.hana_fix_trigger.title).toContain("need a Webhook or Manual trigger");
    expect(KNOWN.hana_fix_trigger.upgrade).toContain("start any trigger the way \"Test and fix\" does");
  });

  it("starts with every known limit, none of them met", () => {
    const rows = listCantDo(openDb(":memory:"));
    expect(rows.map((r) => r.kind).sort()).toEqual(Object.keys(KNOWN).sort());
    expect(rows.every((r) => r.seen_count === 0 && r.last_seen === null && r.source === "office")).toBe(true);
  });

  it("counts each meeting, remembers the kinds of step it was met with, and never a name", () => {
    const db = openDb(":memory:");
    expect(noteCantDo(db, "app_trigger_faked", "n8n-nodes-base.gmailTrigger", AT)).toBe("An app's trigger is not tested itself");
    noteCantDo(db, "app_trigger_faked", "n8n-nodes-base.gmailTrigger", new Date("2026-11-16T08:00:00.000Z"));
    noteCantDo(db, "app_trigger_faked", "n8n-nodes-base.clickUpTrigger", new Date("2026-11-17T08:00:00.000Z"));
    noteCantDo(db, "error_path_not_run", undefined, AT);
    const rows = listCantDo(db);
    expect(rows[0]).toMatchObject({ kind: "app_trigger_faked", seen_count: 3, first_seen: "2026-11-15T08:00:00.000Z", last_seen: "2026-11-17T08:00:00.000Z", seen_with: "gmailTrigger, clickUpTrigger" });
    expect(rows[1]).toMatchObject({ kind: "error_path_not_run", seen_count: 1, seen_with: "" });
    expect(stepKind("@n8n/n8n-nodes-langchain.chatTrigger")).toBe("chatTrigger");
    expect(stepKind("Sunrise Cafe: enquiries")).toBe("SunriseCafeenquiries"); // even a wrong value cannot carry a sentence
    // A broken database never stops a go.
    const closed = openDb(":memory:");
    closed.close();
    expect(noteCantDo(closed, "rate_limited")).toBeNull();
  });

  it("adds something new in Rosa's own general words, with her suggested upgrade, and counts it when it comes again", () => {
    const db = openDb(":memory:");
    const item = { title: "A step that makes a PDF cannot be judged", now: "The run ends without an error, but the office cannot open the file to see whether it holds the right text.", upgrade: "Read the text out of the file after the run and compare it with what the test expects." };
    expect(noteNew(db, item, "n8n-nodes-base.html", AT)).toBe("A step that makes a PDF cannot be judged");
    noteNew(db, { ...item, now: "Said a little differently the second time, but it is the same thing." }, "n8n-nodes-base.convertToFile", AT);
    const mine = listCantDo(db).filter((r) => r.source === "rosa");
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ seen_count: 2, seen_with: "html, convertToFile", upgrade: item.upgrade });
    expect(mine[0].now_text).toBe(item.now); // the first wording is kept
    // Too little to be of use: not listed.
    expect(noteNew(db, { title: "Hm", now: "x", upgrade: "y" })).toBeNull();
    expect(listCantDo(db).filter((r) => r.source === "rosa")).toHaveLength(1);
  });

  it("shows what was met first, with how often and with what, then the known limits", () => {
    const db = openDb(":memory:");
    noteCantDo(db, "waits_for_person", "n8n-nodes-base.form", AT);
    noteNew(db, { title: "A step that makes a PDF cannot be judged", now: "The office cannot open the file to see what it holds.", upgrade: "Read the text out of the file and compare it." }, "n8n-nodes-base.html", AT);
    const text = renderCantDo(listCantDo(db));
    expect(text).toContain("#### Met in real jobs\n1. **A workflow that waits for a person is not run** (met 1 time, last on 15 Nov 2026; with: form)");
    expect(text).toContain("2. **A step that makes a PDF cannot be judged** (met 1 time, last on 15 Nov 2026; with: html) [added by Rosa from a real run]");
    expect(text).toContain("   - Suggested upgrade: Run it up to the waiting step");
    expect(text.indexOf("#### Known limits, not met in a job yet")).toBeGreaterThan(text.indexOf("A step that makes a PDF"));
    expect(text).toContain("3. **");
    expect(renderCantDo(listCantDo(db))).toBe(text); // the same list always gives the same text
  });
});

describe("Can't do yet: the one marked section of docs/PROGRESS.md", () => {
  it("rewrites only what is between the two markers, and nothing when nothing changed", () => {
    const db = openDb(":memory:");
    const file = path.join(tmp, "progress.md");
    fs.writeFileSync(file, doc("old text"), "utf8");
    expect(syncCantDoFile(db, file)).toBe("written");
    const after = fs.readFileSync(file, "utf8");
    expect(after.startsWith("# Progress\n\nSomething before.\n\n## Can't do yet\n" + START + "\n")).toBe(true);
    expect(after.endsWith("\n" + END + "\n\n## Next\nSomething after.")).toBe(true);
    expect(after).not.toContain("old text");
    expect(after).toContain("**An app's trigger is not tested itself**");
    expect(fs.readdirSync(tmp).filter((f) => f.includes(".tmp"))).toEqual([]);

    const stamp = fs.statSync(file).mtimeMs;
    expect(syncCantDoFile(db, file)).toBe("same");
    expect(fs.statSync(file).mtimeMs).toBe(stamp);
    noteCantDo(db, "rate_limited", undefined, AT);
    expect(syncCantDoFile(db, file)).toBe("written");
    expect(fs.readFileSync(file, "utf8")).toContain("(met 1 time, last on 15 Nov 2026)");
  });

  it("keeps the file's own line endings", () => {
    const file = path.join(tmp, "crlf.md");
    fs.writeFileSync(file, doc("old", "\r\n"), "utf8");
    expect(syncCantDoFile(openDb(":memory:"), file)).toBe("written");
    const text = fs.readFileSync(file, "utf8");
    expect(text.replace(/\r\n/g, "")).not.toContain("\n"); // every line still ends the Windows way
    expect(text.endsWith("## Next\r\nSomething after.")).toBe(true);
  });

  it("leaves a file alone that has no such section, a broken one, or two of them", () => {
    const db = openDb(":memory:");
    const cases: Array<[string, string]> = [
      ["none.md", "# Progress\n\nNo list here.\n"],
      ["half.md", `# Progress\n${START}\nno end marker\n`],
      ["backwards.md", `# Progress\n${END}\ntext\n${START}\n`],
      ["twice.md", `${doc("one")}\n${doc("two")}`],
    ];
    for (const [name, text] of cases) {
      const file = path.join(tmp, name);
      fs.writeFileSync(file, text, "utf8");
      expect(syncCantDoFile(db, file), name).toBe("no_markers");
      expect(fs.readFileSync(file, "utf8"), name).toBe(text);
    }
    expect(syncCantDoFile(db, path.join(tmp, "missing.md"))).toBe("no_file");
    expect(syncCantDoFile(db, null)).toBe("no_file");
  });

  it("is the project's docs/PROGRESS.md, but never from a test unless the test names a file", () => {
    expect(cantDoFile({})).toBe(path.join(process.cwd(), "docs", "PROGRESS.md"));
    expect(cantDoFile({ VITEST: "true" })).toBeNull();
    expect(cantDoFile({ VITEST: "true", CANT_DO_FILE: "x.md" })).toBe("x.md");
    expect(cantDoFile({ CANT_DO_FILE: "" })).toBeNull(); // switched off on purpose
    expect(cantDoFile()).toBeNull(); // this very test run
    // The real file has exactly one such section.
    const real = fs.readFileSync(path.join(process.cwd(), "docs", "PROGRESS.md"), "utf8");
    expect(real.split(START).length - 1).toBe(1);
    expect(real.split(END).length - 1).toBe(1);
    expect(real.indexOf(START)).toBeLessThan(real.indexOf(END));
  });
});
