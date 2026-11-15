import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

/**
 * Copies of the office's database (the owner's request of 2026-11-15).
 *
 * The live database is kept outside OneDrive on purpose, so it no longer
 * syncs by itself. Copies go into the project's `backups` folder, which is
 * in OneDrive when the project is, so they sync:
 *
 *  - `backupDatabase`: one checked copy, on request (`npm run backup`);
 *  - `dailyBackup`: one checked copy a day, made by the running office by
 *    itself the first time it is used that day, into `backups\daily\`.
 *
 * Every copy is made with SQLite's own backup (safe while the office is
 * writing), written beside its final name first, opened and checked, and
 * only then given its name: a file called a backup always opens. Nothing in
 * here ever deletes or overwrites a backup.
 */

export const backupsRoot = (env: Record<string, string | undefined> = process.env): string => env.BACKUPS_DIR || path.join(process.cwd(), "backups");
export const dailyDir = (env: Record<string, string | undefined> = process.env): string => path.join(backupsRoot(env), "daily");

/** The owner's day (Sydney), as 2026-11-15. A backup belongs to the day it was made on there. */
export const dayOf = (now: Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(now);

type Db = Database.Database;

/** One checked copy of an open database at `to`. Refuses to replace a file that is already there. Returns the number of jobs in the copy. */
export async function backupDatabase(db: Db, to: string): Promise<{ file: string; jobs: number; bytes: number }> {
  if (fs.existsSync(to)) throw new Error(`There is already a backup at ${to}. Nothing was overwritten.`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const part = `${to}.part`;
  fs.rmSync(part, { force: true }); // an unfinished copy from a stop in the middle: never a backup
  await db.backup(part);
  const copy = new Database(part);
  let ok = false;
  let jobs = 0;
  try {
    ok = (copy.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check === "ok";
    jobs = (copy.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n;
    // The live database keeps a write-ahead log beside it, and a copy would too each time it is opened. A backup is
    // one file that stands by itself: the copy is switched to the plain mode, and SQLite removes its own helper files.
    copy.pragma("journal_mode = DELETE");
  } finally {
    copy.close();
  }
  if (!ok) {
    fs.rmSync(part, { force: true });
    throw new Error("The copy did not pass its check, so it was not kept as a backup.");
  }
  fs.renameSync(part, to);
  return { file: to, jobs, bytes: fs.statSync(to).size };
}

export interface DailyState {
  /** The day the last attempt was for. */
  day: string;
  /** When it was last tried (so a failed attempt is tried again later, not on every request). */
  triedAt: number;
  status: "saved" | "there" | "failed" | "running";
  file: string | null;
  error: string | null;
}

const memo = globalThis as unknown as { __aiOfficeDailyBackup?: DailyState };
/** A failed attempt is tried again after this long. */
export const RETRY_MS = 30 * 60_000;

/**
 * Makes today's copy if there is none yet. Called by the running office on
 * every use of the database, so it must cost nothing when there is nothing
 * to do: the answer for today is remembered. Never throws, and never holds
 * the caller up (the copy is made in the background).
 */
export function dailyBackup(db: Db, opts: { now?: Date; env?: Record<string, string | undefined> } = {}): Promise<DailyState> {
  const now = opts.now ?? new Date();
  const day = dayOf(now);
  const last = memo.__aiOfficeDailyBackup;
  if (last && last.day === day && (last.status !== "failed" || now.getTime() - last.triedAt < RETRY_MS)) return Promise.resolve(last);
  const file = path.join(dailyDir(opts.env), `ai-office-${day}.db`);
  if (fs.existsSync(file)) return Promise.resolve((memo.__aiOfficeDailyBackup = { day, triedAt: now.getTime(), status: "there", file, error: null }));
  const running: DailyState = (memo.__aiOfficeDailyBackup = { day, triedAt: now.getTime(), status: "running", file: null, error: null });
  return backupDatabase(db, file)
    .then((): DailyState => (memo.__aiOfficeDailyBackup = { ...running, status: "saved", file }))
    .catch((err): DailyState => {
      const error = err instanceof Error ? err.message : String(err);
      // Said where a developer or `npm run backup` will see it; the office itself carries on.
      console.error(`[AI Office] Today's automatic backup could not be saved: ${error}`);
      return (memo.__aiOfficeDailyBackup = { ...running, status: "failed", error });
    });
}

/** Forgets what was remembered (for tests). */
export function forgetDailyBackup(): void {
  delete memo.__aiOfficeDailyBackup;
}

/** The newest automatic copy there is, or null. */
export function newestDaily(env: Record<string, string | undefined> = process.env): { file: string; day: string } | null {
  try {
    const days = fs.readdirSync(dailyDir(env)).map((f) => /^ai-office-(\d{4}-\d{2}-\d{2})\.db$/.exec(f)?.[1]).filter((d): d is string => !!d).sort();
    const day = days.at(-1);
    return day ? { file: path.join(dailyDir(env), `ai-office-${day}.db`), day } : null;
  } catch {
    return null;
  }
}
