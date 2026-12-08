import fs from "node:fs";
import path from "node:path";
import type { DB } from "./db";

/**
 * The "Can't do yet" list (the owner's rule of 2026-11-15: "when something
 * new can't be handled, add it to a 'Can't do yet' list in docs/PROGRESS.md
 * with a suggested upgrade, so we can add it next").
 *
 * The office keeps the list itself:
 *  - every limit it knows is an entry of KNOWN below, written for any app
 *    (no client, workflow or person names), with a suggested upgrade;
 *  - each time "Test and fix" meets one, it is counted (`noteCantDo`);
 *  - something nobody listed yet is added by Rosa when she reads a failed
 *    run (`noteNew`), in her own general words;
 *  - the list is written into ONE marked section of docs/PROGRESS.md
 *    (`syncCantDoFile`). Nothing outside the two markers is ever touched.
 *
 * The database is the list; the section in the file is a copy of it.
 */

export const START = "<!-- cant-do-yet:start -->";
export const END = "<!-- cant-do-yet:end -->";

interface Known {
  title: string;
  /** What happens today, in general words. */
  now: string;
  /** The suggested upgrade. */
  upgrade: string;
}

/** Every limit the office knows of. A new kind of limit is added here, with its upgrade, never only in a message. */
export const KNOWN = {
  app_trigger_faked: {
    title: "An app's trigger is not tested itself",
    now: "For a trigger that waits for an app (a new email, a new row, a new message), sample data stands in for the trigger. Every step after it runs for real, but whether the trigger fires is not proven. The owner gets one test to do by hand.",
    upgrade: "For apps where the office already has a login that can create the thing the trigger waits for (send itself an email, add a row), make that thing in a test place and wait for the trigger to fire.",
  },
  waits_for_person: {
    title: "A workflow that waits for a person is not run",
    now: "A second form page, \"send and wait for approval\" or a wait for an answer stops the run until a person acts. n8n cannot answer for a person, so the workflow is not tested at all; the owner gets one test to do by hand.",
    upgrade: "Run it up to the waiting step, read the waiting run's own resume address from n8n, answer it with sample data, and judge the rest.",
  },
  message_step_off: {
    title: "A message step is left off when no test channel was named",
    now: "A step that sends something to a person (a message, an SMS, a call, a public post, or an email from any app other than Gmail and Send Email) stays switched off in the test copy unless the owner named a test channel for that kind of step. It is told from what the step does, for any app, and reported as not tested.",
    upgrade: "For message steps that cannot be pointed at a channel (a direct message, an SMS, an email from another app), read from the step's definition which setting holds the recipient, and point it at a test recipient the owner names per job, the way Gmail already goes to the owner's own address.",
  },
  write_step_off: {
    title: "A step that writes into a real place is left off without the owner's yes",
    now: "Without the owner's yes to clearly fake [TEST] records, steps that change real data in another app stay off and are reported as not tested. Two kinds of place have a test place of their own and need no yes: a sheet (the test sheet) and one of n8n's own data tables (the job's test tables).",
    upgrade: "Offer a test copy of the place itself for other apps too (a duplicate database, list or board made for the job through the step's own login), so nothing real is written and no yes is needed.",
  },
  table_step_off: {
    title: "A Data Table step is only run in a test on the job's own test table",
    now: "In a test copy a Data Table step runs on the job's own [TEST] table, never on a real one. A step whose table the build does not declare, that picks its table with a formula, or that works on a whole table (makes, renames, empties or deletes one) stays off and is reported as not tested.",
    upgrade: "Make a test table for every table a build uses, also one it does not declare (same columns, never a row), and give a step that picks its table with a formula a test table chosen from the sample data.",
  },
  other_entry_off: {
    title: "Only one entry point of a workflow is tested",
    now: "A test copy keeps one trigger switched on and switches every other one off, with the reason written on the step, so that a test starts in one known place. A workflow with several entry points (several webhooks, or a form and a schedule) is tested through that one only; the others are reported as not tested.",
    upgrade: "Let each test case name the entry point it starts at, and keep that trigger on for the test (the copy is updated in place between tests), so every entry point is run at least once.",
  },
  missing_not_made: {
    title: "Something missing in another app is not made by the office",
    now: "The office makes one of n8n's own data tables when it does not exist and the build says exactly what it is: the build declares it, or the build's own steps name every column with its kind. A file, folder, sheet, channel or database that does not exist in another app, and a data table whose columns the build does not fully give, is not made: it goes on the owner's list once, with what is missing and the exact clicks, and the next check fills it in once it exists.",
    upgrade: "Where the kind of step itself can make the thing (its definition from n8n has a create operation), make it once through the owner's saved login in a switched-off test workflow, with the owner's yes for that job, and fill in the new ID. For a data table the build does not fully describe, have the builder declare it in one short paid pass, with the owner's yes.",
  },
  sub_workflow_off: {
    title: "A step that runs another workflow, or a command, is never run in a test",
    now: "The other workflow is a real one and may email or message real people, and a command acts on a real computer. No test copy can make that safe, so the step is switched off in every test copy and what comes after it gets no result from it. It is reported as not tested.",
    upgrade: "Make a [TEST] copy of the other workflow too, by the same safety rules, and point the step at that copy for the test.",
  },
  side_effect_messages: {
    title: "A step that reaches people as a side effect is not recognised as a message",
    now: "Some steps tell people something without \"sending a message\": a calendar event that emails its guests, a task that notifies the person it is given to. The office tells a message step from its kind (send, post, reply, a new message), so these count as ordinary writes: they run only with the owner's yes to test records, with the sample data's names.",
    upgrade: "Ask once per job, for each step that writes, whether it tells anybody; and read the step's definition for settings such as \"send updates\" or \"notify\" and switch them off in the test copy.",
  },
  http_write_off: {
    title: "A web call that changes something is never run in a test",
    now: "An HTTP step that is not a plain read (GET) is always switched off in the test copy, because the office cannot know what the address does. It is reported as not tested.",
    upgrade: "Let the owner name a test address for that step per job (a sandbox of the same service), and run the step against it.",
  },
  other_login_off: {
    title: "A step with a login the test copy cannot make safe is left off",
    now: "A step that uses a real login and could change real data, or an AI step's memory, tool or data store, is switched off in the test copy and reported as not tested.",
    upgrade: "Tell reading from writing for these too (as for ordinary steps), keep the reading ones on, and ask once per job about the writing ones.",
  },
  error_path_not_run: {
    title: "What a workflow does when a step fails is not tested",
    now: "Rosa's error cases have no sample data, because a failure cannot be caused from outside. So the branch a workflow takes when a step fails is never run by the tests.",
    upgrade: "A \"fault test\": in the [TEST] copy only, point one step at a thing that does not exist, run, and check that the workflow's own error path did what the plan says.",
  },
  error_workflow_not_run: {
    title: "The error workflow is not tested",
    now: "A job's separate error workflow is built and checked step by step, but no test makes the main workflow fail to see it run.",
    upgrade: "With the fault test above: a [TEST] copy of the error workflow, set as the copy's error handler, and a check that it ran and told the owner.",
  },
  test_without_data: {
    title: "A test case that has no sample data is not run",
    now: "A test Rosa describes only in words (for example \"the form refuses an empty field\") has nothing the office can send, so it is not run.",
    upgrade: "Have Rosa write sample data for every case that can be sent, including data that must be refused, and judge \"refused\" as the pass.",
  },
  only_errors_checked: {
    title: "Tests other than the main one pass when the run has no error",
    now: "Only the main test is judged strictly (the row must hold what was sent). The other tests pass when nothing failed; whether the outcome is right is left to the owner's eye.",
    upgrade: "Rosa names for each test the step it must end at and the values to expect there; the office compares them with the run.",
  },
  outcome_not_read_back: {
    title: "The result is read back from the app only for the test sheet",
    now: "After a test the office reads the run, and for a Google Sheets step the row in the test tab. For other apps it does not look into the app to see what really arrived.",
    upgrade: "Where the same kind of step has a \"get\" or \"search\" operation, use it through the step's login after the test to read the record back and compare.",
  },
  test_data_unfit: {
    title: "Sample data that still does not fit after one rewrite",
    now: "When a test's sample data does not fit a real run, Rosa writes it again once per go. A test that still cannot run is set aside (never passed); a main test stops the go as \"Not passed\".",
    upgrade: "Let Rosa read the real place first (which records exist, which IDs are taken) and build the sample data from that, instead of rewriting blind.",
  },
  fixes_exhausted: {
    title: "A test still fails after three fixes",
    now: "After three fixes of the same test the loop stops and shows everything that was tried. The owner then gives Kai an instruction, or fixes it in n8n.",
    upgrade: "Before stopping, hand the three tries to Lena for a second opinion on whether the plan itself is wrong (a redesign) rather than the build.",
  },
  run_not_read: {
    title: "A test run could not be read",
    now: "n8n started the run but the office found no result to read (the run was not saved, or took too long). The go stops; nothing can be diagnosed.",
    upgrade: "Wait longer for slow workflows (told from the plan), and read a running or waiting run's progress instead of only a finished one.",
  },
  single_run_only: {
    title: "A scheduled or manual workflow gets one plain run",
    now: "A workflow that starts by itself (a schedule) or by a click takes no data, so the office starts it once. Rosa's other cases (an empty day, a bad record) cannot be fed to it.",
    upgrade: "Let Rosa prepare the place the workflow reads from (test records for each case) before each run.",
  },
  no_definition: {
    title: "n8n gave no exact definition for a kind of step",
    now: "For some kinds or versions of step n8n has no definition the office can read. Then that step's setting names and the real names it points at cannot be checked; the report says so.",
    upgrade: "Fall back to the definition of the nearest version n8n does have, marked as \"nearest, not exact\", instead of checking nothing.",
  },
  kind_not_known: {
    title: "The kind of a step made by hand in n8n could not be worked out",
    now: "n8n does not store a setting that is left at its default, so a step made or saved in n8n's editor often does not say which kind of step it is. The office works it out from the step's other settings when exactly one kind fits. When several fit, its definition, its setting names and what it points at are not checked.",
    upgrade: "Ask n8n for each step type's default kind (its node description holds it), or check the step against every kind that fits and report only what holds for all of them.",
  },
  no_column_list: {
    title: "The columns of a table could not be read for a kind of step",
    now: "n8n offers no one way to ask for a mapper's columns. Where a step type has no column list in any of its operations, mapped columns are not compared with the real ones.",
    upgrade: "Use the step type's own \"get rows\" operation through the login to read one row and take the column names from it.",
  },
  list_only_in_editor: {
    title: "A list that n8n shows only inside its editor cannot be read",
    now: "A step that takes no login (one of n8n's own steps) has no account the office could ask through. The office reads the names and the columns of n8n's own data tables itself; any other list of such a step is filled in only inside n8n's editor, so a value picked from it is not compared with the real list. The check says so under \"Could not be checked\".",
    upgrade: "Run such a step once in the job's [TEST] copy, on the job's own test table, and read n8n's own answer when a picked value is refused; or ask for the list itself as soon as n8n's access for agents offers lists for steps without a login.",
  },
  rate_limited: {
    title: "n8n answered \"too many requests\"",
    now: "Many questions in a row make n8n refuse for a while. When a test cannot be started for that reason the loop waits and starts it again (twice, then it stops). A check of a step does not wait: what was not read is listed under \"Could not be checked\".",
    upgrade: "Space the questions of a check out as well, and ask the refused ones once more after a pause before reporting them as not checked.",
  },
  value_from_formula: {
    title: "A value worked out by a longer formula is not looked up",
    now: "When a step takes its channel, sheet or table from one plain field of the data, the investigation looks that value up. A value built by a longer formula, and fields read inside a Code step, are not.",
    upgrade: "Read the settings as n8n resolved them in the run where n8n records them, or work out simple formulas (joins, defaults) from the run's data.",
  },
  account_not_named: {
    title: "The office cannot name the account behind a login",
    now: "n8n does not say which account or workspace a saved login is connected to. The office shows what the login can see and concludes from that.",
    upgrade: "Where an app offers a \"who am I\" call in its n8n step, use it through the login and show the account's name beside the login.",
  },
  hana_fix_trigger: {
    title: "Hana's \"Fix it for me\" and the hand test card need a Webhook or Manual trigger",
    now: "Hana can only prove a fix, and the \"Test run in n8n\" card can only run, on a workflow that starts with a Webhook or Manual trigger. For others Hana teaches instead. (The owner's decision of 2026-11-15: keep it so for now.)",
    upgrade: "Let both start any trigger the way \"Test and fix\" does (a form, a chat, a schedule, sample data for an app's trigger).",
  },
  hana_table_steps_off: {
    title: "Hana cannot prove a fix on a step that uses one of n8n's own data tables",
    now: "In the test copy Hana makes to prove a fix, every Data Table step is switched off, so a test never reads or writes a real table. When the failing step is one of them, Hana teaches instead of fixing.",
    upgrade: "Give Hana's test copy its own [TEST] tables, made with the same columns as the real ones (columns only, never a row), the way a job's test copy has them.",
  },
  hana_settings_only: {
    title: "Hana can change a step's settings, not the shape of a workflow",
    now: "A fix by Hana is a change to settings, or switching a step back on. Adding, removing or re-wiring steps is a redesign, which becomes a new job.",
    upgrade: "For a workflow the office built, hand Hana's redesign note to \"Fix or change this job\", so Kai changes the build and the tests prove it.",
  },
  not_office_built: {
    title: "A workflow the office did not build has no \"Test and fix\"",
    now: "The loop works on a job: a brief, a plan, a build and a test plan. A workflow made by hand in n8n has none of these, so only Hana's single fixes apply to it.",
    upgrade: "\"Adopt a workflow\": read it from n8n, have Lena describe it as a plan and Rosa write tests for it, and keep it as a job from then on.",
  },
  documents_not_redone: {
    title: "A change to a finished job does not update its documents",
    now: "\"Fix or change this job\" reruns Kai and Rosa only. The security review, the guides and the proposal may describe the old build. They are also written before the workflow is saved to n8n, so a guide may still tell the owner to make a data table or to choose a login that the office has since made or chosen; the list on Kai's card and in you-must-do-this.md is the one that is up to date.",
    upgrade: "After a change that passed its tests, offer \"Update the documents too\" (Omar, Priya; Leo only when the price tier changes). After a save to n8n, add a short dated note to the job's package saying what the office made and filled in, without running an agent again.",
  },
  restore_deleted_job: {
    title: "A deleted job cannot be brought back with a button",
    now: "A delete keeps a full backup (the database, the folder, each workflow as a file) and a text file with the steps, but putting the job back is done by hand.",
    upgrade: "A \"Restore\" in Settings that lists the backups and puts a job's rows and folder back, and unarchives its workflows on request.",
  },
  finish_list_coarse: {
    title: "The finish line names every step as changed after a hand edit",
    now: "\"What applying would change\" compares the tested build with the real workflow as it is in n8n. After the owner changed it by hand, every step differs a little, so the list does not show the one real change.",
    upgrade: "Also compare with the last build the office applied or pushed, and list those differences first.",
  },
  never_tried: {
    title: "Never tried: files and attachments, loops over many items",
    now: "No job so far carried a file or looped over many items in a test. How the test copy and the judging behave there is not known.",
    upgrade: "One throwaway workflow of each kind through `npm run check:triggers`-style checks, then rules for what was found.",
  },
  unexpected_stop: {
    title: "The loop stopped with an error it has no rule for",
    now: "Something failed that the loop does not know how to name. The go ends as \"Stopped\" with the raw message.",
    upgrade: "Each such message gets its own rule: what it means, and whether Kai, the owner or a retry settles it.",
  },
} satisfies Record<string, Known>;

export type CantDoKind = keyof typeof KNOWN;

export interface CantDoRow {
  kind: string;
  title: string;
  now_text: string;
  upgrade: string;
  seen_count: number;
  first_seen: string | null;
  last_seen: string | null;
  /** Kinds of step or trigger it was met with, comma-separated (never a client's or a workflow's name). */
  seen_with: string;
  /** "office": a known limit. "rosa": added by Rosa from a real run. */
  source: string;
}

const prepared = new WeakSet<DB>();
/** The list's table, with every known limit in it. */
function ready(db: DB): DB {
  if (prepared.has(db)) return db;
  db.exec(`CREATE TABLE IF NOT EXISTS cant_do (
    kind        TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    now_text    TEXT NOT NULL,
    upgrade     TEXT NOT NULL,
    seen_count  INTEGER NOT NULL DEFAULT 0,
    first_seen  TEXT,
    last_seen   TEXT,
    seen_with   TEXT NOT NULL DEFAULT '',
    source      TEXT NOT NULL DEFAULT 'office'
  )`);
  const put = db.prepare(
    `INSERT INTO cant_do (kind, title, now_text, upgrade) VALUES (@kind, @title, @now, @upgrade)
     ON CONFLICT(kind) DO UPDATE SET title = excluded.title, now_text = excluded.now_text, upgrade = excluded.upgrade`,
  );
  db.transaction(() => {
    for (const [kind, k] of Object.entries(KNOWN)) put.run({ kind, title: k.title, now: k.now, upgrade: k.upgrade });
  })();
  prepared.add(db);
  return db;
}

/** "n8n-nodes-base.googleSheets" -> "googleSheets": the kind of step, which is never a client's name. */
export const stepKind = (type: string | null | undefined): string => (type ? (type.split(".").pop() ?? type).replace(/[^\w-]/g, "").slice(0, 40) : "");

function bump(db: DB, kind: string, withKind: string, at: string): void {
  const row = db.prepare("SELECT seen_with FROM cant_do WHERE kind = ?").get(kind) as { seen_with: string } | undefined;
  if (!row) return;
  const seen = row.seen_with ? row.seen_with.split(", ") : [];
  if (withKind && !seen.includes(withKind) && seen.length < 12) seen.push(withKind);
  db.prepare("UPDATE cant_do SET seen_count = seen_count + 1, first_seen = COALESCE(first_seen, ?), last_seen = ?, seen_with = ? WHERE kind = ?").run(at, at, seen.join(", "), kind);
}

/** Counts one meeting with a known limit. `withType`: the kind of step or trigger it was met with. Never throws. */
export function noteCantDo(db: DB, kind: CantDoKind, withType?: string | null, now: Date = new Date()): string | null {
  try {
    bump(ready(db), kind, stepKind(withType), now.toISOString());
    return KNOWN[kind].title;
  } catch {
    return null;
  }
}

/** Which known limits a check's "could not be checked" lines are about. */
export function kindsOfNotChecked(lines: string[]): CantDoKind[] {
  const kinds = new Set<CantDoKind>();
  for (const l of lines) {
    if (/gave no exact definition/.test(l)) kinds.add("no_definition");
    if (/offers no list of this step's columns/.test(l)) kinds.add("no_column_list");
    if (/shows this list only inside its editor/.test(l)) kinds.add("list_only_in_editor");
    if (/\b429\b|too many requests|rate.?limit/i.test(l)) kinds.add("rate_limited");
    if (/takes its value from a formula/.test(l)) kinds.add("value_from_formula");
    if (/does not say which kind of step it is/.test(l)) kinds.add("kind_not_known");
  }
  return [...kinds];
}

const tidy = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/**
 * Something no entry covers yet, in Rosa's own general words. The same
 * thing said again (the same first words) is counted, not listed twice.
 */
export function noteNew(db: DB, item: { title: string; now: string; upgrade: string }, withType?: string | null, now: Date = new Date()): string | null {
  try {
    const title = tidy(item.title, 120);
    const text = tidy(item.now, 500);
    const upgrade = tidy(item.upgrade, 500);
    if (title.length < 8 || text.length < 15 || upgrade.length < 15) return null;
    const kind = `new-${slug(title)}`;
    ready(db).prepare("INSERT OR IGNORE INTO cant_do (kind, title, now_text, upgrade, source) VALUES (?, ?, ?, ?, 'rosa')").run(kind, title, text, upgrade);
    bump(db, kind, stepKind(withType), now.toISOString());
    return title;
  } catch {
    return null;
  }
}

export function listCantDo(db: DB): CantDoRow[] {
  return ready(db).prepare("SELECT * FROM cant_do ORDER BY seen_count DESC, last_seen DESC, rowid ASC").all() as CantDoRow[];
}

const day = (iso: string | null): string => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", year: "numeric" }).format(d);
};

/** The list as the text between the two markers. The same list always gives the same text. */
export function renderCantDo(rows: CantDoRow[]): string {
  const entry = (r: CantDoRow, n: number) =>
    [
      `${n}. **${r.title}**${r.seen_count > 0 ? ` (met ${r.seen_count} time${r.seen_count === 1 ? "" : "s"}, last on ${day(r.last_seen)}${r.seen_with ? `; with: ${r.seen_with}` : ""})` : ""}${r.source === "rosa" ? " [added by Rosa from a real run]" : ""}`,
      `   - Today: ${r.now_text}`,
      `   - Suggested upgrade: ${r.upgrade}`,
    ].join("\n");
  const met = rows.filter((r) => r.seen_count > 0);
  const known = rows.filter((r) => r.seen_count === 0);
  return [
    "_The office keeps this list itself. Each time \"Test and fix\" meets something it cannot handle, it is counted here; something new is added with a suggested upgrade. Do not edit between the two markers: the office rewrites this part. To see it fresh: `npm run cant-do`._",
    "",
    "#### Met in real jobs",
    met.length ? met.map((r, i) => entry(r, i + 1)).join("\n") : "_Nothing yet._",
    "",
    "#### Known limits, not met in a job yet",
    known.length ? known.map((r, i) => entry(r, met.length + i + 1)).join("\n") : "_None._",
  ].join("\n");
}

/** Where the list is written. Tests never write the project's own file unless they name one. */
export function cantDoFile(env: Record<string, string | undefined> = process.env): string | null {
  if (env.CANT_DO_FILE !== undefined) return env.CANT_DO_FILE || null;
  return env.VITEST ? null : path.join(process.cwd(), "docs", "PROGRESS.md");
}

/**
 * Writes the list into its one marked section of the file. Only the text
 * between the two markers is replaced; a file without both markers (or with
 * them in the wrong order, or twice) is left exactly as it is. Never throws.
 */
export function syncCantDoFile(db: DB, file: string | null = cantDoFile()): "written" | "same" | "no_file" | "no_markers" | "failed" {
  if (!file) return "no_file";
  try {
    if (!fs.existsSync(file)) return "no_file";
    const text = fs.readFileSync(file, "utf8");
    const a = text.indexOf(START);
    const b = text.indexOf(END);
    if (a < 0 || b < a || text.indexOf(START, a + 1) >= 0 || text.indexOf(END, b + 1) >= 0) return "no_markers";
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const next = `${text.slice(0, a + START.length)}${eol}${renderCantDo(listCantDo(db)).replace(/\n/g, eol)}${eol}${text.slice(b)}`;
    if (next === text) return "same";
    // Written beside the file first, then moved over it: a stop in the middle never leaves half a file.
    const tmp = `${file}.cant-do.tmp`;
    fs.writeFileSync(tmp, next, "utf8");
    fs.renameSync(tmp, file);
    return "written";
  } catch {
    return "failed";
  }
}
