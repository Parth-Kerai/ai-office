/**
 * Time and season for the 3D office. Pure functions (no browser, no three.js), so they are unit-tested.
 *
 * - The light follows the real sun over Sydney: its height in the sky is worked out from the date and
 *   time, so dawn, sunset and the length of the day move through the year by themselves.
 * - The season follows Japan's calendar (not Sydney's): spring March-May, summer June-August,
 *   autumn September-November, winter December-February.
 */

export const SYDNEY = { lat: -33.87, lon: 151.21, zone: "Australia/Sydney" } as const;
const JAPAN_ZONE = "Asia/Tokyo";

const RAD = Math.PI / 180;
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

// ---------- clock ----------

function zoneParts(date: Date, timeZone: string): Record<string, number> {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(date);
  const out: Record<string, number> = {};
  for (const p of parts) if (p.type !== "literal") out[p.type] = Number(p.value);
  return out;
}

/** The time of day in Sydney, in hours (14.5 = half past two in the afternoon). */
export function sydneyHour(date: Date): number {
  const p = zoneParts(date, SYDNEY.zone);
  return p.hour + p.minute / 60 + p.second / 3600;
}

/** The same Sydney day as `base`, at another time of day. Used by the preview's time slider. */
export function sydneyDateAt(base: Date, hour: number): Date {
  return new Date(base.getTime() + (hour - sydneyHour(base)) * 3_600_000);
}

/** "2:35 pm" in Sydney. */
export function sydneyTimeLabel(date: Date): string {
  return new Intl.DateTimeFormat("en-AU", { timeZone: SYDNEY.zone, hour: "numeric", minute: "2-digit", hour12: true }).format(date).toLowerCase();
}

// ---------- the sun over Sydney ----------

export interface SunPosition {
  /** Height above the horizon in degrees. Below zero the sun is down. */
  elevation: number;
  /** Degrees from solar noon: negative in the morning, positive in the afternoon. */
  hourAngle: number;
}

export function sunOverSydney(date: Date): SunPosition {
  const start = Date.UTC(date.getUTCFullYear(), 0, 1);
  const dayOfYear = (date.getTime() - start) / 86_400_000 + 1;
  const declination = -23.44 * Math.cos(((2 * Math.PI) / 365) * (dayOfYear + 10));
  const b = ((2 * Math.PI) / 364) * (dayOfYear - 81);
  const equationOfTime = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b); // minutes
  const utcHours = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
  const solarTime = (((utcHours + SYDNEY.lon / 15 + equationOfTime / 60) % 24) + 24) % 24;
  const hourAngle = 15 * (solarTime - 12);
  const sinElevation =
    Math.sin(SYDNEY.lat * RAD) * Math.sin(declination * RAD) +
    Math.cos(SYDNEY.lat * RAD) * Math.cos(declination * RAD) * Math.cos(hourAngle * RAD);
  return { elevation: Math.asin(Math.max(-1, Math.min(1, sinElevation))) / RAD, hourAngle };
}

// ---------- light for a sun position ----------

export type DayPhase = "night" | "dawn" | "day" | "sunset";

export interface Daylight {
  phase: DayPhase;
  /** Sky colour overhead and at the horizon. */
  skyTop: string;
  skyHorizon: string;
  /** The main light: the sun by day, the moon by night. */
  keyColor: string;
  keyIntensity: number;
  /** Soft light from everywhere. */
  fillSky: string;
  fillGround: string;
  fillIntensity: number;
  /** 0 = lanterns, desk lamps and LED strips off; 1 = fully lit. */
  lamps: number;
  /** 0 = no stars; 1 = a full night sky. */
  stars: number;
  /** 0 = day; 1 = night (the key light is the moon). */
  night: number;
}

interface Key {
  at: number; // sun elevation in degrees
  skyTop: string; skyHorizon: string; keyColor: string; keyIntensity: number;
  fillSky: string; fillGround: string; fillIntensity: number; lamps: number; stars: number; night: number;
}

// Morning light is soft and pink; evening light is warm and golden. Night and full day are shared.
const NIGHT: Key = { at: -14, skyTop: "#070b1f", skyHorizon: "#1a2247", keyColor: "#a9bcff", keyIntensity: 0.55, fillSky: "#3b4a86", fillGround: "#1c1a2a", fillIntensity: 0.42, lamps: 1, stars: 1, night: 1 };
const DAY: Key = { at: 26, skyTop: "#4f9be6", skyHorizon: "#d7ecfa", keyColor: "#fff3de", keyIntensity: 2.7, fillSky: "#f3f8ff", fillGround: "#cdb48e", fillIntensity: 1.05, lamps: 0, stars: 0, night: 0 };
const MORNING: Key[] = [
  NIGHT,
  { at: -6, skyTop: "#27336b", skyHorizon: "#8f6f96", keyColor: "#c3c3ff", keyIntensity: 0.5, fillSky: "#6d6fa8", fillGround: "#3a3040", fillIntensity: 0.55, lamps: 0.85, stars: 0.5, night: 0.8 },
  { at: 0, skyTop: "#5d7fc4", skyHorizon: "#ffc7b0", keyColor: "#ffc9b0", keyIntensity: 1.0, fillSky: "#c9c4e6", fillGround: "#8a6f66", fillIntensity: 0.75, lamps: 0.45, stars: 0.08, night: 0.15 },
  { at: 9, skyTop: "#79aee8", skyHorizon: "#ffe6d2", keyColor: "#ffe6cf", keyIntensity: 1.9, fillSky: "#e9eefc", fillGround: "#bda58a", fillIntensity: 0.95, lamps: 0.1, stars: 0, night: 0 },
  DAY,
];
const EVENING: Key[] = [
  NIGHT,
  { at: -6, skyTop: "#1d2558", skyHorizon: "#7a4a6e", keyColor: "#b9b4f5", keyIntensity: 0.5, fillSky: "#5a5596", fillGround: "#3a2a36", fillIntensity: 0.52, lamps: 0.95, stars: 0.55, night: 0.8 },
  { at: 0, skyTop: "#4a5fa8", skyHorizon: "#ff9a62", keyColor: "#ff9d5c", keyIntensity: 1.25, fillSky: "#d9b9c9", fillGround: "#94684a", fillIntensity: 0.72, lamps: 0.6, stars: 0.1, night: 0.15 },
  { at: 9, skyTop: "#6f9fe0", skyHorizon: "#ffd49a", keyColor: "#ffc98a", keyIntensity: 2.2, fillSky: "#f6e6d2", fillGround: "#c9a274", fillIntensity: 0.92, lamps: 0.18, stars: 0, night: 0 },
  DAY,
];

/** Blends two "#rrggbb" colours: t = 0 gives a, t = 1 gives b. */
export function mixHex(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  let out = 0;
  for (const shift of [16, 8, 0]) {
    const ca = (pa >> shift) & 255;
    const cb = (pb >> shift) & 255;
    out |= Math.round(ca + (cb - ca) * t) << shift;
  }
  return "#" + out.toString(16).padStart(6, "0");
}
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export function daylightFor(sun: SunPosition): Daylight {
  const keys = sun.hourAngle < 0 ? MORNING : EVENING;
  let lo = keys[0];
  let hi = keys[keys.length - 1];
  for (let i = 0; i < keys.length - 1; i++) {
    if (sun.elevation >= keys[i].at && sun.elevation <= keys[i + 1].at) { lo = keys[i]; hi = keys[i + 1]; break; }
  }
  if (sun.elevation <= keys[0].at) hi = lo;
  if (sun.elevation >= keys[keys.length - 1].at) lo = hi;
  const span = hi.at - lo.at;
  const raw = span === 0 ? 0 : clamp01((sun.elevation - lo.at) / span);
  const t = raw * raw * (3 - 2 * raw); // ease, so the light never changes in a visible step
  const phase: DayPhase = sun.elevation < -6 ? "night" : sun.elevation < 9 ? (sun.hourAngle < 0 ? "dawn" : "sunset") : "day";
  return {
    phase,
    skyTop: mixHex(lo.skyTop, hi.skyTop, t), skyHorizon: mixHex(lo.skyHorizon, hi.skyHorizon, t),
    keyColor: mixHex(lo.keyColor, hi.keyColor, t), keyIntensity: mix(lo.keyIntensity, hi.keyIntensity, t),
    fillSky: mixHex(lo.fillSky, hi.fillSky, t), fillGround: mixHex(lo.fillGround, hi.fillGround, t), fillIntensity: mix(lo.fillIntensity, hi.fillIntensity, t),
    lamps: mix(lo.lamps, hi.lamps, t), stars: mix(lo.stars, hi.stars, t), night: mix(lo.night, hi.night, t),
  };
}

/**
 * Where the main light comes from in the scene, as a unit vector (x right, y up, z towards the viewer).
 * The sun rises on the right, passes overhead a little to the front, and sets on the left, where the
 * entrance is. At night the moon stands high at the back left. The two are blended at twilight.
 */
export function keyLightDirection(sun: SunPosition, night: number): [number, number, number] {
  const e = Math.max(sun.elevation, 7) * RAD; // never flatter than 7 degrees: long shadows, not endless ones
  const h = Math.max(-100, Math.min(100, sun.hourAngle)) * RAD;
  const sunDir: [number, number, number] = [-Math.sin(h) * Math.cos(e), Math.sin(e), 0.42 * Math.cos(e) + 0.22];
  const moonDir: [number, number, number] = [-0.5, 0.72, -0.35];
  const v = sunDir.map((s, i) => mix(s, moonDir[i], clamp01(night))) as [number, number, number];
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

/** Where the sun's disc is drawn in the sky (same path as its light, without the clamp). */
export function sunDiscDirection(sun: SunPosition): [number, number, number] {
  const e = sun.elevation * RAD;
  const h = sun.hourAngle * RAD;
  const v: [number, number, number] = [-Math.sin(h) * Math.cos(e), Math.sin(e), -0.55 * Math.cos(e) * Math.abs(Math.cos(h)) - 0.15];
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

// ---------- seasons, the Japanese way ----------

export const SEASONS = ["spring", "summer", "autumn", "winter"] as const;
export type Season = (typeof SEASONS)[number];

export interface SeasonNow {
  season: Season;
  /** 0 on the season's first day, close to 1 on its last. Decorations change gradually with it. */
  progress: number;
}

const SEASON_OF_MONTH: Season[] = ["winter", "winter", "spring", "spring", "spring", "summer", "summer", "summer", "autumn", "autumn", "autumn", "winter"];
const SEASON_START_MONTH: Record<Season, number> = { spring: 3, summer: 6, autumn: 9, winter: 12 };

export function japanSeason(date: Date): SeasonNow {
  const p = zoneParts(date, JAPAN_ZONE);
  const season = SEASON_OF_MONTH[p.month - 1];
  const startMonth = SEASON_START_MONTH[season];
  const startYear = season === "winter" && p.month <= 2 ? p.year - 1 : p.year;
  const start = Date.UTC(startYear, startMonth - 1, 1);
  const end = Date.UTC(startYear, startMonth + 2, 1);
  const today = Date.UTC(p.year, p.month - 1, p.day);
  return { season, progress: clamp01((today - start) / (end - start)) };
}

export interface SeasonLook {
  /** Leaves of the garden maple and cherry: two colours that are mixed across the tree. */
  canopyA: string;
  canopyB: string;
  /** 0 = bare branches; 1 = a full canopy. */
  canopyFullness: number;
  /** What drifts through the air, and how much of it (0-1). */
  drift: "petals" | "leaves" | "snow" | "none";
  driftAmount: number;
  driftColors: string[];
  /** 0-1: snow lying on the garden, roofs and branches. */
  snow: number;
  /** 0-1: how warmly people are dressed (0 = light summer layers, 1 = winter layers). */
  warmClothes: number;
  /** Small seasonal decorations. */
  windChime: boolean;
  camellia: boolean;
  kotatsu: boolean;
}

/** A bump that is 0 at both ends of the season and 1 around `peak` (0-1). */
const bump = (p: number, peak: number, width: number) => clamp01(1 - Math.abs(p - peak) / width);

export function seasonLook({ season, progress: p }: SeasonNow): SeasonLook {
  switch (season) {
    case "spring": {
      // Buds, then full bloom around the middle of the season, then fresh green leaves.
      const bloom = bump(p, 0.38, 0.45);
      return {
        canopyA: mixHex("#9cc46a", "#f7b6c8", bloom), canopyB: mixHex("#7fb054", "#fbd3dd", bloom),
        canopyFullness: mix(0.55, 1, clamp01(p * 3)),
        drift: "petals", driftAmount: 0.25 + 0.75 * bloom, driftColors: ["#fbd3dd", "#f7b6c8", "#ffffff"],
        snow: 0, warmClothes: mix(0.55, 0.25, p), windChime: false, camellia: false, kotatsu: false,
      };
    }
    case "summer":
      return {
        canopyA: mixHex("#5f9a48", "#2f7a3a", clamp01(p * 2)), canopyB: mixHex("#7fb054", "#3f8f45", clamp01(p * 2)),
        canopyFullness: 1, drift: "none", driftAmount: 0, driftColors: [],
        snow: 0, warmClothes: mix(0.2, 0, bump(p, 0.5, 0.5)), windChime: true, camellia: false, kotatsu: false,
      };
    case "autumn": {
      // Green turns gold, then red; the leaves fall more and more towards the end.
      const turn = clamp01(p * 1.6);
      return {
        canopyA: mixHex(mixHex("#4f8f45", "#e0a030", clamp01(turn * 2)), "#c8402a", clamp01(turn * 2 - 1)),
        canopyB: mixHex(mixHex("#6aa04a", "#f0c040", clamp01(turn * 2)), "#e8762c", clamp01(turn * 2 - 1)),
        canopyFullness: mix(1, 0.6, clamp01((p - 0.6) / 0.4)),
        drift: "leaves", driftAmount: 0.2 + 0.8 * turn, driftColors: ["#c8402a", "#e8762c", "#f0c040"],
        snow: 0, warmClothes: mix(0.3, 0.75, p), windChime: false, camellia: false, kotatsu: false,
      };
    }
    case "winter": {
      const deep = bump(p, 0.5, 0.6);
      return {
        canopyA: "#8a6a55", canopyB: "#7a5c4a", canopyFullness: 0.08,
        drift: "snow", driftAmount: 0.35 + 0.65 * deep, driftColors: ["#ffffff", "#eef4ff"],
        snow: 0.35 + 0.65 * deep, warmClothes: 1, windChime: false, camellia: true, kotatsu: true,
      };
    }
  }
}

/** "Late autumn", "Mid spring"... for labels. */
export function seasonLabel({ season, progress }: SeasonNow): string {
  const part = progress < 1 / 3 ? "Early" : progress < 2 / 3 ? "Mid" : "Late";
  return `${part} ${season}`;
}
