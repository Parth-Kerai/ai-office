/**
 * npm run backup            (or: npm run backup -- a-label)
 * Saves a copy of the office database into the `backups` folder of the
 * project, named with today's date and time, and checks it. Safe while the
 * office is running (it uses SQLite's own backup, not a file copy). Free;
 * nothing is sent anywhere and nothing is ever deleted or overwritten.
 *
 * The live database is kept outside OneDrive on purpose (a database that is
 * being written to can be damaged by file syncing). The `backups` folder is
 * inside the project, so if the project is in OneDrive, the copies sync.
 * The running office also saves one copy a day by itself, into
 * `backups\daily\`; this command says which one is the newest.
 */
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { config } from "dotenv";
import { backupDatabase, backupsRoot, dayOf, newestDaily } from "../lib/backup";
import { dbFile } from "../lib/db";

config({ path: ".env", quiet: true });

async function main() {
  const live = dbFile();
  if (!fs.existsSync(live)) {
    console.log(`No database found at ${live}. Nothing was backed up.`);
    process.exit(1);
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const label = (process.argv[2] ?? "").replace(/[^\w-]/g, "").slice(0, 40);
  const to = path.join(backupsRoot(), `ai-office-${stamp}${label ? `-${label}` : ""}.db`);
  const source = new Database(live, { readonly: true });
  try {
    const saved = await backupDatabase(source, to);
    console.log(`Backup saved and checked: ${saved.file}`);
    console.log(`From the live database at ${live} (${saved.jobs} job${saved.jobs === 1 ? "" : "s"}, ${(saved.bytes / 1024).toFixed(0)} KB).`);
  } finally {
    source.close();
  }
  // The office's own daily copies: say which is the newest, and say so plainly when there is none for today.
  const daily = newestDaily();
  const today = dayOf(new Date());
  if (!daily) console.log("Automatic daily backups: none yet. The office saves one the first time it is used each day (backups\\daily).");
  else console.log(`Newest automatic daily backup: ${daily.file}${daily.day === today ? " (today's)" : `. NOTE: that is from ${daily.day}, not today (${today}). The office saves one the first time it is used each day.`}`);
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(`The backup was not saved: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
