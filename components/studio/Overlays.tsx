"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { BoardRow } from "@/lib/studio/chat";
import type { ConfirmAsk } from "./AgentCard";

/** The dialogs that open over the office: jump-to palette, the jobs board, keyboard help, and "are you sure?". */

export interface PaletteItem {
  id: string;
  label: string;
  hint: string;
  group: "Rooms and people" | "Views" | "Jobs" | "Settings";
  run: () => void;
}

export function Modal({ label, onClose, children, className = "" }: { label: string; onClose: () => void; children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  // Focus stays inside the dialog and returns to where it was.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = box.current;
    const focusables = () => Array.from(el?.querySelectorAll<HTMLElement>("button, input, a[href], [tabindex='0']") ?? []);
    (el?.querySelector<HTMLElement>("[data-autofocus]") ?? focusables()[0])?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      } else if (e.key === "Tab") {
        const f = focusables();
        if (!f.length) return;
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      before?.focus?.();
    };
  }, [onClose]);
  return (
    <div className="st-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={label} className={`st-card st-modal ${className}`}>
        {children}
      </div>
    </div>
  );
}

/** Ctrl+K: type a few letters to jump to any agent, room, job or setting. */
export function CommandPalette({ items, onClose }: { items: PaletteItem[]; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((it) => words.every((w) => `${it.label} ${it.hint} ${it.group}`.toLowerCase().includes(w)));
  }, [items, q]);
  useEffect(() => setAt(0), [q]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at]);
  const pick = (it?: PaletteItem) => {
    if (!it) return;
    onClose();
    it.run();
  };
  return (
    <Modal label="Jump to" onClose={onClose} className="st-palette">
      <input
        data-autofocus
        className="st-palette-input"
        value={q}
        placeholder="Jump to an agent, a room, a job or a setting…"
        aria-label="Search"
        aria-controls="st-palette-list"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setAt((n) => Math.min(shown.length - 1, n + 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setAt((n) => Math.max(0, n - 1)); }
          else if (e.key === "Enter") { e.preventDefault(); pick(shown[at]); }
        }}
      />
      <ul ref={list} id="st-palette-list" className="st-palette-list" role="listbox" aria-label="Results">
        {shown.length === 0 && <li className="st-palette-none">Nothing matches “{q}”. Try a name, like “Kai”, or a word, like “night”.</li>}
        {shown.map((it, i) => (
          <li key={it.id} role="option" aria-selected={i === at} data-i={i} className={`st-palette-item ${i === at ? "st-palette-on" : ""}`} onMouseEnter={() => setAt(i)} onClick={() => pick(it)}>
            {(i === 0 || shown[i - 1].group !== it.group) && <span className="st-palette-group">{it.group}</span>}
            <span className="st-palette-label">{it.label}</span>
            <span className="st-caption">{it.hint}</span>
          </li>
        ))}
      </ul>
      <p className="st-palette-foot st-caption">
        <kbd>↑</kbd> <kbd>↓</kbd> to move · <kbd>Enter</kbd> to go · <kbd>Esc</kbd> to close
      </p>
    </Modal>
  );
}

/** Every job, as on the board on the wall: click one to bring the office's attention to it. */
export function JobsBoardDialog({ rows, sample, onPick, onNew, onClose }: { rows: BoardRow[]; sample: boolean; onPick: (jobId: string) => void; onNew: () => void; onClose: () => void }) {
  return (
    <Modal label="Jobs board" onClose={onClose} className="st-board">
      <header className="st-board-head">
        <div>
          <h2 className="st-title">Jobs</h2>
          <p className="st-caption">{rows.length === 0 ? "No jobs yet." : `${rows.filter((r) => !r.done).length} in progress · ${rows.filter((r) => r.done).length} finished`}{sample ? " · you are looking at the sample office; picking a job switches to Live" : ""}</p>
        </div>
        <button type="button" className="st-btn st-btn-primary" data-autofocus onClick={() => { onClose(); onNew(); }}>
          New job
        </button>
      </header>
      {rows.length === 0 ? (
        <div className="st-empty st-board-empty">
          <h3 className="st-title">Nothing on the board yet</h3>
          <p className="st-body-2">A job starts when you tell Maya what a client needs. She asks a few questions and writes the brief.</p>
        </div>
      ) : (
        <ul className="st-board-list">
          {rows.map((r) => (
            <li key={r.id}>
              <button type="button" className={`st-board-row ${r.active ? "st-board-on" : ""}`} aria-current={r.active ? "true" : undefined} onClick={() => { onClose(); onPick(r.id); }}>
                <span className={`st-dot st-dot-${r.paused ? "bad" : r.done ? "ok" : r.waiting ? "busy" : "idle"}`} aria-hidden />
                <span className="st-board-what">
                  <span className="st-board-title">{r.title}</span>
                  <span className="st-caption">
                    {r.client} · {r.stageLabel}
                    {r.paused ? " · paused by the cost cap" : r.waiting ? " · waiting for you" : ""}
                  </span>
                </span>
                <span className="st-board-cost">
                  ${r.cost.toFixed(2)} <span className="st-caption">of ${r.cap.toFixed(2)}</span>
                </span>
                {r.active && <span className="st-board-tag">In focus</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

export const SHORTCUTS: [string, string][] = [
  ["Ctrl + K", "Jump to any agent, room, job or setting"],
  ["J", "The jobs board: every job, and “New job”"],
  ["F", "Follow the job: the camera stays with whoever has the job folder"],
  ["?", "Show this help"],
  ["Esc", "Step back: close a panel, then leave the room, then see the whole floor"],
  ["0", "Whole floor"],
  ["← →", "Previous or next room, in the order a job visits them"],
  ["Enter", "Send a message"],
  ["Shift + Enter", "New line in a message"],
  ["M", "Sound on or off"],
];

export function HelpPanel({ onClose }: { onClose: () => void }) {
  return (
    <Modal label="Help and keyboard shortcuts" onClose={onClose} className="st-help">
      <h2 className="st-title">Finding your way</h2>
      <ul className="st-help-list">
        <li>
          <strong>Look around:</strong> drag to rotate, scroll to zoom.
        </li>
        <li>
          <strong>Go to a room:</strong> click its floor, or a face in the row at the bottom.
        </li>
        <li>
          <strong>Talk to someone:</strong> click the person or their name. Their panel opens beside them.
        </li>
        <li>
          <strong>Start a job:</strong> “New job” at the top, then tell Maya at the reception what a client needs.
        </li>
        <li>
          <strong>Switch jobs:</strong> click the job&apos;s name at the top, or the jobs board on the wall behind Maya or in Sam&apos;s office.
        </li>
        <li>
          <strong>Follow the job:</strong> the button at the top right. The camera stays with whoever has the job folder. “Whole floor”, a room or a person turns it off.
        </li>
        <li>
          <strong>Problems in n8n:</strong> click Hana, or her light in the top bar. Her panel has her cards, “Fix it for me” and “Teach me”.
        </li>
        <li>
          <strong>Settings:</strong> the gear at the top right, or the cabinet in Sam&apos;s office. “Office view” there chooses the 2D or the 3D office.
        </li>
        <li>
          <strong>Go back:</strong> “Whole floor” at the bottom left, or the Esc key.
        </li>
      </ul>
      <h3 className="st-section">Keyboard shortcuts</h3>
      <dl className="st-keys">
        {SHORTCUTS.map(([key, what]) => (
          <div key={key}>
            <dt>
              <kbd>{key}</kbd>
            </dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
      <button type="button" className="st-btn st-btn-primary" data-autofocus onClick={onClose}>
        Got it
      </button>
    </Modal>
  );
}

/** Asked before anything that changes something outside the office. */
export function ConfirmDialog({ ask, onClose }: { ask: ConfirmAsk; onClose: () => void }) {
  return (
    <Modal label={ask.title} onClose={onClose} className="st-confirm">
      <h2 className="st-title">{ask.title}</h2>
      <p className="st-body-2">{ask.body}</p>
      <div className="st-confirm-row">
        <button type="button" className="st-btn" data-autofocus onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className={`st-btn ${ask.danger ? "st-btn-danger" : "st-btn-primary"}`}
          onClick={() => {
            onClose();
            ask.onYes();
          }}
        >
          {ask.yes}
        </button>
      </div>
    </Modal>
  );
}
