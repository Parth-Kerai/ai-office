"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AGENTS, AGENT_BY_ID, type AgentId } from "@/config/agents";
import { OVERVIEW, PIPELINE, ROOM_BY_ID, deskSpot, roomSpot, type CameraSpot } from "@/lib/studio/building";
import {
  SEASONS, daylightFor, japanSeason, seasonLabel, seasonLook, sunOverSydney, sydneyDateAt, sydneyHour, sydneyTimeLabel, type Season, type SeasonNow,
} from "@/lib/studio/clock";
import { AgentCard, type ConfirmAsk, type ToastKind } from "./AgentCard";
import type { StudioEnv } from "./env";
import { CommandPalette, ConfirmDialog, HelpPanel, type PaletteItem } from "./Overlays";
import { Portrait } from "./PaperAvatar";
import type { Mood } from "./PaperPerson";
import type { HanaAlert } from "./rooms";
import { startAmbience, type Ambience } from "./sound";
import type { Habit } from "./StudioScene";

const StudioScene = dynamic(() => import("./StudioScene"), { ssr: false, loading: () => <p className="st-loading">Opening the office…</p> });

type Nav = { kind: "overview" } | { kind: "room"; id: AgentId } | { kind: "desk"; id: AgentId };
type Moment = "quiet" | "building" | "waiting" | "problem" | "finished";

const PHASE_LABEL = { night: "Night", dawn: "Dawn", day: "Day", sunset: "Sunset" } as const;
const MOOD_SAYS: Record<Mood, string> = { idle: "Ready when you are", working: "Working…", done: "Done", problem: "Needs your help" };
const MOOD_LABEL: [Mood, string][] = [["idle", "Idle"], ["working", "Working"], ["done", "Done"], ["problem", "Problem"]];
/** The order of the faces in the row at the bottom: the way a job travels, then Sam and Hana. */
const ORDER: AgentId[] = [...PIPELINE, "sam", "hana"];
const INTRO_KEY = "ai-office.studio-intro-day";

/** Sample moments, so every state of the office can be seen without running a job. */
const MOMENTS: Record<Moment, { label: string; stage: string; cost: string; moods: Partial<Record<AgentId, Mood>>; says: Partial<Record<AgentId, string>>; hana: HanaAlert }> = {
  quiet: { label: "Quiet office", stage: "No job yet", cost: "$0.00", moods: {}, says: {}, hana: "clear" },
  building: {
    label: "Kai is building", stage: "Build + QA", cost: "$0.42",
    moods: { maya: "done", arjun: "done", lena: "done", kai: "working" },
    says: { maya: "Brief approved", arjun: "Requirements ready", lena: "Architecture approved", kai: "Building the workflow…", rosa: "Up next: tests" }, hana: "clear",
  },
  waiting: {
    label: "Waiting for you", stage: "Architecture: waiting for your approval", cost: "$0.31",
    moods: { maya: "done", arjun: "done", lena: "done" },
    says: { maya: "Brief approved", arjun: "Requirements ready", lena: "Waiting for your approval" }, hana: "amber",
  },
  problem: {
    label: "A problem", stage: "Build + QA (round 2)", cost: "$0.68",
    moods: { maya: "done", arjun: "done", lena: "done", kai: "working", rosa: "problem", hana: "working" },
    says: { kai: "Fixing 2 issues…", rosa: "Found 2 issues", hana: "1 live workflow is failing" }, hana: "red",
  },
  finished: {
    label: "Job finished", stage: "Done", cost: "$0.85",
    moods: { maya: "done", arjun: "done", lena: "done", kai: "done", rosa: "done", omar: "done", priya: "done", leo: "done", sam: "done" },
    says: { leo: "Proposal ready", sam: "Package ready to download" }, hana: "clear",
  },
};
const HANA_LABEL: Record<HanaAlert, string> = { clear: "Hana: all clear", amber: "Hana: 1 warning", red: "Hana: 1 problem" };
/** Who already has something to show at each moment. */
const HAS_WORK: Record<Moment, AgentId[]> = {
  quiet: ["hana"], building: ["maya", "arjun", "lena", "kai", "sam", "hana"], waiting: ["maya", "arjun", "lena", "sam", "hana"],
  problem: ["maya", "arjun", "lena", "kai", "rosa", "sam", "hana"], finished: AGENTS.map((a) => a.id),
};

interface Toast {
  id: number;
  message: string;
  kind: ToastKind;
}

const isAgent = (v: string | null): v is AgentId => !!v && v in AGENT_BY_ID;

/** Preview settings can come from the address, so a view can be opened (and photographed) directly. */
function readParams() {
  const q = new URLSearchParams(window.location.search);
  const num = (key: string) => (q.has(key) && !Number.isNaN(Number(q.get(key))) ? Number(q.get(key)) : null);
  const pick = <T extends string>(key: string, allowed: readonly T[]): T | null => (allowed.includes(q.get(key) as T) ? (q.get(key) as T) : null);
  const cam = (q.get("cam") ?? "").split(",").map(Number);
  const room = q.get("room");
  return {
    hour: num("time"), season: pick("season", SEASONS), progress: num("progress"), growth: num("growth"),
    room: isAgent(room) ? room : null, view: pick("view", ["overview", "room", "desk"] as const),
    moment: pick("moment", Object.keys(MOMENTS) as Moment[]), mood: pick("mood", ["idle", "working", "done", "problem"] as const),
    hana: pick("hana", ["clear", "amber", "red"] as const), tab: pick("tab", ["output", "history", "chat"] as const), act: pick("act", ["sip", "water"] as const),
    still: q.has("still"), chat: q.get("chat"), tools: q.has("tools"), intro: q.get("intro"), palette: q.has("palette"), help: q.has("help"), panel: q.get("panel"),
    cam: cam.length === 6 && cam.every((v) => !Number.isNaN(v)) ? ({ pos: [cam[0], cam[1], cam[2]], target: [cam[3], cam[4], cam[5]] } as CameraSpot) : null,
  };
}

/**
 * Phase A preview of the 3D office: ten rooms, ten people, and the redesigned chat and panels.
 * Everything here is sample data. Nothing is sent, saved or changed.
 */
export function StudioPreview() {
  const [now, setNow] = useState<Date | null>(null);
  const [hour, setHour] = useState<number | null>(null);
  const [seasonPick, setSeasonPick] = useState<SeasonNow | null>(null);
  const [nav, setNav] = useState<Nav>({ kind: "overview" });
  const [resetSignal, setResetSignal] = useState(0);
  const [customCam, setCustomCam] = useState<CameraSpot | null>(null);
  const [intro, setIntro] = useState(false);
  const [moment, setMoment] = useState<Moment>("building");
  const [moodPick, setMoodPick] = useState<Partial<Record<AgentId, Mood>>>({});
  const [busy, setBusy] = useState<AgentId | null>(null);
  const [hanaPick, setHanaPick] = useState<HanaAlert | null>(null);
  const [attention, setAttention] = useState<Partial<Record<AgentId, number>>>({});
  const [growth, setGrowth] = useState(0.5);
  const [reduced, setReduced] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [chatEmpty, setChatEmpty] = useState(false);
  const [startTab, setStartTab] = useState<"output" | "history" | "chat" | undefined>(undefined);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmAsk | null>(null);
  const [soundOn, setSoundOn] = useState(false);
  const [slow, setSlow] = useState<"no" | "ask" | "dismissed">("no");
  const [panelPx, setPanelPx] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [habit, setHabit] = useState<Habit | null>(null);
  const anchors = useRef<Record<string, HTMLElement | null>>({});
  const root = useRef<HTMLDivElement>(null);
  const fpsText = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const toastId = useRef(0);
  const ambience = useRef<Ambience | null>(null);
  const slowCount = useRef(0);

  useEffect(() => {
    const p = readParams();
    setNow(new Date());
    if (p.hour !== null) setHour(p.hour);
    if (p.season) setSeasonPick({ season: p.season, progress: p.progress ?? 0.5 });
    if (p.growth !== null) setGrowth(p.growth);
    if (p.moment) setMoment(p.moment);
    if (p.hana) setHanaPick(p.hana);
    if (p.room) setNav({ kind: p.view === "desk" ? "desk" : "room", id: p.room });
    if (p.room && p.mood) setMoodPick({ [p.room]: p.mood });
    if (p.room && p.act) setHabit({ id: p.room, kind: p.act, n: 1 });
    if (p.cam) setCustomCam(p.cam);
    if (p.chat === "empty") setChatEmpty(true);
    if (p.panel === "0") setPanelOpen(false);
    if (p.tab) setStartTab(p.tab);
    if (p.tools) setToolsOpen(true);
    if (p.palette) setPaletteOpen(true);
    if (p.help) setHelpOpen(true);
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const applyMotion = () => setReduced(mq.matches || p.still);
    applyMotion();
    mq.addEventListener("change", applyMotion);
    // The entrance glide plays the first time each day (Sydney's day), unless a view was asked for.
    let seenToday = false;
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date());
    try {
      seenToday = window.localStorage.getItem(INTRO_KEY) === today;
    } catch {
      seenToday = true;
    }
    const directView = !!(p.room || p.cam || p.view || p.still);
    if (p.intro === "1" || (p.intro !== "0" && !seenToday && !directView && !mq.matches)) {
      setNav({ kind: "room", id: "maya" });
      setIntro(true);
    }
    // The light changes minute by minute; twice a minute is plenty.
    const tick = setInterval(() => setNow(new Date()), 30_000);
    return () => {
      mq.removeEventListener("change", applyMotion);
      clearInterval(tick);
    };
  }, []);

  const endIntro = useCallback(() => {
    setIntro(false);
    try {
      window.localStorage.setItem(INTRO_KEY, new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date()));
    } catch {
      /* private window: the glide simply plays again next time */
    }
  }, []);

  const toast = useCallback((message: string, kind: ToastKind = "info") => {
    const id = ++toastId.current;
    setToasts((cur) => [...cur.slice(-2), { id, message, kind }]);
    window.setTimeout(() => setToasts((cur) => cur.filter((t) => t.id !== id)), 3800);
  }, []);

  // ----- going places -----
  const goOverview = useCallback(() => { setCustomCam(null); setNav({ kind: "overview" }); }, []);
  const goRoom = useCallback((id: AgentId) => { setCustomCam(null); setNav({ kind: "room", id }); }, []);
  const goDesk = useCallback((id: AgentId) => {
    setCustomCam(null);
    setNav({ kind: "desk", id });
    setPanelOpen(true);
    setAttention((cur) => ({ ...cur, [id]: (cur[id] ?? 0) + 1 }));
  }, []);
  const stepBack = useCallback(() => {
    setNav((cur) => (cur.kind === "desk" ? { kind: "room", id: cur.id } : { kind: "overview" }));
    setCustomCam(null);
  }, []);
  const focus = nav.kind === "overview" ? null : nav.id;
  const spot = customCam ?? (nav.kind === "overview" ? OVERVIEW : nav.kind === "room" ? roomSpot(nav.id) : deskSpot(nav.id));
  const flightKey = `${nav.kind}:${focus ?? ""}:${resetSignal}:${customCam ? "c" : ""}`;
  const showPanel = nav.kind === "desk" && panelOpen && !intro;

  // How much of the screen the panel covers, so the scene can stay centred in the rest.
  useEffect(() => {
    const el = panel.current;
    if (!el || !showPanel) return void setPanelPx(0);
    const measure = () => setPanelPx(window.innerWidth >= 900 ? el.getBoundingClientRect().width + 16 : 0);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [showPanel, focus]);

  // ----- time, season, what everyone is doing -----
  const when = useMemo(() => (now ? (hour === null ? now : sydneyDateAt(now, hour)) : null), [now, hour]);
  const env = useMemo<StudioEnv | null>(() => {
    if (!now || !when) return null;
    const sun = sunOverSydney(when);
    const season = seasonPick ?? japanSeason(now);
    return { sun, light: daylightFor(sun), season, look: seasonLook(season), still: reduced };
  }, [now, when, seasonPick, reduced]);
  const m = MOMENTS[moment];
  const moods = useMemo(() => {
    const out = Object.fromEntries(AGENTS.map((a) => [a.id, (m.moods[a.id] ?? "idle") as Mood])) as Record<AgentId, Mood>;
    for (const [id, mood] of Object.entries(moodPick)) out[id as AgentId] = mood as Mood;
    if (busy) out[busy] = "working";
    return out;
  }, [m, moodPick, busy]);
  const saysOf = (id: AgentId) => (busy === id ? "Writing…" : moodPick[id] ? MOOD_SAYS[moodPick[id]!] : (m.says[id] ?? MOOD_SAYS[moods[id]]));
  const hanaAlert = hanaPick ?? m.hana;
  const anyWorking = Object.values(moods).includes("working");

  // ----- sound: off until asked for -----
  useEffect(() => {
    if (!soundOn) return;
    ambience.current = startAmbience();
    if (!ambience.current) toast("This browser cannot play the office sounds.", "bad");
    return () => {
      ambience.current?.stop();
      ambience.current = null;
    };
  }, [soundOn, toast]);
  useEffect(() => ambience.current?.setTyping(anyWorking), [anyWorking, soundOn]);
  const pickMoment = (next: Moment) => {
    setMoment(next);
    setMoodPick({});
    setHanaPick(null);
    if (next === "finished") {
      ambience.current?.chime();
      setGrowth((g) => Math.min(1, g + 0.05));
      toast("Job finished: the package is ready (sample). The reception bonsai grew a little.", "ok");
    }
  };

  // ----- the frame rate goes straight to the page, without redrawing anything -----
  const onFps = useCallback((fps: number) => {
    if (root.current) root.current.dataset.fps = String(fps);
    if (fpsText.current) fpsText.current.textContent = `${fps} frames per second`;
    slowCount.current = fps < 20 ? slowCount.current + 1 : 0;
    if (slowCount.current >= 6) setSlow((s) => (s === "no" ? "ask" : s));
  }, []);

  // ----- keyboard -----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable]");
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      if (intro) return void (e.key === "Escape" || e.key === "Enter" || e.key === " " ? endIntro() : undefined);
      if (e.key === "Escape") return void (typing ? (e.target as HTMLElement).blur() : stepBack());
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "?") setHelpOpen(true);
      else if (e.key === "0") goOverview();
      else if (e.key.toLowerCase() === "m") setSoundOn((s) => !s);
      else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        const i = focus ? ORDER.indexOf(focus) : -1;
        const next = ORDER[(i + (e.key === "ArrowRight" ? 1 : -1) + ORDER.length) % ORDER.length];
        goRoom(next);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [intro, endIntro, stepBack, goOverview, goRoom, focus]);

  const paletteItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = ORDER.map((id) => ({ id: `agent:${id}`, label: `${AGENT_BY_ID[id].name} · ${AGENT_BY_ID[id].role}`, hint: ROOM_BY_ID[id].title, group: "Rooms and people", run: () => goDesk(id) }));
    items.push(
      { id: "v:floor", label: "Whole floor", hint: "See all ten rooms", group: "Views", run: goOverview },
      ...([["Dawn", 5.9], ["Day", 13], ["Sunset", 19.4], ["Night", 22.5]] as [string, number][]).map(([label, h]) => ({ id: `v:${label}`, label: `${label} light`, hint: "Preview a time of day", group: "Views" as const, run: () => setHour(h) })),
      { id: "v:now", label: "Light as it is now", hint: "Follow Sydney's real time", group: "Views", run: () => setHour(null) },
      ...SEASONS.map((s) => ({ id: `v:${s}`, label: `${s[0].toUpperCase()}${s.slice(1)}`, hint: "Preview a season", group: "Views" as const, run: () => setSeasonPick({ season: s, progress: s === "spring" ? 0.4 : s === "autumn" ? 0.75 : 0.5 }) })),
      { id: "j:1", label: "Booking confirmations", hint: "Calm Yoga Studio · sample job", group: "Jobs", run: () => goDesk("kai") },
      { id: "j:2", label: "Invoice reminders", hint: "Harbour Dental · sample job", group: "Jobs", run: () => goDesk("lena") },
      { id: "s:cabinet", label: "Settings, models and keys", hint: "Sam's cabinet (Phase C)", group: "Settings", run: () => goRoom("sam") },
      { id: "s:sound", label: soundOn ? "Turn sound off" : "Turn sound on", hint: "Rain, water, soft keys, a chime", group: "Settings", run: () => setSoundOn((s) => !s) },
      { id: "s:motion", label: reduced ? "Allow motion" : "Reduce motion", hint: "Stops swaying, drifting and camera flights", group: "Settings", run: () => setReduced((r) => !r) },
      { id: "s:intro", label: "Replay the entrance", hint: "Through the gate, past the koi pond", group: "Settings", run: () => { setNav({ kind: "room", id: "maya" }); setIntro(true); } },
      { id: "s:help", label: "Help and keyboard shortcuts", hint: "Press ? at any time", group: "Settings", run: () => setHelpOpen(true) },
    );
    return items;
  }, [goDesk, goOverview, goRoom, soundOn, reduced]);

  if (!env || !when || !now) return <div className="studio-root" />;
  const todaySeason = japanSeason(now);
  const focusName = focus ? AGENT_BY_ID[focus].name : null;

  return (
    <div ref={root} className={`studio-root ${env.light.night > 0.5 ? "st-night" : ""} ${intro ? "st-intro" : ""}`} data-failed={failed ?? ""} style={{ ["--panel" as string]: `${panelPx}px` }}>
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
          env={env} spot={spot} flightKey={flightKey} focus={focus} shiftPx={panelPx} intro={intro} onIntroDone={endIntro}
          moods={moods} attention={attention} habit={habit} bonsaiGrowth={growth} hanaAlert={hanaAlert}
          onPickAgent={goDesk} onPickRoom={goRoom} onFps={onFps} onFailed={setFailed} anchors={anchors}
        />
      )}
      <div className="st-vignette" aria-hidden />

      {/* name labels that follow each person */}
      <div className="st-anchors">
        {AGENTS.map((a) => (
          <div key={a.id} ref={(el) => void (anchors.current[a.id] = el)} className={`st-anchor ${nav.kind === "desk" && (a.id !== focus || showPanel) ? "st-anchor-off" : ""} ${focus && a.id !== focus ? "st-anchor-small" : ""}`}>
            <button
              type="button"
              className={`st-plate ${focus === a.id ? "st-plate-on" : ""}`}
              style={{ ["--accent" as string]: a.color }}
              onClick={() => goDesk(a.id)}
              aria-label={`${a.name}, ${a.role}, in the ${ROOM_BY_ID[a.id].title.toLowerCase()}. ${saysOf(a.id)}. Open their panel.`}
            >
              <Portrait id={a.id} size={28} />
              <span className="st-plate-text">
                <span className="st-plate-name">{a.name}</span>
                <span className="st-plate-says">
                  <span className={`st-dot st-dot-${moods[a.id] === "problem" ? "bad" : moods[a.id] === "working" ? "busy" : "ok"}`} aria-hidden />
                  {saysOf(a.id)}
                </span>
              </span>
            </button>
          </div>
        ))}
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
            <span className="st-pill-k">Job</span> {moment === "quiet" ? "None yet" : "Booking confirmations"}
          </span>
          <span className="st-pill">
            <span className="st-pill-k">Client</span> {moment === "quiet" ? "None yet" : "Calm Yoga Studio"}
          </span>
          <span className="st-pill">
            <span className="st-pill-k">Cost so far</span> {m.cost} <span className="st-pill-dim">of $2.00</span>
          </span>
          <button type="button" className="st-pill st-pill-btn" onClick={() => goDesk("hana")}>
            <span className={`st-dot st-dot-${hanaAlert === "red" ? "bad" : hanaAlert === "amber" ? "busy" : "ok"}`} aria-hidden /> {HANA_LABEL[hanaAlert]}
          </button>
          <span className="st-pill">
            <span className="st-pill-k">Stage</span> {m.stage}
          </span>
        </div>
        <div className="st-top-end">
          <span className="st-pill st-pill-time" title="The light in the office follows the real time in Sydney. The season follows Japan's calendar.">
            {sydneyTimeLabel(when)} · {PHASE_LABEL[env.light.phase]} · {seasonLabel(env.season)}
          </span>
          <button type="button" className="st-icon-btn st-round" onClick={() => setPaletteOpen(true)} aria-label="Jump to an agent, room, job or setting (Ctrl+K)" title="Jump to… (Ctrl+K)">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
              <circle cx="11" cy="11" r="6.5" />
              <path d="M16 16l4.5 4.5" />
            </svg>
          </button>
          <button type="button" className={`st-icon-btn st-round ${soundOn ? "st-icon-btn-on" : ""}`} onClick={() => setSoundOn((s) => !s)} aria-pressed={soundOn} aria-label={soundOn ? "Turn the office sounds off" : "Turn the office sounds on"} title={soundOn ? "Sound is on (M)" : "Sound is off (M)"}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z" />
              {soundOn ? <path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11" /> : <path d="M16 9.5l5 5M21 9.5l-5 5" />}
            </svg>
          </button>
          <button type="button" className="st-icon-btn st-round" onClick={() => setHelpOpen(true)} aria-label="Help and keyboard shortcuts" title="Help (?)">
            <span aria-hidden className="st-qmark">?</span>
          </button>
          <Link href="/" className="st-btn st-btn-quiet">
            2D office
          </Link>
        </div>
      </header>

      {/* where am I, and the way back */}
      <nav className="st-cam" aria-label="Camera">
        <button type="button" className={`st-btn ${nav.kind === "overview" && !customCam ? "st-btn-on" : ""}`} onClick={goOverview}>
          Whole floor
        </button>
        {focus && (
          <button type="button" className={`st-btn ${nav.kind === "room" && !customCam ? "st-btn-on" : ""}`} onClick={() => goRoom(focus)}>
            {ROOM_BY_ID[focus].title}
          </button>
        )}
        {focus && (
          <button type="button" className={`st-btn ${showPanel ? "st-btn-on" : ""}`} onClick={() => goDesk(focus)}>
            {focusName}&apos;s desk
          </button>
        )}
        <button type="button" className="st-btn" onClick={() => { setCustomCam(null); setResetSignal((n) => n + 1); }}>
          Reset view
        </button>
        <span className="st-hint st-cam-hint">Drag to look around · scroll to zoom · click a room or a person</span>
      </nav>

      {/* the team, in the order a job visits them */}
      <nav className="st-dock" aria-label="Rooms">
        {ORDER.map((id) => (
          <button key={id} type="button" className={`st-dock-btn ${focus === id ? "st-dock-on" : ""}`} style={{ ["--accent" as string]: AGENT_BY_ID[id].color }} onClick={() => (focus === id && nav.kind === "room" ? goDesk(id) : goRoom(id))} aria-label={`Go to ${AGENT_BY_ID[id].name} in the ${ROOM_BY_ID[id].title.toLowerCase()}`} aria-current={focus === id ? "location" : undefined}>
            <Portrait id={id} size={34} />
            <span className={`st-dock-dot st-dot st-dot-${moods[id] === "problem" ? "bad" : moods[id] === "working" ? "busy" : moods[id] === "done" ? "ok" : "idle"}`} aria-hidden />
            <span className="st-dock-tip">
              {AGENT_BY_ID[id].name} · {ROOM_BY_ID[id].title}
            </span>
          </button>
        ))}
      </nav>

      {/* preview tools: not part of the final office */}
      <aside className={`st-tools st-card ${toolsOpen ? "" : "st-tools-closed"}`} aria-label="Preview tools">
        <button type="button" className="st-tools-toggle" onClick={() => setToolsOpen((o) => !o)} aria-expanded={toolsOpen}>
          <span className="st-section">Preview tools</span>
          <span className="st-caption">
            <span ref={fpsText} /> {toolsOpen ? "▾" : "▸"}
          </span>
        </button>
        {toolsOpen && (
          <div className="st-tools-body">
            <p className="st-caption">Only for this preview: try any time, season and moment without waiting for it.</p>
            <label className="st-field">
              <span>
                Time of day <b>{sydneyTimeLabel(when)}</b>
              </span>
              <input type="range" min={0} max={23.98} step={0.02} value={hour ?? sydneyHour(now)} onChange={(e) => setHour(Number(e.target.value))} />
            </label>
            <div className="st-row">
              {([["Dawn", 5.9], ["Day", 13], ["Sunset", 19.4], ["Night", 22.5]] as [string, number][]).map(([label, h]) => (
                <button key={label} type="button" className="st-chip" onClick={() => setHour(h)}>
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
                <button key={s} type="button" className="st-chip" onClick={() => setSeasonPick({ season: s as Season, progress: s === "spring" ? 0.4 : s === "autumn" ? 0.75 : 0.5 })}>
                  {s[0].toUpperCase() + s.slice(1)}
                </button>
              ))}
              <button type="button" className={`st-chip ${seasonPick === null ? "st-chip-primary" : ""}`} onClick={() => setSeasonPick(null)}>
                Today ({seasonLabel(todaySeason).toLowerCase()})
              </button>
            </div>
            <div className="st-field">
              <span>What is happening in the office</span>
              <div className="st-row">
                {(Object.keys(MOMENTS) as Moment[]).map((k) => (
                  <button key={k} type="button" className={`st-chip ${moment === k ? "st-chip-primary" : ""}`} onClick={() => pickMoment(k)}>
                    {MOMENTS[k].label}
                  </button>
                ))}
              </div>
            </div>
            {focus && (
              <div className="st-row">
                <button type="button" className="st-chip" onClick={() => { setMoodPick((cur) => ({ ...cur, [focus]: "idle" })); setHabit((h) => ({ id: focus, kind: "sip", n: (h?.n ?? 0) + 1 })); }}>
                  {focusName} sips tea
                </button>
                <button type="button" className="st-chip" onClick={() => { setMoodPick((cur) => ({ ...cur, [focus]: "idle" })); setHabit((h) => ({ id: focus, kind: "water", n: (h?.n ?? 0) + 1 })); }}>
                  {focusName} waters the plant
                </button>
              </div>
            )}
            {focus && (
              <div className="st-field">
                <span>{focusName} is…</span>
                <div className="st-row">
                  {MOOD_LABEL.map(([id, label]) => (
                    <button key={id} type="button" className={`st-chip ${moods[focus] === id ? "st-chip-primary" : ""}`} onClick={() => setMoodPick((cur) => ({ ...cur, [focus]: id }))}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="st-field">
              <span>Hana&apos;s workshop light</span>
              <div className="st-row">
                {(["clear", "amber", "red"] as HanaAlert[]).map((k) => (
                  <button key={k} type="button" className={`st-chip ${hanaAlert === k ? "st-chip-primary" : ""}`} onClick={() => setHanaPick(k)}>
                    {k === "clear" ? "All clear" : k === "amber" ? "Warning" : "Problem"}
                  </button>
                ))}
              </div>
            </div>
            <label className="st-field">
              <span>
                Reception bonsai <b>{Math.round(growth * 20)} finished jobs</b>
              </span>
              <input type="range" min={0} max={1} step={0.05} value={growth} onChange={(e) => setGrowth(Number(e.target.value))} />
            </label>
            <label className="st-check">
              <input type="checkbox" checked={reduced} onChange={(e) => setReduced(e.target.checked)} /> Reduce motion
            </label>
            <div className="st-row">
              <button type="button" className="st-chip" onClick={() => { setNav({ kind: "room", id: "maya" }); setIntro(true); }}>
                Replay the entrance
              </button>
              <button type="button" className="st-chip" onClick={() => (ambience.current ? ambience.current.chime() : toast("Turn the sound on first (the speaker button, top right).", "info"))}>
                Play the finish chime
              </button>
            </div>
          </div>
        )}
      </aside>

      {/* the agent's panel, beside them */}
      {showPanel && focus && (
        <div ref={panel} className="st-panel">
          <AgentCard
            key={focus}
            agent={focus}
            mood={moods[focus]}
            says={saysOf(focus)}
            hasWork={HAS_WORK[moment].includes(focus)}
            nowMinutes={Math.round(sydneyHour(when) * 60)}
            chatEmpty={chatEmpty}
            startTab={startTab}
            onClose={() => setPanelOpen(false)}
            onToast={toast}
            onConfirm={setConfirm}
            onBusy={(b) => setBusy(b ? focus : null)}
          />
        </div>
      )}

      {/* the entrance glide can be skipped */}
      {intro && (
        <div className="st-intro-bar">
          <p className="st-intro-title">Welcome to the studio</p>
          <button type="button" className="st-btn" onClick={endIntro}>
            Skip
          </button>
        </div>
      )}

      {/* if the 3D office is slow on this computer, offer the 2D office */}
      {slow === "ask" && (
        <div className="st-slow st-card" role="alert">
          <strong>The 3D office is running slowly on this computer.</strong>
          <p className="st-caption">Your normal 2D office does the same job and is much lighter.</p>
          <div className="st-row">
            <Link href="/" className="st-btn st-btn-primary">
              Open the 2D office
            </Link>
            <button type="button" className="st-btn" onClick={() => setSlow("dismissed")}>
              Stay here
            </button>
          </div>
        </div>
      )}

      <div className="st-toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`st-toast st-toast-${t.kind}`}>
            {t.message}
          </div>
        ))}
      </div>

      {paletteOpen && <CommandPalette items={paletteItems} onClose={() => setPaletteOpen(false)} />}
      {helpOpen && <HelpPanel onClose={() => setHelpOpen(false)} />}
      {confirm && <ConfirmDialog ask={confirm} onClose={() => setConfirm(null)} />}
    </div>
  );
}
