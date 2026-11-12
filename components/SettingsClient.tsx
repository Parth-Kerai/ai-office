"use client";

import { useEffect, useState } from "react";
import type { KeyCheckResult, KeyName } from "@/lib/key-checks";
import { detectDeviceCaps, slowDeviceReason, writeOfficeViewPref, type OfficeViewPref } from "@/lib/office-view";
import { useOfficeViewPref } from "./OfficeView";

const OFFICE_VIEW_OPTIONS: { value: OfficeViewPref; label: string; hint: string }[] = [
  { value: "auto", label: "Automatic", hint: "3D Japanese office, switching to 2D if this device is slow." },
  { value: "3d", label: "3D office", hint: "Always 3D when the browser supports it." },
  { value: "2d", label: "Classic 2D office", hint: "The flat floor plan. Fastest." },
];
import { ExamplesSection } from "./ExamplesSection";

const KEY_INFO: Record<KeyName, { label: string; required: boolean; where: string }> = {
  ANTHROPIC_API_KEY: { label: "Anthropic API key", required: true, where: "console.anthropic.com > API Keys" },
  N8N_API_KEY: { label: "n8n API key", required: true, where: "n8n > Settings > n8n API" },
  OPENAI_API_KEY: { label: "OpenAI API key", required: false, where: "platform.openai.com > API keys (optional, for high-quality voice)" },
};

function ResultLine({ r }: { r: KeyCheckResult }) {
  return (
    <p className={`mt-1 text-sm ${r.ok ? "text-emerald-700" : "text-red-700"}`}>
      <span className="font-semibold">{r.ok ? "OK" : "FAILED"}</span> · {r.detail}
    </p>
  );
}

export function SettingsClient({
  keys,
  n8nBaseUrl,
  ownerEmailSet,
  models,
}: {
  keys: Record<KeyName, boolean>;
  n8nBaseUrl: string;
  ownerEmailSet: boolean;
  models: Record<string, string>;
}) {
  const [testing, setTesting] = useState(false);
  const [results, setResults] = useState<Partial<Record<KeyName, KeyCheckResult>>>({});
  const [n8nTesting, setN8nTesting] = useState(false);
  const [n8nResult, setN8nResult] = useState<KeyCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const officeView = useOfficeViewPref();
  const [deviceNote, setDeviceNote] = useState<string | null>(null);

  useEffect(() => {
    const caps = detectDeviceCaps();
    if (!caps.webgl) setDeviceNote("This browser cannot show 3D (WebGL is off), so the 2D office is used.");
    else {
      const slow = slowDeviceReason(caps);
      setDeviceNote(
        slow
          ? `Automatic currently picks 2D here because ${slow}. Choose "3D office" to try it anyway.`
          : "This device can show the 3D office.",
      );
    }
  }, []);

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

      <ExamplesSection ownerEmailSet={ownerEmailSet} />

      <section className="rounded-2xl border border-line bg-panel p-5">
        <h2 className="font-semibold">Office view</h2>
        <p className="mb-3 text-sm text-muted">
          How the office is drawn. The 2D office does the same job and is lighter on older computers.
        </p>
        <div role="radiogroup" aria-label="Office view" className="grid gap-2 sm:grid-cols-3">
          {OFFICE_VIEW_OPTIONS.map((o) => (
            <label
              key={o.value}
              className={`cursor-pointer rounded-xl border p-3 text-sm transition ${
                officeView === o.value ? "border-accent bg-accent-soft" : "border-line hover:bg-black/[0.02]"
              }`}
            >
              <input
                type="radio"
                name="office-view"
                value={o.value}
                checked={officeView === o.value}
                onChange={() => writeOfficeViewPref(o.value)}
                className="mr-2 accent-[var(--color-accent)]"
              />
              <span className="font-medium">{o.label}</span>
              <span className="mt-1 block text-xs text-muted">{o.hint}</span>
            </label>
          ))}
        </div>
        {deviceNote && <p className="mt-3 text-xs text-muted">{deviceNote}</p>}
      </section>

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
