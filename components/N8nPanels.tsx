"use client";

import { useState } from "react";
import {
  MAKE_TABLES, MAKING_TABLES, OPEN_HINT, checkedLine, copyIntro, didLines, makeTablesHint, makeTablesQuestion, openHeading, openQuestion, openWarning, saveFlags, shownTables, tablesLine,
  testTablesLine,
} from "@/lib/save-words";
import { SelfFixPanel } from "./SelfFixPanel";
import type { JobLive } from "./TeamBar";

async function post(url: string, body?: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  // A refused save still says what the office did just before it stopped (`prepared`).
  if (!res.ok) throw Object.assign(new Error(data.error ?? `HTTP ${res.status}`), { prepared: data.prepared });
  return data;
}

/** What the office did at the last click: the tables it made and the values it filled in. */
function Did({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <div className="mt-2 rounded-lg border border-line bg-panel px-3 py-2 text-xs">
      <p className="font-semibold">What the office did just now</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {lines.map((l, i) => (
          <li key={i}>{l}</li>
        ))}
      </ul>
    </div>
  );
}

const box = "rounded-xl border border-line bg-paper px-3 py-3 text-sm";
const btn = "rounded-lg border border-line bg-panel px-3 py-1.5 text-sm hover:bg-black/[0.03] disabled:opacity-40";
const primary = "rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40";
const link = "text-accent underline";

/**
 * Kai's panel: "Push to my n8n" and "Check again". Push creates the workflow inactive; it never activates it.
 * Before it saves, the office makes the data tables the build declares and checks every step against n8n once
 * more. While something is still open the workflow is only saved after a question of its own.
 *
 * "Create missing tables" (shown when the last check found data tables the office can make): makes exactly the
 * tables its question lists, then the office checks every step again by itself. It saves no workflow.
 */
export function PushPanel({ jobId, live, onChanged }: { jobId: string; live: JobLive; onChanged: () => void }) {
  const [busy, setBusy] = useState<null | "push" | "check" | "tables">(null);
  const [error, setError] = useState<string | null>(null);
  const [did, setDid] = useState<string[]>([]);
  if (!live.hasBuild) return null;

  /** What the last check of every step left for the owner. */
  const open = live.handover?.owner ?? [];
  const later = live.handover?.later ?? [];
  /** The data tables the office could make when that check ran. */
  const make = live.handover?.make ?? [];
  const checked = checkedLine(live.handover, (iso) => new Date(iso).toLocaleString());
  const tables = tablesLine(live.tables);

  const run = async (what: "push" | "check" | "tables", send: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    setDid([]);
    try {
      setDid(didLines(await send()));
    } catch (err) {
      const said = err instanceof Error ? err.message : String(err);
      setError(said);
      setDid(didLines(err, said));
    } finally {
      setBusy(null);
      onChanged();
    }
  };

  const push = () => {
    if (live.n8n && !window.confirm("This job was already pushed. Push again? It creates a second copy in n8n.")) return;
    // A build that did not pass its tests is only pushed after a second question.
    const untested = live.tested === "not_passed";
    if (untested && !window.confirm("This build has not passed its tests: the last “Test and fix” did not end with every test passing, or the build changed afterwards.\n\nPush it to n8n anyway? It is created switched off.")) return;
    // A workflow with something still open is only saved after a question of its own.
    const unfilled = open.length;
    const ask = openQuestion("push", unfilled);
    if (unfilled > 0 && !window.confirm(`${ask.title}\n\n${ask.body}`)) return;
    void run("push", () => post(`/api/jobs/${jobId}/push`, saveFlags(untested, unfilled)));
  };
  // Free: it looks in n8n and fills in what is there now. It saves nothing to n8n.
  const check = () => void run("check", () => post(`/api/jobs/${jobId}/check`));
  // Only from the owner's yes to the exact list: the request names what the question showed, and the server makes nothing else.
  const makeTables = () => {
    const ask = makeTablesQuestion(make);
    if (!window.confirm(`${ask.title}\n\n${ask.body}`)) return;
    void run("tables", () => post(`/api/jobs/${jobId}/tables`, shownTables(make)));
  };

  return (
    <section className={box} aria-label="Push to n8n">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Your n8n</span>
        <button type="button" className={`ml-auto ${btn}`} disabled={busy !== null} onClick={check} title="Free. Looks in your n8n and fills in what is there now. It saves nothing to n8n.">
          {busy === "check" ? "Checking…" : "Check again"}
        </button>
        <button type="button" className={live.n8n ? btn : primary} disabled={busy !== null} onClick={push}>
          {busy === "push" ? "Pushing…" : live.n8n ? "Push again" : "Push to my n8n"}
        </button>
      </div>
      {live.tested === "not_passed" && <p className="mt-1 text-xs text-warn">⚠️ This build has not passed its tests. Run “Test and fix” in Rosa&apos;s panel first.</p>}
      {checked && <p className="mt-1 text-xs text-muted">{checked}</p>}
      {open.length > 0 && (
        <div className="mt-2 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-xs">
          <p className="font-semibold">{openHeading(open.length)}</p>
          <ol className="mt-1 list-decimal space-y-0.5 pl-5">
            {open.map((o, i) => (
              <li key={i}>{o}</li>
            ))}
          </ol>
          <p className="mt-1 text-muted">{OPEN_HINT}</p>
        </div>
      )}
      {later.length > 0 && (
        <div className="mt-2 text-xs">
          <p className="font-semibold">The office does this when you save the workflow to n8n</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {later.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </div>
      )}
      {make.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <button type="button" className={btn} disabled={busy !== null} onClick={makeTables}>
            {busy === "tables" ? MAKING_TABLES : MAKE_TABLES}
          </button>
          <span className="text-muted">{makeTablesHint(make)}</span>
        </div>
      )}
      {tables && <p className="mt-1 text-xs text-muted">{tables}</p>}
      <Did lines={did} />
      {live.n8n ? (
        <div className="mt-2 space-y-1">
          <p>
            {live.n8n.verified ? "✅ Saved in n8n and read back." : "⚠️ Saved, but the copy read back from n8n differs. Open it and check."}{" "}
            <span className="text-muted">It is switched off. Only you can switch it on, in n8n.</span>
          </p>
          <p>
            <a className={link} href={live.n8n.url} target="_blank" rel="noreferrer">
              Open the workflow in n8n ↗
            </a>
            {live.n8n.errorUrl && (
              <>
                {" · "}
                <a className={link} href={live.n8n.errorUrl} target="_blank" rel="noreferrer">
                  Open the error workflow ↗
                </a>
              </>
            )}
          </p>
          <p className="text-xs text-muted">
            Steps keep the saved logins of yours that the build names; a step with a stand-in login arrives without one (see “You must do this” in the notes below). Pushed{" "}
            {new Date(live.n8n.pushedAt).toLocaleString()}.
          </p>
        </div>
      ) : (
        <p className="mt-1 text-xs text-muted">Uploads this workflow to your n8n, switched off, and reads it back to confirm. It never switches it on.</p>
      )}
      {error && <p className="mt-2 text-xs text-bad">{error}</p>}
    </section>
  );
}

/** Rosa's panel: test run in n8n with pass/fail per test. */
export function TestRunPanel({ jobId, live, onChanged }: { jobId: string; live: JobLive; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [did, setDid] = useState<string[]>([]);
  if (!live.hasBuild) return null;

  const act = async (key: string, body: unknown) => {
    setBusy(key);
    setError(null);
    setDid([]);
    try {
      setDid(didLines(await post(`/api/jobs/${jobId}/test-run`, body)));
    } catch (err) {
      const said = err instanceof Error ? err.message : String(err);
      setError(said);
      setDid(didLines(err, said));
    } finally {
      setBusy(null);
      onChanged();
    }
  };
  /** How many things Kai's last check left open. A copy of such a workflow is only uploaded after a question. */
  const unfilled = (live.handover?.owner ?? []).length;
  /** Every "[TEST]" table the office made for this job, so the owner can delete old ones by hand. */
  const testTables = testTablesLine(live.testTables, live.testTablesUsed);
  const upload = () => {
    const ask = openQuestion("copy", unfilled);
    if (unfilled > 0 && !window.confirm(`${ask.title}\n\n${ask.body}`)) return;
    void act("create", unfilled > 0 ? { action: "create", unfilled } : { action: "create" });
  };

  const tr = live.testRun;
  const tests = tr?.trigger === "manual" ? [{ fileName: "manual-run", description: "The run you start in n8n with “Execute workflow”." }] : live.payloads;
  const badge = (s?: string) =>
    s === "pass" ? <span className="rounded-md bg-ok/15 px-1.5 py-0.5 text-xs font-semibold text-ok">PASS</span>
    : s === "fail" ? <span className="rounded-md bg-bad/15 px-1.5 py-0.5 text-xs font-semibold text-bad">FAIL</span>
    : s === "not_run" ? <span className="rounded-md bg-warn/15 px-1.5 py-0.5 text-xs font-semibold text-warn">NOT RUN</span>
    : <span className="rounded-md bg-line px-1.5 py-0.5 text-xs text-muted">—</span>;

  return (
    <>
    {/* The office tests and fixes by itself (lib/self-fix); the card below is testing by hand, as before. */}
    <SelfFixPanel jobId={jobId} live={live} onChanged={onChanged} />
    <section className={box} aria-label="Test run in n8n">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Test run in n8n</span>
        {live.testable.ok && live.ownerEmailSet && (
          <button type="button" className={`ml-auto ${tr ? btn : primary}`} disabled={busy !== null} onClick={upload}>
            {busy === "create" ? "Uploading…" : tr ? "Replace with a fresh [TEST] copy" : "Upload [TEST] copy"}
          </button>
        )}
      </div>

      {live.testable.ok && unfilled > 0 && <p className="mt-1 text-xs text-warn">{openWarning(unfilled)}</p>}
      <Did lines={did} />
      {testTables && <p className="mt-1 text-xs text-muted">{testTables}</p>}
      {!live.testable.ok ? (
        <p className="mt-1 text-xs text-muted">{live.testable.reason}</p>
      ) : !live.ownerEmailSet ? (
        <p className="mt-1 text-xs">
          Add your own email first: run <code className="rounded bg-panel px-1">notepad .env</code>, fill in <code className="rounded bg-panel px-1">OWNER_TEST_EMAIL=</code>,
          save, and restart the app. Test emails only ever go to that address.
        </p>
      ) : !tr ? (
        <p className="mt-1 text-xs text-muted">{copyIntro(live.testSheetSet)}</p>
      ) : (
        <div className="mt-2 space-y-2">
          <ol className="list-decimal space-y-0.5 pl-5 text-xs">
            <li>
              <a className={link} href={tr.url} target="_blank" rel="noreferrer">
                Open the [TEST] workflow in n8n ↗
              </a>{" "}
              {tr.todo && tr.todo.length > 0
                ? "and do what is listed under “Still to do by hand” below."
                : tr.todo
                  ? "Nothing to fix: your test sheet and credentials are already set."
                  : "and pick your credentials in the nodes that need them (use a test sheet, not the client’s)."}
            </li>
            <li>
              In n8n, click <b>Execute workflow</b>.{" "}
              {tr.trigger === "webhook" ? "It now waits for one test event." : "Let it finish."}
            </li>
            <li>{tr.trigger === "webhook" ? "Back here, press Send on a test. Repeat steps 2-3 for each test." : "Back here, press Check result."}</li>
          </ol>
          <ul className="divide-y divide-line rounded-lg border border-line bg-panel">
            {tests.length === 0 && <li className="px-3 py-2 text-xs text-muted">Rosa wrote no sample payloads for this job.</li>}
            {tests.map((t) => {
              const r = tr.results[t.fileName];
              return (
                <li key={t.fileName} className="px-3 py-2">
                  <div className="flex items-center gap-2">
                    {badge(r?.status)}
                    <span className="min-w-0 flex-1 truncate font-medium" title={t.description}>
                      {t.fileName}
                    </span>
                    <button type="button" className={btn} disabled={busy !== null} onClick={() => act(t.fileName, { action: "run", test: t.fileName })}>
                      {busy === t.fileName ? "Running…" : tr.trigger === "webhook" ? "Send" : "Check result"}
                    </button>
                  </div>
                  <p className="mt-0.5 text-xs text-muted">{r ? r.message : t.description}</p>
                </li>
              );
            })}
          </ul>
          {tr.todo && tr.todo.length > 0 && (
            <div className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-xs">
              <p className="font-semibold">Still to do by hand in n8n</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {tr.todo.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </div>
          )}
          {tr.changes.length > 0 && (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted">What the app changed in the test copy ({tr.changes.length})</summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {tr.changes.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {error && <p className="mt-2 whitespace-pre-line text-xs text-bad">{error}</p>}
    </section>
    </>
  );
}
