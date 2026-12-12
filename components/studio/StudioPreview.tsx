"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AGENTS, AGENT_BY_ID, type AgentId } from "@/config/agents";
import { OVERVIEW, PIPELINE, ROOM_BY_ID, deskSpot, roomSpot, type CameraSpot } from "@/lib/studio/building";
import {
  SEASONS, daylightFor, japanSeason, seasonLabel, seasonLook, sunOverSydney, sydneyDateAt, sydneyHour, sydneyTimeLabel, type Season, type SeasonNow,
} from "@/lib/studio/clock";
import {
  MOMENTS, MOMENT_LABEL, REPLAY_SECONDS, defaultJobId, liveFeed, momentFeed, replayFeed, type HanaAlert, type HanaLike, type Moment, type Mood, type SceneFeed,
} from "@/lib/studio/live";
import { boardRows } from "@/lib/studio/chat";
import { NO_RUNS, sampleRuns, type RunLine, type RunsFeed } from "@/lib/studio/runs";
import type { DocRun, LiveJob } from "@/lib/studio/work";
import type { HanaOverview } from "@/lib/hana/service";
import { markFailedThisSession, markSlowThisSession, readOfficeViewPref, whenSlow } from "@/lib/office-view";
import { AgentCard, type ConfirmAsk, type RealWork, type ToastKind } from "./AgentCard";
import type { StudioEnv } from "./env";
import { CommandPalette, ConfirmDialog, HelpPanel, JobsBoardDialog, type PaletteItem } from "./Overlays";
import { Portrait } from "./PaperAvatar";
import { startAmbience, type Ambience } from "./sound";
import { SettingsDialog, type SettingsInfo } from "./SettingsPanel";
import type { Habit } from "./StudioScene";
import { JobBar } from "./Work";

const StudioScene = dynamic(() => import("./StudioScene"), { ssr: false, loading: () => <p className="st-loading">Opening the office…</p> });

/** What the page hands over from the database: the same rows the 2D office reads, without the large documents. */
export interface LiteJob { id: string; client_id: string; title: string; stage: string; status: string; cost_usd: number; cost_cap_usd: number; created_at: string }
export interface LiteClient { id: string; name: string; jobs: LiteJob[] }
export interface LiteRun { id: string; job_id: string; agent_id: string; status: string; summary: string | null; cost_usd: number; started_at: string; finished_at: string | null }
/** The runs of the job in focus with their documents: what the agents' panels show. */
export interface FocusDocs { jobId: string | null; runs: DocRun[] }

type Nav = { kind: "overview" } | { kind: "room"; id: AgentId } | { kind: "desk"; id: AgentId };
type Mode = "live" | "sample";

const PHASE_LABEL = { night: "Night", dawn: "Dawn", day: "Day", sunset: "Sunset" } as const;
const MOOD_SAYS: Record<Mood, string> = { idle: "Ready when you are", working: "Working…", done: "Done", problem: "Needs your help" };
const MOOD_LABEL: [Mood, string][] = [["idle", "Idle"], ["working", "Working"], ["done", "Done"], ["problem", "Problem"]];
/** The order of the faces in the row at the bottom: the way a job travels, then Sam and Hana. */
const ORDER: AgentId[] = [...PIPELINE, "sam", "hana"];
const INTRO_KEY = "ai-office.studio-intro-day";
const HANA_SHORT = (h: SceneFeed["hana"]) => (h.alert === "red" ? `Hana: ${h.red} live ${h.red === 1 ? "problem" : "problems"}` : h.alert === "amber" ? `Hana: ${h.amber} ${h.amber === 1 ? "warning" : "warnings"}` : "Hana: all clear");

interface Toast {
  id: number;
  message: string;
  kind: ToastKind;
}

const isAgent = (v: string | null): v is AgentId => !!v && v in AGENT_BY_ID;

/** Settings can come from the address, so a view can be opened (and photographed) directly. */
function readParams() {
  const q = new URLSearchParams(window.location.search);
  const num = (key: string) => (q.has(key) && !Number.isNaN(Number(q.get(key))) ? Number(q.get(key)) : null);
  const pick = <T extends string>(key: string, allowed: readonly T[]): T | null => (allowed.includes(q.get(key) as T) ? (q.get(key) as T) : null);
  const cam = (q.get("cam") ?? "").split(",").map(Number);
  const room = q.get("room");
  return {
    hour: num("time"), season: pick("season", SEASONS), progress: num("progress"), growth: num("growth"), replay: num("replay"),
    room: isAgent(room) ? room : null, view: pick("view", ["overview", "room", "desk"] as const), mode: pick("mode", ["live", "sample"] as const),
    moment: pick("moment", MOMENTS), mood: pick("mood", ["idle", "working", "done", "problem"] as const),
    hana: pick("hana", ["clear", "amber", "red"] as const), tab: pick("tab", ["output", "history", "chat"] as const), act: pick("act", ["sip", "water"] as const),
    still: q.has("still"), follow: q.has("follow"), settings: q.has("settings"), chat: q.get("chat"), tools: q.has("tools"), intro: q.get("intro"), palette: q.has("palette"), help: q.has("help"), panel: q.get("panel"), board: q.has("board"), job: q.get("job"),
    cam: cam.length === 6 && cam.every((v) => !Number.isNaN(v)) ? ({ pos: [cam[0], cam[1], cam[2]], target: [cam[3], cam[4], cam[5]] } as CameraSpot) : null,
  };
}

/**
 * The 3D office. In "Live" it shows the real office: the job in focus, who is working, who waits for
 * you, the cost, Hana's status; and (Phase C) the real chat with Maya and the agents, new jobs, the
 * jobs board, each agent's documents, and the approvals and n8n buttons. All of it uses the 2D office's
 * own addresses, unchanged. "Sample" shows the same scene with made-up data, including a sample job
 * that walks through the whole building, at no cost.
 */
export function StudioPreview({ clients, runs, stepsByJob, docs, settings }: { clients: LiteClient[]; runs: LiteRun[]; stepsByJob: Record<string, string[]>; docs: FocusDocs; settings: SettingsInfo }) {
  const router = useRouter();
  const [now, setNow] = useState<Date | null>(null);
  const [hour, setHour] = useState<number | null>(null);
  const [seasonPick, setSeasonPick] = useState<SeasonNow | null>(null);
  const [nav, setNav] = useState<Nav>({ kind: "overview" });
  const [resetSignal, setResetSignal] = useState(0);
  const [customCam, setCustomCam] = useState<CameraSpot | null>(null);
  const [intro, setIntro] = useState(false);
  const [mode, setMode] = useState<Mode>("live");
  const [moment, setMoment] = useState<Moment>("building");
  const [replay, setReplay] = useState<null | { run: number; seconds: number }>(null);
  const [jobPick, setJobPick] = useState<string | null>(null);
  /** "New job": no job is in focus, and the first message to Maya starts one. */
  const [newJob, setNewJob] = useState(false);
  /** A job the chat has just created: in focus at once, before the page has read it from the database. */
  const [createdJob, setCreatedJob] = useState<string | null>(null);
  const [boardOpen, setBoardOpen] = useState(false);
  /** "Follow the job": the camera stays with whoever has the job folder. Looking only; nothing is changed. */
  const [follow, setFollow] = useState(false);
  const [followWho, setFollowWho] = useState<AgentId | null>(null);
  const [live, setLive] = useState<LiveJob | null>(null);
  /** The team's newest progress line, from the job's stream. */
  const [liveMessage, setLiveMessage] = useState<string | null>(null);
  const [showTab, setShowTab] = useState<{ tab: "output" | "history" | "chat"; n: number } | null>(null);
  /** Hana's whole overview, from the address the 2D office asks: her light for the scene, and her cards for her panel. */
  const [hana, setHana] = useState<HanaOverview | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [n8nRuns, setN8nRuns] = useState<RunsFeed>(NO_RUNS);
  const [moodPick, setMoodPick] = useState<Partial<Record<AgentId, Mood>>>({});
  const [busy, setBusy] = useState<AgentId | null>(null);
  const [hanaPick, setHanaPick] = useState<HanaAlert | null>(null);
  const [attention, setAttention] = useState<Partial<Record<AgentId, number>>>({});
  const [growthPick, setGrowthPick] = useState<number | null>(null);
  const [reduced, setReduced] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  /** The panel at reading width, for long documents. */
  const [panelWide, setPanelWide] = useState(false);
  const [chatEmpty, setChatEmpty] = useState(false);
  const [startTab, setStartTab] = useState<"output" | "history" | "chat" | undefined>(undefined);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmAsk | null>(null);
  const [soundOn, setSoundOn] = useState(false);
  const [slow, setSlow] = useState<"no" | "ask" | "switching" | "dismissed">("no");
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
  const refreshNow = useRef<() => void>(() => {});

  useEffect(() => {
    const p = readParams();
    setNow(new Date());
    if (p.hour !== null) setHour(p.hour);
    if (p.season) setSeasonPick({ season: p.season, progress: p.progress ?? 0.5 });
    if (p.growth !== null) setGrowthPick(p.growth);
    // Asking for a sample moment, a sample replay or a sample mood means sample mode.
    if (p.mode === "sample" || p.moment || p.replay !== null || p.mood || p.hana) setMode("sample");
    if (p.moment) setMoment(p.moment);
    if (p.replay !== null) setReplay({ run: 1, seconds: p.replay });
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
    if (p.board) setBoardOpen(true);
    if (p.settings) setSettingsOpen(true);
    if (p.follow) setFollow(true);
    if (p.job === "new") setNewJob(true);
    else if (p.job) setJobPick(p.job);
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
    const directView = !!(p.room || p.cam || p.view || p.still || p.replay !== null);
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

  // ----- the real office: read what the 2D office reads, change nothing -----
  const known = (id: string | null) => !!id && clients.some((c) => c.jobs.some((j) => j.id === id));
  const jobId = newJob ? null : known(jobPick) || (jobPick !== null && jobPick === createdJob) ? jobPick : defaultJobId(clients);

  // Hana watches n8n whatever job is in focus: ask for her overview once a minute, and after anything done in her panel.
  const loadHana = useCallback(async () => {
    try {
      const res = await fetch("/api/hana");
      if (res.ok) setHana((await res.json()) as HanaOverview);
    } catch {
      /* offline: keep the last state */
    }
  }, []);
  useEffect(() => {
    loadHana();
    const t = setInterval(loadHana, 60_000);
    return () => clearInterval(t);
  }, [loadHana]);

  // The newest runs in n8n, for the wall screens: asked once a minute while the real office is on screen. Read-only.
  useEffect(() => {
    if (mode !== "live") return;
    let alive = true;
    const load = async () => {
      if (document.hidden) return; // nobody is looking: no call to n8n
      let note = "The office did not answer.";
      try {
        const res = await fetch("/api/studio/n8n-runs");
        const body = (await res.json()) as { runs?: RunLine[]; error?: string };
        if (!alive) return;
        if (res.ok && Array.isArray(body.runs)) return void setN8nRuns({ list: body.runs, note: null });
        note = body.error ?? "n8n did not answer.";
      } catch {
        /* offline: keep the last list, and say so */
      }
      if (alive) setN8nRuns((cur) => ({ list: cur.list, note }));
    };
    load();
    const t = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [mode]);
  // Sample: made-up runs, with times counted back from the moment the page opened.
  const sampleRunsFeed = useMemo(() => sampleRuns(Date.now()), []);

  // The job in focus: its state now, and every change the team reports while it works.
  useEffect(() => {
    setLive(null);
    setLiveMessage(null);
    refreshNow.current = () => router.refresh();
    if (!jobId || mode !== "live") return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = async () => {
      router.refresh(); // new runs, stages and costs come in through the page
      try {
        const res = await fetch(`/api/jobs/${jobId}/state`);
        if (res.ok && alive) setLive((await res.json()) as LiveJob);
      } catch {
        /* offline: keep the last state */
      }
    };
    refreshNow.current = refresh;
    refresh();
    const es = new EventSource(`/api/jobs/${jobId}/stream`);
    es.onmessage = (ev) => {
      try {
        const e = JSON.parse(ev.data) as { message?: string };
        if (e.message && alive) setLiveMessage(e.message);
      } catch {
        /* a line that is not an event: ignore it */
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(refresh, 250);
    };
    // A job can also move on from another tab (the 2D office): look again every 20 seconds.
    const poll = setInterval(refresh, 20_000);
    return () => {
      alive = false;
      es.close();
      clearInterval(poll);
      if (timer) clearTimeout(timer);
    };
  }, [jobId, mode, router]);

  // The documents in the panels belong to one job. The page reads them for the job named in the address,
  // so the address follows the job in focus (and a reload comes back to the same job).
  useEffect(() => {
    if (mode !== "live" || !jobId || docs.jobId === jobId) return;
    const q = new URLSearchParams(window.location.search);
    if (q.get("job") === jobId) return; // already asked for
    q.set("job", jobId);
    router.replace(`${window.location.pathname}?${q.toString()}`, { scroll: false });
  }, [mode, jobId, docs.jobId, router]);

  // The state that was read belongs to one job: for a moment after switching it is still the other job's, so it is not used.
  const liveNow = live && live.job.id === jobId ? live : null;

  // ----- starting jobs and switching between them -----
  /** After a message, an approval or a raised cap: read the job again at once. */
  const onChanged = useCallback(() => void refreshNow.current(), []);
  const focusJob = useCallback((id: string) => {
    setMode("live");
    setReplay(null);
    setNewJob(false);
    setJobPick(id);
  }, []);
  /** The chat created a job with the first message: it is the job in focus from now on. */
  const onJobCreated = useCallback(
    (id: string) => {
      setCreatedJob(id);
      setNewJob(false);
      setJobPick(id);
      router.refresh();
    },
    [router],
  );

  // ----- the sample job: a clock that the replay follows -----
  useEffect(() => {
    if (!replay || mode !== "sample") return;
    const t = setInterval(() => setReplay((r) => (r && r.seconds < REPLAY_SECONDS + 60 ? { ...r, seconds: r.seconds + 0.5 } : r)), 500);
    return () => clearInterval(t);
  }, [replay?.run, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // ----- what the office shows -----
  // The sample job's clock ticks twice a second, but the scene only changes when it reaches a new step.
  const replayStep = replay && mode === "sample" ? replayFeed(replay.seconds).step : null;
  const base = useMemo<SceneFeed>(() => {
    if (mode === "live") return liveFeed({ clients, runs, jobId, live, hana, nodes: jobId ? stepsByJob[jobId] : [], n8nRuns });
    return { ...(replay ? replayFeed(replay.seconds) : momentFeed(moment)), n8nRuns: sampleRunsFeed };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, clients, runs, jobId, live, hana, n8nRuns, sampleRunsFeed, stepsByJob, replayStep, replay?.run, moment]);
  const feed = useMemo<SceneFeed>(() => {
    if (!busy && (mode === "live" || (!Object.keys(moodPick).length && !hanaPick))) return base;
    const moods = { ...base.moods };
    const says = { ...base.says };
    if (mode === "sample") {
      for (const [id, mood] of Object.entries(moodPick) as [AgentId, Mood][]) {
        moods[id] = mood;
        says[id] = MOOD_SAYS[mood];
      }
    }
    if (busy) {
      moods[busy] = "working";
      says[busy] = "Writing…";
    }
    const alert = mode === "sample" && hanaPick ? hanaPick : base.hana.alert;
    return { ...base, moods, says, hana: { ...base.hana, alert, red: alert === "red" ? Math.max(1, base.hana.red) : 0, amber: alert === "amber" ? Math.max(1, base.hana.amber) : alert === "red" ? base.hana.amber : 0 } };
  }, [base, mode, moodPick, hanaPick, busy]);
  const jobKey = mode === "live" ? `live:${jobId ?? "none"}` : replay ? `replay:${replay.run}` : `moment:${moment}`;
  const doneJobs = useMemo(() => clients.reduce((n, c) => n + c.jobs.filter((j) => j.stage === "done").length, 0), [clients]);
  // The reception bonsai grows a little with every finished job.
  const growth = growthPick ?? (mode === "live" ? Math.min(1, 0.15 + doneJobs * 0.05) : 0.5);
  const anyWorking = Object.values(feed.moods).includes("working");

  // A job that has just finished: the wind chime, and a word about it.
  const lastStage = useRef<string | null>(null);
  useEffect(() => {
    const key = `${jobKey}:${feed.job?.stage ?? ""}`;
    const was = lastStage.current;
    lastStage.current = key;
    if (was && was !== key && was.startsWith(`${jobKey}:`) && feed.job?.stage === "done") {
      ambience.current?.chime();
      toast(mode === "live" ? `Job finished: ${feed.job.title}. The package is ready.` : "Job finished (sample): the package is ready.", "ok");
    }
  }, [jobKey, feed.job, mode, toast]);

  // ----- going places -----
  // Going anywhere by hand (the whole floor, a room, a person) turns "Follow the job" off.
  const goOverview = useCallback(() => { setFollow(false); setCustomCam(null); setNav({ kind: "overview" }); }, []);
  const goRoom = useCallback((id: AgentId) => { setFollow(false); setCustomCam(null); setNav({ kind: "room", id }); }, []);
  const goDesk = useCallback((id: AgentId) => {
    setFollow(false);
    setCustomCam(null);
    setNav({ kind: "desk", id });
    setPanelOpen(true);
    setAttention((cur) => ({ ...cur, [id]: (cur[id] ?? 0) + 1 }));
  }, []);
  const stepBack = useCallback(() => {
    setNav((cur) => (cur.kind === "desk" ? { kind: "room", id: cur.id } : { kind: "overview" }));
    setCustomCam(null);
  }, []);
  /** Turning it on leaves any room; turning it off by its own button goes back to the whole floor. */
  const toggleFollow = useCallback(() => {
    setCustomCam(null);
    setNav({ kind: "overview" });
    setFollow((f) => !f);
  }, []);
  const focus = nav.kind === "overview" ? null : nav.id;
  const spot = customCam ?? (nav.kind === "overview" ? OVERVIEW : nav.kind === "room" ? roomSpot(nav.id) : deskSpot(nav.id));
  const flightKey = `${nav.kind}:${focus ?? ""}:${resetSignal}:${customCam ? "c" : ""}:${follow ? "f" : ""}`;
  const showPanel = nav.kind === "desk" && panelOpen && !intro;
  /** Go to someone's desk and open their panel on a tab (from the job bar: "View architecture", "Details"…). */
  const openAgentTab = useCallback(
    (id: AgentId, tab: "output" | "chat") => {
      setStartTab(tab);
      setShowTab((cur) => ({ tab, n: (cur?.n ?? 0) + 1 }));
      goDesk(id);
    },
    [goDesk],
  );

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

  // ----- time and season -----
  const when = useMemo(() => (now ? (hour === null ? now : sydneyDateAt(now, hour)) : null), [now, hour]);
  const env = useMemo<StudioEnv | null>(() => {
    if (!now || !when) return null;
    const sun = sunOverSydney(when);
    const season = seasonPick ?? japanSeason(now);
    return { sun, light: daylightFor(sun), season, look: seasonLook(season), still: reduced };
  }, [now, when, seasonPick, reduced]);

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

  /** "New job": the office goes quiet, Maya's chat opens empty, and the first message starts the job. */
  const startNewJob = useCallback(() => {
    setMode("live");
    setReplay(null);
    setNewJob(true);
    setStartTab("chat");
    goDesk("maya");
  }, [goDesk]);

  const showSample = (next: Moment) => {
    setMode("sample");
    setReplay(null);
    setMoment(next);
    setMoodPick({});
    setHanaPick(null);
  };
  const playSampleJob = (from = 0) => {
    setMode("sample");
    setMoodPick({});
    setHanaPick(null);
    setReplay((r) => ({ run: (r?.run ?? 0) + 1, seconds: from }));
    toast("The sample job is running: watch the folder travel from desk to desk.", "info");
  };
  const replayNow = replay && mode === "sample" ? replayFeed(replay.seconds) : null;

  /** A job that was just made outside the chat ("Start redesign job" on one of Hana's tasks): bring it into focus, at Maya's desk. */
  const openJob = useCallback(
    (id: string) => {
      setCreatedJob(id);
      focusJob(id);
      setStartTab("chat");
      setShowTab((cur) => ({ tab: "chat", n: (cur?.n ?? 0) + 1 }));
      goDesk("maya");
      router.refresh();
      loadHana();
    },
    [focusJob, goDesk, router, loadHana],
  );
  const openSettings = useCallback(() => setSettingsOpen(true), []);

  // The 3D office could not start: remember it for this browser tab, so the start page does not send the owner back here.
  useEffect(() => {
    if (failed) markFailedThisSession(failed);
  }, [failed]);
  // Slow for several seconds. With "Automatic" chosen in Settings the 2D office opens by itself; otherwise the office asks.
  useEffect(() => {
    if (slow !== "ask" || whenSlow(readOfficeViewPref()) !== "switch") return;
    markSlowThisSession();
    setSlow("switching");
  }, [slow]);
  // A short moment to read why, and to say "stay"; then the 2D office opens.
  useEffect(() => {
    if (slow !== "switching") return;
    const t = window.setTimeout(() => router.replace("/?view=2d"), 2600);
    return () => window.clearTimeout(t);
  }, [slow, router]);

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
      else if (e.key.toLowerCase() === "j") setBoardOpen(true);
      else if (e.key.toLowerCase() === "f") toggleFollow();
      else if (e.key.toLowerCase() === "m") setSoundOn((s) => !s);
      else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        const i = focus ? ORDER.indexOf(focus) : -1;
        goRoom(ORDER[(i + (e.key === "ArrowRight" ? 1 : -1) + ORDER.length) % ORDER.length]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [intro, endIntro, stepBack, goOverview, goRoom, toggleFollow, focus]);

  const realJobs = useMemo(() => clients.flatMap((c) => c.jobs.map((j) => ({ ...j, client: c.name }))), [clients]);
  const paletteItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = ORDER.map((id) => ({ id: `agent:${id}`, label: `${AGENT_BY_ID[id].name} · ${AGENT_BY_ID[id].role}`, hint: ROOM_BY_ID[id].title, group: "Rooms and people", run: () => goDesk(id) }));
    items.push(
      { id: "v:floor", label: "Whole floor", hint: "See all ten rooms", group: "Views", run: goOverview },
      { id: "v:follow", label: follow ? "Stop following the job" : "Follow the job", hint: "The camera stays with whoever has the job folder", group: "Views", run: toggleFollow },
      ...([["Dawn", 5.9], ["Day", 13], ["Sunset", 19.4], ["Night", 22.5]] as [string, number][]).map(([label, h]) => ({ id: `v:${label}`, label: `${label} light`, hint: "Try a time of day", group: "Views" as const, run: () => setHour(h) })),
      { id: "v:now", label: "Light as it is now", hint: "Follow Sydney's real time", group: "Views", run: () => setHour(null) },
      ...SEASONS.map((s) => ({ id: `v:${s}`, label: `${s[0].toUpperCase()}${s.slice(1)}`, hint: "Try a season", group: "Views" as const, run: () => setSeasonPick({ season: s, progress: s === "spring" ? 0.4 : s === "autumn" ? 0.75 : 0.5 }) })),
      { id: "j:new", label: "New job", hint: "Tell Maya what a client needs", group: "Jobs", run: startNewJob },
      { id: "j:board", label: "Jobs board", hint: "Every job, with its stage and cost", group: "Jobs", run: () => setBoardOpen(true) },
      ...realJobs.slice(0, 12).map((j) => ({ id: `j:${j.id}`, label: j.title, hint: `${j.client} · your job`, group: "Jobs" as const, run: () => focusJob(j.id) })),
      { id: "j:live", label: "Show the real office", hint: "Live data", group: "Jobs", run: () => { setMode("live"); setReplay(null); } },
      { id: "j:sample", label: "Play the sample job", hint: "Watch a made-up job walk through the building", group: "Jobs", run: () => playSampleJob() },
      { id: "s:cabinet", label: "Settings, models and keys", hint: "Sam's cabinet: office view, keys, n8n, examples", group: "Settings", run: openSettings },
      { id: "s:2d", label: "Open the 2D office", hint: "The classic office: same jobs, lighter", group: "Settings", run: () => router.push("/?view=2d") },
      { id: "s:sound", label: soundOn ? "Turn sound off" : "Turn sound on", hint: "Rain, water, soft keys, a chime", group: "Settings", run: () => setSoundOn((s) => !s) },
      { id: "s:motion", label: reduced ? "Allow motion" : "Reduce motion", hint: "Stops swaying, drifting, walking and camera flights", group: "Settings", run: () => setReduced((r) => !r) },
      { id: "s:intro", label: "Replay the entrance", hint: "Through the gate, past the koi pond", group: "Settings", run: () => { setNav({ kind: "room", id: "maya" }); setIntro(true); } },
      { id: "s:help", label: "Help and keyboard shortcuts", hint: "Press ? at any time", group: "Settings", run: () => setHelpOpen(true) },
    );
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goDesk, goOverview, goRoom, toggleFollow, follow, soundOn, reduced, realJobs, startNewJob, focusJob, openSettings, router]);

  /** The real office for the focused agent (live mode only): what they did, and what their chat needs. */
  const realWork = useMemo<RealWork | null>(() => {
    if (mode !== "live" || !focus) return null;
    const row = realJobs.find((j) => j.id === jobId);
    // A job the chat created a moment ago is not in the page's list yet: it is at intake.
    const job = row ? { id: row.id, title: row.title, stage: row.stage, status: row.status, cost_cap_usd: row.cost_cap_usd } : jobId ? { id: jobId, title: "New job", stage: "intake", status: "active", cost_cap_usd: settings.jobCap.usd } : null;
    return {
      job, jobTitle: feed.job?.title ?? null,
      work: row ? { id: row.id, title: row.title, stage: row.stage, status: row.status, cost_usd: row.cost_usd, cost_cap_usd: row.cost_cap_usd } : null,
      live: liveNow,
      runCount: runs.filter((r) => r.job_id === jobId && r.agent_id === focus).length,
      // The documents arrive with the page; for a moment after switching jobs they are still the other job's.
      docs: docs.jobId === jobId ? docs.runs.filter((r) => r.agent_id === focus) : null,
      pendingQuestion: liveNow?.question?.agentId === focus ? liveNow.question.question : null,
      hana, onHanaChanged: loadHana, onOpenJob: openJob, onOpenHana: () => goDesk("hana"),
      onJobCreated, onChanged, onNewJob: startNewJob,
    };
  }, [mode, focus, runs, jobId, feed.job, realJobs, docs, liveNow, hana, loadHana, openJob, goDesk, onJobCreated, onChanged, startNewJob, settings.jobCap.usd]);
  /** The job in focus, for the job bar (the real office only). */
  const barJob = useMemo(() => {
    if (mode !== "live" || newJob) return null;
    const row = realJobs.find((j) => j.id === jobId);
    return row ? { id: row.id, title: row.title, stage: row.stage, status: row.status, cost_usd: row.cost_usd, cost_cap_usd: row.cost_cap_usd } : null;
  }, [mode, newJob, realJobs, jobId]);
  const board = useMemo(() => boardRows(clients, mode === "live" ? jobId : null), [clients, mode, jobId]);
  const openBoard = useCallback(() => setBoardOpen(true), []);

  if (!env || !when || !now) return <div className="studio-root" />;
  const todaySeason = japanSeason(now);
  const focusName = focus ? AGENT_BY_ID[focus].name : null;
  const dot = (id: AgentId) => (feed.moods[id] === "problem" ? "bad" : feed.moods[id] === "working" || feed.waiting.includes(id) ? "busy" : feed.moods[id] === "done" ? "ok" : "idle");

  return (
    <div ref={root} className={`studio-root ${env.light.night > 0.5 ? "st-night" : ""} ${intro ? "st-intro" : ""}`} data-failed={failed ?? ""} data-mode={mode} style={{ ["--panel" as string]: `${panelPx}px` }}>
      {failed ? (
        <div className="st-failed st-card" role="alert">
          <h2 className="st-title">The 3D office could not start</h2>
          <p className="st-body-2">{failed}</p>
          <p className="st-body-2">What to do next: your normal office still works. Open it with the button below.</p>
          <Link href="/?view=2d" className="st-btn st-btn-primary">
            Open the 2D office
          </Link>
        </div>
      ) : (
        <StudioScene
          env={env} spot={spot} flightKey={flightKey} focus={follow ? followWho : focus} shiftPx={panelPx} intro={intro} onIntroDone={endIntro}
          feed={feed} jobKey={jobKey} moods={feed.moods} chatting={busy} attention={attention} habit={habit} bonsaiGrowth={growth} hanaAlert={feed.hana.alert}
          onPickAgent={goDesk} onPickRoom={goRoom} onOpenBoard={openBoard} onOpenSettings={openSettings} follow={follow} onFollowWho={setFollowWho} onFps={onFps} onFailed={setFailed} anchors={anchors}
        />
      )}
      <div className="st-vignette" aria-hidden />

      {/* name labels that follow each person, also when they walk */}
      <div className="st-anchors">
        {AGENTS.map((a) => (
          <div key={a.id} ref={(el) => void (anchors.current[a.id] = el)} className={`st-anchor ${nav.kind === "desk" && (a.id !== focus || showPanel) ? "st-anchor-off" : ""} ${focus && a.id !== focus ? "st-anchor-small" : ""}`}>
            <button
              type="button"
              className={`st-plate ${focus === a.id ? "st-plate-on" : ""}`}
              style={{ ["--accent" as string]: a.color }}
              onClick={() => goDesk(a.id)}
              aria-label={`${a.name}, ${a.role}, in the ${ROOM_BY_ID[a.id].title.toLowerCase()}. ${feed.says[a.id]}. Open their panel.`}
            >
              <Portrait id={a.id} size={28} />
              <span className="st-plate-text">
                <span className="st-plate-name">{a.name}</span>
                <span className="st-plate-says">
                  <span className={`st-dot st-dot-${dot(a.id)}`} aria-hidden />
                  {feed.says[a.id]}
                </span>
              </span>
            </button>
          </div>
        ))}
      </div>

      {/* slim top bar: live or sample, the job in focus, its cost, Hana's status, the time in the office */}
      <header className="st-top">
        <div className="st-brand">
          <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden>
            <path d="M16 4.5 A11.5 11.5 0 1 0 27.2 13.4" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
            <circle cx="25" cy="8" r="2.6" fill="#e27a98" />
          </svg>
          <span className="st-brand-name">AI Office</span>
          <span className="st-switch" role="group" aria-label="Which data the office shows">
            <button type="button" className={mode === "live" ? "st-switch-on" : ""} aria-pressed={mode === "live"} onClick={() => { setMode("live"); setReplay(null); }} title="Your real jobs, read from the office. Nothing is changed.">
              Live
            </button>
            <button type="button" className={mode === "sample" ? "st-switch-on" : ""} aria-pressed={mode === "sample"} onClick={() => setMode("sample")} title="Made-up data, to look around without running a job.">
              Sample
            </button>
          </span>
        </div>
        <div className="st-top-mid">
          <button type="button" className="st-pill st-pill-btn st-pill-job" onClick={openBoard} title="Open the jobs board: every job, and “New job” (J)" aria-label={`Job in focus: ${feed.job?.title ?? "none"}. Open the jobs board.`}>
            <span className="st-pill-k">Job</span> <span className="st-pill-title">{feed.job?.title ?? (mode === "live" && (newJob || jobId) ? "New job" : "None yet")}</span>
          </button>
          {mode === "live" && (
            <button type="button" className="st-pill st-pill-btn st-pill-cta" onClick={startNewJob} title="Tell Maya what a client needs. Your first message starts the job.">
              New job
            </button>
          )}
          {feed.job && (
            <span className="st-pill">
              <span className="st-pill-k">Cost so far</span> ${feed.job.cost.toFixed(2)} <span className="st-pill-dim st-pill-cap">of ${feed.job.cap.toFixed(2)}</span>
            </span>
          )}
          {feed.job && (
            <span className="st-pill">
              <span className="st-pill-k">Stage</span> {feed.job.stageLabel}
              {feed.job.paused ? " · paused" : ""}
            </span>
          )}
          <button type="button" className="st-pill st-pill-btn" onClick={() => goDesk("hana")}>
            <span className={`st-dot st-dot-${feed.hana.alert === "red" ? "bad" : feed.hana.alert === "amber" ? "busy" : "ok"}`} aria-hidden /> {HANA_SHORT(feed.hana)}
          </button>
          {feed.job && (
            <span className="st-pill st-pill-client">
              <span className="st-pill-k">Client</span> <span className="st-pill-title">{feed.job.client}</span>
            </span>
          )}
          {mode === "live" && !feed.job && (
            <button type="button" className="st-pill st-pill-btn" onClick={() => playSampleJob()}>
              Play the sample job
            </button>
          )}
        </div>
        <div className="st-top-end">
          <button type="button" className={`st-pill st-pill-btn st-follow ${follow ? "st-follow-on" : ""}`} onClick={toggleFollow} aria-pressed={follow} title={follow ? "The camera is following the job folder. Click to stop (F)." : "Let the camera follow whoever has the job folder (F). Looking only: nothing is changed."}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
              <circle cx="12" cy="12" r="3.2" />
              <path d="M12 3v3M12 18v3M3 12h3M18 12h3" />
            </svg>
            Follow the job
          </button>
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
          <button type="button" className="st-icon-btn st-round" onClick={openSettings} aria-label="Settings: office view, keys, n8n, examples, models" title="Settings (Sam's cabinet)">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <circle cx="12" cy="12" r="3" />
              <path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8" />
            </svg>
          </button>
          <Link href="/?view=2d" className="st-btn st-btn-quiet" title="The classic 2D office: the same jobs, lighter on the computer">
            2D office
          </Link>
        </div>
      </header>

      {/* where am I, and the way back */}
      <nav className="st-cam" aria-label="Camera">
        <button type="button" className={`st-btn ${nav.kind === "overview" && !customCam && !follow ? "st-btn-on" : ""}`} onClick={goOverview}>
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
        {follow && (
          <span className="st-hint st-cam-hint st-follow-hint" role="status">
            {followWho ? `Following the job · ${AGENT_BY_ID[followWho].name}` : "Follow the job is on · no job is moving yet"}
          </span>
        )}
        {replayNow ? (
          <span className="st-hint st-cam-hint st-replay">
            Sample job · {replayNow.finished ? "finished" : `${replayNow.job?.stageLabel}`}
            <button type="button" className="st-link" onClick={() => playSampleJob()}>
              Restart
            </button>
            <button type="button" className="st-link" onClick={() => { setReplay(null); setMoment("quiet"); }}>
              Stop
            </button>
          </span>
        ) : follow ? null : (
          <span className="st-hint st-cam-hint">Drag to look around · scroll to zoom · click a room or a person</span>
        )}
      </nav>

      {/* the team, in the order a job visits them */}
      <nav className="st-dock" aria-label="Rooms">
        {ORDER.map((id) => (
          <button key={id} type="button" className={`st-dock-btn ${focus === id ? "st-dock-on" : ""}`} style={{ ["--accent" as string]: AGENT_BY_ID[id].color }} onClick={() => (focus === id && nav.kind === "room" ? goDesk(id) : goRoom(id))} aria-label={`Go to ${AGENT_BY_ID[id].name} in the ${ROOM_BY_ID[id].title.toLowerCase()}. ${feed.says[id]}.`} aria-current={focus === id ? "location" : undefined}>
            <Portrait id={id} size={34} />
            <span className={`st-dock-dot st-dot st-dot-${dot(id)}`} aria-hidden />
            {feed.holder === id && <span className="st-dock-folder" aria-hidden />}
            <span className="st-dock-tip">
              {AGENT_BY_ID[id].name} · {feed.says[id]}
            </span>
          </button>
        ))}
      </nav>

      {/* tools to try things out */}
      <aside className={`st-tools st-card ${toolsOpen ? "" : "st-tools-closed"}`} aria-label="Preview tools">
        <button type="button" className="st-tools-toggle" onClick={() => setToolsOpen((o) => !o)} aria-expanded={toolsOpen}>
          <span className="st-section">Preview tools</span>
          <span className="st-caption">
            <span ref={fpsText} /> {toolsOpen ? "▾" : "▸"}
          </span>
        </button>
        {toolsOpen && (
          <div className="st-tools-body">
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
              <span>The sample job (made-up data, no cost)</span>
              <div className="st-row">
                <button type="button" className={`st-chip ${replayNow ? "" : "st-chip-primary"}`} onClick={() => playSampleJob()}>
                  {replayNow ? "Restart the sample job" : "Play the sample job"}
                </button>
                {replayNow && !replayNow.finished && (
                  <button type="button" className="st-chip" onClick={() => setReplay((r) => (r ? { ...r, seconds: r.seconds + 12 } : r))}>
                    Skip ahead
                  </button>
                )}
              </div>
              {replayNow && <p className="st-caption">Step {replayNow.step + 1} of 12: {replayNow.job?.stageLabel}. About 5 minutes in all.</p>}
            </div>
            <div className="st-field">
              <span>Sample moments</span>
              <div className="st-row">
                {MOMENTS.map((k) => (
                  <button key={k} type="button" className={`st-chip ${mode === "sample" && !replay && moment === k ? "st-chip-primary" : ""}`} onClick={() => showSample(k)}>
                    {MOMENT_LABEL[k]}
                  </button>
                ))}
              </div>
            </div>
            {mode === "sample" && focus && (
              <>
                <div className="st-row">
                  <button type="button" className="st-chip" onClick={() => { setMoodPick((cur) => ({ ...cur, [focus]: "idle" })); setHabit((h) => ({ id: focus, kind: "sip", n: (h?.n ?? 0) + 1 })); }}>
                    {focusName} sips tea
                  </button>
                  <button type="button" className="st-chip" onClick={() => { setMoodPick((cur) => ({ ...cur, [focus]: "idle" })); setHabit((h) => ({ id: focus, kind: "water", n: (h?.n ?? 0) + 1 })); }}>
                    {focusName} waters the plant
                  </button>
                </div>
                <div className="st-field">
                  <span>{focusName} is…</span>
                  <div className="st-row">
                    {MOOD_LABEL.map(([id, label]) => (
                      <button key={id} type="button" className={`st-chip ${feed.moods[focus] === id ? "st-chip-primary" : ""}`} onClick={() => setMoodPick((cur) => ({ ...cur, [focus]: id }))}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
            {mode === "sample" && (
              <>
                <div className="st-field">
                  <span>Hana&apos;s workshop light</span>
                  <div className="st-row">
                    {(["clear", "amber", "red"] as HanaAlert[]).map((k) => (
                      <button key={k} type="button" className={`st-chip ${feed.hana.alert === k ? "st-chip-primary" : ""}`} onClick={() => setHanaPick(k)}>
                        {k === "clear" ? "All clear" : k === "amber" ? "Warning" : "Problem"}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="st-field">
                  <span>
                    Reception bonsai <b>{Math.round(growth * 20)} finished jobs</b>
                  </span>
                  <input type="range" min={0} max={1} step={0.05} value={growth} onChange={(e) => setGrowthPick(Number(e.target.value))} />
                </label>
              </>
            )}
            {mode === "live" && <p className="st-caption">Live shows your real jobs and changes nothing. Moods, Hana&apos;s light and the bonsai can only be set by hand in Sample.</p>}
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
        <div ref={panel} className={`st-panel ${panelWide ? "st-panel-wide" : ""}`}>
          <AgentCard
            key={`${focus}:${mode}`}
            agent={focus}
            mood={feed.moods[focus]}
            says={feed.says[focus]}
            hasWork={feed.hasWork.includes(focus)}
            real={realWork}
            now={now.getTime()}
            chatEmpty={chatEmpty}
            startTab={startTab}
            showTab={showTab}
            wide={panelWide}
            onWide={setPanelWide}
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
            <Link href="/?view=2d" className="st-btn st-btn-primary" onClick={() => markSlowThisSession()}>
              Open the 2D office
            </Link>
            <button type="button" className="st-btn" onClick={() => setSlow("dismissed")}>
              Stay here
            </button>
          </div>
          <p className="st-caption">To let the office decide by itself next time, choose “Automatic” under Settings, Office view.</p>
        </div>
      )}
      {slow === "switching" && (
        <div className="st-slow st-card" role="alert">
          <strong>The 3D office is running slowly on this computer.</strong>
          <p className="st-caption">Opening the 2D office, as chosen in Settings (“Automatic”). Your jobs are the same there.</p>
          <button type="button" className="st-btn" onClick={() => setSlow("dismissed")}>
            Stay in the 3D office
          </button>
        </div>
      )}

      {/* low in the middle, above the row of faces: short messages, and what the job needs from you */}
      <div className="st-low">
        <div className="st-toasts" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`st-toast st-toast-${t.kind}`}>
              {t.message}
            </div>
          ))}
        </div>
        {barJob && !intro && <JobBar key={barJob.id} job={barJob} live={liveNow} liveMessage={liveMessage} panelAgent={showPanel ? focus : null} onChanged={onChanged} onOpenAgent={openAgentTab} onConfirm={setConfirm} />}
      </div>

      {paletteOpen && <CommandPalette items={paletteItems} onClose={() => setPaletteOpen(false)} />}
      {boardOpen && <JobsBoardDialog rows={board} sample={mode === "sample"} onPick={focusJob} onNew={startNewJob} onClose={() => setBoardOpen(false)} />}
      {settingsOpen && <SettingsDialog info={settings} onClose={() => setSettingsOpen(false)} />}
      {helpOpen && <HelpPanel onClose={() => setHelpOpen(false)} />}
      {confirm && <ConfirmDialog ask={confirm} onClose={() => setConfirm(null)} />}
    </div>
  );
}
