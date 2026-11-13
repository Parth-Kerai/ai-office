"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  SEASONS, daylightFor, japanSeason, seasonLabel, seasonLook, sunOverSydney, sydneyDateAt, sydneyHour, sydneyTimeLabel, type Season, type SeasonNow,
} from "@/lib/studio/clock";
import { ChatPanel } from "./ChatPanel";
import type { StudioEnv } from "./env";
import { MAYA_LOOK, type Mood } from "./PaperPerson";
import type { CameraSpot, StudioView } from "./StudioScene";

const StudioScene = dynamic(() => import("./StudioScene"), { ssr: false, loading: () => <p className="st-loading">Opening the office…</p> });

const MOODS: { id: Mood; label: string; says: string }[] = [
  { id: "idle", label: "Idle", says: "Ready when you are" },
  { id: "working", label: "Working", says: "Writing…" },
  { id: "done", label: "Done", says: "Brief is ready" },
  { id: "problem", label: "Problem", says: "Needs your help" },
];
const PHASE_LABEL = { night: "Night", dawn: "Dawn", day: "Day", sunset: "Sunset" } as const;

interface Toast {
  id: number;
  message: string;
  kind: "ok" | "info" | "bad";
}

/** Preview settings can come from the address, so a view can be opened (and photographed) directly. */
function readParams() {
  const q = new URLSearchParams(window.location.search);
  const num = (key: string) => (q.has(key) && !Number.isNaN(Number(q.get(key))) ? Number(q.get(key)) : null);
  const season = q.get("season");
  const mood = q.get("mood");
  const view = q.get("view");
  const cam = (q.get("cam") ?? "").split(",").map(Number);
  return {
    hour: num("time"),
    season: SEASONS.includes(season as Season) ? (season as Season) : null,
    progress: num("progress"),
    mood: MOODS.some((m) => m.id === mood) ? (mood as Mood) : null,
    view: view === "maya" || view === "room" ? (view as StudioView) : null,
    growth: num("growth"),
    still: q.has("still"),
    chat: q.get("chat"),
    tools: q.has("tools"),
    cam: cam.length === 6 && cam.every((v) => !Number.isNaN(v)) ? ({ pos: [cam[0], cam[1], cam[2]], target: [cam[3], cam[4], cam[5]] } as CameraSpot) : null,
  };
}

/**
 * Phase A preview of the 3D office: the reception room with Maya, and the redesigned chat.
 * Everything here is sample data. Nothing is sent, saved or changed.
 */
export function StudioPreview() {
  const [now, setNow] = useState<Date | null>(null);
  const [hour, setHour] = useState<number | null>(null);
  const [seasonPick, setSeasonPick] = useState<SeasonNow | null>(null);
  const [moodPick, setMoodPick] = useState<Mood>("idle");
  const [mayaBusy, setMayaBusy] = useState(false);
  const [view, setView] = useState<StudioView>("room");
  const [resetSignal, setResetSignal] = useState(0);
  const [customCam, setCustomCam] = useState<CameraSpot | null>(null);
  const [growth, setGrowth] = useState(0.5);
  const [reduced, setReduced] = useState(false);
  const [attention, setAttention] = useState(0);
  const [fps, setFps] = useState<number | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(true);
  const [chatEmpty, setChatEmpty] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [panelPx, setPanelPx] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const anchors = useRef<Record<string, HTMLElement | null>>({});
  const panel = useRef<HTMLDivElement>(null);
  const toastId = useRef(0);

  useEffect(() => {
    const p = readParams();
    setNow(new Date());
    if (p.hour !== null) setHour(p.hour);
    if (p.season) setSeasonPick({ season: p.season, progress: p.progress ?? 0.5 });
    if (p.mood) setMoodPick(p.mood);
    if (p.view) setView(p.view);
    if (p.growth !== null) setGrowth(p.growth);
    if (p.cam) setCustomCam(p.cam);
    if (p.chat === "0") setChatOpen(false);
    if (p.chat === "empty") setChatEmpty(true);
    if (p.tools) setToolsOpen(true);
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReduced(mq.matches || p.still);
    apply();
    mq.addEventListener("change", apply);
    // The light changes minute by minute; twice a minute is plenty.
    const tick = setInterval(() => setNow(new Date()), 30_000);
    return () => {
      mq.removeEventListener("change", apply);
      clearInterval(tick);
    };
  }, []);

  // How much of the screen the chat covers, so the room can stay centred in the rest.
  useEffect(() => {
    const el = panel.current;
    if (!el || !chatOpen) return void setPanelPx(0);
    const measure = () => setPanelPx(window.innerWidth >= 900 ? el.getBoundingClientRect().width + 16 : 0);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [chatOpen, now]);

  const toast = useCallback((message: string, kind: Toast["kind"] = "info") => {
    const id = ++toastId.current;
    setToasts((cur) => [...cur.slice(-2), { id, message, kind }]);
    window.setTimeout(() => setToasts((cur) => cur.filter((t) => t.id !== id)), 3600);
  }, []);

  const when = useMemo(() => (now ? (hour === null ? now : sydneyDateAt(now, hour)) : null), [now, hour]);
  const env = useMemo<StudioEnv | null>(() => {
    if (!now || !when) return null;
    const sun = sunOverSydney(when);
    const season = seasonPick ?? japanSeason(now);
    return { sun, light: daylightFor(sun), season, look: seasonLook(season), still: reduced };
  }, [now, when, seasonPick, reduced]);

  const mood: Mood = mayaBusy ? "working" : moodPick;
  const moodInfo = MOODS.find((m) => m.id === mood)!;
  const jobsDone = Math.round(growth * 20);

  if (!env || !when || !now) return <div className="studio-root" />;
  const todaySeason = japanSeason(now);

  return (
    <div className={`studio-root ${env.light.night > 0.5 ? "st-night" : ""}`} data-fps={fps ?? ""} data-failed={failed ?? ""}>
      {failed ? (
        <div className="st-failed st-card" role="alert">
          <h2 className="st-title">The 3D office could not start</h2>
          <p className="st-body-2">{failed}</p>
          <p className="st-body-2">What to do next: your normal office still works. Open it with the button below.</p>
          <Link href="/" className="st-btn st-btn-primary">
            Open the 2D office
          </Link>
        </div>
      ) : (
        <StudioScene
          env={env}
          view={view}
          resetSignal={resetSignal}
          shiftPx={panelPx}
          customCam={customCam}
          maya={{ look: MAYA_LOOK, mood, accent: MAYA_LOOK.top, attention }}
          bonsaiGrowth={growth}
          onPickMaya={() => {
            setAttention((n) => n + 1);
            setChatOpen(true);
          }}
          onFps={setFps}
          onFailed={setFailed}
          anchors={anchors}
        />
      )}
      <div className="st-vignette" aria-hidden />

      {/* name label that follows Maya in the scene */}
      <div className="st-anchors" aria-hidden={false}>
        <div ref={(el) => void (anchors.current.maya = el)} className="st-anchor">
          <button
            type="button"
            className="st-plate"
            style={{ ["--accent" as string]: MAYA_LOOK.top }}
            onClick={() => {
              setCustomCam(null);
              setView("maya");
              setAttention((n) => n + 1);
              setChatOpen(true);
            }}
            aria-label={`Maya, receptionist. ${moodInfo.says}. Open the chat.`}
          >
            <span className={`st-dot st-dot-${mood === "problem" ? "bad" : mood === "working" ? "busy" : "ok"}`} aria-hidden />
            <span className="st-plate-name">Maya</span>
            <span className="st-plate-says">{moodInfo.says}</span>
          </button>
        </div>
      </div>

      {/* slim top bar: the active job, its cost, Hana's status, and the time in the office */}
      <header className="st-top">
        <div className="st-brand">
          <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden>
            <path d="M16 4.5 A11.5 11.5 0 1 0 27.2 13.4" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
            <circle cx="25" cy="8" r="2.6" fill="#e27a98" />
          </svg>
          <span className="st-brand-name">AI Office</span>
          <span className="st-tag">3D preview · sample data</span>
        </div>
        <div className="st-top-mid">
          <span className="st-pill">
            <span className="st-pill-k">Job</span> Booking confirmations
          </span>
          <span className="st-pill">
            <span className="st-pill-k">Client</span> Calm Yoga Studio
          </span>
          <span className="st-pill">
            <span className="st-pill-k">Cost so far</span> $0.42 <span className="st-pill-dim">of $2.00</span>
          </span>
          <span className="st-pill">
            <span className="st-dot st-dot-ok" aria-hidden /> Hana: all clear
          </span>
        </div>
        <div className="st-top-end">
          <span className="st-pill" title="The light in the office follows the real time in Sydney. The season follows Japan's calendar.">
            {sydneyTimeLabel(when)} Sydney · {PHASE_LABEL[env.light.phase]} · {seasonLabel(env.season)}
          </span>
          <Link href="/" className="st-btn st-btn-quiet">
            2D office
          </Link>
        </div>
      </header>

      {/* camera buttons */}
      <nav className="st-cam" aria-label="Camera">
        <button type="button" className={`st-btn ${view === "room" && !customCam ? "st-btn-on" : ""}`} onClick={() => { setCustomCam(null); setView("room"); }}>
          Whole room
        </button>
        <button type="button" className={`st-btn ${view === "maya" && !customCam ? "st-btn-on" : ""}`} onClick={() => { setCustomCam(null); setView("maya"); }}>
          Maya&apos;s desk
        </button>
        <button type="button" className="st-btn" onClick={() => { setCustomCam(null); setResetSignal((n) => n + 1); }}>
          Reset view
        </button>
        {!chatOpen && (
          <button type="button" className="st-btn st-btn-primary" onClick={() => setChatOpen(true)}>
            Chat with Maya
          </button>
        )}
        <span className="st-hint st-cam-hint">Drag to look around · scroll to zoom · click Maya to say hello</span>
      </nav>

      {/* preview tools: not part of the final office */}
      <aside className={`st-tools st-card ${toolsOpen ? "" : "st-tools-closed"}`} aria-label="Preview tools">
        <button type="button" className="st-tools-toggle" onClick={() => setToolsOpen((o) => !o)} aria-expanded={toolsOpen}>
          <span className="st-section">Preview tools</span>
          <span className="st-caption">{fps === null ? "" : `${fps} frames per second`} {toolsOpen ? "▾" : "▸"}</span>
        </button>
        {toolsOpen && (
          <div className="st-tools-body">
            <p className="st-caption">Only for this preview: try any time of day and any season without waiting for it.</p>
            <label className="st-field">
              <span>
                Time of day <b>{sydneyTimeLabel(when)}</b>
              </span>
              <input type="range" min={0} max={23.98} step={0.02} value={hour ?? sydneyHour(now)} onChange={(e) => setHour(Number(e.target.value))} />
            </label>
            <div className="st-row">
              {[["Dawn", 5.9], ["Day", 13], ["Sunset", 19.4], ["Night", 22.5]].map(([label, h]) => (
                <button key={label} type="button" className="st-chip" onClick={() => setHour(h as number)}>
                  {label}
                </button>
              ))}
              <button type="button" className={`st-chip ${hour === null ? "st-chip-primary" : ""}`} onClick={() => setHour(null)}>
                Now
              </button>
            </div>
            <label className="st-field">
              <span>
                Season <b>{seasonLabel(env.season)}</b>
              </span>
              <input
                type="range" min={0} max={3.999} step={0.001}
                value={SEASONS.indexOf(env.season.season) + Math.min(0.999, env.season.progress)}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setSeasonPick({ season: SEASONS[Math.floor(v)], progress: v - Math.floor(v) });
                }}
              />
            </label>
            <div className="st-row">
              {SEASONS.map((s) => (
                <button key={s} type="button" className="st-chip" onClick={() => setSeasonPick({ season: s, progress: s === "spring" ? 0.4 : s === "autumn" ? 0.75 : 0.5 })}>
                  {s[0].toUpperCase() + s.slice(1)}
                </button>
              ))}
              <button type="button" className={`st-chip ${seasonPick === null ? "st-chip-primary" : ""}`} onClick={() => setSeasonPick(null)}>
                Today ({seasonLabel(todaySeason).toLowerCase()})
              </button>
            </div>
            <div className="st-field">
              <span>Maya is…</span>
              <div className="st-row">
                {MOODS.map((m) => (
                  <button key={m.id} type="button" className={`st-chip ${moodPick === m.id ? "st-chip-primary" : ""}`} onClick={() => setMoodPick(m.id)}>
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
            <label className="st-field">
              <span>
                Reception bonsai <b>{jobsDone} finished jobs</b>
              </span>
              <input type="range" min={0} max={1} step={0.05} value={growth} onChange={(e) => setGrowth(Number(e.target.value))} />
            </label>
            <label className="st-check">
              <input type="checkbox" checked={reduced} onChange={(e) => setReduced(e.target.checked)} /> Reduce motion
            </label>
          </div>
        )}
      </aside>

      {/* the chat with Maya, as a speech panel beside her desk */}
      {chatOpen && (
        <div ref={panel} className="st-panel">
          <button type="button" className="st-panel-close st-icon-btn" onClick={() => setChatOpen(false)} aria-label="Close the chat">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
          <ChatPanel
            key={chatEmpty ? "empty" : "sample"}
            status={moodInfo.says}
            onMayaBusy={setMayaBusy}
            onToast={toast}
            nowMinutes={Math.round(sydneyHour(when) * 60)}
            startEmpty={chatEmpty}
          />
        </div>
      )}

      {/* toasts */}
      <div className="st-toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`st-toast st-toast-${t.kind}`}>
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}
