"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AGENT_BY_ID, type AgentId } from "@/config/agents";
import { ROOM_BY_ID } from "@/lib/studio/building";
import type { DocRun, LiveJob, WorkJob } from "@/lib/studio/work";
import type { HanaOverview } from "@/lib/hana/service";
import { AgentChat, MayaChat, SampleChat, type ChatJob } from "./Chats";
import { RichText } from "./ChatPanel";
import { HanaPanelBody, HanaSummary, HanaTasks } from "./HanaWork";
import { Portrait } from "./PaperAvatar";
import type { Mood } from "./PaperPerson";
import { HistoryTab, WorkTab } from "./Work";

/**
 * The agent panel: it opens beside the agent, with the same three tabs as the 2D office's panel.
 * Sample office: made-up content, and buttons that explain what they will do.
 * Live office (Phase C, steps 1 and 2): the real chat with Maya and with every agent, each agent's
 * real documents and history, and the buttons that belong to them (see `Work.tsx`).
 * Step 3: Hana's own panel is her problem cards (`HanaWork.tsx`); the tasks she hands to the team show in
 * their panels, and her summary in Sam's.
 */

type Tab = "output" | "history" | "chat";
export type ToastKind = "ok" | "info" | "bad";

/** The real office, for the agent in focus (Live). */
export interface RealWork {
  /** The job in focus. Null: none, so Maya's chat starts a new one. */
  job: ChatJob | null;
  jobTitle: string | null;
  /** The job in focus with its cost, for the documents and buttons. */
  work: WorkJob | null;
  /** The job's live state (gate, n8n, test run, log). Null while it is being read. */
  live: LiveJob | null;
  /** How many times this agent worked on the job (known at once, from the page's light list). */
  runCount: number;
  /** This agent's runs on the job with their documents, newest first. Null while they are being read. */
  docs: DocRun[] | null;
  /** This agent stopped to ask the owner something. */
  pendingQuestion: string | null;
  /** Hana's overview: her cards, and the tasks she handed to the team. Null while it is being read. */
  hana: HanaOverview | null;
  onHanaChanged: () => void;
  /** Opens a job in the office (after "Start redesign job"). */
  onOpenJob: (jobId: string) => void;
  onOpenHana: () => void;
  onJobCreated: (jobId: string) => void;
  /** Something on the server changed: read the job again. */
  onChanged: () => void;
  onNewJob: () => void;
}

export interface ConfirmAsk {
  title: string;
  body: string;
  yes: string;
  danger?: boolean;
  onYes: () => void;
}

interface Action {
  label: string;
  kind?: "primary" | "danger";
  /** Risky actions ask first. */
  confirm?: { title: string; body: string; yes: string; danger?: boolean };
  done: string;
  doneKind?: ToastKind;
}

const OUTPUT: Record<AgentId, { file: string; text: string }> = {
  maya: { file: "brief.md", text: "## Brief: Calm Yoga Studio\n\n**Problem.** Class bookings arrive by Instagram message and email. Staff copy them into a Google Sheet by hand and often forget the confirmation.\n\n**Goal.** Every booking saved and confirmed without anyone typing.\n\n- **Volume:** about 30 bookings a day\n- **Tools:** Google Sheets, Gmail\n- **Who is told:** the studio owner, every day at 6 pm" },
  arjun: { file: "requirements.md", text: "## Requirements\n\n1. **Save every booking** to the sheet within one minute.\n2. **Confirm by email** to the customer, in the studio's own words.\n3. **Daily summary** to the owner at 6 pm.\n\n**Out of scope:** payments, cancellations.\n\n**Time saved:** about 6 hours a week." },
  lena: { file: "architecture.md", text: "## Architecture\n\nTwo small workflows instead of one large one.\n\n- **Booking path:** Webhook, tidy the fields, save to Google Sheets, send the Gmail confirmation.\n- **Summary path:** every day at 6 pm, read today's rows, email the owner.\n\n**If something fails:** a separate error workflow emails you.\n\n```text\nWebhook > Tidy fields > Sheets (append) > Gmail (send)\nSchedule 6 pm > Sheets (read) > Gmail (summary)\n```" },
  kai: { file: "workflow.json", text: "## Build\n\n**12 nodes**, all from your node catalog, plus 3 sticky notes.\n\n- No secrets in the workflow: logins are placeholders.\n- The first node reads the form data safely.\n- Error handling: separate error workflow.\n\nI am not sure about one thing: the form's exact field names. Rosa's tests will show it." },
  rosa: { file: "test-plan.md", text: "## Test plan\n\nAutomatic checks: **all passed**.\n\n| Test | Result |\n|---|---|\n| Happy path | Pass |\n| Missing email | Pass |\n| Same booking twice | Pass |\n| Summary at 6 pm | To do by hand |\n\nUpload the `[TEST]` copy to n8n to run them for real. Test emails only go to your own address." },
  omar: { file: "security-review.md", text: "## Security review\n\n- **Personal data:** names and emails only. Fine.\n- **Execution history:** keeps customer emails. **Fix:** save failed runs only.\n- **Webhook:** needs its secret on the server. **Fix** before go-live.\n- **Logins:** none stored in the workflow. Pass." },
  priya: { file: "setup-guide.md", text: "## Setup guide\n\n1. Open n8n and import `workflow.json`.\n2. Connect your **Google Sheets** login.\n3. Connect your **Gmail** login.\n4. Paste the form address into the website form.\n5. Run the test booking.\n\nAlso written: a handover page for staff and a 2-minute video script." },
  leo: { file: "proposal.md", text: "## Proposal\n\n**Package:** Starter workflow\n\nPrices come from your price list in `config/pricing.ts`. I never type amounts.\n\n- 50% at the start, 50% on delivery\n- The client pays their own n8n hosting\n- Ready in 3 to 4 working days" },
  sam: { file: "job-log.json", text: "## Job log and costs\n\n| Agent | Cost |\n|---|---|\n| Lena | $0.21 |\n| Kai | $0.09 |\n| Rosa | $0.06 |\n| Others | $0.06 |\n| **Total** | **$0.42 of $2.00** |\n\nSix of eight steps are done. Nothing is waiting for you." },
  hana: { file: "live workflows", text: "## All clear\n\nI checked **16 workflows** two minutes ago.\n\n- **0** problems on live workflows\n- **1** piece of advice: one workflow calls an AI model with a plain HTTP Request\n\nLast fix: an expired Gmail login, yesterday. It became a lesson, so I recognise it faster next time." },
};

const ACTIONS: Record<AgentId, Action[]> = {
  maya: [{ label: "Approve brief", kind: "primary", done: "Preview only: this approves the brief and hands the job to Arjun.", doneKind: "info" }, { label: "View brief", done: "Preview only: this opens the full brief.", doneKind: "info" }],
  arjun: [],
  lena: [{ label: "Approve architecture", kind: "primary", done: "Preview only: this lets Kai start building.", doneKind: "info" }, { label: "Request changes", done: "Preview only: Sam sends your note to Arjun or Lena.", doneKind: "info" }],
  kai: [{ label: "Push to my n8n", kind: "primary", confirm: { title: "Push this workflow to your n8n?", body: "A new workflow is created in your n8n. It stays switched off: nothing runs until you turn it on yourself.", yes: "Push to n8n" }, done: "Pushed to n8n (sample). The workflow is switched off.", doneKind: "ok" }],
  rosa: [{ label: "Upload [TEST] copy", kind: "primary", done: "Preview only: this uploads a safe test copy to n8n.", doneKind: "info" }, { label: "Run test", done: "Test passed (sample): happy path, 9 steps ran.", doneKind: "ok" }],
  omar: [],
  priya: [],
  leo: [{ label: "Export as PDF", kind: "primary", done: "Preview only: this saves the proposal as a PDF.", doneKind: "info" }, { label: "Preview", done: "Preview only: this opens the proposal page.", doneKind: "info" }, { label: "Redo proposal", done: "Preview only: Leo writes the proposal again (a few cents).", doneKind: "info" }],
  sam: [{ label: "Download package", kind: "primary", done: "Preview only: this downloads the whole job as a zip file.", doneKind: "info" }],
  hana: [
    { label: "Check now", kind: "primary", done: "Checked 16 workflows (sample): all clear.", doneKind: "ok" },
    { label: "Roll back last fix", kind: "danger", confirm: { title: "Put the old version back?", body: "The workflow in n8n goes back to how it was before Hana's fix. The fix itself is kept, so you can apply it again.", yes: "Roll back", danger: true }, done: "Rolled back (sample). The backup is live again.", doneKind: "ok" },
  ],
};

const HISTORY = [
  { when: "Today, 10:07 am", what: "Finished", cost: "$0.09", status: "ok" as const },
  { when: "Today, 10:05 am", what: "Asked you one question", cost: "$0.02", status: "info" as const },
  { when: "Today, 10:02 am", what: "Started", cost: "", status: "info" as const },
];

function Skeleton() {
  return (
    <div className="st-skeleton" aria-busy="true" aria-label="Loading">
      <i style={{ width: "46%", height: 18 }} />
      <i style={{ width: "92%" }} />
      <i style={{ width: "84%" }} />
      <i style={{ width: "88%" }} />
      <i style={{ width: "58%" }} />
      <i style={{ width: "100%", height: 64 }} />
    </div>
  );
}

export function AgentCard({
  agent, mood, says, hasWork, real, now, chatEmpty, startTab, showTab, wide, onWide, onClose, onToast, onConfirm, onBusy,
}: {
  agent: AgentId;
  mood: Mood;
  /** One line: what the agent is doing right now. */
  says: string;
  /** False when this agent has nothing yet for the job: the output tab shows its empty state. */
  hasWork: boolean;
  /** Set in Live: the panel then shows what really happened instead of sample content. */
  real?: RealWork | null;
  /** The time now, in milliseconds. */
  now: number;
  chatEmpty?: boolean;
  startTab?: Tab;
  /** Asks the open panel to show a tab now (a new `n` each time). */
  showTab?: { tab: Tab; n: number } | null;
  /** The panel is at reading width (for long documents). */
  wide?: boolean;
  onWide?: (wide: boolean) => void;
  onClose: () => void;
  onToast: (message: string, kind?: ToastKind) => void;
  onConfirm: (ask: ConfirmAsk) => void;
  onBusy: (busy: boolean) => void;
}) {
  const a = AGENT_BY_ID[agent];
  const room = ROOM_BY_ID[agent];
  const [tab, setTab] = useState<Tab>(startTab ?? (agent === "maya" || real?.pendingQuestion ? "chat" : "output"));
  // An agent who stops to ask something: their question comes to the front.
  const asked = real?.pendingQuestion ?? null;
  useEffect(() => {
    if (asked) setTab("chat");
  }, [asked]);
  useEffect(() => {
    if (showTab) setTab(showTab.tab);
  }, [showTab]);
  const [loading, setLoading] = useState(false);
  const [retried, setRetried] = useState(false);

  // In the real office a tab shows this while its content is fetched.
  useEffect(() => {
    if (tab === "chat" || real) return; // the real office shows its documents as soon as it has them
    setLoading(true);
    const t = window.setTimeout(() => setLoading(false), 420);
    return () => window.clearTimeout(t);
  }, [tab, real]);

  const copied = (ok: boolean) => onToast(ok ? "Copied to the clipboard" : "Could not copy. Select the text and press Ctrl+C.", ok ? "ok" : "bad");
  const run = (act: Action) => {
    const go = () => onToast(act.done, act.doneKind ?? "info");
    if (act.confirm) onConfirm({ ...act.confirm, onYes: go });
    else go();
  };
  const out = OUTPUT[agent];
  // Work Hana passed to this agent, from problems in workflows that are already running.
  const hanaTasks = real?.hana ? real.hana.handoffs.filter((h) => h.to === agent) : [];
  const fromHana =
    real && tab === "output" && agent !== "hana" ? (
      <>
        {hanaTasks.length > 0 && <HanaTasks tasks={hanaTasks} jobId={real.job?.id ?? null} onChanged={real.onHanaChanged} onOpenJob={real.onOpenJob} />}
        {agent === "sam" && real.hana && <HanaSummary hana={real.hana} onOpen={real.onOpenHana} />}
      </>
    ) : null;
  const tabs: [Tab, string][] = [["output", agent === "sam" ? "Job log & costs" : "Latest output"], ["history", `History (${real ? real.runCount : hasWork ? HISTORY.length : 0})`], ["chat", "Chat"]];

  return (
    <section className="st-card st-agent" style={{ ["--accent" as string]: a.color }} aria-label={`${a.name}, ${a.role}`}>
      <header className="st-agent-head">
        <Portrait id={agent} size={48} />
        <div className="st-agent-who">
          <h2 className="st-title">{a.name}</h2>
          <p className="st-caption">
            {a.role} · {room.title}
          </p>
          <p className="st-caption st-agent-says">
            <span className={`st-dot st-dot-${agent === "hana" && real?.hana ? (real.hana.light === "red" ? "bad" : real.hana.light === "amber" ? "busy" : "ok") : mood === "problem" ? "bad" : mood === "working" ? "busy" : "ok"}`} aria-hidden />
            {says}
          </p>
        </div>
        {onWide && (
          <button type="button" className={`st-icon-btn ${wide ? "st-icon-btn-on" : ""}`} onClick={() => onWide(!wide)} aria-pressed={!!wide} aria-label={wide ? "Make the panel narrower" : "Make the panel wider, to read a document"} title={wide ? "Narrower panel" : "Wider panel, for reading"}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              {wide ? <path d="M4 12h6M7 9l3 3-3 3M20 12h-6M17 9l-3 3 3 3" /> : <path d="M10 12H4M7 9l-3 3 3 3M14 12h6M17 9l3 3-3 3" />}
            </svg>
          </button>
        )}
        <button type="button" className="st-icon-btn" onClick={onClose} aria-label={`Close ${a.name}'s panel`}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>

      {!(real && agent === "hana") && (
        <div className="st-tabs" role="tablist" aria-label={`${a.name}'s panel`}>
          {tabs.map(([id, label]) => (
            <button key={id} type="button" role="tab" id={`st-tab-${id}`} aria-selected={tab === id} aria-controls="st-tabpanel" className={`st-tab ${tab === id ? "st-tab-on" : ""}`} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>
      )}

      {real && agent === "hana" ? (
        <HanaPanelBody overview={real.hana} onChanged={real.onHanaChanged} onConfirm={onConfirm} onOpenJob={real.onOpenJob} />
      ) : real && tab === "chat" && agent !== "hana" ? (
        <div id="st-tabpanel" role="tabpanel" aria-labelledby="st-tab-chat" className="st-agent-chat">
          {agent === "maya" ? (
            <MayaChat job={real.job} now={now} onToast={onToast} onBusy={onBusy} onJobCreated={real.onJobCreated} onChanged={real.onChanged} onViewBrief={() => setTab("output")} onNewJob={real.onNewJob} />
          ) : (
            <AgentChat agent={agent} jobId={real.job?.id ?? null} pendingQuestion={real.pendingQuestion} now={now} onToast={onToast} onBusy={onBusy} onChanged={real.onChanged} />
          )}
        </div>
      ) : real ? (
        <div id="st-tabpanel" role="tabpanel" aria-labelledby={`st-tab-${tab}`} className="st-agent-body" tabIndex={0}>
          {fromHana}
          {agent === "sam" && tab === "output" && real.work ? (
            <WorkTab agent={agent} job={real.work} live={real.live} runs={real.docs} onChanged={real.onChanged} onConfirm={onConfirm} onCopied={copied} />
          ) : agent === "sam" && tab === "output" ? (
            <p className="st-caption">No job is in focus: pick one on the jobs board to see its log and costs.</p>
          ) : real.runCount === 0 && !(tab === "output" && real.work && real.live?.hasBuild && (agent === "kai" || agent === "rosa")) ? (
            <div className={`st-empty ${hanaTasks.length > 0 && tab === "output" ? "st-empty-after" : ""}`}>
              <Portrait id={agent} size={64} />
              <h3 className="st-title">Nothing here yet</h3>
              <p className="st-body-2">
                {real.jobTitle ? `${a.name} has not worked on “${real.jobTitle}” yet.` : "No job is in focus."} {room.about}
              </p>
              <p className="st-caption">What to do next: {real.jobTitle ? "the job reaches this desk when the steps before it are done." : "tell Maya at the reception what a client needs."}</p>
            </div>
          ) : !real.work ? null : tab === "output" ? (
            <WorkTab
              agent={agent} job={real.work} live={real.live} runs={real.docs} onChanged={real.onChanged} onConfirm={onConfirm} onCopied={copied}
              footer={
                agent === "maya" && real.job?.stage === "brief_review" ? (
                  <p className="st-note st-note-ok">
                    <span>
                      To approve this brief or ask for changes, open the{" "}
                      <button type="button" className="st-link" onClick={() => setTab("chat")}>
                        chat with Maya
                      </button>
                      .
                    </span>
                  </p>
                ) : undefined
              }
            />
          ) : real.docs ? (
            <HistoryTab runs={real.docs} />
          ) : (
            <Skeleton />
          )}
        </div>
      ) : tab === "chat" ? (
        <div id="st-tabpanel" role="tabpanel" aria-labelledby="st-tab-chat" className="st-agent-chat">
          <SampleChat key={`${agent}:${chatEmpty ? "empty" : "sample"}`} agent={agent} onBusy={onBusy} onToast={onToast} now={now} startEmpty={chatEmpty} />
        </div>
      ) : (
        <div id="st-tabpanel" role="tabpanel" aria-labelledby={`st-tab-${tab}`} className="st-agent-body" tabIndex={0}>
          {loading ? (
            <Skeleton />
          ) : !hasWork ? (
            <div className="st-empty">
              <Portrait id={agent} size={64} />
              <h3 className="st-title">Nothing here yet</h3>
              <p className="st-body-2">
                {a.name} has not worked on this job. {room.about}
              </p>
              <p className="st-caption">What to do next: start a job with Maya, or pick another job on the board.</p>
            </div>
          ) : tab === "output" ? (
            <>
              <p className="st-file">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden>
                  <path d="M6 3h8l4 4v14H6z M14 3v4h4" />
                </svg>
                {out.file}
              </p>
              <RichText text={out.text} onCopied={copied} />
            </>
          ) : (
            <>
              {agent === "rosa" && !retried && (
                <div className="st-alert" role="alert">
                  <strong>The last test run could not start.</strong>
                  <p>n8n was not listening for the test.</p>
                  <p className="st-caption">What to do next: open the [TEST] workflow in n8n, click “Execute workflow”, then try again.</p>
                  <button type="button" className="st-btn" onClick={() => { setRetried(true); onToast("Test passed (sample): happy path, 9 steps ran.", "ok"); }}>
                    Try again
                  </button>
                </div>
              )}
              <ol className="st-runs">
                {HISTORY.map((h, i) => (
                  <li key={i}>
                    <span className={`st-dot st-dot-${h.status === "ok" ? "ok" : "busy"}`} aria-hidden />
                    <span className="st-run-what">{h.what}</span>
                    <span className="st-caption">{h.when}</span>
                    <span className="st-run-cost">{h.cost}</span>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      )}

      {!real && tab !== "chat" && ACTIONS[agent].length > 0 && (
        <footer className="st-agent-foot">
          {ACTIONS[agent].map((act) => (
            <button key={act.label} type="button" className={`st-btn ${act.kind === "primary" ? "st-btn-primary" : act.kind === "danger" ? "st-btn-danger" : ""}`} disabled={!hasWork && agent !== "hana"} onClick={() => run(act)}>
              {act.label}
            </button>
          ))}
        </footer>
      )}
    </section>
  );
}
