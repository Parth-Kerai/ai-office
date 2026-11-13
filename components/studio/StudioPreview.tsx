"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { SEASONS, daylightFor, japanSeason, seasonLook, sunOverSydney, sydneyDateAt, type Season, type SeasonNow } from "@/lib/studio/clock";
import type { StudioEnv } from "./env";
import { MAYA_LOOK, type Mood } from "./PaperPerson";
import type { CameraSpot, StudioView } from "./StudioScene";

const StudioScene = dynamic(() => import("./StudioScene"), { ssr: false });

const MOODS: Mood[] = ["idle", "working", "done", "problem"];

/** Preview settings can come from the address, so a view can be opened (and photographed) directly. */
function readParams() {
  const q = new URLSearchParams(window.location.search);
  const num = (key: string) => (q.has(key) && !Number.isNaN(Number(q.get(key))) ? Number(q.get(key)) : null);
  const season = q.get("season");
  const mood = q.get("mood");
  const view = q.get("view");
  return {
    hour: num("time"),
    season: SEASONS.includes(season as Season) ? (season as Season) : null,
    progress: num("progress"),
    mood: MOODS.includes(mood as Mood) ? (mood as Mood) : null,
    view: view === "maya" || view === "room" ? (view as StudioView) : null,
    growth: num("growth"),
    still: q.has("still"),
    cam: (() => {
      const n = (q.get("cam") ?? "").split(",").map(Number);
      return n.length === 6 && n.every((v) => !Number.isNaN(v)) ? { pos: [n[0], n[1], n[2]] as [number, number, number], target: [n[3], n[4], n[5]] as [number, number, number] } : null;
    })(),
  };
}

export function StudioPreview() {
  const [now, setNow] = useState<Date | null>(null);
  const [hour, setHour] = useState<number | null>(null);
  const [seasonPick, setSeasonPick] = useState<SeasonNow | null>(null);
  const [mood, setMood] = useState<Mood>("idle");
  const [view, setView] = useState<StudioView>("room");
  const [growth, setGrowth] = useState(0.5);
  const [reduced, setReduced] = useState(false);
  const [attention, setAttention] = useState(0);
  const [fps, setFps] = useState<number | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [customCam, setCustomCam] = useState<CameraSpot | null>(null);
  const anchors = useRef<Record<string, HTMLElement | null>>({});

  useEffect(() => {
    const p = readParams();
    setNow(new Date());
    if (p.hour !== null) setHour(p.hour);
    if (p.season) setSeasonPick({ season: p.season, progress: p.progress ?? 0.5 });
    if (p.mood) setMood(p.mood);
    if (p.view) setView(p.view);
    if (p.growth !== null) setGrowth(p.growth);
    if (p.cam) setCustomCam(p.cam);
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

  const env = useMemo<StudioEnv | null>(() => {
    if (!now) return null;
    const when = hour === null ? now : sydneyDateAt(now, hour);
    const sun = sunOverSydney(when);
    const season = seasonPick ?? japanSeason(now);
    return { sun, light: daylightFor(sun), season, look: seasonLook(season), still: reduced };
  }, [now, hour, seasonPick, reduced]);

  if (!env) return <div className="studio-root" />;
  return (
    <div className="studio-root" data-fps={fps ?? ""} data-failed={failed ?? ""}>
      <StudioScene
        env={env}
        view={view}
        resetSignal={0}
        shiftPx={0}
        customCam={customCam}
        maya={{ look: MAYA_LOOK, mood, accent: MAYA_LOOK.top, attention }}
        bonsaiGrowth={growth}
        onPickMaya={() => setAttention((n) => n + 1)}
        onFps={setFps}
        onFailed={setFailed}
        anchors={anchors}
      />
    </div>
  );
}
