import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RETRY_MS, backupDatabase, dailyBackup, dailyDir, dayOf, forgetDailyBackup, newestDaily } from "@/lib/backup";
import { createClient, createJob, openDb } from "@/lib/db";

/**
 * Backups of the office's database (the owner's request of 2026-11-15: the
 * live database is outside OneDrive, so the office saves one checked copy a
 * day by itself into the project's backups folder, which syncs).
 */

let tmp: string;
let env: Record<string, string>;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-office-backup-"));
  env = { BACKUPS_DIR: tmp };
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => forgetDailyBackup());

function office() {
  const db = openDb(":memory:");
  createJob(db, createClient(db, "Calm Yoga").id, "Bookings");
  return db;
}
const jobsIn = (file: string) => {
  const copy = new Database(file, { readonly: true });
  const n = (copy.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n;
  copy.close();
  return n;
};
const MORNING = new Date("2026-11-15T22:30:00.000Z"); // 16 Nov, 9:30 am in Sydney

describe("a backup on request", () => {
  it("is a checked copy that opens, and never replaces a backup that is already there", async () => {
    const db = office();
    const to = path.join(tmp, "manual", "ai-office-one.db");
    const saved = await backupDatabase(db, to);
    expect(saved).toMatchObject({ file: to, jobs: 1 });
    expect(saved.bytes).toBeGreaterThan(1000);
    expect(jobsIn(to)).toBe(1);
    expect(fs.existsSync(`${to}.part`)).toBe(false);
    // One file that stands by itself: no helper files beside it, also after it was opened to look inside (seen on the first live go).
    expect(fs.readdirSync(path.dirname(to))).toEqual(["ai-office-one.db"]);
    await expect(backupDatabase(db, to)).rejects.toThrow(/already a backup.*Nothing was overwritten/);
  });
});

describe("the automatic daily backup", () => {
  it("saves one copy for the owner's day the first time the office is used, and nothing more that day", async () => {
    const db = office();
    expect(dayOf(MORNING)).toBe("2026-11-16"); // the owner's day, not the computer's clock in another zone
    const first = await dailyBackup(db, { now: MORNING, env });
    const file = path.join(dailyDir(env), "ai-office-2026-11-16.db");
    expect(first).toMatchObject({ day: "2026-11-16", status: "saved", file, error: null });
    expect(jobsIn(file)).toBe(1);
    const written = fs.statSync(file).mtimeMs;

    // Later the same day, with more in the office: the day's copy is left as it is.
    createJob(db, createClient(db, "Sunrise Cafe").id, "Enquiries");
    const again = await dailyBackup(db, { now: new Date(MORNING.getTime() + 6 * 3_600_000), env });
    expect(again.status).toBe("saved");
    expect(fs.statSync(file).mtimeMs).toBe(written);
    expect(jobsIn(file)).toBe(1);
    // Also after the office was restarted (nothing remembered): the file is there, so nothing is written.
    forgetDailyBackup();
    expect((await dailyBackup(db, { now: new Date(MORNING.getTime() + 7 * 3_600_000), env })).status).toBe("there");
    expect(fs.readdirSync(dailyDir(env))).toEqual(["ai-office-2026-11-16.db"]); // and no helper files beside it

    // The next day gets its own copy, and yesterday's is kept.
    const next = await dailyBackup(db, { now: new Date(MORNING.getTime() + 24 * 3_600_000), env });
    expect(next).toMatchObject({ day: "2026-11-17", status: "saved" });
    expect(fs.readdirSync(dailyDir(env)).sort()).toEqual(["ai-office-2026-11-16.db", "ai-office-2026-11-17.db"]);
    expect(jobsIn(next.file!)).toBe(2);
    expect(newestDaily(env)).toEqual({ file: next.file, day: "2026-11-17" });
  });

  it("never fails the office: a copy that cannot be saved is said, and tried again later, not on every request", async () => {
    const db = office();
    const blocked = path.join(tmp, "not-a-folder");
    fs.writeFileSync(blocked, "a file where the backups folder should be");
    const bad = { BACKUPS_DIR: blocked };
    const errors: unknown[] = [];
    const log = console.error;
    console.error = (...a: unknown[]) => void errors.push(a.join(" "));
    try {
      const failed = await dailyBackup(db, { now: MORNING, env: bad });
      expect(failed.status).toBe("failed");
      expect(failed.error).toBeTruthy();
      expect(String(errors[0])).toContain("Today's automatic backup could not be saved");
      // A minute later nothing is tried again; after the wait it is.
      const soon = await dailyBackup(db, { now: new Date(MORNING.getTime() + 60_000), env: bad });
      expect(soon).toBe(failed);
      expect(errors).toHaveLength(1);
      await dailyBackup(db, { now: new Date(MORNING.getTime() + RETRY_MS + 1000), env: bad });
      expect(errors).toHaveLength(2);
    } finally {
      console.error = log;
    }
    expect(newestDaily(bad)).toBeNull();
  });

  it("is made only by the running office, not by a command or a test, and nothing in it deletes a backup", () => {
    const src = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");
    expect(src("lib/db.ts")).toContain("if (process.env.NEXT_RUNTIME && !process.env.VITEST) void dailyBackup(globalForDb.__aiOfficeDb);");
    const code = src("lib/backup.ts");
    // The only thing ever removed is an unfinished ".part" file, which was never a backup.
    expect([...code.matchAll(/fs\.(rmSync|unlinkSync|rmdirSync)\(([^,)]+)/g)].map((m) => m[2])).toEqual(["part", "part"]);
    expect(code).not.toMatch(/writeFileSync|copyFileSync/);
  });
});
