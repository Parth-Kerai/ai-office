/**
 * npm run lessons
 * Writes the lessons the office knows by heart into Hana's list (the owner's
 * request of 2026-12-08: "Save this as a general lesson for Hana"). Kai reads
 * them before a build that uses such a step, Rosa before her review, and Hana
 * when she looks at a problem of that kind.
 *
 * Free; nothing is sent anywhere. A lesson that is already in the list is not
 * saved twice, so it is safe to run again (for example after the office's
 * database was emptied). Nothing else in the list is changed or removed.
 */
import { config } from "dotenv";
import { getDb } from "../lib/db";
import { countLessons } from "../lib/hana/store";
import { KNOWN_LESSONS, saveKnownLessons } from "../lib/handover/lessons";

config({ path: ".env", quiet: true }); // where the database is (DB_PATH)

const db = getDb();
const did = saveKnownLessons(db);
for (const problem of did.added) console.log(`Saved: ${problem}`);
console.log(
  `\n${did.added.length} of the office's ${KNOWN_LESSONS.length} known lessons saved now, ${did.alreadyThere} already there. Hana's list holds ${countLessons(db)} lessons.`,
);
