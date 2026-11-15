"use client";

import { useEffect, useState } from "react";
import { AGENT_BY_ID, type AgentId } from "@/config/agents";
import type { HanaOverview, IssueView } from "@/lib/hana/service";
import {
  HANDOFF_LABEL, LIGHT_LABEL, OTHER_CLIENT, ROLE_LABEL, TONE_LABEL, checkNote, closedLabel, diffCell, diffPath, kindLabel, matchesFilter, ownerLine,
  recheckNote, stepLine, stepSpeech, summaryLine, toneOf, watchingLine,
} from "@/lib/studio/hana";
import type { ConfirmAsk } from "./AgentCard";
import { VOICE_LANGUAGES } from "./ChatPanel";

/**
 * Hana in the 3D office (Phase C, step 3): her problem cards, "Fix it for me", "Teach me", and the tasks
 * she hands to the team.
 *
 * Every button here calls the address the 2D office's button calls (`components/HanaPanel.tsx`,
 * `components/AgentPanel.tsx`), with the same data. Hana's safety rules live on the server and are
 * untouched: no change to a live workflow without the owner's explicit approval, a passing test before
 * "Approve", a backup for every fix, nothing ever switched on. This file is only another place to press
 * the same buttons.
 */

type Step = { title: string; where: string; change: string; why: string };
type Overview = HanaOverview;

const say = (err: unknown) => (err instanceof Error ? err.message : String(err));
const when = (iso: string | null) => {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(d);
};

async function call(issueId: string, action: string, body?: unknown) {
  const res = await fetch(`/api/hana/issues/${issueId}/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

/** What "Start redesign job" returns: the job, and whether its brief is already with Maya. */
interface RedesignStarted { jobId: string; title: string; clientName: string | null; brief: string; existed: boolean; briefSent: boolean; note: string | null }

/** Creates the redesign job for a task Hana handed to Lena or Kai (or finds it), and gives its brief to Maya. */
async function startRedesignJob(handoffId: string): Promise<RedesignStarted> {
  const res = await fetch(`/api/hana/handoffs/${handoffId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ startRedesignJob: true }) });
  const data = (await res.json().catch(() => ({}))) as { error?: string; job?: RedesignStarted };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data.job as RedesignStarted;
}

// ---------- Hana's own panel ----------

export function HanaPanelBody({ overview, onChanged, onConfirm, onOpenJob }: {
  /** Null while her overview is being read. */
  overview: Overview | null;
  /** Something changed: read Hana's overview again. */
  onChanged: () => void;
  onConfirm: (ask: ConfirmAsk) => void;
  /** A redesign job was started and its brief is with Maya: open it. */
  onOpenJob: (jobId: string) => void;
}) {
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [clientFilter, setClientFilter] = useState("");
  const [jobFilter, setJobFilter] = useState("");
  const light = overview?.light ?? "green";
  const clientOptions = overview?.clients ?? [];
  const jobOptions = clientOptions.find((c) => c.id === clientFilter)?.jobs ?? [];
  const shown = (list: IssueView[] | undefined) => (list ?? []).filter((i) => matchesFilter(i, clientFilter, jobFilter));
  const shownOpen = shown(overview?.open);
  const shownAdvice = shown(overview?.advice);
  const shownClosed = shown(overview?.closed);

  async function checkNow() {
    setChecking(true);
    setNote(null);
    try {
      const res = await fetch("/api/hana/check", { method: "POST" });
      const data = (await res.json()) as { result: Parameters<typeof checkNote>[0] };
      setNote(checkNote(data.result));
    } catch (err) {
      setNote(say(err));
    } finally {
      setChecking(false);
      onChanged();
    }
  }
  const card = (issue: IssueView) => (
    <IssueCard key={issue.id} issue={issue} open={openId === issue.id} onToggle={() => setOpenId(openId === issue.id ? null : issue.id)} onChanged={onChanged} onConfirm={onConfirm} onOpenJob={onOpenJob} />
  );

  return (
    <>
      <div className="st-hana-bar">
        <span className={`st-hana-light st-hana-light-${light}`}>
          <span className={`st-dot st-dot-${light === "red" ? "bad" : light === "amber" ? "busy" : "ok"}`} aria-hidden />
          {LIGHT_LABEL[light] ?? light}
        </span>
        <span className="st-caption">
          Last check: {when(overview?.lastCheck ?? null)} · every {overview?.everyMinutes ?? 2} minutes · {overview?.lessons ?? 0} lesson{overview?.lessons === 1 ? "" : "s"} learned
        </span>
        <button type="button" className="st-btn" disabled={checking || overview?.checking} onClick={checkNow}>
          {checking || overview?.checking ? "Checking…" : "Check now"}
        </button>
      </div>

      {overview && (
        <div className="st-hana-bar st-hana-filters">
          <label className="st-caption" htmlFor="st-hana-client">
            Client
          </label>
          <select id="st-hana-client" className="st-select" value={clientFilter} onChange={(e) => { setClientFilter(e.target.value); setJobFilter(""); }}>
            <option value="">All clients ({overview.open.length})</option>
            {clientOptions.map((c) => (
              <option key={c.id ?? OTHER_CLIENT} value={c.id ?? OTHER_CLIENT}>
                {c.name} ({c.open})
              </option>
            ))}
          </select>
          <label className="st-caption" htmlFor="st-hana-job">
            Job
          </label>
          <select id="st-hana-job" className="st-select" value={jobFilter} onChange={(e) => setJobFilter(e.target.value)} disabled={jobOptions.length === 0}>
            <option value="">All jobs</option>
            {jobOptions.map((j) => (
              <option key={j.id} value={j.id}>
                {j.title} ({j.open})
              </option>
            ))}
          </select>
          <span className="st-caption st-hana-count">
            {overview.watching.officeWorkflows} built here · {overview.watching.clients} client{overview.watching.clients === 1 ? "" : "s"}
          </span>
        </div>
      )}

      <div className="st-agent-body st-hana-body" id="st-tabpanel" tabIndex={0}>
        {note && <p className="st-hana-note">{note}</p>}
        {overview?.lastError && (
          <p className="st-work-error" role="alert">
            The last check could not finish: {overview.lastError}
          </p>
        )}
        {!overview && <p className="st-caption">Reading Hana&apos;s cards…</p>}
        {overview && overview.open.length > 0 && shownOpen.length === 0 && <p className="st-caption">No open problems for this filter.</p>}
        {overview && overview.open.length === 0 && (
          <p className="st-hana-clear">
            No open problems. Hana checks every workflow in your n8n (switched on or not, [TEST] copies too) and every kind of run: failed runs, hidden step errors, switched-off steps, missing logins, values never filled in, webhooks, schedules, stuck runs, and runs that do nothing.
          </p>
        )}
        {shownOpen.map(card)}
        {shownAdvice.length > 0 && (
          <details className="st-hana-group st-hana-group-advice">
            <summary>Advice ({shownAdvice.length}): things to tidy up, nothing is failing</summary>
            {shownAdvice.map(card)}
          </details>
        )}
        {shownClosed.length > 0 && (
          <details className="st-hana-group">
            <summary>Closed, known and ignored ({shownClosed.length})</summary>
            {shownClosed.map(card)}
          </details>
        )}
        <p className="st-caption st-hana-foot">
          Checking is free. Diagnose, Fix and translations use the AI and cost a few cents; each problem has its own $2 cap. A card closes by itself when the next run is clean. &quot;Known / ignore&quot; puts a card away for good.
        </p>
      </div>
    </>
  );
}

function IssueCard({ issue, open, onToggle, onChanged, onConfirm, onOpenJob }: {
  issue: IssueView; open: boolean; onToggle: () => void; onChanged: () => void; onConfirm: (ask: ConfirmAsk) => void; onOpenJob: (jobId: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [mode, setMode] = useState<"fix" | "teach">(issue.diagnosis && !issue.diagnosis.canAutoFix ? "teach" : "fix");
  const [job, setJob] = useState<RedesignStarted | null>(null);
  const tone = toneOf(issue.severity);
  const closed = issue.status !== "open";
  const step = stepLine(issue);

  // "Start redesign job": creates a new job from Lena's and Kai's task and gives Maya the brief in its chat.
  const startRedesign = async (handoffId: string) => {
    setBusy("redesign");
    setError(null);
    try {
      const started = await startRedesignJob(handoffId);
      // With the brief in the chat, go straight to the job. Otherwise stay and show the brief to paste.
      if (started.briefSent) onOpenJob(started.jobId);
      else setJob(started);
    } catch (err) {
      setError(say(err));
    } finally {
      setBusy(null);
      onChanged();
    }
  };
  const redesignTask = issue.handoffs.find((h) => h.kind === "redesign") ?? issue.handoffs.find((h) => h.kind === "rebuild");

  const send = async (action: string, body?: unknown, done?: (data: Record<string, any>) => void) => {
    setBusy(action);
    setError(null);
    setInfo(null);
    try {
      const data = await call(issue.id, action, body);
      done?.(data);
    } catch (err) {
      setError(say(err));
    } finally {
      setBusy(null);
      onChanged();
    }
  };
  /** The two actions that change a real workflow in n8n ask first, every time. */
  const run = (action: string, body?: unknown, done?: (data: Record<string, any>) => void) => {
    if (action === "approve") {
      return onConfirm({ title: "Apply this fix to the real workflow?", body: `Apply this fix to the real workflow "${issue.workflowName}"? A backup is kept so you can roll back.`, yes: "Approve: apply the fix", danger: true, onYes: () => void send(action, body, done) });
    }
    if (action === "rollback") {
      return onConfirm({ title: "Put the old version back?", body: `Put "${issue.workflowName}" back exactly as it was before the fix?`, yes: "Roll back", danger: true, onYes: () => void send(action, body, done) });
    }
    void send(action, body, done);
  };

  const d = issue.diagnosis;
  const fix = issue.fix;

  return (
    <article className={`st-hana-card st-hana-${closed ? "closed" : tone}`}>
      <button type="button" className="st-hana-head" onClick={onToggle} aria-expanded={open}>
        <span className={`st-dot ${closed ? "" : tone === "red" ? "st-dot-bad" : tone === "blue" ? "st-dot-info" : "st-dot-busy"}`} aria-label={closed ? "closed" : tone === "red" ? "failure" : tone === "blue" ? "advice" : "warning"} />
        <span className="st-hana-what">
          <span className="st-hana-tags">
            <strong>{issue.workflowName}</strong>
            <span className={`st-tag ${issue.scope === "live" ? "st-tag-live" : "st-tag-test"}`}>{issue.scopeLabel}</span>
            <span className="st-tag">{kindLabel(issue.kind)}</span>
            {issue.context?.ai && <span className="st-tag">AI step</span>}
            {issue.context && ROLE_LABEL[issue.context.role] && <span className="st-tag">{ROLE_LABEL[issue.context.role]}</span>}
            {closed && <span className="st-tag">{closedLabel(issue.resolvedHow, issue.status)}</span>}
          </span>
          <span className="st-caption">{ownerLine(issue)}</span>
          {step && <span className="st-caption">{step}</span>}
          <span className="st-hana-msg">{issue.message}</span>
          <span className="st-caption">
            {when(issue.lastSeen)} · seen {issue.seenCount}× · {TONE_LABEL[tone]}
          </span>
        </span>
        <span aria-hidden className="st-hana-chev">
          {open ? "▾" : "▸"}
        </span>
      </button>

      {open && (
        <div className="st-hana-open">
          {issue.pastLessons.length > 0 && (
            <div className="st-hana-lessons">
              <p>
                <strong>Hana has seen a problem like this before</strong>
              </p>
              {issue.pastLessons.map((l, i) => (
                <p key={i}>
                  <span className="st-work-dim">
                    {when(l.at)}, {l.client ? `${l.client}, ` : ""}“{l.workflow}” ({l.match}):
                  </span>{" "}
                  {l.cause} <b>What fixed it:</b> {l.fix}
                </p>
              ))}
            </div>
          )}

          {!d ? (
            <div className="st-hana-row">
              <span className="st-caption">
                {issue.category === "disabled_step" ? "Hana can explain this and say whether she can fix it (free: a switched-off step needs no AI)." : "Hana can read the workflow and the run and explain the cause (uses the AI, a few cents)."}
              </span>
              <button type="button" className="st-btn st-btn-primary" disabled={busy !== null || !issue.canSpend} onClick={() => run("diagnose")}>
                {busy === "diagnose" ? "Hana is reading the run…" : "Diagnose"}
              </button>
            </div>
          ) : (
            <>
              <div className="st-hana-cause">
                <p className="st-hana-k">Cause · confidence {d.confidence}</p>
                <p>{d.cause}</p>
                <p className="st-caption">What shows it: {d.evidence}</p>
                {d.checked && d.checked.length > 0 && (
                  <details className="st-work-more">
                    <summary>What Hana checked first ({d.checked.length}): the run, n8n&apos;s definition of the step, and the real data in the app</summary>
                    <ul>
                      {d.checked.map((c, i) => (
                        <li key={i}>{c}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>

              <div className="st-hana-modes" role="tablist">
                {(["fix", "teach"] as const).map((m) => (
                  <button key={m} role="tab" type="button" aria-selected={mode === m} className={`st-chip ${mode === m ? "st-chip-primary" : ""}`} onClick={() => setMode(m)}>
                    {m === "fix" ? "Fix it for me" : "Teach me"}
                  </button>
                ))}
                <button type="button" className="st-link st-hana-again" disabled={busy !== null} onClick={() => run("diagnose")}>
                  {busy === "diagnose" ? "Diagnosing…" : "Diagnose again"}
                </button>
              </div>

              {mode === "fix" && <FixMode issue={issue} busy={busy} run={run} />}
              {mode === "teach" && <TeachMode issue={issue} busy={busy} run={run} setInfo={setInfo} />}
            </>
          )}

          {issue.handoffs.length > 0 && (
            <div className="st-hana-box">
              <p>
                <strong>Handed to the team</strong>
              </p>
              <ul className="st-hana-handoffs">
                {issue.handoffs.map((h) => (
                  <li key={h.id}>
                    <details>
                      <summary>
                        {h.status === "done" ? "✓ " : "→ "}
                        <strong>{AGENT_BY_ID[h.to as AgentId]?.name ?? h.to}</strong> ({AGENT_BY_ID[h.to as AgentId]?.role}): {HANDOFF_LABEL[h.kind] ?? h.kind}
                        {h.status === "done" ? " · done" : ""}
                      </summary>
                      <p className="st-hana-pre st-work-dim">{h.note}</p>
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {d?.needsRedesign && (
            <p className="st-work-todo">
              This needs a redesign, not a setting change: {d.redesignBrief} Hana has passed it to Lena and Kai.
            </p>
          )}
          {redesignTask && (
            <div className="st-hana-box">
              <div className="st-hana-row">
                <span>
                  {redesignTask.newJobId || job
                    ? "A redesign job exists for this. Maya has the brief in its chat."
                    : "Have it rebuilt: this creates one new job for this client and gives Maya the brief in its chat (one short reply from Maya, a cent or two). You then take it through the normal steps."}
                </span>
                <button type="button" className={`st-btn ${redesignTask.newJobId || job ? "" : "st-btn-primary"}`} disabled={busy !== null} onClick={() => startRedesign(redesignTask.id)}>
                  {busy === "redesign" ? "Creating the job and briefing Maya…" : redesignTask.newJobId || job ? "Open the redesign job" : "Start redesign job"}
                </button>
              </div>
              {job && (
                <div className="st-hana-cause">
                  <p>
                    <strong>
                      {job.existed ? "Job" : "New job created"}: “{job.title}”{job.clientName ? ` · ${job.clientName}` : ""}
                    </strong>
                  </p>
                  <p className="st-work-dim">{job.note ?? "Pick the job on the jobs board. If the brief is not in its chat yet, paste this to Maya:"}</p>
                  <p className="st-hana-pre st-hana-brief">{job.brief}</p>
                  <button type="button" className="st-btn" onClick={() => navigator.clipboard?.writeText(job.brief).then(() => setInfo("Copied. Paste it into the chat of the new job."), () => setInfo("Could not copy: select the text and copy it by hand."))}>
                    Copy for Maya
                  </button>
                </div>
              )}
            </div>
          )}

          {info && <p className="st-hana-note">{info}</p>}
          {error && (
            <p className="st-work-error" role="alert">
              {error}
            </p>
          )}
          {!issue.canSpend && (
            <p className="st-hana-row st-jobbar-bad">
              <span>{issue.spendNote}</span>
              <button type="button" className="st-btn" disabled={busy !== null} onClick={() => run("raise-cap")}>
                Raise cap by $2
              </button>
            </p>
          )}

          <div className="st-hana-end st-caption">
            <span>
              AI cost for this problem: ${issue.costUsd.toFixed(4)} of ${issue.costCapUsd.toFixed(2)}
              {fix?.status === "applied" ? ` · fix applied ${when(fix.appliedAt)}` : ""}
            </span>
            <span className="st-hana-end-btns">
              {closed ? (
                <button type="button" className="st-link" disabled={busy !== null} onClick={() => run("reopen")}>
                  Reopen
                </button>
              ) : (
                <button type="button" className="st-link" title="Put this card away. It stays away even when the problem is seen again; Reopen brings it back." disabled={busy !== null} onClick={() => run("ignore")}>
                  Known / ignore
                </button>
              )}
            </span>
            {issue.errorRaw && (
              <details className="st-hana-raw">
                <summary>n8n&apos;s own error text</summary>
                <p>{issue.errorRaw}</p>
              </details>
            )}
          </div>
        </div>
      )}
    </article>
  );
}

type Run = (action: string, body?: unknown, done?: (data: Record<string, any>) => void) => void;

function FixMode({ issue, busy, run }: { issue: IssueView; busy: string | null; run: Run }) {
  const d = issue.diagnosis!;
  const fix = issue.fix;
  if (!d.canAutoFix) {
    return (
      <p className="st-work-todo">
        Hana can&apos;t fix this one for you: {d.whyNotAutoFix} Open <b>Teach me</b> for the steps.
      </p>
    );
  }
  const r = fix?.test.result;
  return (
    <div className="st-hana-fix">
      <p>
        <strong>Proposed fix:</strong> {d.fixSummary}
      </p>
      {!fix || fix.status === "rolled_back" ? (
        <div className="st-hana-row">
          <span className="st-caption">Your real workflow is not touched. Hana fixes a copy named [TEST] first.</span>
          <button type="button" className="st-btn st-btn-primary" disabled={busy !== null} onClick={() => run("fix")}>
            {busy === "fix" ? "Making the [TEST] copy…" : fix ? "Prepare the fix again" : "Fix a [TEST] copy"}
          </button>
        </div>
      ) : (
        <>
          <div className="st-md-table" tabIndex={0}>
            <table className="st-table st-hana-diff">
              <thead>
                <tr>
                  <th>Step</th>
                  <th>Before</th>
                  <th>After</th>
                </tr>
              </thead>
              <tbody>
                {fix.diff.map((line, i) => (
                  <tr key={i}>
                    <td>
                      <strong>{line.nodeName}</strong>
                      <span className="st-work-dim">{diffPath(line.path)}</span>
                      <span className="st-work-dim">{line.why}</span>
                    </td>
                    <td className="st-hana-before">{diffCell(line, "before")}</td>
                    <td className="st-hana-after">{diffCell(line, "after")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {fix.status !== "applied" && (
            <div className="st-hana-cause">
              <p>
                <strong>Test the fixed copy</strong>
              </p>
              <ol className="st-work-steps">
                <li>
                  <a className="st-link" href={fix.test.url} target="_blank" rel="noreferrer">
                    Open the [TEST] copy in n8n ↗
                  </a>
                  {fix.test.todo.length > 0 ? " and do what is listed below." : "."}
                </li>
                <li>
                  Click <b>Execute workflow</b> there.
                </li>
                <li>{fix.test.trigger === "webhook" ? "Press Run test here. Hana replays the data from the failed run." : "When it has finished, press Check result here."}</li>
              </ol>
              {fix.test.todo.length > 0 && (
                <ul className="st-hana-todo">
                  {fix.test.todo.map((t, i) => (
                    <li key={i}>{t}</li>
                  ))}
                </ul>
              )}
              <div className="st-hana-row">
                {r && <span className={`st-badge st-badge-${r.status === "pass" ? "ok" : r.status === "fail" ? "bad" : "warn"}`}>{r.status === "pass" ? "PASS" : r.status === "fail" ? "FAIL" : "NOT RUN"}</span>}
                <span className="st-hana-grow">{r ? r.message : "Not tested yet."}</span>
                <button type="button" className="st-btn" disabled={busy !== null} onClick={() => run("test")}>
                  {busy === "test" ? "Testing…" : fix.test.trigger === "webhook" ? "Run test" : "Check result"}
                </button>
              </div>
              {fix.test.changes.length > 0 && (
                <details className="st-work-more">
                  <summary>What is different in the test copy for safety ({fix.test.changes.length})</summary>
                  <ul>
                    {fix.test.changes.map((c, i) => (
                      <li key={i}>{c}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}

          {fix.status === "applied" ? (
            <div className="st-hana-row st-hana-applied">
              <span className="st-hana-grow">
                ✓ The fix is in your real workflow{fix.wasLive ? " and is live" : " (the workflow is switched off, and was left off)"}. The old version is saved.
              </span>
              <button type="button" className="st-btn st-btn-danger" disabled={busy !== null} onClick={() => run("rollback")}>
                {busy === "rollback" ? "Rolling back…" : "Roll back"}
              </button>
            </div>
          ) : (
            <div className="st-hana-row">
              <span className="st-caption st-hana-grow">{fix.canApprove ? "The test passed. Approving changes your real workflow; a backup is kept for one-click rollback." : fix.approveNote}</span>
              <button type="button" className="st-btn" disabled={busy !== null} onClick={() => run("fix")}>
                Fresh [TEST] copy
              </button>
              <button type="button" className="st-btn st-btn-primary" disabled={busy !== null || !fix.canApprove} onClick={() => run("approve")}>
                {busy === "approve" ? "Applying…" : "Approve: apply to my workflow"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function TeachMode({ issue, busy, run, setInfo }: { issue: IssueView; busy: string | null; run: Run; setInfo: (s: string | null) => void }) {
  const d = issue.diagnosis!;
  const [lang, setLang] = useState<string>("en-IN");
  const [steps, setSteps] = useState<Step[]>(d.teachSteps);
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => () => window.speechSynthesis?.cancel(), []);

  const speak = (list: Step[], language: string) => {
    const synth = window.speechSynthesis;
    if (!synth) return setInfo("This browser can't read text aloud. Use Chrome or Edge.");
    synth.cancel();
    const voices = synth.getVoices();
    const voice = voices.find((v) => v.lang === language) ?? voices.find((v) => v.lang.startsWith(language.slice(0, 2)));
    if (!voice && language !== "en-IN") setInfo(`No ${VOICE_LANGUAGES.find((l) => l.code === language)?.label ?? language} voice is installed on this computer, so it may sound wrong. Add the language under Windows Settings → Time & language → Speech.`);
    setSpeaking(true);
    list.forEach((s, i) => {
      const u = new SpeechSynthesisUtterance(stepSpeech(s, i));
      u.lang = language;
      if (voice) u.voice = voice;
      u.rate = 0.95;
      if (i === list.length - 1) u.onend = () => setSpeaking(false);
      u.onerror = () => setSpeaking(false);
      synth.speak(u);
    });
  };
  const readAloud = () => {
    if (lang === "en-IN") return speak(d.teachSteps, lang);
    run("teach", { lang }, (data) => {
      setSteps(data.steps as Step[]);
      speak(data.steps as Step[], lang);
    });
  };

  return (
    <div className="st-hana-fix">
      <ol className="st-hana-steps">
        {steps.map((s, i) => (
          <li key={i}>
            <p>
              <strong>
                {i + 1}. {s.title}
              </strong>
            </p>
            <p>
              <span className="st-work-dim">Where:</span> {s.where}
            </p>
            <p>
              <span className="st-work-dim">Do this:</span> {s.change}
            </p>
            <p className="st-caption">Why: {s.why}</p>
          </li>
        ))}
      </ol>
      <p className="st-caption">
        <span className="st-work-dim">How to tell it worked:</span> {d.howToCheck}
      </p>
      {d.prevention && (
        <p className="st-caption">
          <span className="st-work-dim">Next time:</span> {d.prevention}
        </p>
      )}
      <div className="st-hana-row">
        <select className="st-select" aria-label="Language for reading aloud" value={lang} onChange={(e) => { setLang(e.target.value); if (e.target.value === "en-IN") setSteps(d.teachSteps); }}>
          {VOICE_LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>
        {speaking ? (
          <button type="button" className="st-btn" onClick={() => { window.speechSynthesis.cancel(); setSpeaking(false); }}>
            ■ Stop
          </button>
        ) : (
          <button type="button" className="st-btn" disabled={busy !== null} onClick={readAloud}>
            {busy === "teach" ? "Translating…" : "🔊 Read the steps aloud"}
          </button>
        )}
        <span className="st-hana-grow" />
        <button type="button" className="st-btn st-btn-primary" disabled={busy !== null} onClick={() => run("recheck", undefined, (data) => setInfo(recheckNote(data.recheck)))}>
          {busy === "recheck" ? "Checking n8n…" : "Did it work?"}
        </button>
      </div>
    </div>
  );
}

// ---------- Hana in the other panels ----------

/** Sam's summary of what Hana is watching: open problems per client, and who has been handed work. */
export function HanaSummary({ hana, onOpen }: { hana: Overview; onOpen: () => void }) {
  const groups = hana.clients.filter((c) => c.open > 0 || c.handoffs > 0);
  return (
    <section className={`st-work st-hana-sum st-hana-sum-${hana.light}`} aria-label="Workflows running in n8n">
      <div className="st-work-head">
        <h3 className="st-section">Workflows running in n8n (Hana)</h3>
        <span className="st-work-btns">
          <button type="button" className="st-btn" onClick={onOpen}>
            Open Hana
          </button>
        </span>
      </div>
      <p>{summaryLine(hana.open.length, hana.counts)}</p>
      <p className="st-caption">{watchingLine(hana.watching)}</p>
      {groups.map((g) => (
        <div key={g.id ?? "other"} className="st-hana-sum-group">
          <p>
            <strong>
              {g.name}: {g.open} open{g.red ? ` (${g.red} failure${g.red === 1 ? "" : "s"})` : ""}
              {g.handoffs ? ` · ${g.handoffs} task${g.handoffs === 1 ? "" : "s"} handed on` : ""}
            </strong>
          </p>
          <ul>
            {hana.open
              .filter((i) => (i.client?.id ?? null) === g.id)
              .slice(0, 4)
              .map((i) => (
                <li key={i.id}>
                  <span className={`st-dot ${i.severity === "red" ? "st-dot-bad" : "st-dot-busy"}`} aria-hidden /> <strong>{i.workflowName}</strong>
                  {i.job ? <span className="st-work-dim"> ({i.job.title})</span> : null}
                  {i.node ? ` · ${i.node}` : ""}: {i.message}
                  {i.handoffs.some((h) => h.status === "open") ? (
                    <span className="st-work-dim"> → {[...new Set(i.handoffs.filter((h) => h.status === "open").map((h) => AGENT_BY_ID[h.to as AgentId]?.name ?? h.to))].join(", ")}</span>
                  ) : null}
                </li>
              ))}
            {g.open > 4 && <li className="st-work-dim">…and {g.open - 4} more.</li>}
          </ul>
        </div>
      ))}
    </section>
  );
}

/** Work Hana passed to this agent from problems in workflows that are already running. */
export function HanaTasks({ tasks, jobId, onChanged, onOpenJob }: { tasks: Overview["handoffs"]; jobId: string | null; onChanged: () => void; onOpenJob: (jobId: string) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // "Start redesign job": one new job for that client, with the brief given to Maya in its chat. Then the job opens.
  const redesign = async (id: string) => {
    setBusy(`job-${id}`);
    setNote(null);
    try {
      const started = await startRedesignJob(id);
      if (started.briefSent) onOpenJob(started.jobId);
      else setNote(started.note ?? `Job "${started.title}" is on the jobs board.`);
    } catch (err) {
      setNote(say(err));
    } finally {
      setBusy(null);
      onChanged();
    }
  };
  const done = async (id: string) => {
    setBusy(id);
    try {
      await fetch(`/api/hana/handoffs/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ done: true }) });
    } finally {
      setBusy(null);
      onChanged();
    }
  };
  return (
    <section className="st-work st-hana-tasks" aria-label="Tasks from Hana">
      <h3 className="st-section">
        From Hana: {tasks.length} task{tasks.length === 1 ? "" : "s"}
      </h3>
      <ul>
        {tasks.map((t) => {
          const rebuild = t.kind === "redesign" || t.kind === "rebuild";
          return (
            <li key={t.id}>
              <div className="st-hana-row">
                <strong className="st-hana-grow">{t.title}</strong>
                <span className="st-tag">{t.clientName ?? "not built by the office"}</span>
                {t.jobId && t.jobId === jobId && <span className="st-tag">this job</span>}
              </div>
              <p className="st-hana-pre">{t.note}</p>
              <div className="st-hana-row st-hana-task-btns">
                {rebuild && (
                  <button type="button" className={`st-btn ${t.newJobId ? "" : "st-btn-primary"}`} disabled={busy !== null} onClick={() => redesign(t.id)} title="Creates one new job for this client and gives Maya the brief in its chat. Nothing else is started.">
                    {busy === `job-${t.id}` ? "Creating the job and briefing Maya…" : t.newJobId ? "Open the redesign job" : "Start redesign job"}
                  </button>
                )}
                <button type="button" className="st-btn" disabled={busy !== null} onClick={() => done(t.id)}>
                  {busy === t.id ? "Saving…" : "Mark done"}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {note && <p className="st-hana-note st-hana-pre">{note}</p>}
    </section>
  );
}
