"use client";

import { useState } from "react";

type Remote = { id: string; name: string; active: boolean; nodeCount: number };
type Example = { file: string; name: string; nodeCount: number; importedAt: string; workflowId: string };

/** Settings: "Import my example" (a real workflow from the owner's n8n teaches Kai). */
export function ExamplesSection({ ownerEmailSet, testSheetSet }: { ownerEmailSet: boolean; testSheetSet: boolean }) {
  const [workflows, setWorkflows] = useState<Remote[] | null>(null);
  const [examples, setExamples] = useState<Example[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/n8n/workflows");
      const data = await res.json();
      setExamples(data.examples ?? []);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setWorkflows(data.workflows);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function importOne(w: Remote) {
    setImporting(w.id);
    setError(null);
    setNote(null);
    try {
      const res = await fetch("/api/n8n/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workflowId: w.id }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setNote(
        `Imported “${w.name}” (${data.nodeCount} nodes). ` +
          (data.added.length ? `New node types Kai can now use: ${data.added.join(", ")}. ` : "No new node types. ") +
          (data.redacted ? `${data.redacted} value(s) that looked like secrets were replaced with REDACTED.` : ""),
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(null);
    }
  }

  const imported = new Set((examples ?? []).map((e) => e.workflowId));

  return (
    <>
      <section className="rounded-2xl border border-line bg-panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">Kai&apos;s examples</h2>
            <p className="text-sm text-muted">
              Import a workflow from your n8n that you built and trust. Kai copies its style, and its node types are added to the
              node catalog. Files are saved in <code className="rounded bg-paper px-1">knowledge/examples</code> (not committed to git) and sent to
              the AI model when Kai builds.
            </p>
          </div>
          <button type="button" onClick={load} disabled={loading} className="rounded-lg border border-accent px-4 py-2 text-sm font-medium text-accent disabled:opacity-50">
            {loading ? "Loading…" : workflows ? "Reload" : "Show my n8n workflows"}
          </button>
        </div>
        {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
        {note && <p className="mt-2 text-sm text-emerald-700">{note}</p>}
        {examples && examples.length > 0 && (
          <p className="mt-3 text-sm">
            <span className="font-medium">Imported ({examples.length}):</span> {examples.map((e) => e.name).join(", ")}
          </p>
        )}
        {workflows && (
          <ul className="mt-3 max-h-80 divide-y divide-line overflow-y-auto rounded-lg border border-line">
            {workflows.length === 0 && <li className="px-3 py-2 text-sm text-muted">No workflows found in your n8n.</li>}
            {workflows.map((w) => (
              <li key={w.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate">
                  {w.name} <span className="text-xs text-muted">· {w.nodeCount} nodes{w.active ? " · active" : ""}</span>
                </span>
                <button
                  type="button"
                  onClick={() => importOne(w)}
                  disabled={importing !== null}
                  className="rounded-lg border border-line px-3 py-1 text-sm hover:bg-black/[0.03] disabled:opacity-40"
                >
                  {importing === w.id ? "Importing…" : imported.has(w.id) ? "Import again" : "Import"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border border-line bg-panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">Test runs</h2>
            <p className="text-sm text-muted">
              Test emails only ever go to your own address, set as <code className="rounded bg-paper px-1">OWNER_TEST_EMAIL</code> in{" "}
              <code className="rounded bg-paper px-1">.env</code>.
            </p>
          </div>
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${ownerEmailSet ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"}`}>
            {ownerEmailSet ? "Set" : "Not set"}
          </span>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
          <p className="text-sm text-muted">
            Test copies read and write only your test spreadsheet, set as <code className="rounded bg-paper px-1">TEST_SHEET_ID</code> (tab:{" "}
            <code className="rounded bg-paper px-1">TEST_SHEET_TAB</code>, default Sheet1). Credentials attached by name are listed in{" "}
            <code className="rounded bg-paper px-1">config/test-run.ts</code>.
          </p>
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${testSheetSet ? "bg-emerald-50 text-emerald-700" : "bg-paper text-muted"}`}>
            {testSheetSet ? "Set" : "Not set"}
          </span>
        </div>
      </section>
    </>
  );
}
