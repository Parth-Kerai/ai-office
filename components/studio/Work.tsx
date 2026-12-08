"use client";

import { useState, type ReactNode } from "react";
import { AGENT_BY_ID, type AgentId } from "@/config/agents";
import {
  DOC_FILE, costTotal, jobNeed, latestWork, logWho, prettyJson, testButton, testRows, type DocRun, type LiveJob, type WorkJob,
} from "@/lib/studio/work";
import {
  MAKE_TABLES, MAKING_TABLES, OPEN_HINT, checkedLine, copyIntro, didLines, makeTablesHint, makeTablesQuestion, openHeading, openQuestion, openWarning, saveFlags, shownTables, tablesLine,
  testTablesLine,
} from "@/lib/save-words";
import type { ConfirmAsk } from "./AgentCard";
import { JobTools } from "./JobTools";
import { SelfFixCard } from "./SelfFix";
import { RichText } from "./ChatPanel";

/**
 * The real work in the 3D office (Phase C, step 2): the documents, the approvals and the n8n buttons.
 *
 * Every button here calls the address the 2D office's button calls, with the same data, in the same
 * order (`TeamBar`, `N8nPanels`, `ExportPanels`). Nothing here decides how a job runs: the office does,
 * exactly as before. This file is only another place to press the same buttons.
 */

type Toast = (message: string, kind?: "ok" | "info" | "bad") => void;

async function post(url: string, body?: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & Record<string, unknown>;
  // A refused save still says what the office did just before it stopped (`prepared`).
  if (!res.ok) throw Object.assign(new Error(data.error ?? `HTTP ${res.status}`), { prepared: data.prepared });
  return data;
}

/** Downloads a file from the office, and reports the office's own words if it refuses. */
async function download(url: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "download";
  const link = document.createElement("a");
  link.href = URL.createObjectURL(await res.blob());
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

const say = (err: unknown) => (err instanceof Error ? err.message : String(err));
const whenLabel = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(d);
};
const clock = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "numeric", minute: "2-digit", hour12: true }).format(d);
};

// ---------- the job bar: what the job needs from you ----------

/**
 * The strip above the row of faces while the team has the job: what is happening, and the decision
 * that is yours (approve, ask for changes, answer, raise the cap, try again). The 2D office's bottom bar.
 */
export function JobBar({ job, live, liveMessage, panelAgent, onChanged, onOpenAgent, onConfirm }: {
  /** Asked before a finished job is deleted. */
  onConfirm: (ask: ConfirmAsk) => void;
  job: WorkJob;
  live: LiveJob | null;
  /** The team's newest progress line. */
  liveMessage: string | null;
  /** Whose panel is open now, if any. */
  panelAgent: AgentId | null;
  onChanged: () => void;
  /** Go to someone's desk and open their panel on a tab. */
  onOpenAgent: (id: AgentId, tab: "output" | "chat") => void;
}) {
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"idle" | "changes">("idle");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** A finished job's buttons can be folded away. Until the owner chooses, they fold while a panel is open. */
  const [fold, setFold] = useState<boolean | null>(null);
  const folded = fold ?? panelAgent !== null;
  const setFolded = (v: boolean) => setFold(v);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setText("");
      setMode("idle");
    } catch (err) {
      setError(say(err));
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const base = `/api/jobs/${job.id}`;
  const need = jobNeed(job, live, liveMessage);
  let body: ReactNode = null;
  let tone = "";

  if (need.kind === "maya") {
    // Maya's chat is where this job continues. With her panel open there is nothing to add.
    if (panelAgent === "maya") return null;
    tone = need.briefReady || need.paused ? "ask" : "";
    body = (
      <div className="st-jobbar-row">
        <p>
          <strong>{need.paused ? "Paused at the cost cap." : need.briefReady ? "Maya's brief is ready." : "Maya is asking about this job."}</strong>{" "}
          <span className="st-jobbar-dim">{need.paused ? "Raise the cap in her chat to go on." : need.briefReady ? "Read it, then approve it or ask for changes in her chat." : "Answer her in the chat."}</span>
        </p>
        <span className="st-jobbar-btns">
          <button type="button" className="st-btn st-btn-primary" onClick={() => onOpenAgent("maya", "chat")}>
            Open Maya&apos;s chat
          </button>
        </span>
      </div>
    );
  } else if (need.kind === "loading") {
    body = <p className="st-jobbar-dim">Reading the job…</p>;
  } else if (need.kind === "running") {
    body = (
      <div className="st-jobbar-row" role="status">
        <p>
          <span className="st-typing" aria-hidden>
            <i />
            <i />
            <i />
          </span>{" "}
          <strong>{need.message}</strong> <span className="st-jobbar-dim">You can close this tab: the work continues.</span>
        </p>
      </div>
    );
  } else if (need.kind === "paused") {
    tone = "ask";
    body = (
      <div className="st-jobbar-row">
        <p>
          <strong>Paused.</strong> This job reached its ${need.cap.toFixed(2)} cost cap (spent ${need.spent.toFixed(2)}).
        </p>
        <span className="st-jobbar-btns">
          <button
            type="button" className="st-btn st-btn-primary" disabled={busy}
            onClick={() =>
              act(async () => {
                await post(`${base}/cap`, { capUsd: need.nextCap });
                if (need.thenResume) await post(`${base}/resume`);
              })
            }
          >
            Raise cap to ${need.nextCap.toFixed(2)} and continue
          </button>
        </span>
      </div>
    );
  } else if (need.kind === "question") {
    tone = "ask";
    body = (
      <form
        className="st-jobbar-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) act(() => post(`${base}/answer`, { text }));
        }}
      >
        <p>
          <strong>{need.who} asks:</strong> {need.question}
        </p>
        <div className="st-jobbar-write">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} placeholder={`Answer ${need.who}…`} aria-label={`Answer ${need.who}`} />
          <button type="submit" className="st-btn st-btn-primary" disabled={busy || !text.trim()}>
            Send answer
          </button>
        </div>
      </form>
    );
  } else if (need.kind === "gate") {
    tone = "ask";
    const arch = need.gate === "architecture";
    body = (
      <>
        <div className="st-jobbar-row">
          <p>
            <strong>{arch ? "Lena's architecture is ready." : `Kai and Rosa didn't agree after ${need.qaLoops} rounds.`}</strong>{" "}
            <span className="st-jobbar-dim">{arch ? "Read it, then approve or say what to change." : "Deliver the workflow with Rosa's open issues, or give Kai guidance for another try."}</span>
          </p>
          <span className="st-jobbar-btns">
            <button type="button" className="st-btn" onClick={() => onOpenAgent(need.agent, "output")}>
              {arch ? "View architecture" : "View Rosa's issues"}
            </button>
            <button type="button" className={`st-btn ${mode === "changes" ? "st-btn-on" : ""}`} disabled={busy} aria-expanded={mode === "changes"} onClick={() => setMode(mode === "changes" ? "idle" : "changes")}>
              {arch ? "Request changes" : "Give Kai guidance"}
            </button>
            <button type="button" className="st-btn st-btn-ok" disabled={busy} onClick={() => act(() => post(`${base}/gate`, { action: "approve" }))}>
              {arch ? "Approve" : "Deliver as is"}
            </button>
          </span>
        </div>
        {mode === "changes" && (
          <form
            className="st-jobbar-write"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) act(() => post(`${base}/gate`, { action: "changes", text }));
            }}
          >
            <textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder={arch ? "What should change? Sam sends it to Arjun or Lena." : "What should Kai do differently?"} aria-label="Requested changes" />
            <button type="submit" className="st-btn st-btn-primary" disabled={busy || text.trim().length < 3}>
              Send
            </button>
          </form>
        )}
      </>
    );
  } else if (need.kind === "error") {
    tone = "bad";
    body = (
      <div className="st-jobbar-row">
        <p>
          <strong className="st-jobbar-bad">{need.who} hit a problem.</strong> {need.message}
        </p>
        <span className="st-jobbar-btns">
          <button type="button" className="st-btn" onClick={() => onOpenAgent(need.agent, "output")}>
            Details
          </button>
          <button type="button" className="st-btn st-btn-primary" disabled={busy} onClick={() => act(() => post(`${base}/resume`))}>
            Try again
          </button>
        </span>
      </div>
    );
  } else if (need.kind === "done") {
    tone = "ok";
    body = folded ? (
      <button type="button" className="st-jobbar-fold" onClick={() => setFolded(false)} aria-expanded={false}>
        <strong className="st-jobbar-ok">✓ Job done.</strong> Show the downloads ▸
      </button>
    ) : (
      <>
      <div className="st-jobbar-row">
        <p>
          <strong className="st-jobbar-ok">✓ Job done.</strong> <span className="st-jobbar-dim">Package saved in</span> <code title={need.folder}>{need.folder}</code>
          {live?.tested === "not_passed" && <span className="st-jobbar-bad"> The build in this package has not passed its tests: run “Test and fix” first.</span>}
        </p>
        <span className="st-jobbar-btns">
          <a className="st-btn st-btn-primary" href={`${base}/package`} download>
            Download package
          </a>
          {need.hasProposal && (
            <button type="button" className="st-btn" onClick={() => onOpenAgent("leo", "output")}>
              Proposal PDF
            </button>
          )}
          <button type="button" className="st-btn" onClick={() => onOpenAgent("kai", "output")}>
            {need.pushed ? "Pushed to n8n ✓" : "Push to my n8n"}
          </button>
          <button type="button" className="st-btn" onClick={() => onOpenAgent("rosa", "output")}>
            Test run
          </button>
          <button type="button" className="st-btn" onClick={() => onOpenAgent("sam", "output")}>
            Job log &amp; costs
          </button>
          <button type="button" className="st-btn st-btn-quiet" onClick={() => setFolded(true)} aria-label="Hide these buttons">
            Hide
          </button>
        </span>
      </div>
      {live && <JobTools key={job.id} jobId={job.id} live={live} onChanged={onChanged} onConfirm={onConfirm} />}
      </>
    );
  } else if (need.kind === "stalled") {
    tone = "ask";
    body = (
      <div className="st-jobbar-row">
        <p>
          <strong>The team isn&apos;t working right now.</strong> <span className="st-jobbar-dim">This happens if the app was restarted mid-job.</span>
        </p>
        <span className="st-jobbar-btns">
          <button type="button" className="st-btn st-btn-primary" disabled={busy} onClick={() => act(() => post(`${base}/resume`))}>
            Continue the job
          </button>
        </span>
      </div>
    );
  }

  if (!body) return null;
  return (
    <section className={`st-jobbar st-card ${tone ? `st-jobbar-${tone}` : ""} ${folded && need.kind === "done" ? "st-jobbar-folded" : ""} ${need.kind === "running" || need.kind === "loading" ? "st-jobbar-slim" : ""}`} aria-label="What the job needs from you" data-need={need.kind}>
      {error && (
        <p className="st-jobbar-error" role="alert">
          {error}
        </p>
      )}
      {body}
    </section>
  );
}

// ---------- the cards in the agents' panels ----------

function Card({ title, label, action, children }: { title: string; label: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="st-work" aria-label={label}>
      <div className="st-work-head">
        <h3 className="st-section">{title}</h3>
        {action && <span className="st-work-btns">{action}</span>}
      </div>
      {children}
    </section>
  );
}

/** What the office did at the last click: the tables it made and the values it filled in. */
function Did({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <div className="st-work-did">
      <p>
        <strong>What the office did just now</strong>
      </p>
      <ul>
        {lines.map((l, i) => (
          <li key={i}>{l}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Kai's card: "Push to my n8n" and "Check again". The office creates the workflow switched off; it never switches it on.
 * Before it saves, the office makes the data tables the build declares and checks every step against n8n once
 * more. While something is still open the workflow is only saved after a question of its own.
 *
 * "Create missing tables" (shown when the last check found data tables the office can make): makes exactly the
 * tables its question lists, then the office checks every step again by itself. It saves no workflow.
 */
function PushCard({ jobId, live, onChanged, onConfirm }: { jobId: string; live: LiveJob; onChanged: () => void; onConfirm: (ask: ConfirmAsk) => void }) {
  const [busy, setBusy] = useState<null | "push" | "check" | "tables">(null);
  const [error, setError] = useState<string | null>(null);
  const [did, setDid] = useState<string[]>([]);
  if (!live.hasBuild) return null;

  /** What the last check of every step left for the owner. */
  const open = live.handover?.owner ?? [];
  const later = live.handover?.later ?? [];
  /** The data tables the office could make when that check ran. */
  const make = live.handover?.make ?? [];
  const checked = checkedLine(live.handover, whenLabel);
  const tables = tablesLine(live.tables);
  // A build that did not pass its tests is only pushed after a second question.
  const untested = live.tested === "not_passed";
  // A workflow with something still open is only saved after a question of its own.
  const unfilled = open.length;

  const run = async (what: "push" | "check" | "tables", send: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    setDid([]);
    try {
      setDid(didLines(await send()));
    } catch (err) {
      const said = say(err);
      setError(said);
      setDid(didLines(err, said));
    } finally {
      setBusy(null);
      onChanged();
    }
  };
  const send = () => void run("push", () => post(`/api/jobs/${jobId}/push`, saveFlags(untested, unfilled)));
  const push = () => (unfilled > 0 ? onConfirm({ ...openQuestion("push", unfilled), danger: true, onYes: send }) : send());
  // Free: it looks in n8n and fills in what is there now. It saves nothing to n8n.
  const check = () => void run("check", () => post(`/api/jobs/${jobId}/check`));
  // Only from the owner's yes to the exact list: the request names what the question showed, and the server makes nothing else.
  const makeTables = () => onConfirm({ ...makeTablesQuestion(make), onYes: () => void run("tables", () => post(`/api/jobs/${jobId}/tables`, shownTables(make))) });
  const ask = () => {
    const anyway = () =>
      untested
        ? onConfirm({ title: "Push a build that has not passed its tests?", body: "The last “Test and fix” did not end with every test passing, or the build changed afterwards. Push it to n8n anyway? It is created switched off.", yes: "Push anyway", danger: true, onYes: push })
        : push();
    if (live.n8n) onConfirm({ title: "Push again?", body: "This job was already pushed. Pushing again creates a second copy in your n8n. It stays switched off.", yes: "Push again", onYes: anyway });
    else anyway();
  };

  return (
    <Card
      title="Your n8n" label="Push to n8n"
      action={
        <>
          <button type="button" className="st-btn" disabled={busy !== null} onClick={check} title="Free. Looks in your n8n and fills in what is there now. It saves nothing to n8n.">
            {busy === "check" ? "Checking…" : "Check again"}
          </button>
          <button type="button" className={`st-btn ${live.n8n ? "" : "st-btn-primary"}`} disabled={busy !== null} onClick={ask}>
            {busy === "push" ? "Pushing…" : live.n8n ? "Push again" : "Push to my n8n"}
          </button>
        </>
      }
    >
      {untested && <p className="st-work-error">⚠️ This build has not passed its tests. Run “Test and fix” in Rosa&apos;s panel first.</p>}
      {checked && <p className="st-caption">{checked}</p>}
      {open.length > 0 && (
        <div className="st-work-todo">
          <p>
            <strong>{openHeading(open.length)}</strong>
          </p>
          <ol className="st-work-steps">
            {open.map((o, i) => (
              <li key={i}>{o}</li>
            ))}
          </ol>
          <p className="st-work-dim">{OPEN_HINT}</p>
        </div>
      )}
      {later.length > 0 && (
        <div className="st-work-more">
          <p>
            <strong>The office does this when you save the workflow to n8n</strong>
          </p>
          <ul>
            {later.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </div>
      )}
      {make.length > 0 && (
        <p className="st-work-make">
          <button type="button" className="st-btn" disabled={busy !== null} onClick={makeTables}>
            {busy === "tables" ? MAKING_TABLES : MAKE_TABLES}
          </button>
          <span className="st-work-dim">{makeTablesHint(make)}</span>
        </p>
      )}
      {tables && <p className="st-caption">{tables}</p>}
      <Did lines={did} />
      {live.n8n ? (
        <>
          <p>
            {live.n8n.verified ? "✅ Saved in n8n and read back." : "⚠️ Saved, but the copy read back from n8n differs. Open it and check."}{" "}
            <span className="st-work-dim">It is switched off. Only you can switch it on, in n8n.</span>
          </p>
          <p>
            <a className="st-link" href={live.n8n.url} target="_blank" rel="noreferrer">
              Open the workflow in n8n ↗
            </a>
            {live.n8n.errorUrl && (
              <>
                {" · "}
                <a className="st-link" href={live.n8n.errorUrl} target="_blank" rel="noreferrer">
                  Open the error workflow ↗
                </a>
              </>
            )}
          </p>
          <p className="st-caption">
            Steps keep the saved logins of yours that the build names; a step with a stand-in login arrives without one (see “You must do this” in the notes below). Pushed {whenLabel(live.n8n.pushedAt)}.
          </p>
        </>
      ) : (
        <p className="st-caption">Uploads this workflow to your n8n, switched off, and reads it back to confirm. It never switches it on.</p>
      )}
      {error && (
        <p className="st-work-error" role="alert">
          {error}
        </p>
      )}
    </Card>
  );
}

const BADGE: Record<string, [string, string]> = { pass: ["PASS", "ok"], fail: ["FAIL", "bad"], not_run: ["NOT RUN", "warn"] };

/** Rosa's card: a safe [TEST] copy in n8n, and pass or fail for each test. */
function TestRunCard({ jobId, live, onChanged, onConfirm }: { jobId: string; live: LiveJob; onChanged: () => void; onConfirm: (ask: ConfirmAsk) => void }) {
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
      const said = say(err);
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
    const go = () => void act("create", unfilled > 0 ? { action: "create", unfilled } : { action: "create" });
    if (unfilled > 0) onConfirm({ ...openQuestion("copy", unfilled), danger: true, onYes: go });
    else go();
  };
  const tr = live.testRun;
  const tests = testRows(live);

  return (
    <Card
      title="Test run in n8n" label="Test run in n8n"
      action={
        live.testable.ok &&
        live.ownerEmailSet && (
          <button type="button" className={`st-btn ${tr ? "" : "st-btn-primary"}`} disabled={busy !== null} onClick={upload}>
            {busy === "create" ? "Uploading…" : tr ? "Replace with a fresh [TEST] copy" : "Upload [TEST] copy"}
          </button>
        )
      }
    >
      {live.testable.ok && unfilled > 0 && <p className="st-work-error">{openWarning(unfilled)}</p>}
      <Did lines={did} />
      {testTables && <p className="st-caption">{testTables}</p>}
      {!live.testable.ok ? (
        <p className="st-caption">{live.testable.reason}</p>
      ) : !live.ownerEmailSet ? (
        <p className="st-caption">
          Add your own email first: run <code>notepad .env</code>, fill in <code>OWNER_TEST_EMAIL=</code>, save, and restart the app. Test emails only ever go to that address.
        </p>
      ) : !tr ? (
        <p className="st-caption">{copyIntro(live.testSheetSet)}</p>
      ) : (
        <>
          <ol className="st-work-steps">
            <li>
              <a className="st-link" href={tr.url} target="_blank" rel="noreferrer">
                Open the [TEST] workflow in n8n ↗
              </a>{" "}
              {tr.todo && tr.todo.length > 0
                ? "and do what is listed under “Still to do by hand” below."
                : tr.todo
                  ? "Nothing to fix: your test sheet and credentials are already set."
                  : "and pick your credentials in the nodes that need them (use a test sheet, not the client’s)."}
            </li>
            <li>
              In n8n, click <b>Execute workflow</b>. {tr.trigger === "webhook" ? "It now waits for one test event." : "Let it finish."}
            </li>
            <li>{tr.trigger === "webhook" ? "Back here, press Send on a test. Repeat steps 2-3 for each test." : "Back here, press Check result."}</li>
          </ol>
          <ul className="st-tests">
            {tests.length === 0 && <li className="st-caption">Rosa wrote no sample payloads for this job.</li>}
            {tests.map((t) => (
              <li key={t.fileName}>
                <span className={`st-badge st-badge-${t.status ? BADGE[t.status][1] : "none"}`}>{t.status ? BADGE[t.status][0] : "—"}</span>
                <span className="st-test-name" title={t.description}>
                  {t.fileName}
                </span>
                <button type="button" className="st-btn" disabled={busy !== null} onClick={() => act(t.fileName, { action: "run", test: t.fileName })}>
                  {busy === t.fileName ? "Running…" : testButton(tr.trigger)}
                </button>
                <span className="st-caption st-test-says">{t.message}</span>
              </li>
            ))}
          </ul>
          {tr.todo && tr.todo.length > 0 && (
            <div className="st-work-todo">
              <p>
                <strong>Still to do by hand in n8n</strong>
              </p>
              <ul>
                {tr.todo.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </div>
          )}
          {tr.changes.length > 0 && (
            <details className="st-work-more">
              <summary>What the app changed in the test copy ({tr.changes.length})</summary>
              <ul>
                {tr.changes.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {error && (
        <p className="st-work-error" role="alert">
          {error}
        </p>
      )}
    </Card>
  );
}

/** Leo's card: the proposal as a PDF, or written again with today's price list. */
function ProposalCard({ jobId, live, onChanged }: { jobId: string; live: LiveJob; onChanged: () => void }) {
  const [busy, setBusy] = useState<"pdf" | "redo" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  if (!live.proposal) return null;
  const stale = !live.proposal.tierIsCurrent;

  const run = async (kind: "pdf" | "redo") => {
    setBusy(kind);
    setError(null);
    setNote(null);
    try {
      if (kind === "pdf") {
        await download(`/api/jobs/${jobId}/proposal-pdf`);
        setNote("PDF downloaded. A copy is saved in the job folder as proposal.pdf.");
      } else {
        const res = await fetch(`/api/jobs/${jobId}/redo-proposal`, { method: "POST" });
        const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
        if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
        setNote(data.message ?? "Proposal rewritten.");
      }
    } catch (err) {
      setError(say(err));
    } finally {
      setBusy(null);
      onChanged();
    }
  };

  return (
    <Card
      title="Proposal" label="Proposal export"
      action={
        <>
          <a className="st-btn" href={`/print/proposal/${jobId}`} target="_blank" rel="noreferrer">
            Preview ↗
          </a>
          <button type="button" className="st-btn" disabled={busy !== null || live.running} onClick={() => run("redo")} title="Leo writes the proposal again with the current price list (costs a few cents)">
            {busy === "redo" ? "Leo is writing…" : "Redo proposal"}
          </button>
          <button type="button" className="st-btn st-btn-primary" disabled={busy !== null} onClick={() => run("pdf")}>
            {busy === "pdf" ? "Making PDF…" : "Export as PDF"}
          </button>
        </>
      }
    >
      {stale ? (
        <p className="st-work-todo">
          This proposal was written with an older price list, so its setup fee shows “to be confirmed”. Click <b>Redo proposal</b> to have Leo pick a tier from your current prices.
        </p>
      ) : (
        <p className="st-caption">The PDF always uses the prices in config/pricing.ts. Your agency name goes in config/agency.ts.</p>
      )}
      {note && <p className="st-work-ok">{note}</p>}
      {error && (
        <p className="st-work-error" role="alert">
          {error}
        </p>
      )}
    </Card>
  );
}

/** Sam's card: the whole job folder as a zip file. */
function PackageCard({ jobId, live }: { jobId: string; live: LiveJob }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card
      title="Job package" label="Job package"
      action={
        <button
          type="button" className="st-btn st-btn-primary" disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await download(`/api/jobs/${jobId}/package`);
            } catch (err) {
              setError(say(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Zipping…" : "Download package (.zip)"}
        </button>
      }
    >
      <p className="st-caption">
        Everything in the job folder{live.proposal ? ", with a fresh proposal.pdf" : ""}: <code className="st-work-path">{live.folder}</code>
      </p>
      {error && (
        <p className="st-work-error" role="alert">
          {error}
        </p>
      )}
    </Card>
  );
}

/** Sam's view: what each agent cost, and everything that happened on the job. */
function JobLog({ live }: { live: LiveJob }) {
  return (
    <>
      <h3 className="st-section st-work-h">Cost by agent</h3>
      {live.costs.length === 0 ? (
        <p className="st-caption">No API calls yet.</p>
      ) : (
        <table className="st-table">
          <thead>
            <tr>
              <th>Agent</th>
              <th>Calls</th>
              <th>Tokens in</th>
              <th>Tokens out</th>
              <th>Cost</th>
            </tr>
          </thead>
          <tbody>
            {live.costs.map((c) => (
              <tr key={c.agent_id}>
                <td>{AGENT_BY_ID[c.agent_id as AgentId]?.name ?? c.agent_id}</td>
                <td>{c.calls}</td>
                <td>{c.input_tokens.toLocaleString("en-AU")}</td>
                <td>{c.output_tokens.toLocaleString("en-AU")}</td>
                <td>${c.cost_usd.toFixed(4)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={4}>Total (cap ${live.job.cost_cap_usd.toFixed(2)})</td>
              <td>${costTotal(live.costs).toFixed(4)}</td>
            </tr>
          </tfoot>
        </table>
      )}
      <h3 className="st-section st-work-h">Job log</h3>
      {live.events.length === 0 ? (
        <p className="st-caption">Nothing logged yet.</p>
      ) : (
        <ol className="st-log">
          {live.events.map((e) => (
            <li key={e.id}>
              <span className="st-log-time">{clock(e.created_at)}</span>
              <span>
                <strong>{logWho(e.agent_id)}</strong> <span className={e.type === "error" ? "st-jobbar-bad" : ""}>{e.message}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

// ---------- the two tabs of an agent's panel, in the real office ----------

/**
 * "Latest output" (for Sam: "Job log & costs") with the real job: the agent's newest document, and the
 * buttons that belong to this agent (Kai: push, Rosa: test run, Leo: proposal, Sam: package).
 */
export function WorkTab({ agent, job, live, runs, onChanged, onConfirm, onCopied, footer }: {
  agent: AgentId;
  job: WorkJob;
  live: LiveJob | null;
  /** This agent's runs on the job, newest first, with their documents. Null while they are being read. */
  runs: DocRun[] | null;
  onChanged: () => void;
  onConfirm: (ask: ConfirmAsk) => void;
  onCopied: (ok: boolean) => void;
  /** Shown under the document (Maya: where to approve the brief). */
  footer?: ReactNode;
}) {
  const [view, setView] = useState<"md" | "json">("md");
  const latest = runs ? latestWork(runs) : null;

  if (agent === "sam") {
    return (
      <>
        {live?.hasFiles && <PackageCard jobId={job.id} live={live} />}
        {live ? <JobLog live={live} /> : <p className="st-caption">Reading the job log…</p>}
      </>
    );
  }
  return (
    <>
      {live && agent === "kai" && <PushCard jobId={job.id} live={live} onChanged={onChanged} onConfirm={onConfirm} />}
      {live && agent === "leo" && <ProposalCard jobId={job.id} live={live} onChanged={onChanged} />}
      {live && agent === "rosa" && <SelfFixCard jobId={job.id} live={live} onChanged={onChanged} onConfirm={onConfirm} />}
      {live && agent === "rosa" && <TestRunCard jobId={job.id} live={live} onChanged={onChanged} onConfirm={onConfirm} />}
      {!runs ? (
        <p className="st-caption">Reading {AGENT_BY_ID[agent].name}&apos;s work…</p>
      ) : latest ? (
        <>
          <p className="st-file">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden>
              <path d="M6 3h8l4 4v14H6z M14 3v4h4" />
            </svg>
            {DOC_FILE[agent]} · {job.title}
          </p>
          {latest.summary && <p className="st-real-summary">{latest.summary}</p>}
          {latest.error && (
            <div className="st-alert" role="alert">
              <strong>This step stopped with a problem.</strong>
              <p>{latest.error}</p>
            </div>
          )}
          {latest.md && latest.json && (
            <div className="st-seg" role="group" aria-label="How to show this work">
              <button type="button" className={view === "md" ? "st-seg-on" : ""} aria-pressed={view === "md"} onClick={() => setView("md")}>
                Document
              </button>
              <button type="button" className={view === "json" ? "st-seg-on" : ""} aria-pressed={view === "json"} onClick={() => setView("json")}>
                JSON
              </button>
            </div>
          )}
          {latest.md && (view === "md" || !latest.json) && <RichText text={latest.md} onCopied={onCopied} />}
          {latest.json && (view === "json" || !latest.md) && <RichText text={"```json\n" + prettyJson(latest.json) + "\n```"} onCopied={onCopied} />}
          {!latest.md && !latest.json && !latest.error && <p className="st-caption">Working on it… the document will appear here.</p>}
          {footer}
        </>
      ) : null}
    </>
  );
}

const RUN_LABEL: Record<string, string> = { thinking: "Working", waiting: "Waiting for you", done: "Finished", error: "Stopped with a problem", idle: "Idle" };

/** "History": every time this agent worked on the job, newest first. */
export function HistoryTab({ runs }: { runs: DocRun[] }) {
  return (
    <ol className="st-runs st-runs-full">
      {runs.map((r) => (
        <li key={r.id}>
          <span className={`st-dot st-dot-${r.status === "done" ? "ok" : r.status === "error" ? "bad" : "busy"}`} aria-hidden />
          <span className="st-run-what">{RUN_LABEL[r.status] ?? r.status}</span>
          <span className="st-run-cost">{whenLabel(r.started_at)}</span>
          {r.summary && <span className="st-run-says">{r.summary}</span>}
          {r.error && <span className="st-run-says st-jobbar-bad">{r.error}</span>}
          <span className="st-caption st-run-tokens">
            {r.input_tokens.toLocaleString("en-AU")} in · {r.output_tokens.toLocaleString("en-AU")} out · ${r.cost_usd.toFixed(4)}
          </span>
        </li>
      ))}
    </ol>
  );
}
