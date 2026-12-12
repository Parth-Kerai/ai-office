import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { dailyBackup } from "./backup";
import { checkJobCap, storedJobCap } from "./job-cap";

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
  // Phase 2: raw API content (for replaying the conversation) + hidden system turns.
  const cols = (db.prepare("PRAGMA table_info(messages)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("api_json")) db.exec("ALTER TABLE messages ADD COLUMN api_json TEXT");
  if (!cols.includes("hidden")) db.exec("ALTER TABLE messages ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0");
  // Phase 3: orchestrator state per job + the job log.
  const jobCols = (db.prepare("PRAGMA table_info(jobs)").all() as { name: string }[]).map((c) => c.name);
  if (!jobCols.includes("state_json")) db.exec("ALTER TABLE jobs ADD COLUMN state_json TEXT");
  // The owner's settings that live in the office itself, not in .env (so they are in every backup).
  // One row per setting; today only "default_job_cap_usd" (the spending cap a new job starts with).
  db.exec(`
    CREATE TABLE IF NOT EXISTS office_settings (
      key         TEXT PRIMARY KEY,
      value       TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS job_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id      TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      agent_id    TEXT NOT NULL,
      type        TEXT NOT NULL,
      message     TEXT NOT NULL,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_events_job ON job_events(job_id);

    -- Hana (the Fixer): problems found in the owner's live n8n workflows
    CREATE TABLE IF NOT EXISTS hana_issues (
      id             TEXT PRIMARY KEY,
      fingerprint    TEXT NOT NULL UNIQUE,   -- same problem seen again = same row
      workflow_id    TEXT NOT NULL,
      workflow_name  TEXT NOT NULL,
      kind           TEXT NOT NULL,          -- failed | node_error | silent | no_output
      severity       TEXT NOT NULL,          -- red | amber
      category       TEXT NOT NULL,
      node           TEXT,
      node_type      TEXT,
      error_raw      TEXT,
      message        TEXT NOT NULL,          -- plain English
      execution_id   TEXT,
      seen_count     INTEGER NOT NULL DEFAULT 1,
      first_seen     TEXT NOT NULL,
      last_seen      TEXT NOT NULL,
      status         TEXT NOT NULL DEFAULT 'open',  -- open | resolved | ignored
      resolved_how   TEXT,
      diagnosis_json TEXT,
      fix_json       TEXT,
      teach_json     TEXT,
      lesson_id      TEXT,
      cost_usd       REAL NOT NULL DEFAULT 0,
      cost_cap_usd   REAL NOT NULL DEFAULT 2,
      updated_at     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_hana_issues_status ON hana_issues(status);

    -- What Hana learned: shown first when a similar problem comes back
    CREATE TABLE IF NOT EXISTS hana_lessons (
      id          TEXT PRIMARY KEY,
      signature   TEXT NOT NULL,             -- category + node type
      problem     TEXT NOT NULL,
      cause       TEXT NOT NULL,
      fix         TEXT NOT NULL,
      how_fixed   TEXT NOT NULL,             -- fixed_by_hana | taught | recovered
      workflow_name TEXT NOT NULL,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_hana_lessons_sig ON hana_lessons(signature);

    -- The workflow exactly as it was before Hana changed it (for one-click rollback)
    CREATE TABLE IF NOT EXISTS hana_backups (
      id            TEXT PRIMARY KEY,
      issue_id      TEXT NOT NULL,
      workflow_id   TEXT NOT NULL,
      workflow_json TEXT NOT NULL,
      created_at    TEXT NOT NULL
    );

    -- Work Hana passes to another agent (Lena/Kai: redesign, Omar: saved logins, Priya: guides)
    CREATE TABLE IF NOT EXISTS hana_handoffs (
      id            TEXT PRIMARY KEY,
      issue_id      TEXT NOT NULL,
      to_agent      TEXT NOT NULL,
      kind          TEXT NOT NULL,           -- redesign | rebuild | credential_review | update_guides
      title         TEXT NOT NULL,
      note          TEXT NOT NULL,
      client_id     TEXT,
      client_name   TEXT,
      job_id        TEXT,
      workflow_name TEXT NOT NULL,
      status        TEXT NOT NULL DEFAULT 'open',  -- open | done
      created_at    TEXT NOT NULL,
      done_at       TEXT,
      UNIQUE (issue_id, to_agent, kind)
    );
    CREATE INDEX IF NOT EXISTS idx_hana_handoffs_agent ON hana_handoffs(to_agent, status);
  `);
  // Hana for many clients: what kind of build the problem is in, and tagged lessons.
  const issueCols = (db.prepare("PRAGMA table_info(hana_issues)").all() as { name: string }[]).map((c) => c.name);
  if (!issueCols.includes("context_json")) db.exec("ALTER TABLE hana_issues ADD COLUMN context_json TEXT");
  const lessonCols = (db.prepare("PRAGMA table_info(hana_lessons)").all() as { name: string }[]).map((c) => c.name);
  if (!lessonCols.includes("error_type")) {
    db.exec(`
      ALTER TABLE hana_lessons ADD COLUMN error_type TEXT;
      ALTER TABLE hana_lessons ADD COLUMN node_type TEXT;
      ALTER TABLE hana_lessons ADD COLUMN client_name TEXT;
      UPDATE hana_lessons SET error_type = substr(signature, 1, instr(signature, '|') - 1),
                              node_type = NULLIF(substr(signature, instr(signature, '|') + 1), '-');
      CREATE INDEX IF NOT EXISTS idx_hana_lessons_error ON hana_lessons(error_type);
    `);
  }
}

const globalForDb = globalThis as unknown as { __aiOfficeDb?: DB };
/** Reset each time this module is (re)loaded. */
let migratedThisLoad = false;

/**
 * Where the office's database is. `DB_PATH` in .env names it; without it the
 * database is `data\ai-office.db` inside the project. A project inside a
 * synced folder (OneDrive) should name a place outside it: a database that
 * is being written to can be locked or damaged by file syncing. The one
 * place that decides this, for the app and for every command.
 */
export function dbFile(env: Record<string, string | undefined> = process.env): string {
  const named = env.DB_PATH?.trim().replace(/^"(.*)"$/, "$1");
  return named ? path.resolve(named) : path.join(process.cwd(), "data", "ai-office.db");
}

/** Shared connection for the app (survives Next.js hot reloads). */
export function getDb(): DB {
  if (!globalForDb.__aiOfficeDb) {
    const file = dbFile();
    const db = openDb(file);
    globalForDb.__aiOfficeDb = db;
    migratedThisLoad = true;
  }
  // The connection outlives hot reloads; new code may bring new migrations.
  if (!migratedThisLoad) {
    migrate(globalForDb.__aiOfficeDb);
    migratedThisLoad = true;
  }
  // The running office (not a command, not a test) saves one checked copy of the database a day, by itself, into
  // backups\daily. It costs nothing once today's copy is there, never holds a request up and never fails one.
  if (process.env.NEXT_RUNTIME && !process.env.VITEST) void dailyBackup(globalForDb.__aiOfficeDb);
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
  state_json?: string | null;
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

const JOB_CAP_KEY = "default_job_cap_usd";

/** The spending cap a new job starts with: the owner's saved setting, or US$10 when none was saved (`lib/job-cap.ts`). */
export function getDefaultJobCap(db: DB): number {
  const row = db.prepare("SELECT value FROM office_settings WHERE key = ?").get(JOB_CAP_KEY) as { value: string } | undefined;
  return storedJobCap(row?.value);
}

/** Saves the cap for jobs started from now on. Jobs that exist keep their own cap. */
export function setDefaultJobCap(db: DB, usd: number): number {
  const c = checkJobCap(usd);
  if (!c.ok) throw new Error(c.error);
  db.prepare(
    `INSERT INTO office_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(JOB_CAP_KEY, String(c.usd), new Date().toISOString());
  return c.usd;
}

/** A new job. Its cap is the one given, or else the owner's setting for new jobs (`getDefaultJobCap`). */
export function createJob(db: DB, clientId: string, title: string, costCapUsd?: number): JobRow {
  const now = new Date().toISOString();
  const row: JobRow = {
    id: randomUUID(), client_id: clientId, title, stage: "intake", status: "active",
    cost_usd: 0, cost_cap_usd: costCapUsd ?? getDefaultJobCap(db), created_at: now, updated_at: now,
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

export function getJob(db: DB, id: string): JobRow | undefined {
  return db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as JobRow | undefined;
}

export function getClient(db: DB, id: string): ClientRow | undefined {
  return db.prepare("SELECT * FROM clients WHERE id = ?").get(id) as ClientRow | undefined;
}

type JobPatch = Partial<Pick<JobRow, "stage" | "status" | "cost_usd" | "cost_cap_usd" | "title" | "client_id">>;

export function updateJob(db: DB, id: string, patch: JobPatch): void {
  const keys = Object.keys(patch) as (keyof JobPatch)[];
  if (keys.length === 0) return;
  const set = keys.map((k) => `${k} = @${k}`).join(", ");
  db.prepare(`UPDATE jobs SET ${set}, updated_at = @updated_at WHERE id = @id`).run({
    ...patch,
    id,
    updated_at: new Date().toISOString(),
  });
}

export const DRAFT_CLIENT_NAME = "New client";

/** A new job before Maya knows the client's name (renamed when the brief arrives). */
export function createDraftJob(db: DB): { client: ClientRow; job: JobRow } {
  return db.transaction(() => {
    const client = createClient(db, DRAFT_CLIENT_NAME);
    const job = createJob(db, client.id, "New job");
    return { client, job };
  })();
}

/**
 * When the brief names the client: reuse an existing client with that name,
 * or rename the draft client. Returns the client the job now belongs to.
 */
export function assignClientName(db: DB, jobId: string, clientName: string): ClientRow {
  return db.transaction(() => {
    const job = getJob(db, jobId);
    if (!job) throw new Error("Job not found");
    const current = getClient(db, job.client_id)!;
    if (current.name === clientName) return current;

    const existing = db
      .prepare("SELECT * FROM clients WHERE lower(name) = lower(?) AND id != ?")
      .get(clientName, current.id) as ClientRow | undefined;
    const isDraft = current.name === DRAFT_CLIENT_NAME;

    if (existing && isDraft) {
      updateJob(db, jobId, { client_id: existing.id });
      const left = (db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE client_id = ?").get(current.id) as { n: number }).n;
      if (left === 0) db.prepare("DELETE FROM clients WHERE id = ?").run(current.id);
      return existing;
    }
    if (!isDraft) return current; // a named client keeps its name and folder
    const base = slugify(clientName);
    let slug = base;
    for (let i = 2; db.prepare("SELECT 1 FROM clients WHERE slug = ? AND id != ?").get(slug, current.id); i++) slug = `${base}-${i}`;
    db.prepare("UPDATE clients SET name = ?, slug = ? WHERE id = ?").run(clientName, slug, current.id);
    return getClient(db, current.id)!;
  })();
}

// ---------- messages ----------

export interface MessageRow {
  id: number; job_id: string; agent_id: string; role: "user" | "assistant" | "system";
  content: string; api_json: string | null; hidden: number; created_at: string;
}

export function addMessage(
  db: DB,
  m: { job_id: string; agent_id: string; role: "user" | "assistant"; content: string; api_json?: unknown; hidden?: boolean },
): number {
  const r = db
    .prepare(
      `INSERT INTO messages (job_id, agent_id, role, content, api_json, hidden, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      m.job_id, m.agent_id, m.role, m.content,
      m.api_json === undefined ? null : JSON.stringify(m.api_json),
      m.hidden ? 1 : 0, new Date().toISOString(),
    );
  return Number(r.lastInsertRowid);
}

export function listMessages(db: DB, jobId: string, agentId: string): MessageRow[] {
  return db
    .prepare("SELECT * FROM messages WHERE job_id = ? AND agent_id = ? ORDER BY id ASC")
    .all(jobId, agentId) as MessageRow[];
}

// ---------- runs + usage ----------

export function updateRun(
  db: DB,
  id: string,
  patch: Partial<Pick<AgentRunRow, "status" | "summary" | "output_md" | "output_json" | "error" | "finished_at">>,
): void {
  const keys = Object.keys(patch);
  if (keys.length === 0) return;
  db.prepare(`UPDATE agent_runs SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...patch, id });
}

/** Records one API call's tokens + cost on the usage table, the run and the job. */
export function recordUsage(
  db: DB,
  u: {
    job_id: string; agent_id: string; run_id: string | null; model: string;
    input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number; cost_usd: number;
  },
): void {
  db.transaction(() => {
    db.prepare(
      `INSERT INTO token_usage (job_id, agent_id, run_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, created_at)
       VALUES (@job_id, @agent_id, @run_id, @model, @input_tokens, @output_tokens, @cache_read_tokens, @cache_write_tokens, @cost_usd, @created_at)`,
    ).run({ ...u, created_at: new Date().toISOString() });
    if (u.run_id) {
      db.prepare(
        `UPDATE agent_runs SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, cost_usd = cost_usd + ? WHERE id = ?`,
      ).run(u.input_tokens + u.cache_read_tokens + u.cache_write_tokens, u.output_tokens, u.cost_usd, u.run_id);
    }
  })();
}

// ---------- orchestrator state + job log ----------

export interface JobFlowState {
  /** Kai <-> Rosa rounds completed (failed reviews) in the current build. */
  qaLoops: number;
  /** Kai has built this round and Rosa hasn't reviewed it yet (so a resume doesn't rebuild). */
  rosaPending: boolean;
  /** A human gate the job is waiting at. */
  gate: null | "architecture" | "qa_stuck";
  /** A question an agent asked the owner. */
  question: null | { agentId: string; question: string };
  /** Owner instructions per agent: answers, change requests, guidance. */
  notes: Record<string, string[]>;
  questionsAsked: Record<string, number>;
  /** Last failure, shown with a Resume button. */
  error: null | { agentId: string; message: string };
  /**
   * Kai's check of every step (lib/handover). `pending`: Kai has built and the check has not finished yet.
   * `passes`: how often Kai was sent back to fill in what the check found. The rest is the last finished check.
   */
  handover?: {
    pending: boolean; passes: number;
    checkedAt?: string; live?: boolean; steps?: number;
    /** The owner's "You must do this" list: one plain-English step each. */
    owner?: string[];
    changed?: string[]; confirmed?: number; notChecked?: string[];
    /** What the office makes itself when the workflow is saved to n8n (a data table that does not exist yet). */
    later?: string[];
    /**
     * The data tables the office could make for the job when this check ran ("Create missing tables"; lib/handover/save.ts,
     * `TableOffer` in lib/handover/tables.ts). Only what the cards offer: the server reads n8n again before it makes anything.
     */
    make?: Array<{
      name: string; declared: string; columns: Array<{ name: string; type: string }>; rows: number;
      why: "missing" | "taken" | "columns" | "unclear"; instead: string | null; users: string[]; lacks: string[]; fromSteps: string[];
    }>;
    /** The job's webhooks: the full address to paste into the calling app (with the job's secret when it travels in the address). */
    addresses?: Array<{ step: string; method: string; url: string; secret: { sentAs: "query" | "header"; name: string } | null }>;
  };
  /** A random secret the office made for this job's webhook (Kai never invents one). Made once; a rebuild keeps it. */
  webhookSecret?: string;
  /**
   * n8n's own data tables of this job (lib/handover/setup.ts): for each table the build declares, the table in n8n
   * that stands for it. `made`: the office made it for this job; otherwise it was the owner's and no workflow used it.
   * The office never changes or deletes one.
   */
  tables?: Array<{ id: string; name: string; declared: string; made: boolean; at: string }>;
  /**
   * Every "[TEST]" data table the office made for this job's test copies (the owner's rule of 2026-12-08: "keep a
   * list of every [TEST] table the office creates, and show it in the job's report so I can delete old ones by
   * hand. Never delete a table yourself."). `of`: the declared table it stands in for. Entries are never taken off:
   * `gone` is when the office saw that n8n no longer has the table (the owner deleted it), so it is no longer shown.
   * `inUse`: something other than the job's own switched-off test copy was seen using the table (the owner turned
   * a [TEST] copy into a live app once, 2026-11-16). From then on it may hold real data: the office never empties
   * it or tests with it again, and tells the owner not to delete it. Never cleared.
   */
  testTables?: Array<{ id: string; name: string; of: string; at: string; gone?: string; inUse?: { at: string; by: string[] } }>;
  /** Set after "Push to my n8n". The workflows are always created inactive. */
  n8n?: {
    workflowId: string; url: string; errorWorkflowId: string | null; errorUrl: string | null; verified: boolean; pushedAt: string;
    /** n8n's version of each workflow as the office last saved it: a different version later means someone changed it in n8n. */
    versionId?: string | null; errorVersionId?: string | null;
  };
  /**
   * Workflows an earlier "Push to my n8n" made for this job, before the one in `n8n` replaced them on the record.
   * Kept so that "Delete from the office AND n8n" can list every workflow the office made (lib/job-delete.ts).
   */
  earlierPushes?: Array<{ workflowId: string; errorWorkflowId: string | null; pushedAt: string }>;
  /** "Fix or change this job": the owner's last change request on the finished job and where it stands (lib/self-fix/change.ts). */
  change?: { note: string; at: string; status: "rebuilding" | "testing" | "rebuild_failed" | "needs_answers" | "failed"; summary: string };
  /**
   * The finish line (lib/self-fix/finish.ts): the tested build put into the job's real workflow, and the go-live list.
   * "needs_approval": nothing was changed, because the real workflow is switched on or was changed in n8n since the office saved it.
   */
  finish?: {
    status: "applied" | "needs_approval" | "not_pushed" | "rolled_back";
    at: string;
    workflowId: string | null; url: string | null;
    /** True when the finish created the workflow; false when it updated the one already there. */
    created: boolean;
    /** Why the owner is asked first, and what applying would change. */
    reasons: string[]; changes: string[];
    /** Backups taken before the change (Roll back puts them back). */
    backups: Array<{ workflowId: string; backupId: string }>;
    wasLive: boolean;
    /** The owner's go-live list, in order. */
    list: string[];
  };
  /** Set after the [TEST] copy is uploaded; holds per-test pass/fail. */
  testRun?: {
    workflowId: string; url: string; trigger: "webhook" | "manual"; webhookPath: string | null; httpMethod: string;
    changes: string[]; todo?: string[]; createdAt: string;
    results: Record<string, { status: "pass" | "fail" | "not_run"; message: string; executionId: string | null; failedNode: string | null; nodesRun: string[]; at: string }>;
    /** How the office starts a run of the self-fix loop's copy by itself, for any kind of trigger. `trigger` stays what the hand test card knows. */
    start?: "webhook" | "form" | "chat" | "manual" | "schedule" | "app";
    /** The self-fix loop's copy: steps keep the owner's real logins and the office starts the runs itself. */
    auto?: boolean;
    /** Steps switched off in the copy for safety: they must stay off, and a test cannot require them. */
    switchedOff?: string[];
    /** The job's own "[TEST]" data tables this copy's Data Table steps use: emptied at the start of a pass through the tests. */
    tables?: Array<{ id: string; name: string }>;
  };
  /** What the owner is asked once per job before the office tests by itself (lib/self-fix). */
  testAsk?: {
    askedAt: string;
    /** Steps that would write into a real place during a test. */
    writes: Array<{ step: string; app: string }>;
    /** Message steps, per kind of step: where they could be pointed for a test. `param` null: they cannot be redirected and stay off. */
    messages: Array<{ nodeType: string; app: string; steps: string[]; param: string | null; login: string | null; choices: Array<{ name: string; value: string }>; mode: string }>;
  };
  /** The owner's answers, kept for the job. */
  testSetup?: { answeredAt: string; allowWrites: boolean; testChannels: Array<{ nodeType: string; param: string; value: unknown; label: string }> };
  /** Rosa's sample data was looked at once for IDs that are the same on every run (and written again if it had any). */
  freshIdsChecked?: boolean;
  /** What the owner added to this job's testing limit (US dollars), on top of the loop's own limit. Still inside the job's cost cap. */
  selfFixExtraUsd?: number;
  /** The self-fix loop: what it is doing now and everything it tried. */
  selfFix?: {
    status: "running" | "passed" | "needs_owner" | "stopped" | "paused" | "failed";
    startedAt: string; finishedAt: string | null;
    /** What the loop has cost on this job so far (all its runs), and its own limit. */
    spentUsd: number; limitUsd: number;
    /** One line: what is happening right now. */
    now: string;
    tries: Array<{
      test: string; run: number; status: "pass" | "fail" | "not_run"; message: string; executionId: string | null; at: string;
      step?: string | null; evidence?: string; cause?: string; fixBy?: "kai" | "owner" | "test_data"; fix?: string;
      /** The investigation of the step: what was read (the run, n8n's definition, the real data in the app) and what it showed. */
      checked?: string[];
    }>;
    /** What only the owner can do, with the exact clicks. */
    ownerSteps: string[];
    /** Steps that were left off for safety, so no test covered them. */
    notTested: string[];
    summary: string;
    /** What this go could not do: the titles counted on the office's "Can't do yet" list (lib/cant-do.ts). */
    cantDo?: string[];
    /** The job's own "[TEST]" data tables in n8n when this go ended (the office never deletes one), and what went wrong with them, if anything. */
    testTables?: { names: string[]; notes: string[]; used?: Array<{ name: string; by: string[] }> };
    /** Set when all tests passed: which build they passed on. The finish line refuses a build that changed since. */
    passedBuild?: string;
  };
}

export const EMPTY_FLOW: JobFlowState = { qaLoops: 0, rosaPending: false, gate: null, question: null, notes: {}, questionsAsked: {}, error: null };

export function getFlow(db: DB, jobId: string): JobFlowState {
  const row = db.prepare("SELECT state_json FROM jobs WHERE id = ?").get(jobId) as { state_json: string | null } | undefined;
  if (!row?.state_json) return structuredClone(EMPTY_FLOW);
  try {
    return { ...structuredClone(EMPTY_FLOW), ...(JSON.parse(row.state_json) as Partial<JobFlowState>) };
  } catch {
    return structuredClone(EMPTY_FLOW);
  }
}

export function setFlow(db: DB, jobId: string, flow: JobFlowState): void {
  db.prepare("UPDATE jobs SET state_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(flow), new Date().toISOString(), jobId);
}

export interface JobEventRow { id: number; job_id: string; agent_id: string; type: string; message: string; created_at: string }

export function addEvent(db: DB, jobId: string, agentId: string, type: string, message: string): void {
  db.prepare("INSERT INTO job_events (job_id, agent_id, type, message, created_at) VALUES (?, ?, ?, ?, ?)").run(
    jobId, agentId, type, message, new Date().toISOString(),
  );
}

export function listEvents(db: DB, jobId: string): JobEventRow[] {
  return db.prepare("SELECT * FROM job_events WHERE job_id = ? ORDER BY id ASC").all(jobId) as JobEventRow[];
}

/** The document (Markdown) from the agent's most recent finished run that has one. */
export function latestDocument(db: DB, jobId: string, agentId: string): string | null {
  const row = db
    .prepare(
      "SELECT output_md FROM agent_runs WHERE job_id = ? AND agent_id = ? AND status = 'done' AND output_md IS NOT NULL ORDER BY started_at DESC, rowid DESC LIMIT 1",
    )
    .get(jobId, agentId) as { output_md: string } | undefined;
  return row?.output_md ?? null;
}

/** Parsed output of the agent's most recent finished run that has one. */
export function latestOutput<T>(db: DB, jobId: string, agentId: string): T | null {
  const row = db
    .prepare(
      "SELECT output_json FROM agent_runs WHERE job_id = ? AND agent_id = ? AND status = 'done' AND output_json IS NOT NULL ORDER BY started_at DESC, rowid DESC LIMIT 1",
    )
    .get(jobId, agentId) as { output_json: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.output_json) as T;
  } catch {
    return null;
  }
}

/** Runs left "thinking" by a crash/restart are closed as interrupted. */
export function closeStaleRuns(db: DB, jobId: string): number {
  return db
    .prepare("UPDATE agent_runs SET status = 'error', error = 'Interrupted (the app stopped while this was running).', finished_at = ? WHERE job_id = ? AND status = 'thinking'")
    .run(new Date().toISOString(), jobId).changes;
}

export interface AgentCostRow { agent_id: string; calls: number; input_tokens: number; output_tokens: number; cost_usd: number }

/** Tokens and cost per agent for a job. */
export function costByAgent(db: DB, jobId: string): AgentCostRow[] {
  return db
    .prepare(
      `SELECT agent_id, COUNT(*) AS calls,
              SUM(input_tokens + cache_read_tokens + cache_write_tokens) AS input_tokens,
              SUM(output_tokens) AS output_tokens, SUM(cost_usd) AS cost_usd
       FROM token_usage WHERE job_id = ? GROUP BY agent_id ORDER BY cost_usd DESC`,
    )
    .all(jobId) as AgentCostRow[];
}

// ---------- demo data (Phase 1 only; no longer inserted by the app, kept for tests) ----------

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
