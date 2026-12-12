"use client";

import Link from "next/link";
import { useState } from "react";
import { OFFICE_VIEW_LABEL, type OfficeViewPref } from "@/lib/office-view";
import { useOfficeViewPref } from "./OfficeViewGate";
import { Modal } from "./Overlays";

/**
 * Settings, in Sam's cabinet (Phase C, step 3). The same things as the 2D office's Settings page, with the
 * same addresses behind the buttons (`components/SettingsClient.tsx`, `components/ExamplesSection.tsx`).
 * Key values never come here: only "set" or "not set", as before. Changing a key still means editing `.env`.
 */

/** What the page reads for the settings: which keys are set (never their values), the n8n address, the model names. */
export interface SettingsInfo {
  keys: { ANTHROPIC_API_KEY: boolean; N8N_API_KEY: boolean; N8N_MCP_TOKEN: boolean; OPENAI_API_KEY: boolean };
  n8nBaseUrl: string;
  ownerEmailSet: boolean;
  testSheetSet: boolean;
  models: Record<string, string>;
  /** The spending cap new jobs start with, as the page read it, and the amounts the office accepts. */
  jobCap: { usd: number; min: number; max: number };
}

type KeyName = keyof SettingsInfo["keys"];
interface KeyCheckResult { name: KeyName; required: boolean; ok: boolean; detail: string }
type Remote = { id: string; name: string; active: boolean; nodeCount: number };
type Example = { file: string; name: string; nodeCount: number; importedAt: string; workflowId: string };

const KEY_INFO: Record<KeyName, { label: string; required: boolean; where: string }> = {
  ANTHROPIC_API_KEY: { label: "Anthropic API key", required: true, where: "console.anthropic.com > API Keys" },
  N8N_API_KEY: { label: "n8n API key", required: true, where: "n8n > Settings > n8n API" },
  N8N_MCP_TOKEN: { label: "n8n MCP access token", required: false, where: "n8n > Settings > Instance-level MCP > Connect > API key (optional: lets Kai's check read your real logins, IDs and names)" },
  OPENAI_API_KEY: { label: "OpenAI API key", required: false, where: "platform.openai.com > API keys (optional, for high-quality voice)" },
};
const VIEW_ORDER: OfficeViewPref[] = ["2d", "3d", "auto"];
const say = (err: unknown) => (err instanceof Error ? err.message : String(err));

function Result({ r }: { r: KeyCheckResult }) {
  return (
    <p className={r.ok ? "st-work-ok" : "st-work-error"}>
      <strong>{r.ok ? "OK" : "FAILED"}</strong> · {r.detail}
    </p>
  );
}
const SetTag = ({ set, required = true }: { set: boolean; required?: boolean }) => <span className={`st-badge st-badge-${set ? "ok" : required ? "bad" : "none"}`}>{set ? "Set" : "Not set"}</span>;

export function SettingsDialog({ info, onClose }: { info: SettingsInfo; onClose: () => void }) {
  const view = useOfficeViewPref();
  const [testing, setTesting] = useState(false);
  const [results, setResults] = useState<Partial<Record<KeyName, KeyCheckResult>>>({});
  const [n8nTesting, setN8nTesting] = useState(false);
  const [n8nResult, setN8nResult] = useState<KeyCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Kai's examples
  const [workflows, setWorkflows] = useState<Remote[] | null>(null);
  const [examples, setExamples] = useState<Example[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);
  const [exNote, setExNote] = useState<string | null>(null);
  const [exError, setExError] = useState<string | null>(null);

  async function testKeys() {
    setTesting(true);
    setError(null);
    try {
      const res = await fetch("/api/settings/test-keys", { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { results: KeyCheckResult[] };
      setResults(Object.fromEntries(data.results.map((r) => [r.name, r])));
    } catch (e) {
      setError(`Could not run the key test (${say(e)}).`);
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
      setError(`Could not test n8n (${say(e)}).`);
    } finally {
      setN8nTesting(false);
    }
  }
  async function loadExamples() {
    setLoading(true);
    setExError(null);
    try {
      const res = await fetch("/api/n8n/workflows");
      const data = (await res.json()) as { examples?: Example[]; workflows?: Remote[]; error?: string };
      setExamples(data.examples ?? []);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setWorkflows(data.workflows ?? []);
    } catch (err) {
      setExError(say(err));
    } finally {
      setLoading(false);
    }
  }
  async function importOne(w: Remote) {
    setImporting(w.id);
    setExError(null);
    setExNote(null);
    try {
      const res = await fetch("/api/n8n/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workflowId: w.id }) });
      const data = (await res.json()) as { error?: string; nodeCount: number; added: string[]; redacted?: number };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setExNote(
        `Imported “${w.name}” (${data.nodeCount} nodes). ` +
          (data.added.length ? `New node types Kai can now use: ${data.added.join(", ")}. ` : "No new node types. ") +
          (data.redacted ? `${data.redacted} value(s) that looked like secrets were replaced with REDACTED.` : ""),
      );
      await loadExamples();
    } catch (err) {
      setExError(say(err));
    } finally {
      setImporting(null);
    }
  }
  // "Spending cap for new jobs": the twin of the 2D card (`JobCapCard` in components/SettingsClient.tsx), same address and data.
  const [capSaved, setCapSaved] = useState(info.jobCap.usd);
  const [capAmount, setCapAmount] = useState(String(info.jobCap.usd));
  const [capSaving, setCapSaving] = useState(false);
  const [capNote, setCapNote] = useState<{ ok: boolean; text: string } | null>(null);
  async function saveCap() {
    setCapSaving(true);
    setCapNote(null);
    try {
      const res = await fetch("/api/settings/job-cap", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ capUsd: Number(capAmount) }),
      });
      const data = (await res.json().catch(() => ({}))) as { capUsd?: number; error?: string };
      if (!res.ok || typeof data.capUsd !== "number") throw new Error(data.error ?? `HTTP ${res.status}`);
      setCapSaved(data.capUsd);
      setCapAmount(String(data.capUsd));
      setCapNote({ ok: true, text: `Saved. Jobs you start from now on begin with a US$${data.capUsd.toFixed(2)} cap.` });
    } catch (e) {
      setCapNote({ ok: false, text: `Not saved: ${say(e)}` });
    } finally {
      setCapSaving(false);
    }
  }
  const imported = new Set((examples ?? []).map((e) => e.workflowId));

  return (
    <Modal label="Settings" onClose={onClose} className="st-settings">
      <header className="st-board-head">
        <div>
          <h2 className="st-title">Settings</h2>
          <p className="st-caption">Sam keeps them in the cabinet: the office view, the spending cap for new jobs, keys, n8n, Kai&apos;s examples and the models.</p>
        </div>
        <button type="button" className="st-btn" data-autofocus onClick={onClose}>
          Close
        </button>
      </header>
      <div className="st-settings-body">
        <section className="st-work" aria-label="Office view">
          <h3 className="st-section">Office view</h3>
          <p className="st-caption">Which office the app opens in. Both do the same job; the 2D office is lighter on older computers.</p>
          <div className="st-views" role="radiogroup" aria-label="Office view">
            {VIEW_ORDER.map((p) => (
              <button key={p} type="button" role="radio" aria-checked={view.pref === p} className={`st-view ${view.pref === p ? "st-view-on" : ""}`} onClick={() => view.choose(p)}>
                <strong>{OFFICE_VIEW_LABEL[p].title}</strong>
                {view.pref === p && <span className="st-badge st-badge-ok">in use</span>}
                <span className="st-caption">{OFFICE_VIEW_LABEL[p].about}</span>
              </button>
            ))}
          </div>
          <div className="st-work-head">
            {view.note && <span className="st-caption">{view.note}</span>}
            <span className="st-work-btns">
              <Link href="/?view=2d" className="st-btn">
                Open the 2D office now
              </Link>
            </span>
          </div>
        </section>

        <section className="st-work" aria-label="Spending cap for new jobs">
          <h3 className="st-section">Spending cap for new jobs</h3>
          <p className="st-caption">
            The AI cost a new job may reach before it pauses (now US${capSaved.toFixed(2)}). It applies to jobs started after you save; each job keeps its own cap, and <strong>Raise cap</strong> still adds US$2 at a time. From US${info.jobCap.min} to US${info.jobCap.max}. The US$1.50 testing limit of &ldquo;Test and fix&rdquo; is separate and does not change.
          </p>
          <form
            className="st-cap-form"
            onSubmit={(e) => {
              e.preventDefault();
              void saveCap();
            }}
          >
            <label htmlFor="st-job-cap">US$</label>
            <input
              id="st-job-cap"
              type="number"
              inputMode="decimal"
              min={info.jobCap.min}
              max={info.jobCap.max}
              step="0.01"
              value={capAmount}
              onChange={(e) => setCapAmount(e.target.value)}
            />
            <button type="submit" className="st-btn st-btn-primary" disabled={capSaving || capAmount.trim() === "" || Number(capAmount) === capSaved}>
              {capSaving ? "Saving…" : "Save"}
            </button>
          </form>
          {capNote && (
            <p className={capNote.ok ? "st-work-ok" : "st-work-error"} role={capNote.ok ? undefined : "alert"}>
              {capNote.text}
            </p>
          )}
        </section>

        <section className="st-work" aria-label="API keys">
          <div className="st-work-head">
            <h3 className="st-section">API keys</h3>
            <span className="st-work-btns">
              <button type="button" className="st-btn st-btn-primary" onClick={testKeys} disabled={testing}>
                {testing ? "Testing…" : "Test keys"}
              </button>
            </span>
          </div>
          <p className="st-caption">
            Keys are read from <code>.env</code>. Values are never shown here. To change a key, run <code>notepad .env</code>, save, and restart the app.
          </p>
          <ul className="st-keys-list">
            {(Object.keys(KEY_INFO) as KeyName[]).map((k) => (
              <li key={k}>
                <span>
                  <strong>{KEY_INFO[k].label}</strong> {!KEY_INFO[k].required && <span className="st-work-dim">(optional)</span>}
                  <span className="st-caption">
                    <code>{k}</code> · {KEY_INFO[k].where}
                  </span>
                </span>
                <SetTag set={info.keys[k]} required={KEY_INFO[k].required} />
                {results[k] && <Result r={results[k]!} />}
              </li>
            ))}
          </ul>
        </section>

        <section className="st-work" aria-label="n8n connection">
          <div className="st-work-head">
            <h3 className="st-section">n8n connection</h3>
            <span className="st-work-btns">
              <button type="button" className="st-btn" onClick={testN8n} disabled={n8nTesting}>
                {n8nTesting ? "Testing…" : "Test connection"}
              </button>
            </span>
          </div>
          <p className="st-caption">
            Instance: <strong>{info.n8nBaseUrl}</strong>
          </p>
          {n8nResult && <Result r={n8nResult} />}
        </section>

        <section className="st-work" aria-label="Kai's examples">
          <div className="st-work-head">
            <h3 className="st-section">Kai&apos;s examples</h3>
            <span className="st-work-btns">
              <button type="button" className="st-btn" onClick={loadExamples} disabled={loading}>
                {loading ? "Loading…" : workflows ? "Reload" : "Show my n8n workflows"}
              </button>
            </span>
          </div>
          <p className="st-caption">
            Import a workflow from your n8n that you built and trust. Kai copies its style, and its node types are added to the node catalog. Files are saved in <code>knowledge/examples</code> (not committed to git) and sent to the AI model when Kai builds.
          </p>
          {exError && (
            <p className="st-work-error" role="alert">
              {exError}
            </p>
          )}
          {exNote && <p className="st-work-ok">{exNote}</p>}
          {examples && examples.length > 0 && (
            <p>
              <strong>Imported ({examples.length}):</strong> {examples.map((e) => e.name).join(", ")}
            </p>
          )}
          {workflows && (
            <ul className="st-tests st-examples">
              {workflows.length === 0 && <li className="st-caption">No workflows found in your n8n.</li>}
              {workflows.map((w) => (
                <li key={w.id}>
                  <span className="st-test-name st-examples-name">
                    {w.name}{" "}
                    <span className="st-work-dim">
                      · {w.nodeCount} nodes{w.active ? " · active" : ""}
                    </span>
                  </span>
                  <button type="button" className="st-btn" onClick={() => importOne(w)} disabled={importing !== null}>
                    {importing === w.id ? "Importing…" : imported.has(w.id) ? "Import again" : "Import"}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="st-work" aria-label="Test runs">
          <h3 className="st-section">Test runs</h3>
          <ul className="st-keys-list">
            <li>
              <span className="st-caption">
                Test emails only ever go to your own address, set as <code>OWNER_TEST_EMAIL</code> in <code>.env</code>.
              </span>
              <SetTag set={info.ownerEmailSet} />
            </li>
            <li>
              <span className="st-caption">
                Test copies read and write only your test spreadsheet, set as <code>TEST_SHEET_ID</code>. Each job gets its own tab there, created for you. Credentials attached by name are listed in <code>config/test-run.ts</code>.
              </span>
              <SetTag set={info.testSheetSet} required={false} />
            </li>
          </ul>
        </section>

        <section className="st-work" aria-label="Models">
          <h3 className="st-section">Models</h3>
          <p className="st-caption">
            Set in <code>config/models.ts</code>.
          </p>
          <dl className="st-models">
            <dt>Workers</dt>
            <dd>
              <code>{info.models.worker}</code>
            </dd>
            <dt>Architect + Office Manager</dt>
            <dd>
              <code>{info.models.senior}</code>
            </dd>
            <dt>Cheap checks</dt>
            <dd>
              <code>{info.models.cheap}</code>
            </dd>
          </dl>
        </section>

        {error && (
          <p className="st-work-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
