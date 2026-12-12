import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createClient, createJob, dbFile, insertRun, listClientsWithJobs, listRuns, openDb, seedDemo, slugify } from "@/lib/db";

describe("database", () => {
  it("creates the schema with all tables", () => {
    const db = openDb(":memory:");
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((t) => t.name);
    expect(tables).toEqual(expect.arrayContaining(["clients", "jobs", "messages", "agent_runs", "token_usage"]));
  });

  it("makes unique client slugs", () => {
    const db = openDb(":memory:");
    expect(createClient(db, "Bright Smile Dental").slug).toBe("bright-smile-dental");
    expect(createClient(db, "Bright Smile Dental").slug).toBe("bright-smile-dental-2");
    expect(slugify("  Café & Co!! ")).toBe("cafe-co");
    expect(slugify("!!!")).toBe("client");
  });

  it("creates jobs with a $10 default cost cap and lists them under their client", () => {
    const db = openDb(":memory:");
    const c = createClient(db, "Acme");
    const j = createJob(db, c.id, "Invoice automation");
    expect(j.cost_cap_usd).toBe(10);
    expect(j.stage).toBe("intake");
    const list = listClientsWithJobs(db);
    expect(list).toHaveLength(1);
    expect(list[0].jobs.map((x) => x.id)).toEqual([j.id]);
  });

  it("stores agent runs and deletes them with their job (cascade)", () => {
    const db = openDb(":memory:");
    const c = createClient(db, "Acme");
    const j = createJob(db, c.id, "Test");
    insertRun(db, { job_id: j.id, agent_id: "maya", status: "done", output_md: "# Brief" });
    expect(listRuns(db, j.id)).toHaveLength(1);
    db.prepare("DELETE FROM jobs WHERE id = ?").run(j.id);
    expect(listRuns(db, j.id)).toHaveLength(0);
  });

  it("seeds demo data only once", () => {
    const db = openDb(":memory:");
    seedDemo(db);
    seedDemo(db);
    expect(listClientsWithJobs(db)).toHaveLength(2);
  });
});

describe("where the database is kept (found in the review of 2026-11-15: a live database inside OneDrive can be locked or damaged by syncing)", () => {
  it("is the place DB_PATH names, and data\\ai-office.db in the project without it", () => {
    expect(dbFile({})).toBe(path.join(process.cwd(), "data", "ai-office.db"));
    expect(dbFile({ DB_PATH: "   " })).toBe(path.join(process.cwd(), "data", "ai-office.db"));
    const outside = path.join(path.parse(process.cwd()).root, "Users", "someone", "AppData", "Local", "AIOffice", "ai-office.db");
    expect(dbFile({ DB_PATH: outside })).toBe(outside);
    expect(dbFile({ DB_PATH: `"${outside}"` })).toBe(outside); // quotes around a path in .env are not part of it
  });

  it("is decided in one place, for the app and for every command that opens the real database", () => {
    const src = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
    expect(src("lib/db.ts")).toContain("const file = dbFile();");
    for (const file of ["scripts/check-delete.ts", "scripts/drill.ts", "scripts/proof-autofill.ts", "scripts/backup-db.ts"]) {
      expect(src(file), file).toContain("dbFile()");
      expect(src(file), file).not.toMatch(/"data", "ai-office\.db"/);
    }
    // A command that opens the database reads .env first, or it would open the wrong one.
    for (const file of ["scripts/cant-do.ts", "scripts/save-lessons.ts", "scripts/backup-db.ts", "scripts/check-delete.ts", "scripts/drill.ts", "scripts/proof-autofill.ts", "scripts/rebuild-job.ts"]) {
      expect(src(file), file).toMatch(/config\(\{ path: "\.env"/);
    }
  });
});
