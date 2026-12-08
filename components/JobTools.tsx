"use client";

import { useState } from "react";
import {
  CHANGE_HELP, CHANGE_NOTE_MAX, CHANGE_NOTE_MIN, acting, changeLine, deletedMessage, itemLine, n8nQuestion, officeOnlyQuestion, switchedOn, switchedOnWarning, tablesLeftLine,
  type DeletePreview, type DeleteResult,
} from "@/lib/job-tools";
import type { JobLive } from "./TeamBar";

const btn = "rounded-lg border border-line bg-panel px-3 py-1.5 text-sm hover:bg-black/[0.03] disabled:opacity-40";
const primary = "rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40";
const danger = "rounded-lg bg-bad px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40";
const box = "rounded-lg border border-line bg-paper px-3 py-2";

async function post(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}
const say = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The two tools of a finished job, under its buttons in the bottom bar:
 * "Fix or change this job" (the owner types a note; Kai changes the build,
 * Rosa reviews, then "Test and fix" runs by itself) and "Delete" (from the
 * office only, or from the office and n8n). Nothing is decided here: the
 * office checks every rule on the server. Deleting always asks first, and a
 * switched-on workflow gets a second, separate warning.
 */
export function JobTools({ jobId, live, onChanged, onDeleted }: { jobId: string; live: JobLive; onChanged: () => void; onDeleted: () => void }) {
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
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setPreview(data as DeletePreview);
    } catch (err) {
      setError(say(err));
    }
  };
  const remove = async (body: unknown) => {
    setBusy(true);
    setError(null);
    try {
      const done = (await post(`/api/jobs/${jobId}/delete`, body)) as DeleteResult;
      window.alert(deletedMessage(done));
      onDeleted();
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

  const line = changeLine(live.change, live.running);
  const on = preview ? switchedOn(preview.workflows) : [];

  return (
    <div className="mt-2 border-t border-line pt-2 text-sm" aria-label="Fix, change or delete this job">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted">Something wrong, or want a change?</span>
        <span className="ml-auto flex flex-wrap gap-2">
          <button type="button" className={btn} disabled={busy} aria-expanded={open === "change"} onClick={() => toggle("change")}>
            Fix or change this job
          </button>
          <button type="button" className={`${btn} text-bad`} disabled={busy} aria-expanded={open === "delete"} onClick={() => toggle("delete")}>
            Delete…
          </button>
        </span>
      </div>
      {line && open === null && <p className={`mt-1.5 text-xs ${line.tone === "bad" ? "text-bad" : "text-warn"}`}>{line.text}</p>}
      {error && <p className="mt-1.5 whitespace-pre-line text-xs text-bad">{error}</p>}

      {open === "change" && (
        <form
          className="mt-2 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim().length >= CHANGE_NOTE_MIN) void sendChange();
          }}
        >
          <textarea
            autoFocus
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            maxLength={CHANGE_NOTE_MAX}
            placeholder="What is wrong, or what do you want changed? For example: Add the customer's phone number to the email subject."
            className="min-h-[40px] w-full rounded-xl border border-line bg-paper px-3 py-2 text-sm outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
            aria-label="What is wrong, or what do you want changed"
          />
          <p className="text-xs text-muted">
            {CHANGE_HELP} This job has spent ${live.job.cost_usd.toFixed(2)} of its ${live.job.cost_cap_usd.toFixed(2)} cap.
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" className={btn} disabled={busy} onClick={() => setOpen(null)}>
              Cancel
            </button>
            <button type="submit" className={primary} disabled={busy || note.trim().length < CHANGE_NOTE_MIN}>
              {busy ? "Starting…" : "Start: change, review and test"}
            </button>
          </div>
        </form>
      )}

      {open === "delete" && (
        <div className="mt-2 space-y-2 text-xs">
          {!preview ? (
            <p className="text-muted">Reading what would be deleted…</p>
          ) : (
            <>
              <p>
                <span className="font-semibold">
                  Delete “{preview.title}” ({preview.client}).
                </span>{" "}
                Choose one. A backup is always saved first in <code className="rounded bg-paper px-1">{preview.backups}</code>.
              </p>
              {/* The job's data tables stay in n8n whichever is chosen: the office never deletes a table. */}
              {tablesLeftLine(preview.tables) && <p className="mt-1 text-muted">{tablesLeftLine(preview.tables)}</p>}
              <div className={box}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">From the office only</span>
                  <button
                    type="button"
                    className={`ml-auto ${danger}`}
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(officeOnlyQuestion(preview))) void remove({ mode: "office" });
                    }}
                  >
                    Delete from the office only…
                  </button>
                </div>
                <p className="mt-1 text-muted">
                  The job leaves the office{preview.lastJobOfClient ? `, and so does ${preview.client} (it has no other job)` : ""}. Nothing is touched in n8n: your workflows stay exactly as they are.
                </p>
              </div>
              <div className={box}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">From the office AND n8n</span>
                  <button
                    type="button"
                    className={`ml-auto ${danger}`}
                    disabled={busy || preview.n8nProblem !== null}
                    onClick={() => {
                      if (!window.confirm(n8nQuestion(preview))) return;
                      // A second, separate warning when a workflow is switched on.
                      if (on.length > 0 && !window.confirm(switchedOnWarning(preview))) return;
                      void remove({ mode: "office_and_n8n", workflows: acting(preview.workflows).map((w) => w.id), switchedOn: switchedOn(preview.workflows).map((w) => w.id) });
                    }}
                  >
                    Delete from the office and n8n…
                  </button>
                </div>
                {preview.n8nProblem ? (
                  <p className="mt-1 text-muted">{preview.n8nProblem}</p>
                ) : (
                  <p className="mt-1 text-muted">
                    Only these workflows, which the office made for this job. Real workflows are archived (you can bring them back in n8n); a [TEST] copy is deleted. No other workflow is touched.
                  </p>
                )}
                {preview.workflows.length > 0 && (
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">
                    {preview.workflows.map((w) => (
                      <li key={w.id} className={w.action !== "none" && w.state === "on" ? "font-semibold text-bad" : ""}>
                        {itemLine(w)}{" "}
                        <a className="underline" href={w.url} target="_blank" rel="noreferrer">
                          Open in n8n
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
                {on.length > 0 && (
                  <p className="mt-1 font-semibold text-bad">
                    {on.length === 1 ? "One of them is" : `${on.length} of them are`} switched on. You will be warned once more before anything happens.
                  </p>
                )}
              </div>
            </>
          )}
          <div className="flex justify-end">
            <button type="button" className={btn} disabled={busy} onClick={() => setOpen(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
