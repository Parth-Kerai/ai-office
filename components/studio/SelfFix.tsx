"use client";

import { useState } from "react";
import { SELF_FIX_TAG, approveQuestion, finishOffer, type LiveJob } from "@/lib/studio/work";
import type { ConfirmAsk } from "./AgentCard";

/**
 * Rosa's "Test and fix" card and its "Finish line" in the 3D office: the 2D
 * office's `SelfFixPanel` in this office's look. Every button calls the same
 * address with the same data. Nothing here decides anything: the office runs
 * the tests, fixes the build and guards the real workflow on the server,
 * exactly as it does for the 2D card. Changing a real workflow that is
 * switched on or was changed by hand, and rolling back, always ask first.
 */

async function post(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { error?: string; needsAnswers?: boolean };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}
const say = (err: unknown) => (err instanceof Error ? err.message : String(err));
const wide = { gridColumn: "1 / -1" } as const;

export function SelfFixCard({ jobId, live, onChanged, onConfirm }: { jobId: string; live: LiveJob; onChanged: () => void; onConfirm: (ask: ConfirmAsk) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [allowWrites, setAllowWrites] = useState(false);
  const [channels, setChannels] = useState<Record<string, string>>({});
  const sf = live.selfFix;
  // Any kind of trigger: the office starts a webhook, a form, a chat or a schedule itself, and stands in for an app's trigger with sample data.
  if (!sf || !live.hasBuild || live.job.status !== "done") return null;

  const call = (body: unknown) => post(`/api/jobs/${jobId}/self-fix`, body);
  /** Saves the answers if there are any, then starts; the office answers with the questions when it still needs them. */
  const run = async (first?: unknown) => {
    setBusy(true);
    setError(null);
    try {
      if (first) await call(first);
      const started = await call({ action: "start" });
      setAsking(started.needsAnswers === true);
    } catch (err) {
      setError(say(err));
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
      setError(say(err));
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  const state = sf.state;
  const working = state?.status === "running" || live.running;
  const tag = state ? SELF_FIX_TAG[state.status] : null;
  const ask = sf.ask;
  const finish = live.finish;
  const offer = finishOffer(finish);

  return (
    <section className="st-work" aria-label="Test and fix">
      <div className="st-work-head">
        <h3 className="st-section">Test and fix by itself</h3>
        {tag && <span className={`st-badge st-badge-${tag[1]}`}>{tag[0]}</span>}
        {sf.available && (
          <span className="st-work-btns">
            <button type="button" className={`st-btn ${state ? "" : "st-btn-primary"}`} disabled={busy || working} onClick={() => run()}>
              {busy ? "Starting…" : working ? "Working…" : state ? "Test and fix again" : "Test and fix"}
            </button>
          </span>
        )}
      </div>

      {!sf.available ? (
        <p className="st-caption">
          This needs n8n&apos;s MCP access token. Run <code>notepad .env</code>, fill in <code>N8N_MCP_TOKEN=</code> (n8n: Settings, Instance-level MCP, Connect, API key), save, and restart the app.
        </p>
      ) : !state && !asking ? (
        <p className="st-caption">
          The office runs every test in n8n itself, on a switched-off [TEST] copy. If a test fails, Rosa opens the real run and finds the cause, Kai fixes the build, and the test runs again: at most 3 fixes per
          test. It stops and tells you the exact clicks when only you can fix something. Running tests is free; reading a failed run and fixing cost money, with a limit of its own.
        </p>
      ) : null}

      {asking && ask && (
        <div className="st-work-todo">
          <p>
            <b>Before the first test of this job (asked once)</b>
          </p>
          {ask.writes.length > 0 && (
            <label style={{ display: "flex", gap: 8, alignItems: "flex-start", marginTop: 6 }}>
              <input type="checkbox" checked={allowWrites} onChange={(e) => setAllowWrites(e.target.checked)} />
              <span>
                Tests may write clearly fake records, marked [TEST], into the real place. These steps would write: {ask.writes.map((w) => `${w.step} (${w.app})`).join(", ")}. If you leave this off, they stay switched
                off and are reported as not tested.
              </span>
            </label>
          )}
          {ask.messages.map((m) => (
            <label key={m.nodeType} style={{ display: "block", marginTop: 6 }}>
              {m.app} message steps ({m.steps.join(", ")}): {m.param ? "send test messages to" : "cannot be pointed at a test channel, so they stay off and are reported as not tested."}
              {m.param && (
                <select style={{ display: "block", width: "100%", marginTop: 4, minHeight: 32 }} value={channels[m.nodeType] ?? ""} onChange={(e) => setChannels({ ...channels, [m.nodeType]: e.target.value })}>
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
          <p style={{ marginTop: 8 }}>
            <button type="button" className="st-btn st-btn-primary" disabled={busy} onClick={() => run({ action: "answer", allowWrites, channels: Object.fromEntries(ask.messages.map((m) => [m.nodeType, channels[m.nodeType] || null])) })}>
              Save and start
            </button>
          </p>
        </div>
      )}

      {state && (
        <>
          <p>{state.status === "running" ? state.now : state.summary}</p>
          {state.tries.length > 0 && (
            <ul className="st-tests">
              {state.tries.map((t, i) => (
                <li key={i}>
                  <span className={`st-badge st-badge-${t.status === "pass" ? "ok" : t.status === "fail" ? "bad" : "warn"}`}>{t.status === "pass" ? "PASS" : t.status === "fail" ? "FAIL" : "NOT RUN"}</span>
                  <span className="st-test-name">
                    {t.test} · run {t.run}
                  </span>
                  <span className="st-caption">{t.executionId ? `n8n run ${t.executionId}` : ""}</span>
                  {t.status !== "pass" && (
                    <span className="st-caption" style={wide}>
                      {t.message}
                    </span>
                  )}
                  {t.cause && (
                    <span style={wide}>
                      <b>Cause{t.step ? ` (at “${t.step}”)` : ""}:</b> {t.cause}
                    </span>
                  )}
                  {t.fix && (
                    <span style={wide}>
                      <b>{t.fixBy === "kai" ? "Kai's fix" : "Result"}:</b> {t.fix}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {state.ownerSteps.length > 0 && state.status !== "passed" && (
            <div className="st-work-todo">
              <b>What you must do</b>
              <ol className="st-work-steps">
                {state.ownerSteps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
            </div>
          )}
          {state.notTested.length > 0 && (
            <details className="st-work-more">
              <summary>Not tested ({state.notTested.length})</summary>
              <ul>
                {state.notTested.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </details>
          )}
          <p className="st-caption">
            Cost of testing and fixing on this job: ${state.spentUsd.toFixed(2)} of its ${state.limitUsd.toFixed(2)} limit (inside the job&apos;s cap).
          </p>
          {state.limitUsd - state.spentUsd < 0.25 && (
            <p className="st-caption">
              The testing limit is used up, so the office cannot pay for another fix on this job.{" "}
              <button type="button" className="st-btn" disabled={busy || working} onClick={() => act({ action: "raise_limit" })}>
                Add US$1.00 to the testing limit
              </button>
            </p>
          )}
        </>
      )}

      {state?.status === "passed" && (
        <div className="st-work-todo" aria-label="Finish line" style={{ background: "var(--st-washi-2)", boxShadow: "inset 3px 0 0 var(--st-ok)" }}>
          <div className="st-work-head">
            <b>Finish line</b>
            {offer.tag && <span className={`st-badge st-badge-${offer.tag[1]}`}>{offer.tag[0]}</span>}
            <span className="st-work-btns">
              {offer.button === "apply" && (
                <button type="button" className="st-btn st-btn-primary" disabled={busy || working} onClick={() => act({ action: "finish" })}>
                  Put the tested build into my real workflow
                </button>
              )}
              {offer.button === "create" && (
                <button type="button" className="st-btn st-btn-primary" disabled={busy || working} onClick={() => act({ action: "finish", create: true })}>
                  Create the real workflow in my n8n (switched off)
                </button>
              )}
              {offer.button === "approve" && finish && (
                <button
                  type="button"
                  className="st-btn"
                  disabled={busy || working}
                  onClick={() => onConfirm({ title: "Change the real workflow in n8n?", body: approveQuestion(finish), yes: "Apply anyway", danger: true, onYes: () => act({ action: "finish", approve: true }) })}
                >
                  Apply anyway…
                </button>
              )}
              {offer.rollBack && (
                <button
                  type="button"
                  className="st-btn"
                  disabled={busy || working}
                  onClick={() => onConfirm({ title: "Roll back?", body: "The real workflow in n8n is put back as it was before the finish.", yes: "Roll back", danger: true, onYes: () => act({ action: "rollback" }) })}
                >
                  Roll back…
                </button>
              )}
            </span>
          </div>
          {!finish && <p className="st-caption">All tests pass. The tested build is not in your real workflow yet. The office never switches a workflow on.</p>}
          {finish && finish.reasons.length > 0 && (
            <ul>
              {finish.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          )}
          {finish && finish.changes.length > 0 && (
            <details className="st-work-more" open={finish.status === "needs_approval"}>
              <summary>{finish.status === "applied" ? "What was changed in n8n" : "What applying would change"}</summary>
              <ul>
                {finish.changes.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </details>
          )}
          {finish && finish.list.length > 0 && (
            <>
              <p style={{ marginTop: 6 }}>
                <b>{finish.status === "applied" ? "Your go-live list" : "Your go-live list (once the build is in the real workflow)"}</b>
              </p>
              <ol className="st-work-steps" style={{ overflowWrap: "anywhere" }}>
                {finish.list.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
            </>
          )}
        </div>
      )}
      {error && <p className="st-work-error">{error}</p>}
    </section>
  );
}
