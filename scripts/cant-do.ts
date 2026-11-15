/**
 * npm run cant-do
 * Shows the office's "Can't do yet" list and brings its section in
 * docs/PROGRESS.md up to date. Free; nothing but that one marked section is
 * written, and nothing is sent anywhere.
 */
import { config } from "dotenv";
import { listCantDo, renderCantDo, syncCantDoFile } from "../lib/cant-do";
import { getDb } from "../lib/db";

config({ path: ".env", quiet: true }); // where the database is (DB_PATH)

const db = getDb();
const rows = listCantDo(db);
console.log(`\n${renderCantDo(rows).replace(/^_[^\n]*_\n\n/, "")}\n`);
const met = rows.filter((r) => r.seen_count > 0).length;
console.log(`${rows.length} entries: ${met} met in real jobs, ${rows.length - met} known limits not met yet.`);
const did = syncCantDoFile(db);
console.log(
  {
    written: "docs/PROGRESS.md: the \"Can't do yet\" section was brought up to date.",
    same: "docs/PROGRESS.md: the section was already up to date.",
    no_file: "docs/PROGRESS.md was not found, so nothing was written.",
    no_markers: "docs/PROGRESS.md has no section marked for the list (the two cant-do-yet markers), so nothing was written.",
    failed: "The section could not be written (is the file open in another program?).",
  }[did],
);
