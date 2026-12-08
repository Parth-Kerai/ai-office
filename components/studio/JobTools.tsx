"use client";

import { useState } from "react";
import {
  CHANGE_HELP, CHANGE_NOTE_MAX, CHANGE_NOTE_MIN, acting, changeLine, deletedMessage, itemLine, n8nQuestion, officeOnlyQuestion, switchedOn, switchedOnWarning, tablesLeftLine,
  type DeletePreview, type DeleteResult,
} from "@/lib/job-tools";
import type { LiveJob } from "@/lib/studio/work";
import type { ConfirmAsk } from "./AgentCard";

/**
 * The two tools of a finished job in the 3D office: the 2D office's
 * `JobTools` in this office's look. "Fix or change this job" and "Delete"
 * call the same two addresses with the same data. Nothing is decided here:
 * the office checks every rule on the server. Deleting is only ever sent
 * from the "yes" of the office's own question, and a switched-on workflow
 * gets a second, separate warning.
 */

async function post(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}
const say = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function JobTools({ jobId, live, onChanged, onConfirm }: { jobId: string; live: LiveJob; onChanged: () => void; onConfirm: (ask: ConfirmAsk) => void }) {
  const [open, setOpen] = useState<null | "change" | "delete">(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<DeletePreview | null>(null);

  const sendChange = async () => {
    setBusy(true);
    setError(null);
    try {
      await post(`/api/jobs/${jobId}/self-fix`, { action: "change", note });
      setNote("");
      setOpen(null);
    } catch (err) {
      setError(say(err));
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  /** Reads what a delete would do (the list comes from n8n as it is now). Nothing is deleted by this. */
  const loadPreview = async () => {
    setPreview(null);
    try {
      const res = await fetch(`/api/jobs/${jobId}/delete`);
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setPreview(data as unknown as DeletePreview);
    } catch (err) {
      setError(say(err));
    }
  };
  const remove = async (body: unknown) => {
    setBusy(true);
    setError(null);
    try {
      const done = (await post(`/api/jobs/${jobId}/delete`, body)) as unknown as DeleteResult;
      setOpen(null);
      onConfirm({ title: "The job was deleted", body: deletedMessage(done), yes: "OK", onYes: () => {} });
      onChanged(); // the office reads its list again: the job is no longer in it
    } catch (err) {
      setError(say(err));
      await loadPreview(); // the list as it is now
      onChanged();
    } finally {
      setBusy(false);
    }
  };
  const toggle = (which: "change" | "delete") => {
    setError(null);
    const next = open === which ? null : which;
    setOpen(next);
    if (next === "delete") void loadPreview();
  };

  const askOffice = (p: DeletePreview) =>
    onConfirm({ title: "Delete this job from the office?", body: officeOnlyQuestion(p), yes: "Delete from the office only", danger: true, onYes: () => remove({ mode: "office" }) });
  const askN8n = (p: DeletePreview) => {
    const go = () => remove({ mode: "office_and_n8n", workflows: acting(p.workflows).map((w) => w.id), switchedOn: switchedOn(p.workflows).map((w) => w.id) });
    // A second, separate warning when a workflow is switched on.
    const warn = () => onConfirm({ title: "A workflow is switched on", body: switchedOnWarning(p), yes: "Archive it anyway", danger: true, onYes: go });
    onConfirm({ title: "Delete from the office and n8n?", body: n8nQuestion(p), yes: "Yes, delete", danger: true, onYes: switchedOn(p.workflows).length > 0 ? warn : go });
  };

  const line = changeLine(live.change, live.running);
  const on = preview ? switchedOn(preview.workflows) : [];

  return (
    <div className="st-jobtools" aria-label="Fix, change or delete this job">
      <div className="st-jobbar-row">
        <p className="st-jobbar-dim">Something wrong, or want a change?</p>
        <span className="st-jobbar-btns">
          <button type="button" className={`st-btn ${open === "change" ? "st-btn-on" : ""}`} disabled={busy} aria-expanded={open === "change"} onClick={() => toggle("change")}>
            Fix or change this job
          </button>
          <button type="button" className={`st-btn ${open === "delete" ? "st-btn-on" : ""}`} disabled={busy} aria-expanded={open === "delete"} onClick={() => toggle("delete")}>
            Delete…
          </button>
        </span>
      </div>
      {line && open === null && <p className={line.tone === "bad" ? "st-jobbar-bad" : "st-jobbar-dim"}>{line.text}</p>}
      {error && (
        <p className="st-jobbar-error" role="alert">
          {error}
        </p>
      )}

      {open === "change" && (
        <form
          className="st-jobbar-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim().length >= CHANGE_NOTE_MIN) void sendChange();
          }}
        >
          <div className="st-jobbar-write">
            <textarea
              autoFocus
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              maxLength={CHANGE_NOTE_MAX}
              placeholder="What is wrong, or what do you want changed? For example: Add the customer's phone number to the email subject."
              aria-label="What is wrong, or what do you want changed"
            />
          </div>
          <p className="st-caption">
            {CHANGE_HELP} This job has spent ${live.job.cost_usd.toFixed(2)} of its ${live.job.cost_cap_usd.toFixed(2)} cap.
          </p>
          <span className="st-jobbar-btns">
            <button type="button" className="st-btn" disabled={busy} onClick={() => setOpen(null)}>
              Cancel
            </button>
            <button type="submit" className="st-btn st-btn-primary" disabled={busy || note.trim().length < CHANGE_NOTE_MIN}>
              {busy ? "Starting…" : "Start: change, review and test"}
            </button>
          </span>
        </form>
      )}

      {open === "delete" && (
        <div className="st-jobbar-form">
          {!preview ? (
            <p className="st-jobbar-dim">Reading what would be deleted…</p>
          ) : (
            <>
              <p>
                <strong>
                  Delete “{preview.title}” ({preview.client}).
                </strong>{" "}
                Choose one. A backup is always saved first in <code>{preview.backups}</code>.
              </p>
              {/* The job's data tables stay in n8n whichever is chosen: the office never deletes a table. */}
              {tablesLeftLine(preview.tables) && <p>{tablesLeftLine(preview.tables)}</p>}
              <div className="st-work-todo st-jobtools-box">
                <div className="st-work-head">
                  <b>From the office only</b>
                  <span className="st-work-btns">
                    <button type="button" className="st-btn st-btn-danger" disabled={busy} onClick={() => askOffice(preview)}>
                      Delete from the office only…
                    </button>
                  </span>
                </div>
                <p>
                  The job leaves the office{preview.lastJobOfClient ? `, and so does ${preview.client} (it has no other job)` : ""}. Nothing is touched in n8n: your workflows stay exactly as they are.
                </p>
              </div>
              <div className="st-work-todo st-jobtools-box">
                <div className="st-work-head">
                  <b>From the office AND n8n</b>
                  <span className="st-work-btns">
                    <button type="button" className="st-btn st-btn-danger" disabled={busy || preview.n8nProblem !== null} onClick={() => askN8n(preview)}>
                      Delete from the office and n8n…
                    </button>
                  </span>
                </div>
                {preview.n8nProblem ? (
                  <p>{preview.n8nProblem}</p>
                ) : (
                  <p>Only these workflows, which the office made for this job. Real workflows are archived (you can bring them back in n8n); a [TEST] copy is deleted. No other workflow is touched.</p>
                )}
                {preview.workflows.length > 0 && (
                  <ul>
                    {preview.workflows.map((w) => (
                      <li key={w.id} className={w.action !== "none" && w.state === "on" ? "st-jobbar-bad" : ""}>
                        {w.action !== "none" && w.state === "on" ? <b>{itemLine(w)}</b> : itemLine(w)}{" "}
                        <a href={w.url} target="_blank" rel="noreferrer">
                          Open in n8n
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
                {on.length > 0 && (
                  <p className="st-jobbar-bad">
                    <b>{on.length === 1 ? "One of them is" : `${on.length} of them are`} switched on. You will be warned once more before anything happens.</b>
                  </p>
                )}
              </div>
            </>
          )}
          <span className="st-jobbar-btns">
            <button type="button" className="st-btn" disabled={busy} onClick={() => setOpen(null)}>
              Cancel
            </button>
          </span>
        </div>
      )}
    </div>
  );
}
