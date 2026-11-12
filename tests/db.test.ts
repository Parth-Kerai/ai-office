import { describe, expect, it } from "vitest";
import { createClient, createJob, insertRun, listClientsWithJobs, listRuns, openDb, seedDemo, slugify } from "@/lib/db";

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

  it("creates jobs with a $2 default cost cap and lists them under their client", () => {
    const db = openDb(":memory:");
    const c = createClient(db, "Acme");
    const j = createJob(db, c.id, "Invoice automation");
    expect(j.cost_cap_usd).toBe(2);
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
