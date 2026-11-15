"use client";

import { useState } from "react";
import { SelfFixPanel } from "./SelfFixPanel";
import type { JobLive } from "./TeamBar";

async function post(url: string, body?: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

const box = "rounded-xl border border-line bg-paper px-3 py-3 text-sm";
const btn = "rounded-lg border border-line bg-panel px-3 py-1.5 text-sm hover:bg-black/[0.03] disabled:opacity-40";
const primary = "rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40";
const link = "text-accent underline";

/** Kai's panel: "Push to my n8n". Creates the workflow inactive; never activates it. */
export function PushPanel({ jobId, live, onChanged }: { jobId: string; live: JobLive; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!live.hasBuild) return null;

  const push = async () => {
    if (live.n8n && !window.confirm("This job was already pushed. Push again? It creates a second copy in n8n.")) return;
    // A build that did not pass its tests is only pushed after a second question.
    const untested = live.tested === "not_passed";
    if (untested && !window.confirm("This build has not passed its tests: the last “Test and fix” did not end with every test passing, or the build changed afterwards.\n\nPush it to n8n anyway? It is created switched off.")) return;
    setBusy(true);
    setError(null);
    try {
      await post(`/api/jobs/${jobId}/push`, untested ? { untested: true } : undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  return (
    <section className={box} aria-label="Push to n8n">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Your n8n</span>
        <button type="button" className={`ml-auto ${live.n8n ? btn : primary}`} disabled={busy} onClick={push}>
          {busy ? "Pushing…" : live.n8n ? "Push again" : "Push to my n8n"}
        </button>
      </div>
      {live.tested === "not_passed" && <p className="mt-1 text-xs text-warn">⚠️ This build has not passed its tests. Run “Test and fix” in Rosa&apos;s panel first.</p>}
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
  if (!live.hasBuild) return null;

  const act = async (key: string, body: unknown) => {
    setBusy(key);
    setError(null);
    try {
      await post(`/api/jobs/${jobId}/test-run`, body);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      onChanged();
    }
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
          <button type="button" className={`ml-auto ${tr ? btn : primary}`} disabled={busy !== null} onClick={() => act("create", { action: "create" })}>
            {busy === "create" ? "Uploading…" : tr ? "Replace with a fresh [TEST] copy" : "Upload [TEST] copy"}
          </button>
        )}
      </div>

      {!live.testable.ok ? (
        <p className="mt-1 text-xs text-muted">{live.testable.reason}</p>
      ) : !live.ownerEmailSet ? (
        <p className="mt-1 text-xs">
          Add your own email first: run <code className="rounded bg-panel px-1">notepad .env</code>, fill in <code className="rounded bg-panel px-1">OWNER_TEST_EMAIL=</code>,
          save, and restart the app. Test emails only ever go to that address.
        </p>
      ) : !tr ? (
        <p className="mt-1 text-xs text-muted">
          Uploads a safe copy named [TEST]: every email goes to your own address, messaging nodes are switched off, and it is never switched on.
          {live.testSheetSet
            ? " Google Sheets nodes use your test sheet, and your n8n credentials are attached."
            : " Set TEST_SHEET_ID in .env to have the Google Sheets nodes filled in for you."}
        </p>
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
