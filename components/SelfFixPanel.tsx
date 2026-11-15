"use client";

import { useState } from "react";
import type { JobLive } from "./TeamBar";

const box = "rounded-xl border border-line bg-paper px-3 py-3 text-sm";
const btn = "rounded-lg border border-line bg-panel px-3 py-1.5 text-sm hover:bg-black/[0.03] disabled:opacity-40";
const primary = "rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40";

const STATUS: Record<string, { label: string; tone: string }> = {
  running: { label: "WORKING", tone: "bg-accent/15 text-accent" },
  passed: { label: "ALL TESTS PASS", tone: "bg-ok/15 text-ok" },
  needs_owner: { label: "NEEDS YOU", tone: "bg-warn/15 text-warn" },
  stopped: { label: "STOPPED", tone: "bg-bad/15 text-bad" },
  paused: { label: "PAUSED", tone: "bg-warn/15 text-warn" },
  failed: { label: "STOPPED", tone: "bg-bad/15 text-bad" },
};

/**
 * Rosa's panel: "Test and fix". The office runs the job's tests in n8n by
 * itself (a switched-off [TEST] copy only), Rosa reads a failed run, Kai
 * fixes the build, and the test runs again. Asks once per job what tests may
 * write and where message steps may send.
 */
export function SelfFixPanel({ jobId, live, onChanged }: { jobId: string; live: JobLive; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [allowWrites, setAllowWrites] = useState(false);
  const [channels, setChannels] = useState<Record<string, string>>({});
  const sf = live.selfFix;
  // Any kind of trigger: the office starts a webhook, a form, a chat or a schedule itself, and stands in for an app's trigger with sample data.
  if (!sf || !live.hasBuild || live.job.status !== "done") return null;

  const call = async (body: unknown) => {
    const res = await fetch(`/api/jobs/${jobId}/self-fix`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    return data as { needsAnswers?: boolean; started?: boolean };
  };
  const run = async (first?: unknown) => {
    setBusy(true);
    setError(null);
    try {
      if (first) await call(first);
      const started = await call({ action: "start" });
      setAsking(started.needsAnswers === true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  /** A finish-line action: apply, apply anyway, create, or roll back. */
  const act = async (body: unknown) => {
    setBusy(true);
    setError(null);
    try {
      await call(body);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  const state = sf.state;
  const working = state?.status === "running" || live.running;
  const tag = state ? STATUS[state.status] : null;
  const ask = sf.ask;

  return (
    <section className={box} aria-label="Test and fix">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Test and fix by itself</span>
        {tag && <span className={`rounded-md px-1.5 py-0.5 text-xs font-semibold ${tag.tone}`}>{tag.label}</span>}
        {sf.available && (
          <button type="button" className={`ml-auto ${state ? btn : primary}`} disabled={busy || working} onClick={() => run()}>
            {busy ? "Starting…" : working ? "Working…" : state ? "Test and fix again" : "Test and fix"}
          </button>
        )}
      </div>

      {!sf.available ? (
        <p className="mt-1 text-xs">
          This needs n8n&apos;s MCP access token. Run <code className="rounded bg-panel px-1">notepad .env</code>, fill in{" "}
          <code className="rounded bg-panel px-1">N8N_MCP_TOKEN=</code> (n8n: Settings, Instance-level MCP, Connect, API key), save, and restart the app.
        </p>
      ) : !state && !asking ? (
        <p className="mt-1 text-xs text-muted">
          The office runs every test in n8n itself, on a switched-off [TEST] copy. If a test fails, Rosa opens the real run and finds the cause, Kai fixes the
          build, and the test runs again: at most 3 fixes per test. It stops and tells you the exact clicks when only you can fix something. Running tests is
          free; reading a failed run and fixing cost money, with a limit of its own.
        </p>
      ) : null}

      {asking && ask && (
        <div className="mt-2 space-y-2 rounded-lg border border-line bg-panel px-3 py-2 text-xs">
          <p className="font-semibold">Before the first test of this job (asked once)</p>
          {ask.writes.length > 0 && (
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-0.5" checked={allowWrites} onChange={(e) => setAllowWrites(e.target.checked)} />
              <span>
                Tests may write clearly fake records, marked [TEST], into the real place. These steps would write:{" "}
                {ask.writes.map((w) => `${w.step} (${w.app})`).join(", ")}. If you leave this off, they stay switched off and are reported as not tested.
              </span>
            </label>
          )}
          {ask.messages.map((m) => (
            <label key={m.nodeType} className="block">
              <span>
                {m.app} message steps ({m.steps.join(", ")}): {m.param ? "send test messages to" : "cannot be pointed at a test channel, so they stay off and are reported as not tested."}
              </span>
              {m.param && (
                <select
                  className="mt-1 block w-full rounded-md border border-line bg-paper px-2 py-1"
                  value={channels[m.nodeType] ?? ""}
                  onChange={(e) => setChannels({ ...channels, [m.nodeType]: e.target.value })}
                >
                  <option value="">No test channel: leave these steps off (not tested)</option>
                  {m.choices.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.name}
                    </option>
                  ))}
                </select>
              )}
            </label>
          ))}
          <button
            type="button"
            className={primary}
            disabled={busy}
            onClick={() => run({ action: "answer", allowWrites, channels: Object.fromEntries(ask.messages.map((m) => [m.nodeType, channels[m.nodeType] || null])) })}
          >
            Save and start
          </button>
        </div>
      )}

      {state && (
        <div className="mt-2 space-y-2 text-xs">
          <p>{state.status === "running" ? state.now : state.summary}</p>
          {state.tries.length > 0 && (
            <ul className="divide-y divide-line rounded-lg border border-line bg-panel">
              {state.tries.map((t, i) => (
                <li key={i} className="px-3 py-2">
                  <div className="flex items-center gap-2">
                    <span className={`rounded-md px-1.5 py-0.5 font-semibold ${t.status === "pass" ? "bg-ok/15 text-ok" : t.status === "fail" ? "bg-bad/15 text-bad" : "bg-warn/15 text-warn"}`}>
                      {t.status === "pass" ? "PASS" : t.status === "fail" ? "FAIL" : "NOT RUN"}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {t.test} · run {t.run}
                      {t.executionId ? ` · n8n run ${t.executionId}` : ""}
                    </span>
                  </div>
                  {t.status !== "pass" && <p className="mt-0.5 text-muted">{t.message}</p>}
                  {t.cause && (
                    <p className="mt-0.5">
                      <b>Cause{t.step ? ` (at “${t.step}”)` : ""}:</b> {t.cause}
                    </p>
                  )}
                  {t.fix && (
                    <p className="mt-0.5">
                      <b>{t.fixBy === "kai" ? "Kai's fix" : "Result"}:</b> {t.fix}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
          {state.ownerSteps.length > 0 && state.status !== "passed" && (
            <div className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2">
              <p className="font-semibold">What you must do</p>
              <ol className="mt-1 list-decimal space-y-0.5 pl-5">
                {state.ownerSteps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
            </div>
          )}
          {state.notTested.length > 0 && (
            <details>
              <summary className="cursor-pointer text-muted">Not tested ({state.notTested.length})</summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {state.notTested.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </details>
          )}
          <p className="text-muted">
            Cost of testing and fixing on this job: ${state.spentUsd.toFixed(2)} of its ${state.limitUsd.toFixed(2)} limit (inside the job&apos;s cap).
          </p>
          {state.limitUsd - state.spentUsd < 0.25 && (
            <p className="flex flex-wrap items-center gap-2">
              <span>The testing limit is used up, so the office cannot pay for another fix on this job.</span>
              <button type="button" className={btn} disabled={busy || working} onClick={() => act({ action: "raise_limit" })}>
                Add US$1.00 to the testing limit
              </button>
            </p>
          )}
        </div>
      )}
      {state?.status === "passed" && <FinishLine live={live} busy={busy || working} act={act} />}
      {error && <p className="mt-2 whitespace-pre-line text-xs text-bad">{error}</p>}
    </section>
  );
}

/**
 * The finish line: the tested build goes into the real workflow in n8n, and
 * the owner gets the go-live list. A workflow that is switched on, or that
 * was changed in n8n by hand, is only changed after the owner says yes here.
 * Nothing is ever switched on by the office.
 */
function FinishLine({ live, busy, act }: { live: JobLive; busy: boolean; act: (body: unknown) => void }) {
  const f = live.finish;
  const ask = (text: string, body: unknown) => {
    if (window.confirm(text)) act(body);
  };
  return (
    <div className="mt-3 space-y-2 rounded-lg border border-line bg-panel px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Finish line</span>
        {f?.status === "applied" && <span className="rounded-md bg-ok/15 px-1.5 py-0.5 font-semibold text-ok">{f.created ? "REAL WORKFLOW CREATED" : "IN YOUR REAL WORKFLOW"}</span>}
        {f?.status === "needs_approval" && <span className="rounded-md bg-warn/15 px-1.5 py-0.5 font-semibold text-warn">NOT CHANGED: YOUR YES NEEDED</span>}
        {f?.status === "rolled_back" && <span className="rounded-md bg-line px-1.5 py-0.5 font-semibold text-muted">ROLLED BACK</span>}
        <span className="ml-auto flex flex-wrap gap-2">
          {(!f || f.status === "rolled_back") && (
            <button type="button" className={primary} disabled={busy} onClick={() => act({ action: "finish" })}>
              Put the tested build into my real workflow
            </button>
          )}
          {f?.status === "not_pushed" && (
            <button type="button" className={primary} disabled={busy} onClick={() => act({ action: "finish", create: true })}>
              Create the real workflow in my n8n (switched off)
            </button>
          )}
          {f?.status === "needs_approval" && (
            <button
              type="button"
              className={btn}
              disabled={busy}
              onClick={() =>
                ask(
                  `Change the real workflow in n8n?\n\n${f.reasons.join("\n")}\n\n${f.changes.join("\n")}\n\nA backup is saved first, and "Roll back" puts the old workflow back.` +
                    (f.wasLive ? "\n\nIt is switched on: the tested version goes live at once." : ""),
                  { action: "finish", approve: true },
                )
              }
            >
              Apply anyway…
            </button>
          )}
          {f?.status === "applied" && f.backups.length > 0 && (
            <button type="button" className={btn} disabled={busy} onClick={() => ask("Put the real workflow back as it was before the finish?", { action: "rollback" })}>
              Roll back…
            </button>
          )}
        </span>
      </div>
      {!f && <p className="text-muted">All tests pass. The tested build is not in your real workflow yet. The office never switches a workflow on.</p>}
      {f && f.reasons.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5">
          {f.reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      )}
      {f && f.changes.length > 0 && (
        <details open={f.status === "needs_approval"}>
          <summary className="cursor-pointer text-muted">{f.status === "applied" ? "What was changed in n8n" : "What applying would change"}</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {f.changes.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </details>
      )}
      {f && f.list.length > 0 && (
        <div>
          <p className="font-semibold">{f.status === "applied" ? "Your go-live list" : "Your go-live list (once the build is in the real workflow)"}</p>
          <ol className="mt-1 list-decimal space-y-0.5 break-words pl-5">
            {f.list.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
