import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createClient, createDraftJob, createJob, getDefaultJobCap, getJob, openDb, setDefaultJobCap, type DB } from "@/lib/db";
import { DEFAULT_JOB_CAP_USD, MAX_JOB_CAP_USD, MIN_JOB_CAP_USD, checkJobCap, storedJobCap } from "@/lib/job-cap";
import { transition, type JobState } from "@/lib/job-state";
import { SELF_FIX_LIMIT_USD } from "@/lib/self-fix/loop";
import { raisedCap } from "@/lib/studio/chat";
import { capAfterRaise } from "@/lib/studio/work";
import { POST } from "@/app/api/settings/job-cap/route";

const src = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

describe("the spending cap for new jobs: the amounts accepted", () => {
  it("starts at US$10, from US$1 to US$50 (the ceiling Raise cap has)", () => {
    expect([DEFAULT_JOB_CAP_USD, MIN_JOB_CAP_USD, MAX_JOB_CAP_USD]).toEqual([10, 1, 50]);
  });
  it("takes a number or a number written out, kept to whole cents", () => {
    expect(checkJobCap(10)).toEqual({ ok: true, usd: 10 });
    expect(checkJobCap("12.5")).toEqual({ ok: true, usd: 12.5 });
    expect(checkJobCap(7.456)).toEqual({ ok: true, usd: 7.46 });
    expect(checkJobCap(1)).toEqual({ ok: true, usd: 1 });
    expect(checkJobCap(50)).toEqual({ ok: true, usd: 50 });
  });
  it("refuses nothing, words, and amounts outside US$1 to US$50", () => {
    for (const bad of [undefined, null, "", "  ", "ten", NaN, Infinity, 0, 0.99, -5, 50.01, 1000, {}, [10]]) {
      expect(checkJobCap(bad).ok, String(bad)).toBe(false);
    }
  });
  it("a saved value that cannot be read counts as never saved", () => {
    expect(storedJobCap(undefined)).toBe(10);
    expect(storedJobCap(null)).toBe(10);
    expect(storedJobCap("25")).toBe(25);
    expect(storedJobCap("rubbish")).toBe(10);
    expect(storedJobCap("500")).toBe(10);
  });
});

describe("the spending cap for new jobs: the office's database", () => {
  let db: DB;
  beforeEach(() => {
    db = openDb(":memory:");
  });

  it("is US$10 until the owner saves another amount", () => {
    expect(getDefaultJobCap(db)).toBe(10);
    expect(setDefaultJobCap(db, 15)).toBe(15);
    expect(getDefaultJobCap(db)).toBe(15);
    setDefaultJobCap(db, 4.5);
    expect(getDefaultJobCap(db)).toBe(4.5);
    expect(db.prepare("SELECT COUNT(*) AS n FROM office_settings").get()).toEqual({ n: 1 });
  });
  it("refuses to save an amount outside the range, and keeps the old one", () => {
    setDefaultJobCap(db, 12);
    expect(() => setDefaultJobCap(db, 0)).toThrow(/between US\$1 and US\$50/);
    expect(() => setDefaultJobCap(db, 51)).toThrow();
    expect(getDefaultJobCap(db)).toBe(12);
  });
  it("every new job starts with the setting: + New in both offices, and Hana's redesign job", () => {
    const c = createClient(db, "Acme");
    expect(createJob(db, c.id, "Before").cost_cap_usd).toBe(10);
    expect(createDraftJob(db).job.cost_cap_usd).toBe(10);
    setDefaultJobCap(db, 20);
    expect(createJob(db, c.id, "After").cost_cap_usd).toBe(20);
    expect(createDraftJob(db).job.cost_cap_usd).toBe(20);
    // Hana's "Start redesign job" makes its job with createJob or createDraftJob and no cap of its own
    expect(src("lib/hana/handoffs.ts")).toContain("client ? createJob(db, client.id, title) : createDraftJob(db).job");
  });
  it("a cap given by the caller still wins (the proof and the drill set their own)", () => {
    const c = createClient(db, "Acme");
    setDefaultJobCap(db, 20);
    expect(createJob(db, c.id, "Own cap", 0.5).cost_cap_usd).toBe(0.5);
  });
  it("saving it never changes the cap of a job that exists", () => {
    const c = createClient(db, "Acme");
    const old = createJob(db, c.id, "Old job", 2);
    setDefaultJobCap(db, 30);
    expect(getJob(db, old.id)!.cost_cap_usd).toBe(2);
  });
  it("is kept in the office's own database, so it is in every backup", () => {
    const cols = (db.prepare("PRAGMA table_info(office_settings)").all() as { name: string }[]).map((x) => x.name);
    expect(cols).toEqual(["key", "value", "updated_at"]);
  });
});

describe("the spending cap for new jobs: the address both offices call", () => {
  const holder = globalThis as unknown as { __aiOfficeDb?: DB };
  let before: DB | undefined;
  let db: DB;
  beforeEach(() => {
    before = holder.__aiOfficeDb;
    db = openDb(":memory:");
    holder.__aiOfficeDb = db;
  });
  afterEach(() => {
    holder.__aiOfficeDb = before;
  });
  const post = (body: unknown, headers: Record<string, string> = { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" }) =>
    POST(new Request("http://127.0.0.1:3000/api/settings/job-cap", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));

  it("saves an amount and answers with it", async () => {
    const res = await post({ capUsd: 15 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, capUsd: 15 });
    expect(getDefaultJobCap(db)).toBe(15);
  });
  it("refuses an amount outside the range and saves nothing", async () => {
    for (const capUsd of [0, 51, "ten", null]) {
      const res = await post({ capUsd });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/US\$1 and US\$50|amount in US dollars/);
    }
    expect(getDefaultJobCap(db)).toBe(10);
  });
  it("answers only this computer: another site, or another name for it, is refused", async () => {
    expect((await post({ capUsd: 20 }, { host: "127.0.0.1:3000", origin: "https://evil.example" })).status).toBe(403);
    expect((await post({ capUsd: 20 }, { host: "evil.example:3000", origin: "http://evil.example:3000" })).status).toBe(403);
    expect(getDefaultJobCap(db)).toBe(10);
    const route = src("app/api/settings/job-cap/route.ts");
    expect(route.indexOf("isSameOrigin(req)")).toBeLessThan(route.indexOf("getDb()"));
    expect(route).not.toMatch(/export async function (GET|PUT|PATCH|DELETE)/);
  });
  it("changes no job: it only saves the setting", () => {
    const route = src("app/api/settings/job-cap/route.ts");
    expect(route).not.toMatch(/updateJob|cost_cap_usd|UPDATE jobs/);
  });
});

describe("the spending cap for new jobs: the 2D card and its 3D twin", () => {
  const twoD = src("components/SettingsClient.tsx");
  const threeD = src("components/studio/SettingsPanel.tsx");
  it("both call the same address with the same data", () => {
    for (const file of [twoD, threeD]) {
      expect(file).toContain('fetch("/api/settings/job-cap", {');
      expect(file).toMatch(/body: JSON\.stringify\(\{ capUsd: Number\((amount|capAmount)\) \}\)/);
      expect(file).toContain("Spending cap for new jobs");
      expect(file).toContain("It applies to jobs started after you");
      expect(file).toContain("testing limit");
    }
  });
  it("both pages read the saved amount on the server and pass it in", () => {
    for (const page of ["app/settings/page.tsx", "app/preview/office/page.tsx"]) {
      expect(src(page)).toMatch(/jobCap = \{ usd: getDefaultJobCap\(getDb\(\)\)|jobCap: \{ usd: getDefaultJobCap\(db\)/);
    }
  });
  it("a job the 3D chat made a moment ago shows the setting, not a fixed US$2", () => {
    const preview = src("components/studio/StudioPreview.tsx");
    expect(preview).toContain("cost_cap_usd: settings.jobCap.usd");
    expect(preview).not.toContain("cost_cap_usd: 2 ");
  });
});

describe("the spending cap for new jobs: what stays as it was", () => {
  it("Raise cap still adds US$2 per press, up to US$50", () => {
    expect([capAfterRaise(10), raisedCap(10)]).toEqual([12, 12]);
    for (const file of ["components/TeamBar.tsx", "components/ChatBar.tsx"]) expect(src(file)).toContain("Math.ceil(");
    const s = { stage: "build_qa", status: "paused", cost_usd: 10, cost_cap_usd: 10 } as unknown as JobState;
    expect(transition(s, { type: "cap_raised", newCapUsd: 12 }).cost_cap_usd).toBe(12);
    expect(() => transition(s, { type: "cap_raised", newCapUsd: 51 })).toThrow(/\$50/);
  });
  it("the testing limit of Test and fix stays US$1.50", () => {
    expect(SELF_FIX_LIMIT_USD).toBe(1.5);
  });
  it("Hana's own cap per problem card stays US$2", () => {
    expect(src("lib/db.ts")).toMatch(/hana_issues[\s\S]*cost_cap_usd {3}REAL NOT NULL DEFAULT 2,/);
  });
});
