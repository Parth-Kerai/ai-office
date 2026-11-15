"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AGENT_BY_ID, type AgentDef, type AgentId } from "@/config/agents";
import type { HanaOverview, IssueView } from "@/lib/hana/service";
import { Character } from "./Character";
import { VOICE_LANGUAGES } from "./ChatBar";

type Light = "green" | "amber" | "red";
type Tone = Light | "blue";
type Step = { title: string; where: string; change: string; why: string };

export const LIGHT: Record<Light, { dot: string; pill: string; label: string }> = {
  green: { dot: "bg-ok", pill: "border-emerald-200 bg-emerald-50 text-emerald-700", label: "All good" },
  amber: { dot: "bg-warn", pill: "border-amber-300 bg-amber-50 text-amber-800", label: "Warning" },
  red: { dot: "bg-bad", pill: "border-red-200 bg-red-50 text-red-700", label: "Failure" },
};

/** Card colours: red = failing, amber = warning, blue = advice. */
const TONE: Record<Tone, { dot: string; border: string; label: string }> = {
  red: { dot: "bg-bad", border: "border-red-200", label: "severity: high" },
  amber: { dot: "bg-warn", border: "border-amber-300", label: "severity: medium" },
  blue: { dot: "bg-sky-500", border: "border-sky-200", label: "advice" },
  green: { dot: "bg-ok", border: "border-line", label: "" },
};
const KIND: Record<string, string> = {
  failed: "Failed run", node_error: "Hidden step error", silent: "Not running", no_output: "No output", broken_link: "Broken link",
  disabled_step: "Step switched off", credential: "Saved login", placeholder: "Not filled in", no_error_workflow: "No error workflow",
  webhook: "Webhook", schedule: "Schedule", ai_http: "AI by HTTP Request", stuck: "Stuck or waiting", slow: "Slow run", no_outcome: "Nothing happened", empty_reply: "Empty AI reply",
};
const ROLE: Record<string, string> = { sub_workflow: "Sub-workflow", error_workflow: "Error workflow" };
const HANDOFF: Record<string, string> = { redesign: "redesign", rebuild: "rebuild", credential_review: "saved-login review", update_guides: "update the guides" };
const OTHER = "__other__";
const btn = "rounded-lg border border-line bg-panel px-3 py-1.5 text-sm hover:bg-black/[0.03] disabled:opacity-40";
const primary = "rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40";
const danger = "rounded-lg bg-bad px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "never");
const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

async function call(issueId: string, action: string, body?: unknown) {
  const res = await fetch(`/api/hana/issues/${issueId}/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

/** Hana's panel: issue cards, "Fix it for me" and "Teach me". */
export function HanaPanel({ agent, overview, onChanged, onClose, onOpenJob }: { agent: AgentDef; overview: HanaOverview | null; onChanged: () => void; onClose: () => void; onOpenJob?: (jobId: string) => void }) {
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [clientFilter, setClientFilter] = useState("");
  const [jobFilter, setJobFilter] = useState("");
  const light = overview?.light ?? "green";
  // Filters: one client (or the workflows the office did not build), then one of that client's jobs.
  const clientOptions = overview?.clients ?? [];
  const jobOptions = clientOptions.find((c) => c.id === clientFilter)?.jobs ?? [];
  const matches = (i: IssueView) =>
    (!clientFilter || (clientFilter === OTHER ? !i.client : i.client?.id === clientFilter)) && (!jobFilter || i.job?.id === jobFilter);
  const shownOpen = (overview?.open ?? []).filter(matches);
  const shownAdvice = (overview?.advice ?? []).filter(matches);
  const shownClosed = (overview?.closed ?? []).filter(matches);

  async function checkNow() {
    setChecking(true);
    setNote(null);
    try {
      const res = await fetch("/api/hana/check", { method: "POST" });
      const data = await res.json();
      const r = data.result;
      setNote(
        r.ok
          ? `Checked ${r.workflows} workflows (${r.liveWorkflows} switched on, ${r.testWorkflows ?? 0} [TEST] copies; ${r.officeWorkflows} built here for ${r.clients} client${r.clients === 1 ? "" : "s"}): ${r.created} new problem${r.created === 1 ? "" : "s"}, ${r.advice ?? 0} new advice, ${r.recovered} recovered.${r.behind ? ` ${r.behind} older failed run${r.behind === 1 ? "" : "s"} still to read: they are read at the next checks.` : ""}`
          : `Check failed: ${r.error}`,
      );
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
      onChanged();
    }
  }

  return (
    <aside aria-label="Hana panel" className="flex h-full w-full flex-col border-l border-line bg-panel shadow-xl sm:w-[520px]">
      <div className="flex items-center gap-3 border-b border-line px-4 py-3" style={{ borderTop: `4px solid ${agent.color}` }}>
        <div className="h-12 w-11 shrink-0">
          <Character look={agent.look} title={agent.name} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{agent.name}</div>
          <div className="text-xs text-muted">{agent.role} · watches your n8n workflows</div>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium ${LIGHT[light].pill}`}>
          <span className={`h-2 w-2 rounded-full ${LIGHT[light].dot}`} />
          {LIGHT[light].label}
        </span>
        <button type="button" onClick={onClose} aria-label="Close panel" className="rounded-md px-2 py-1 text-lg text-muted hover:bg-black/[0.04]">
          ×
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-xs text-muted">
        <span>
          Last check: {when(overview?.lastCheck ?? null)} · every {overview?.everyMinutes ?? 2} minutes · {overview?.lessons ?? 0} lesson{overview?.lessons === 1 ? "" : "s"} learned
        </span>
        <button type="button" className={`ml-auto ${btn}`} disabled={checking || overview?.checking} onClick={checkNow}>
          {checking || overview?.checking ? "Checking…" : "Check now"}
        </button>
      </div>

      {overview && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-xs">
          <label className="text-muted" htmlFor="hana-client">Client</label>
          <select id="hana-client" value={clientFilter} onChange={(e) => { setClientFilter(e.target.value); setJobFilter(""); }} className="h-8 max-w-[170px] rounded-lg border border-line bg-panel px-2">
            <option value="">All clients ({overview.open.length})</option>
            {clientOptions.map((c) => (
              <option key={c.id ?? OTHER} value={c.id ?? OTHER}>{c.name} ({c.open})</option>
            ))}
          </select>
          <label className="text-muted" htmlFor="hana-job">Job</label>
          <select id="hana-job" value={jobFilter} onChange={(e) => setJobFilter(e.target.value)} disabled={jobOptions.length === 0} className="h-8 max-w-[170px] rounded-lg border border-line bg-panel px-2 disabled:opacity-40">
            <option value="">All jobs</option>
            {jobOptions.map((j) => (
              <option key={j.id} value={j.id}>{j.title} ({j.open})</option>
            ))}
          </select>
          <span className="ml-auto text-muted">
            {overview.watching.officeWorkflows} built here · {overview.watching.clients} client{overview.watching.clients === 1 ? "" : "s"}
          </span>
        </div>
      )}

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {note && <p className="rounded-lg bg-paper px-3 py-2 text-xs">{note}</p>}
        {overview?.lastError && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">The last check could not finish: {overview.lastError}</p>}
        {!overview && <p className="text-sm text-muted">Loading…</p>}
        {overview && overview.open.length > 0 && shownOpen.length === 0 && <p className="text-sm text-muted">No open problems for this filter.</p>}
        {overview && overview.open.length === 0 && (
          <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-3 text-sm text-emerald-800">
            No open problems. Hana checks every workflow in your n8n (switched on or not, [TEST] copies too) and every kind of run: failed runs, hidden step errors, switched-off steps, missing logins, values never filled in, webhooks, schedules, stuck runs, and runs that do nothing.
          </p>
        )}
        {shownOpen.map((issue) => (
          <IssueCard key={issue.id} issue={issue} open={openId === issue.id} onToggle={() => setOpenId(openId === issue.id ? null : issue.id)} onChanged={onChanged} onOpenJob={onOpenJob} />
        ))}
        {shownAdvice.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer text-sky-800">Advice ({shownAdvice.length}): things to tidy up, nothing is failing</summary>
            <ul className="mt-2 space-y-2">
              {shownAdvice.map((issue) => (
                <IssueCard key={issue.id} issue={issue} open={openId === issue.id} onToggle={() => setOpenId(openId === issue.id ? null : issue.id)} onChanged={onChanged} onOpenJob={onOpenJob} />
              ))}
            </ul>
          </details>
        )}
        {shownClosed.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer text-muted">Closed, known and ignored ({shownClosed.length})</summary>
            <ul className="mt-2 space-y-2">
              {shownClosed.map((issue) => (
                <IssueCard key={issue.id} issue={issue} open={openId === issue.id} onToggle={() => setOpenId(openId === issue.id ? null : issue.id)} onChanged={onChanged} onOpenJob={onOpenJob} />
              ))}
            </ul>
          </details>
        )}
        <p className="text-xs text-muted">
          Checking is free. Diagnose, Fix and translations use the AI and cost a few cents; each problem has its own $2 cap. A card closes by itself when the next run is clean. &quot;Known / ignore&quot; puts a card away for good.
        </p>
      </div>
    </aside>
  );
}

/** What "Start redesign job" returns: the job, and whether its brief is already with Maya. */
export interface RedesignStarted { jobId: string; title: string; clientName: string | null; brief: string; existed: boolean; briefSent: boolean; note: string | null }

/** Creates the redesign job for a task Hana handed to Lena or Kai (or finds it), and gives its brief to Maya. */
export async function startRedesignJob(handoffId: string): Promise<RedesignStarted> {
  const res = await fetch(`/api/hana/handoffs/${handoffId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ startRedesignJob: true }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data.job as RedesignStarted;
}

function IssueCard({ issue, open, onToggle, onChanged, onOpenJob }: { issue: IssueView; open: boolean; onToggle: () => void; onChanged: () => void; onOpenJob?: (jobId: string) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [mode, setMode] = useState<"fix" | "teach">(issue.diagnosis && !issue.diagnosis.canAutoFix ? "teach" : "fix");
  const sev: Tone = issue.severity === "red" ? "red" : issue.severity === "blue" ? "blue" : "amber";
  const closed = issue.status !== "open";
  const router = useRouter();
  const [job, setJob] = useState<RedesignStarted | null>(null);
  // "Start redesign job": creates a new job from Lena's and Kai's task and gives Maya the brief in its chat.
  const startRedesign = async (handoffId: string) => {
    setBusy("redesign");
    setError(null);
    try {
      const started = await startRedesignJob(handoffId);
      router.refresh(); // the new job appears in the client list
      // With the brief in the chat, go straight to the job. Otherwise stay and show the brief to paste.
      if (started.briefSent && onOpenJob) onOpenJob(started.jobId);
      else setJob(started);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      onChanged();
    }
  };
  const redesignTask = issue.handoffs.find((h) => h.kind === "redesign") ?? issue.handoffs.find((h) => h.kind === "rebuild");

  const run = async (action: string, body?: unknown, done?: (data: any) => void) => {
    if (action === "approve" && !window.confirm(`Apply this fix to the real workflow "${issue.workflowName}"? A backup is kept so you can roll back.`)) return;
    if (action === "rollback" && !window.confirm(`Put "${issue.workflowName}" back exactly as it was before the fix?`)) return;
    setBusy(action);
    setError(null);
    setInfo(null);
    try {
      const data = await call(issue.id, action, body);
      done?.(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      onChanged();
    }
  };

  const d = issue.diagnosis;
  const fix = issue.fix;

  return (
    <article className={`rounded-xl border bg-panel ${closed ? "border-line opacity-80" : TONE[sev].border}`}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left">
        <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${closed ? "bg-line" : TONE[sev].dot}`} aria-label={closed ? "closed" : sev === "red" ? "failure" : sev === "blue" ? "advice" : "warning"} />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 text-sm">
            <span className="font-semibold">{issue.workflowName}</span>
            <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${issue.scope === "live" ? "bg-emerald-50 text-emerald-800" : "bg-violet-50 text-violet-800"}`}>{issue.scopeLabel}</span>
            <span className="rounded bg-paper px-1.5 py-0.5 text-xs text-muted">{KIND[issue.kind] ?? issue.kind}</span>
            {issue.context?.ai && <span className="rounded bg-paper px-1.5 py-0.5 text-xs text-muted">AI step</span>}
            {issue.context && ROLE[issue.context.role] && <span className="rounded bg-paper px-1.5 py-0.5 text-xs text-muted">{ROLE[issue.context.role]}</span>}
            {closed && <span className="rounded bg-paper px-1.5 py-0.5 text-xs text-muted">{issue.resolvedHow === "fixed_by_hana" ? "fixed by Hana" : issue.resolvedHow === "taught" ? "fixed by you" : issue.resolvedHow === "ignored" ? "known / ignored" : issue.resolvedHow === "merged" ? "now part of another card" : issue.resolvedHow === "removed" ? "workflow no longer in n8n" : issue.resolvedHow === "recovered" ? "closed by itself" : issue.resolvedHow ?? issue.status}</span>}
          </span>
          <span className="block text-xs text-muted">
            {issue.client ? `${issue.client.name} · ${issue.job?.title}${issue.job?.part === "error_workflow" ? " (its error workflow)" : ""}` : "Not built by the office"}
          </span>
          {issue.node && (
            <span className="block text-xs text-muted">
              {issue.context?.endedAt && issue.context.endedAt !== issue.node ? `Real cause: ${issue.node} · the run ended at: ${issue.context.endedAt}` : `Step: ${issue.node}`}
              {issue.context?.service ? ` · ${issue.context.service}` : ""}
            </span>
          )}
          <span className="mt-0.5 block text-sm">{issue.message}</span>
          <span className="mt-0.5 block text-xs text-muted">
            {when(issue.lastSeen)} · seen {issue.seenCount}× · {TONE[sev].label}
          </span>
        </span>
        <span aria-hidden className="text-muted">{open ? "▾" : "▸"}</span>
      </button>

      {open && (
        <div className="space-y-3 border-t border-line px-3 py-3 text-sm">
          {issue.pastLessons.length > 0 && (
            <div className="rounded-lg border border-accent/30 bg-accent-soft px-3 py-2 text-xs">
              <p className="font-semibold">Hana has seen a problem like this before</p>
              {issue.pastLessons.map((l, i) => (
                <p key={i} className="mt-1">
                  <span className="text-muted">
                    {when(l.at)}, {l.client ? `${l.client}, ` : ""}“{l.workflow}” ({l.match}):
                  </span>{" "}
                  {l.cause} <b>What fixed it:</b> {l.fix}
                </p>
              ))}
            </div>
          )}

          {!d ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted">
                {issue.category === "disabled_step" ? "Hana can explain this and say whether she can fix it (free: a switched-off step needs no AI)." : "Hana can read the workflow and the run and explain the cause (uses the AI, a few cents)."}
              </span>
              <button type="button" className={`ml-auto ${primary}`} disabled={busy !== null || !issue.canSpend} onClick={() => run("diagnose")}>
                {busy === "diagnose" ? "Hana is reading the run…" : "Diagnose"}
              </button>
            </div>
          ) : (
            <>
              <div className="rounded-lg bg-paper px-3 py-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">Cause · confidence {d.confidence}</p>
                <p className="mt-0.5">{d.cause}</p>
                <p className="mt-1 text-xs text-muted">What shows it: {d.evidence}</p>
                {d.checked && d.checked.length > 0 && (
                  <details className="mt-1 text-xs">
                    <summary className="cursor-pointer text-muted">What Hana checked first ({d.checked.length}): the run, n8n&apos;s definition of the step, and the real data in the app</summary>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5">
                      {d.checked.map((c, i) => (
                        <li key={i}>{c}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>

              <div role="tablist" className="flex gap-1 text-sm">
                {(["fix", "teach"] as const).map((m) => (
                  <button key={m} role="tab" type="button" aria-selected={mode === m} onClick={() => setMode(m)} className={`rounded-lg border px-3 py-1 ${mode === m ? "border-accent bg-accent-soft font-medium" : "border-line"}`}>
                    {m === "fix" ? "Fix it for me" : "Teach me"}
                  </button>
                ))}
                <button type="button" className="ml-auto text-xs text-muted underline" disabled={busy !== null} onClick={() => run("diagnose")}>
                  {busy === "diagnose" ? "Diagnosing…" : "Diagnose again"}
                </button>
              </div>

              {mode === "fix" && <FixMode issue={issue} busy={busy} run={run} />}
              {mode === "teach" && <TeachMode issue={issue} busy={busy} run={run} setInfo={setInfo} />}
            </>
          )}

          {issue.handoffs.length > 0 && (
            <div className="rounded-lg border border-line px-3 py-2 text-xs">
              <p className="font-semibold">Handed to the team</p>
              <ul className="mt-1 space-y-1">
                {issue.handoffs.map((h) => (
                  <li key={h.id}>
                    <details>
                      <summary className="cursor-pointer">
                        {h.status === "done" ? "✓ " : "→ "}
                        <span className="font-medium">{AGENT_BY_ID[h.to as AgentId]?.name ?? h.to}</span> ({AGENT_BY_ID[h.to as AgentId]?.role}): {HANDOFF[h.kind] ?? h.kind}
                        {h.status === "done" ? " · done" : ""}
                      </summary>
                      <p className="mt-1 whitespace-pre-line text-muted">{h.note}</p>
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {d?.needsRedesign && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              This needs a redesign, not a setting change: {d.redesignBrief} Hana has passed it to Lena and Kai.
            </p>
          )}
          {redesignTask && (
            <div className="rounded-lg border border-line px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1">
                  {redesignTask.newJobId || job
                    ? "A redesign job exists for this. Maya has the brief in its chat."
                    : "Have it rebuilt: this creates one new job for this client and gives Maya the brief in its chat (one short reply from Maya, a cent or two). You then take it through the normal steps."}
                </span>
                <button type="button" className={redesignTask.newJobId || job ? btn : primary} disabled={busy !== null} onClick={() => startRedesign(redesignTask.id)}>
                  {busy === "redesign" ? "Creating the job and briefing Maya…" : redesignTask.newJobId || job ? "Open the redesign job" : "Start redesign job"}
                </button>
              </div>
              {job && (
                <div className="mt-2 rounded-lg bg-paper px-3 py-2">
                  <p className="font-semibold">
                    {job.existed ? "Job" : "New job created"}: “{job.title}”{job.clientName ? ` · ${job.clientName}` : ""}
                  </p>
                  <p className="mt-1 text-muted">{job.note ?? "Select the job in the client list on the left. If the brief is not in its chat yet, paste this to Maya:"}</p>
                  <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-line rounded border border-line bg-panel px-2 py-1">{job.brief}</p>
                  <button type="button" className={`mt-2 ${btn}`} onClick={() => navigator.clipboard?.writeText(job.brief).then(() => setInfo("Copied. Paste it into the chat of the new job."), () => setInfo("Could not copy: select the text and copy it by hand."))}>
                    Copy for Maya
                  </button>
                </div>
              )}
            </div>
          )}

          {info && <p className="rounded-lg bg-paper px-3 py-2 text-xs">{info}</p>}
          {error && <p className="whitespace-pre-line rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}
          {!issue.canSpend && (
            <p className="flex flex-wrap items-center gap-2 text-xs text-bad">
              {issue.spendNote}
              <button type="button" className={btn} disabled={busy !== null} onClick={() => run("raise-cap")}>Raise cap by $2</button>
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-2 text-xs text-muted">
            <span>AI cost for this problem: ${issue.costUsd.toFixed(4)} of ${issue.costCapUsd.toFixed(2)}</span>
            {fix?.status === "applied" && <span>· fix applied {when(fix.appliedAt)}</span>}
            <span className="ml-auto flex gap-2">
              {issue.errorRaw && (
                <details>
                  <summary className="cursor-pointer">n8n&apos;s own error text</summary>
                  <p className="mt-1 max-w-[440px] break-words">{issue.errorRaw}</p>
                </details>
              )}
              {closed ? (
                <button type="button" className="underline" disabled={busy !== null} onClick={() => run("reopen")}>Reopen</button>
              ) : (
                <button type="button" className="underline" title="Put this card away. It stays away even when the problem is seen again; Reopen brings it back." disabled={busy !== null} onClick={() => run("ignore")}>Known / ignore</button>
              )}
            </span>
          </div>
        </div>
      )}
    </article>
  );
}

function FixMode({ issue, busy, run }: { issue: IssueView; busy: string | null; run: (action: string, body?: unknown) => void }) {
  const d = issue.diagnosis!;
  const fix = issue.fix;
  if (!d.canAutoFix) {
    return (
      <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        Hana can&apos;t fix this one for you: {d.whyNotAutoFix} Open <b>Teach me</b> for the steps.
      </p>
    );
  }
  const r = fix?.test.result;
  return (
    <div className="space-y-2">
      <p>
        <span className="font-medium">Proposed fix:</span> {d.fixSummary}
      </p>
      {!fix || fix.status === "rolled_back" ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted">Your real workflow is not touched. Hana fixes a copy named [TEST] first.</span>
          <button type="button" className={`ml-auto ${primary}`} disabled={busy !== null} onClick={() => run("fix")}>
            {busy === "fix" ? "Making the [TEST] copy…" : fix ? "Prepare the fix again" : "Fix a [TEST] copy"}
          </button>
        </div>
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full text-left text-xs">
              <thead className="bg-paper text-muted">
                <tr>
                  <th className="px-2 py-1 font-medium">Step</th>
                  <th className="px-2 py-1 font-medium">Before</th>
                  <th className="px-2 py-1 font-medium">After</th>
                </tr>
              </thead>
              <tbody>
                {fix.diff.map((line, i) => (
                  <tr key={i} className="border-t border-line align-top">
                    <td className="px-2 py-1.5">
                      <span className="font-medium">{line.nodeName}</span>
                      <span className="block break-all text-muted">{line.path === "switchedOn" ? "switched on or off" : line.path.replace(/^parameters\./, "")}</span>
                      <span className="mt-0.5 block text-muted">{line.why}</span>
                    </td>
                    <td className="break-all bg-red-50 px-2 py-1.5 font-mono text-red-800">{line.path === "switchedOn" ? "switched off" : line.before === null ? "(not set)" : show(line.before)}</td>
                    <td className="break-all bg-emerald-50 px-2 py-1.5 font-mono text-emerald-800">{line.path === "switchedOn" ? "switched on" : show(line.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {fix.status !== "applied" && (
            <div className="rounded-lg bg-paper px-3 py-2 text-xs">
              <p className="font-semibold">Test the fixed copy</p>
              <ol className="mt-1 list-decimal space-y-0.5 pl-5">
                <li>
                  <a className="text-accent underline" href={fix.test.url} target="_blank" rel="noreferrer">Open the [TEST] copy in n8n ↗</a>
                  {fix.test.todo.length > 0 ? " and do what is listed below." : "."}
                </li>
                <li>Click <b>Execute workflow</b> there.</li>
                <li>{fix.test.trigger === "webhook" ? "Press Run test here. Hana replays the data from the failed run." : "When it has finished, press Check result here."}</li>
              </ol>
              {fix.test.todo.length > 0 && <ul className="mt-1 list-disc pl-5 text-amber-900">{fix.test.todo.map((t, i) => <li key={i}>{t}</li>)}</ul>}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {r && (
                  <span className={`rounded-md px-1.5 py-0.5 font-semibold ${r.status === "pass" ? "bg-ok/15 text-ok" : r.status === "fail" ? "bg-bad/15 text-bad" : "bg-warn/15 text-warn"}`}>
                    {r.status === "pass" ? "PASS" : r.status === "fail" ? "FAIL" : "NOT RUN"}
                  </span>
                )}
                <span className="min-w-0 flex-1">{r ? r.message : "Not tested yet."}</span>
                <button type="button" className={btn} disabled={busy !== null} onClick={() => run("test")}>
                  {busy === "test" ? "Testing…" : fix.test.trigger === "webhook" ? "Run test" : "Check result"}
                </button>
              </div>
              {fix.test.changes.length > 0 && (
                <details className="mt-1">
                  <summary className="cursor-pointer text-muted">What is different in the test copy for safety ({fix.test.changes.length})</summary>
                  <ul className="mt-1 list-disc pl-5">{fix.test.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
                </details>
              )}
            </div>
          )}

          {fix.status === "applied" ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
              <span className="min-w-0 flex-1">
                ✓ The fix is in your real workflow{fix.wasLive ? " and is live" : " (the workflow is switched off, and was left off)"}. The old version is saved.
              </span>
              <button type="button" className={danger} disabled={busy !== null} onClick={() => run("rollback")}>
                {busy === "rollback" ? "Rolling back…" : "Roll back"}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 text-xs text-muted">
                {fix.canApprove ? "The test passed. Approving changes your real workflow; a backup is kept for one-click rollback." : fix.approveNote}
              </span>
              <button type="button" className={btn} disabled={busy !== null} onClick={() => run("fix")}>Fresh [TEST] copy</button>
              <button type="button" className={primary} disabled={busy !== null || !fix.canApprove} onClick={() => run("approve")}>
                {busy === "approve" ? "Applying…" : "Approve: apply to my workflow"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function TeachMode({ issue, busy, run, setInfo }: { issue: IssueView; busy: string | null; run: (action: string, body?: unknown, done?: (data: any) => void) => void; setInfo: (s: string | null) => void }) {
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
      const u = new SpeechSynthesisUtterance(`Step ${i + 1}. ${s.title}. ${s.where}. ${s.change}. ${s.why}`);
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
      setSteps(data.steps);
      speak(data.steps, lang);
    });
  };

  return (
    <div className="space-y-2">
      <ol className="space-y-2">
        {steps.map((s, i) => (
          <li key={i} className="rounded-lg border border-line px-3 py-2">
            <p className="font-medium">
              {i + 1}. {s.title}
            </p>
            <p className="mt-0.5"><span className="text-muted">Where:</span> {s.where}</p>
            <p><span className="text-muted">Do this:</span> {s.change}</p>
            <p className="text-xs text-muted">Why: {s.why}</p>
          </li>
        ))}
      </ol>
      <p className="text-xs"><span className="text-muted">How to tell it worked:</span> {d.howToCheck}</p>
      {d.prevention && <p className="text-xs"><span className="text-muted">Next time:</span> {d.prevention}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor={`lang-${issue.id}`}>Language for reading aloud</label>
        <select id={`lang-${issue.id}`} value={lang} onChange={(e) => { setLang(e.target.value); if (e.target.value === "en-IN") setSteps(d.teachSteps); }} className="h-9 rounded-lg border border-line bg-panel px-2 text-sm">
          {VOICE_LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
        </select>
        {speaking ? (
          <button type="button" className={btn} onClick={() => { window.speechSynthesis.cancel(); setSpeaking(false); }}>■ Stop</button>
        ) : (
          <button type="button" className={btn} disabled={busy !== null} onClick={readAloud}>
            {busy === "teach" ? "Translating…" : "🔊 Read the steps aloud"}
          </button>
        )}
        <button type="button" className={`ml-auto ${primary}`} disabled={busy !== null} onClick={() => run("recheck", undefined, (data) => setInfo(data.recheck.state === "fixed" ? `✓ It worked. ${data.recheck.detail} Hana saved this as a lesson.` : data.recheck.detail))}>
          {busy === "recheck" ? "Checking n8n…" : "Did it work?"}
        </button>
      </div>
    </div>
  );
}
