import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export type DB = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS clients (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS jobs (
  id            TEXT PRIMARY KEY,
  client_id     TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  stage         TEXT NOT NULL DEFAULT 'intake',
  status        TEXT NOT NULL DEFAULT 'active',   -- active | paused | waiting | done | failed
  cost_usd      REAL NOT NULL DEFAULT 0,
  cost_cap_usd  REAL NOT NULL DEFAULT 2,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_jobs_client ON jobs(client_id);

CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id      TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  agent_id    TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
  content     TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_messages_job ON messages(job_id, agent_id);

CREATE TABLE IF NOT EXISTS agent_runs (
  id             TEXT PRIMARY KEY,
  job_id         TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  agent_id       TEXT NOT NULL,
  status         TEXT NOT NULL,                  -- idle | thinking | waiting | done | error
  summary        TEXT,
  output_md      TEXT,
  output_json    TEXT,
  error          TEXT,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  cost_usd       REAL NOT NULL DEFAULT 0,
  started_at     TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_job ON agent_runs(job_id, agent_id);

CREATE TABLE IF NOT EXISTS token_usage (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id              TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  agent_id            TEXT NOT NULL,
  run_id              TEXT,
  model               TEXT NOT NULL,
  input_tokens        INTEGER NOT NULL DEFAULT 0,
  output_tokens       INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens   INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens  INTEGER NOT NULL DEFAULT 0,
  cost_usd            REAL NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_usage_job ON token_usage(job_id);
`;

export function openDb(file: string): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

export function migrate(db: DB): void {
  db.exec(SCHEMA);
}

const globalForDb = globalThis as unknown as { __aiOfficeDb?: DB };

/** Shared connection for the app (survives Next.js hot reloads). */
export function getDb(): DB {
  if (!globalForDb.__aiOfficeDb) {
    const file = process.env.DB_PATH || path.join(process.cwd(), "data", "ai-office.db");
    const db = openDb(file);
    seedDemo(db);
    globalForDb.__aiOfficeDb = db;
  }
  return globalForDb.__aiOfficeDb;
}

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/[\s_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "client"
  );
}

// ---------- repositories ----------

export interface ClientRow { id: string; name: string; slug: string; created_at: string }
export interface JobRow {
  id: string; client_id: string; title: string; stage: string; status: string;
  cost_usd: number; cost_cap_usd: number; created_at: string; updated_at: string;
}
export interface AgentRunRow {
  id: string; job_id: string; agent_id: string; status: string; summary: string | null;
  output_md: string | null; output_json: string | null; error: string | null;
  input_tokens: number; output_tokens: number; cost_usd: number;
  started_at: string; finished_at: string | null;
}

export function createClient(db: DB, name: string): ClientRow {
  const base = slugify(name);
  let slug = base;
  for (let i = 2; db.prepare("SELECT 1 FROM clients WHERE slug = ?").get(slug); i++) slug = `${base}-${i}`;
  const row: ClientRow = { id: randomUUID(), name, slug, created_at: new Date().toISOString() };
  db.prepare("INSERT INTO clients (id, name, slug, created_at) VALUES (@id, @name, @slug, @created_at)").run(row);
  return row;
}

export function createJob(db: DB, clientId: string, title: string, costCapUsd = 2): JobRow {
  const now = new Date().toISOString();
  const row: JobRow = {
    id: randomUUID(), client_id: clientId, title, stage: "intake", status: "active",
    cost_usd: 0, cost_cap_usd: costCapUsd, created_at: now, updated_at: now,
  };
  db.prepare(
    `INSERT INTO jobs (id, client_id, title, stage, status, cost_usd, cost_cap_usd, created_at, updated_at)
     VALUES (@id, @client_id, @title, @stage, @status, @cost_usd, @cost_cap_usd, @created_at, @updated_at)`,
  ).run(row);
  return row;
}

export function listClientsWithJobs(db: DB): Array<ClientRow & { jobs: JobRow[] }> {
  const clients = db.prepare("SELECT * FROM clients ORDER BY created_at DESC").all() as ClientRow[];
  const jobs = db.prepare("SELECT * FROM jobs ORDER BY created_at DESC").all() as JobRow[];
  return clients.map((c) => ({ ...c, jobs: jobs.filter((j) => j.client_id === c.id) }));
}

export function listRuns(db: DB, jobId: string): AgentRunRow[] {
  return db.prepare("SELECT * FROM agent_runs WHERE job_id = ? ORDER BY started_at DESC").all(jobId) as AgentRunRow[];
}

export function insertRun(db: DB, run: Partial<AgentRunRow> & Pick<AgentRunRow, "job_id" | "agent_id" | "status">): string {
  const id = run.id ?? randomUUID();
  db.prepare(
    `INSERT INTO agent_runs (id, job_id, agent_id, status, summary, output_md, output_json, error,
       input_tokens, output_tokens, cost_usd, started_at, finished_at)
     VALUES (@id, @job_id, @agent_id, @status, @summary, @output_md, @output_json, @error,
       @input_tokens, @output_tokens, @cost_usd, @started_at, @finished_at)`,
  ).run({
    summary: null, output_md: null, output_json: null, error: null,
    input_tokens: 0, output_tokens: 0, cost_usd: 0,
    started_at: new Date().toISOString(), finished_at: null,
    ...run, id,
  });
  return id;
}

// ---------- demo data (Phase 1 only; inserted once into an empty database) ----------

export function seedDemo(db: DB): void {
  const count = (db.prepare("SELECT COUNT(*) AS n FROM clients").get() as { n: number }).n;
  if (count > 0) return;

  const tx = db.transaction(() => {
    const dental = createClient(db, "Bright Smile Dental (demo)");
    const job = createJob(db, dental.id, "Appointment requests to Sheets + reminders");
    db.prepare("UPDATE jobs SET stage = 'build_qa', cost_usd = 0.4231 WHERE id = ?").run(job.id);

    const bakery = createClient(db, "Sunrise Bakery (demo)");
    const job2 = createJob(db, bakery.id, "Wholesale order intake from email");
    db.prepare("UPDATE jobs SET stage = 'done', status = 'done', cost_usd = 1.1875 WHERE id = ?").run(job2.id);

    const t = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000).toISOString();

    insertRun(db, {
      job_id: job.id, agent_id: "maya", status: "done", started_at: t(42), finished_at: t(38),
      summary: "Brief completed after 2 rounds of questions.", input_tokens: 4120, output_tokens: 1310, cost_usd: 0.0213,
      output_md: [
        "# Brief: Bright Smile Dental",
        "",
        "**Business:** Family dental clinic, 2 dentists, 1 receptionist.",
        "",
        "## Current process",
        "1. Patient fills in the website appointment form.",
        "2. Receptionist copies each request into Google Sheets.",
        "3. Receptionist emails the patient a confirmation.",
        "4. The day before, the receptionist emails a reminder.",
        "",
        "## Volume",
        "About 25 requests per day.",
        "",
        "## Desired outcome",
        "Requests land in Sheets automatically, with an instant confirmation and an automatic 24-hour reminder.",
      ].join("\n"),
      output_json: JSON.stringify(
        {
          businessType: "Dental clinic",
          trigger: "Website form submission",
          apps: ["Website form", "Google Sheets", "Gmail"],
          volumePerDay: 25,
          dataSensitivity: "Patient names, phone numbers, emails (personal data)",
        },
        null,
        2,
      ),
    });
    insertRun(db, {
      job_id: job.id, agent_id: "arjun", status: "done", started_at: t(37), finished_at: t(33),
      summary: "6 user stories, ROI estimate ~22 h/month saved.", input_tokens: 3900, output_tokens: 2240, cost_usd: 0.0302,
      output_md: "# Requirements\n\n- **US1** As a receptionist, I want new form requests added to Sheets automatically.\n- **US2** As a patient, I want an instant confirmation email.\n\n## ROI (assumptions labelled)\n- 25 requests/day x 2.5 min = ~22 h/month *(assumption: 21 working days)*",
    });
    insertRun(db, {
      job_id: job.id, agent_id: "lena", status: "done", started_at: t(32), finished_at: t(24),
      summary: "Webhook -> Sheets -> Gmail, plus a scheduled reminder workflow.", input_tokens: 6800, output_tokens: 3900, cost_usd: 0.1052,
      output_md: "# Architecture\n\n```mermaid\nflowchart LR\n  A[Webhook] --> B[Validate]\n  B --> C[Google Sheets: append]\n  C --> D[Gmail: confirmation]\n```\n\nA second workflow runs every hour and sends reminders for appointments 24 hours away.",
    });
    insertRun(db, {
      job_id: job.id, agent_id: "sam", status: "thinking", started_at: t(42),
      summary: "Running the pipeline. Kai <-> Rosa loop 2 of 3.",
    });
    insertRun(db, {
      job_id: job.id, agent_id: "kai", status: "thinking", started_at: t(3),
      summary: "Building workflow.json (attempt 2 after QA feedback).",
    });
    insertRun(db, {
      job_id: job.id, agent_id: "rosa", status: "error", started_at: t(8), finished_at: t(6),
      summary: "QA loop 1: 2 issues sent back to Kai.",
      error: "Connection from 'Validate' points to a node that does not exist: 'Sheets Append'.",
    });
  });
  tx();
}
