"use client";

import { useState } from "react";
import type { JobLive } from "./TeamBar";

const box = "rounded-xl border border-line bg-paper px-3 py-3 text-sm";
const btn = "rounded-lg border border-line bg-panel px-3 py-1.5 text-sm hover:bg-black/[0.03] disabled:opacity-40";
const primary = "rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40";

/** Downloads a file from the app and reports a plain-text error if the server sends one. */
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

/** Leo's panel: export the proposal as a PDF, or have Leo write it again. */
export function ProposalPanel({ jobId, live, onChanged }: { jobId: string; live: JobLive; onChanged: () => void }) {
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
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
        setNote(data.message ?? "Proposal rewritten.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      onChanged();
    }
  };

  return (
    <section className={box} aria-label="Proposal export">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Proposal</span>
        <span className="ml-auto flex flex-wrap gap-2">
          <a className={btn} href={`/print/proposal/${jobId}`} target="_blank" rel="noreferrer">
            Preview ↗
          </a>
          <button type="button" className={btn} disabled={busy !== null || live.running} onClick={() => run("redo")} title="Leo writes the proposal again with the current price list (costs a few cents)">
            {busy === "redo" ? "Leo is writing…" : "Redo proposal"}
          </button>
          <button type="button" className={primary} disabled={busy !== null} onClick={() => run("pdf")}>
            {busy === "pdf" ? "Making PDF…" : "Export as PDF"}
          </button>
        </span>
      </div>
      {stale ? (
        <p className="mt-2 rounded-lg border border-warn/40 bg-warn/10 px-2.5 py-1.5 text-xs">
          This proposal was written with an older price list, so its setup fee shows “to be confirmed”. Click <b>Redo proposal</b> to have Leo pick a tier from your
          current prices.
        </p>
      ) : (
        <p className="mt-1 text-xs text-muted">The PDF always uses the prices in config/pricing.ts. Your agency name goes in config/agency.ts.</p>
      )}
      {note && <p className="mt-2 text-xs text-ok">{note}</p>}
      {error && <p className="mt-2 text-xs text-bad">{error}</p>}
    </section>
  );
}

/** Sam's panel: download the whole job folder as a zip. */
export function PackagePanel({ jobId, live }: { jobId: string; live: JobLive }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <section className={box} aria-label="Job package">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Job package</span>
        <button
          type="button"
          className={`ml-auto ${primary}`}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await download(`/api/jobs/${jobId}/package`);
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Zipping…" : "Download package (.zip)"}
        </button>
      </div>
      <p className="mt-1 text-xs text-muted">
        Everything in the job folder{live.proposal ? ", with a fresh proposal.pdf" : ""}: <code className="break-all">{live.folder}</code>
      </p>
      {error && <p className="mt-2 text-xs text-bad">{error}</p>}
    </section>
  );
}
