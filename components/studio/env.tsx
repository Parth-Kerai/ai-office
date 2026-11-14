"use client";

import { createContext, useContext } from "react";
import type { Daylight, SeasonLook, SeasonNow, SunPosition } from "@/lib/studio/clock";

/** What the whole scene reads: the light right now, the season, and whether to hold still. */
export interface StudioEnv {
  sun: SunPosition;
  light: Daylight;
  season: SeasonNow;
  look: SeasonLook;
  /** The owner asked the computer for less motion: no drifting, swaying or camera flights. */
  still: boolean;
}

const EnvContext = createContext<StudioEnv | null>(null);
export const EnvProvider = EnvContext.Provider;

/** What can be asked for by clicking something in the scene (besides people and rooms). */
export interface SceneActions {
  /** The jobs board on a wall was clicked. */
  openBoard: () => void;
  /** Sam's cabinet was clicked: settings, models and keys. */
  openSettings: () => void;
}
const ActionsContext = createContext<SceneActions>({ openBoard: () => {}, openSettings: () => {} });
export const ActionsProvider = ActionsContext.Provider;
export const useSceneActions = () => useContext(ActionsContext);

export function useEnv(): StudioEnv {
  const env = useContext(EnvContext);
  if (!env) throw new Error("useEnv must be used inside the 3D office");
  return env;
}
