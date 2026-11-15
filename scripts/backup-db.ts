/**
 * npm run backup
 * Saves a copy of the office database into the `backups` folder of the
 * project, named with today's date and time. Safe while the office is
 * running (it uses SQLite's own backup, not a file copy). Free; nothing is
 * sent anywhere and nothing is ever deleted or overwritten.
 *
 * The live database is kept outside OneDrive on purpose (a database that is
 * being written to can be damaged by file syncing). The `backups` folder is
 * inside the project, so if the project is in OneDrive, the copies sync.
 */
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { config } from "dotenv";
import { dbFile } from "../lib/db";
import { backupsRoot } from "../lib/job-delete";

config({ path: ".env", quiet: true });

async function main() {
  const live = dbFile();
  if (!fs.existsSync(live)) {
    console.log(`No database found at ${live}. Nothing was backed up.`);
    process.exit(1);
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const label = (process.argv[2] ?? "").replace(/[^\w-]/g, "").slice(0, 40);
  fs.mkdirSync(backupsRoot(), { recursive: true });
  const to = path.join(backupsRoot(), `ai-office-${stamp}${label ? `-${label}` : ""}.db`);
  const source = new Database(live, { readonly: true });
  await source.backup(to);
  source.close();
  // The copy is opened and checked before it is called a backup.
  const copy = new Database(to, { readonly: true });
  const ok = (copy.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check === "ok";
  const jobs = (copy.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n;
  copy.close();
  console.log(`${ok ? "Backup saved and checked" : "Backup saved, but its check did NOT pass"}: ${to}`);
  console.log(`From the live database at ${live} (${jobs} job${jobs === 1 ? "" : "s"}, ${(fs.statSync(to).size / 1024).toFixed(0)} KB).`);
  process.exit(ok ? 0 : 1);
}

void main();
