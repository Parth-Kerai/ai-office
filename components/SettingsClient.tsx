"use client";

import { useState } from "react";
import type { KeyCheckResult, KeyName } from "@/lib/key-checks";
import { ExamplesSection } from "./ExamplesSection";
import { OfficeViewCard } from "./studio/OfficeViewCard";

const KEY_INFO: Record<KeyName, { label: string; required: boolean; where: string }> = {
  ANTHROPIC_API_KEY: { label: "Anthropic API key", required: true, where: "console.anthropic.com > API Keys" },
  N8N_API_KEY: { label: "n8n API key", required: true, where: "n8n > Settings > n8n API" },
  N8N_MCP_TOKEN: { label: "n8n MCP access token", required: false, where: "n8n > Settings > Instance-level MCP > Connect > API key (optional: lets Kai's check read your real logins, IDs and names)" },
  OPENAI_API_KEY: { label: "OpenAI API key", required: false, where: "platform.openai.com > API keys (optional, for high-quality voice)" },
};

function ResultLine({ r }: { r: KeyCheckResult }) {
  return (
    <p className={`mt-1 text-sm ${r.ok ? "text-emerald-700" : "text-red-700"}`}>
      <span className="font-semibold">{r.ok ? "OK" : "FAILED"}</span> · {r.detail}
    </p>
  );
}

/** The spending cap new jobs start with, as the page read it, and the amounts the office accepts. */
export interface JobCapInfo { usd: number; min: number; max: number }

/**
 * "Spending cap for new jobs": one amount and Save. It changes only where jobs started from now on begin;
 * every job keeps its own cap, and "Raise cap" works on it as before. Twin: the same card in
 * `components/studio/SettingsPanel.tsx` (same address, same data).
 */
function JobCapCard({ jobCap }: { jobCap: JobCapInfo }) {
  const [saved, setSaved] = useState(jobCap.usd);
  const [amount, setAmount] = useState(String(jobCap.usd));
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    setSaving(true);
    setNote(null);
    try {
      const res = await fetch("/api/settings/job-cap", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ capUsd: Number(amount) }),
      });
      const data = (await res.json().catch(() => ({}))) as { capUsd?: number; error?: string };
      if (!res.ok || typeof data.capUsd !== "number") throw new Error(data.error ?? `HTTP ${res.status}`);
      setSaved(data.capUsd);
      setAmount(String(data.capUsd));
      setNote({ ok: true, text: `Saved. Jobs you start from now on begin with a US$${data.capUsd.toFixed(2)} cap.` });
    } catch (e) {
      setNote({ ok: false, text: `Not saved: ${(e as Error).message}` });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-2xl border border-line bg-panel p-5">
      <h2 className="font-semibold">Spending cap for new jobs</h2>
      <p className="mb-3 text-sm text-muted">
        The AI cost a new job may reach before it pauses (now US${saved.toFixed(2)}). It applies to jobs started after you
        save; each job keeps its own cap, and <span className="font-medium">Raise cap</span> still adds US$2 at a time. From
        US${jobCap.min} to US${jobCap.max}. The US$1.50 testing limit of &ldquo;Test and fix&rdquo; is separate and does not change.
      </p>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label htmlFor="job-cap" className="text-sm">US$</label>
        <input
          id="job-cap"
          type="number"
          inputMode="decimal"
          min={jobCap.min}
          max={jobCap.max}
          step="0.01"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          className="w-28 rounded-lg border border-line bg-paper px-3 py-1.5 text-sm"
        />
        <button
          type="submit"
          disabled={saving || amount.trim() === "" || Number(amount) === saved}
          className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </form>
      {note && <p className={`mt-2 text-sm ${note.ok ? "text-emerald-700" : "text-red-700"}`}>{note.text}</p>}
    </section>
  );
}

export function SettingsClient({
  keys,
  n8nBaseUrl,
  ownerEmailSet,
  testSheetSet,
  models,
  jobCap,
}: {
  keys: Record<KeyName, boolean>;
  n8nBaseUrl: string;
  ownerEmailSet: boolean;
  testSheetSet: boolean;
  models: Record<string, string>;
  jobCap: JobCapInfo;
}) {
  const [testing, setTesting] = useState(false);
  const [results, setResults] = useState<Partial<Record<KeyName, KeyCheckResult>>>({});
  const [n8nTesting, setN8nTesting] = useState(false);
  const [n8nResult, setN8nResult] = useState<KeyCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function testKeys() {
    setTesting(true);
    setError(null);
    try {
      const res = await fetch("/api/settings/test-keys", { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { results: KeyCheckResult[] };
      setResults(Object.fromEntries(data.results.map((r) => [r.name, r])));
    } catch (e) {
      setError(`Could not run the key test (${(e as Error).message}).`);
    } finally {
      setTesting(false);
    }
  }

  async function testN8n() {
    setN8nTesting(true);
    setError(null);
    try {
      const res = await fetch("/api/n8n/test", { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setN8nResult(((await res.json()) as { result: KeyCheckResult }).result);
    } catch (e) {
      setError(`Could not test n8n (${(e as Error).message}).`);
    } finally {
      setN8nTesting(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-line bg-panel p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">API keys</h2>
            <p className="text-sm text-muted">
              Keys are read from <code className="rounded bg-paper px-1">.env</code>. Values are never shown here. To change
              a key, run <code className="rounded bg-paper px-1">notepad .env</code>, save, and restart the app.
            </p>
          </div>
          <button
            type="button"
            onClick={testKeys}
            disabled={testing}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {testing ? "Testing…" : "Test keys"}
          </button>
        </div>
        <ul className="divide-y divide-line">
          {(Object.keys(KEY_INFO) as KeyName[]).map((k) => (
            <li key={k} className="py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-medium">
                    {KEY_INFO[k].label} {!KEY_INFO[k].required && <span className="font-normal text-muted">(optional)</span>}
                  </div>
                  <div className="text-xs text-muted">
                    <code>{k}</code> · {KEY_INFO[k].where}
                  </div>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                    keys[k] ? "bg-emerald-50 text-emerald-700" : KEY_INFO[k].required ? "bg-red-50 text-red-700" : "bg-paper text-muted"
                  }`}
                >
                  {keys[k] ? "Set" : "Not set"}
                </span>
              </div>
              {results[k] && <ResultLine r={results[k]!} />}
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-2xl border border-line bg-panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">n8n connection</h2>
            <p className="text-sm text-muted">
              Instance: <span className="font-medium text-ink">{n8nBaseUrl}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={testN8n}
            disabled={n8nTesting}
            className="rounded-lg border border-accent px-4 py-2 text-sm font-medium text-accent disabled:opacity-50"
          >
            {n8nTesting ? "Testing…" : "Test connection"}
          </button>
        </div>
        {n8nResult && <ResultLine r={n8nResult} />}
      </section>

      <ExamplesSection ownerEmailSet={ownerEmailSet} testSheetSet={testSheetSet} />

      <OfficeViewCard />

      <JobCapCard jobCap={jobCap} />

      <section className="rounded-2xl border border-line bg-panel p-5">
        <h2 className="mb-2 font-semibold">Models</h2>
        <p className="mb-3 text-sm text-muted">
          Set in <code className="rounded bg-paper px-1">config/models.ts</code>.
        </p>
        <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-sm">
          <dt className="text-muted">Workers</dt>
          <dd><code>{models.worker}</code></dd>
          <dt className="text-muted">Architect + Office Manager</dt>
          <dd><code>{models.senior}</code></dd>
          <dt className="text-muted">Cheap checks</dt>
          <dd><code>{models.cheap}</code></dd>
        </dl>
      </section>

      {error && <p className="text-sm text-red-700">{error}</p>}
    </div>
  );
}
