import type { DB } from "../db";
import { addLessonOnce, ready } from "../hana/store";

/**
 * The lessons the office knows by heart (the owner's request of 2026-12-08:
 * "Save this as a general lesson for Hana").
 *
 * A build reached n8n with empty settings: Data Table steps without a table,
 * a step without its file, steps without a login, most entry points switched
 * off, and a secret the owner had to type. Each cause is one lesson here, in
 * words for ANY workflow that uses that kind of step: no step, workflow,
 * client or person names (tests/known-lessons.test.ts checks it).
 *
 * They are kept in Hana's list (`hana_lessons`) like every other lesson,
 * tagged by kind of error and kind of step, so Kai reads them before a build
 * that uses such a step, Rosa before her review, and Hana when she looks at a
 * problem of that kind. `npm run lessons` writes them; a lesson that is
 * already there is not saved twice.
 *
 * A lesson of the office's own check is still saved the moment the check
 * meets its cause (`lesson` on a finding, lib/handover/check.ts). The list
 * below is only what was learned without the check being there to see it.
 */
export interface KnownLesson {
  /** The kind of error: one of Hana's categories, or one of the check's own tags. */
  errorType: string;
  /**
   * The kind of step the lesson was learned on (as n8n names it): Kai and Rosa read it for a workflow that uses such a
   * step. Null for a lesson about the office's own test copies, which a builder can do nothing about: only Hana shows it,
   * on any problem of that kind of error.
   */
  nodeType: string | null;
  problem: string;
  cause: string;
  /** Written as what to do: Kai and Rosa read it under "What to do", Hana's card under "What fixed it". */
  fix: string;
}

/** What the lessons are filed under in Hana's list: where they came from, never a client. */
export const KNOWN_LESSONS_FROM = "a build that reached n8n with empty settings";

export const KNOWN_LESSONS: KnownLesson[] = [
  {
    errorType: "placeholder", nodeType: "n8n-nodes-base.dataTable",
    problem: "Steps that use one of n8n's own data tables reached n8n with no table chosen, so the workflow could not start.",
    cause:
      "The builder named each table and left its ID to be filled in. A step of this kind takes no login, so the look-up that goes through a saved login never ran for it, and a table that did not exist yet could not be made.",
    fix:
      "Name the table exactly and declare it in the build: its name, its exact columns (capitals included) and its first rows. Leave the ID empty and never copy one from an example. " +
      "Before a workflow is saved to n8n the office looks every table up by name, fills in the real ID and makes a table that does not exist. A workflow in which a step's table is still empty is not saved without the owner's yes.",
  },
  {
    errorType: "shared_resource", nodeType: "n8n-nodes-base.dataTable",
    problem: "A new workflow was about to read and write a data table that another workflow already uses.",
    cause: "A table was taken because its name fitted, or its ID came from an example or from another workflow. Two workflows would have read and written the same rows.",
    fix:
      "A table that any other workflow uses is never filled in, also when its name fits exactly: the job gets a table of its own, made under a name of its own with the declared columns. " +
      "The same holds for a table made for tests: once another workflow, or a test copy that was switched on, uses it, it may hold real data and is left alone for good.",
  },
  {
    errorType: "placeholder", nodeType: "n8n-nodes-base.googleDrive",
    problem: "A step reached n8n with no file chosen.",
    cause: "On the day of the build the owner had no saved login for that app, so the file could not be looked up by its name. After the login was added, nothing looked again.",
    fix:
      "Name the file, folder, sheet or channel exactly and leave its ID empty. Everything that can be looked up is looked up again before every save to n8n, and whenever the owner asks for a new check. " +
      "Something that does not exist in the account is the owner's to make: say so with the exact clicks, and never save a made-up ID.",
  },
  {
    errorType: "credentials", nodeType: "n8n-nodes-base.googleDrive",
    problem: "A step reached n8n with no saved login chosen, although the owner had added a login for that app.",
    cause: "The login was added in n8n after the build, and nothing read the owner's saved logins again when the workflow was saved.",
    fix:
      "Read the owner's saved logins again before every save to n8n and choose the one of the type the step accepts. " +
      "With no saved login for an app, or with several and nothing that says which one is meant, it is the owner's to choose: put it on the owner's list with the exact clicks, never guess.",
  },
  {
    errorType: "credentials", nodeType: null,
    problem: "In a copy made for testing, steps had no saved login although the build named the right one.",
    cause: "The test copy took every login off and put back only the few kinds it knew by heart, so steps of every other kind were left without one, and n8n reported them as steps with issues.",
    fix:
      "A test copy keeps the owner's saved logins the build carries. What keeps a test safe is decided by what a step does, never by which app it is: a step that changes real data or sends something to a person stays off unless the owner allowed it for this job. " +
      "A test copy made before this was fixed is not repaired: upload a fresh one.",
  },
  {
    errorType: "disabled_step", nodeType: "n8n-nodes-base.webhook",
    problem: "A workflow in n8n had most of its entry points switched off, and nothing on the steps said why.",
    cause:
      "It was a copy made for testing. A test copy keeps only its first trigger on, so that a test starts in one known place. The reasons were listed outside n8n, and nothing on the copy said that it was a copy.",
    fix:
      "Every step that is switched off carries the reason on the step itself, and a test copy has a note at the top saying that it is a copy and what differs from the real workflow. " +
      "The real workflow never has a step switched off without a written reason. To use every entry point, save the real workflow to n8n: a test copy is not made for daily use.",
  },
  {
    errorType: "webhook", nodeType: "n8n-nodes-base.webhook",
    problem: "A secret that is sent in a web link was left for the owner to type, and a secret with characters such as ?, @, & or a space does not work inside a web address.",
    cause: "Inside a link those characters cut the address short or change its meaning, so the workflow receives a different secret from the one that was typed.",
    fix:
      "A secret is letters and numbers only. Where a workflow checks a secret itself, the builder writes the office's stand-in for a generated secret and the office makes the secret, also where the secret is kept in a table's first row. " +
      "Never invent such a secret, and never leave it for the owner to type.",
  },
];

/**
 * Writes the lessons above into Hana's list. Saved once each (same tags,
 * problem and fix), so it is safe to run again; nothing else in the list is
 * read, changed or removed.
 */
export function saveKnownLessons(db: DB): { added: string[]; alreadyThere: number } {
  const out = { added: [] as string[], alreadyThere: 0 };
  const store = ready(db);
  for (const l of KNOWN_LESSONS) {
    const saved = addLessonOnce(store, {
      signature: `${l.errorType}|${l.nodeType ?? "-"}`, problem: l.problem, cause: l.cause, fix: l.fix,
      how_fixed: "fixed_by_office", workflow_name: KNOWN_LESSONS_FROM, client_name: null,
    });
    if (saved.added) out.added.push(l.problem);
    else out.alreadyThere++;
  }
  return out;
}
