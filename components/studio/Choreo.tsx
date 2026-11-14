"use client";

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import type { AgentId } from "@/config/agents";
import { HURRY_SPEED, WALK_SPEED, motionAt, partyOnRest, partyOnTake, planFetch, type FetchPlan, type Motion, type Party } from "@/lib/studio/choreo";
import { followSubject, type Tracker } from "@/lib/studio/follow";
import { folderSpot } from "@/lib/studio/paths";
import { useEnv } from "./env";
import { INK, paper } from "./paper";

/** Where each person is while away from the desk. Shared by the people, the folders and the name labels. */
export type Walkers = Record<AgentId, { m: Motion | null }>;

interface Token {
  /** Whose desk the folder lies on. */
  at: AgentId | null;
  plan: FetchPlan | null;
  t: number;
  /** The real job moved on while someone was still walking: the next one hurries. */
  behind: boolean;
  /** The walker of the current plan has picked the folder up. */
  taken: boolean;
}
const newToken = (): Token => ({ at: null, plan: null, t: 0, behind: false, taken: false });

/** A soft round glow for the folder. */
function haloTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 96;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(48, 48, 2, 48, 48, 48);
  grad.addColorStop(0, "rgba(255,214,110,1)");
  grad.addColorStop(0.3, "rgba(255,176,60,0.55)");
  grad.addColorStop(1, "rgba(255,150,30,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 96, 96);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Moves the job through the office. The job is a glowing folder: it lies on the desk of whoever has
 * the job, and when the job is handed on, the next person walks over, takes it and carries it back.
 * `holder` and `copy` come from the feed (real data or sample); this only decides how to show the change.
 * It also tells the team when to cheer for a finished job: at the moment Sam takes the folder.
 */
export function Choreographer({ jobKey, holder, copy, waiting, finished, walkers, party, tracker, onSubject }: {
  /** Changes when another job is looked at: then everything jumps into place without walking. */
  jobKey: string;
  holder: AgentId | null;
  /** Leo's copy of the folder (he writes the proposal while Priya has the original). */
  copy: AgentId | null;
  /** The holder is waiting for the owner: the folder pulses. */
  waiting: boolean;
  /** The job in focus is done. */
  finished: boolean;
  walkers: Walkers;
  party: Party;
  /** For "Follow the job": who has the folder now. Written here, read by the camera. */
  tracker: Tracker;
  /** Told when that person changes (a few times per job). */
  onSubject: (who: AgentId | null) => void;
}) {
  const { still } = useEnv();
  const main = useRef<THREE.Group>(null);
  const second = useRef<THREE.Group>(null);
  const state = useRef({ key: "", main: newToken(), copy: newToken() });
  const halo = useMemo(haloTexture, []);
  const glowMat = useMemo(() => new THREE.MeshStandardMaterial({ color: "#f2a51c", emissive: "#ff8f0a", emissiveIntensity: 0.6, roughness: 0.6 }), []);
  const paleMat = useMemo(() => new THREE.MeshStandardMaterial({ color: "#f6e7c4", emissive: "#ffe2a0", emissiveIntensity: 0.7, roughness: 0.7 }), []);
  const haloMat = useMemo(() => new THREE.SpriteMaterial({ map: halo, transparent: true, depthWrite: false, opacity: 0.8, blending: THREE.AdditiveBlending }), [halo]);
  const tmp = useMemo(() => new THREE.Vector3(), []);

  useFrame(({ clock }, dtRaw) => {
    const s = state.current;
    const dt = Math.min(dtRaw, 0.1);
    const jump = s.key !== jobKey;
    s.key = jobKey;

    const step = (token: Token, target: AgentId | null, spawnAt: AgentId | null, obj: THREE.Group | null, onTake?: (who: AgentId) => void) => {
      // A new job, no job, a first appearance, or "reduce motion": straight into place.
      if (jump || target === null || still || (token.at === null && spawnAt === null)) {
        if (token.plan) walkers[token.plan.who].m = null;
        token.plan = null;
        token.at = target;
        token.behind = false;
      } else if (token.at === null) {
        token.at = spawnAt; // the copy appears on the desk the original is leaving
      }
      if (token.plan) {
        token.t += dt;
        const m = motionAt(token.plan, token.t);
        if (target !== token.plan.who) token.behind = true;
        if (m.carrying && !token.taken) {
          token.taken = true;
          onTake?.(token.plan.who);
        }
        if (m.phase === "done") {
          walkers[token.plan.who].m = null;
          token.at = token.plan.who;
          token.plan = null;
        } else walkers[token.plan.who].m = m;
      }
      if (!token.plan && target && token.at && target !== token.at && !walkers[target].m) {
        token.plan = planFetch(target, token.at, token.behind ? HURRY_SPEED : WALK_SPEED);
        token.t = 0;
        token.behind = false;
        token.taken = false;
      }
      if (!obj) return;
      obj.visible = token.at !== null;
      if (!token.at) return;
      const carrier = token.plan ? walkers[token.plan.who].m : null;
      if (carrier?.carrying) {
        // held in both hands, in front of the chest
        const stand = carrier.stand;
        tmp.set(Math.sin(carrier.heading) * 0.27, 0.49 + 0.4 * stand + 0.3, Math.cos(carrier.heading) * 0.27);
        obj.position.set(carrier.pos[0] + tmp.x, carrier.pos[1] + tmp.y, carrier.pos[2] + tmp.z);
        obj.rotation.set(-0.5, carrier.heading, 0);
      } else {
        const spot = folderSpot(token.at);
        obj.position.set(spot[0], spot[1], spot[2]);
        obj.rotation.set(0, 0.25, 0);
      }
    };

    step(s.main, holder, null, main.current, (who) => partyOnTake(party, finished, who, holder));
    partyOnRest(party, finished, s.main.at === holder && !s.main.plan);
    const who = followSubject(s.main.plan?.who ?? null, s.main.at);
    if (who !== tracker.who) {
      tracker.who = who;
      onSubject(who);
    }
    // The copy is made on the desk the original lies on at that moment.
    step(s.copy, copy, s.main.at ?? holder, second.current);
    if (second.current && s.copy.at && !s.copy.plan && s.copy.at === s.main.at && !s.main.plan) {
      second.current.position.x += 0.3; // two folders on one desk lie side by side
    }

    // the glow breathes; it pulses when the job waits for the owner
    const pulse = still ? 0.5 : waiting ? 0.5 + 0.5 * Math.sin(clock.elapsedTime * 4.2) : 0.5 + 0.5 * Math.sin(clock.elapsedTime * 1.4);
    glowMat.emissiveIntensity = waiting ? 0.35 + 0.9 * pulse : 0.45 + 0.25 * pulse;
    haloMat.opacity = waiting ? 0.3 + 0.6 * pulse : 0.42 + 0.18 * pulse;
  });

  return (
    <>
      <group ref={main} visible={false}>
        {/* a closed gold folder with its tab, and the pages just showing at the open edge */}
        <mesh material={glowMat} castShadow>
          <boxGeometry args={[0.3, 0.03, 0.39]} />
        </mesh>
        <mesh position={[0.012, 0, 0]} material={paper(INK.paper)}>
          <boxGeometry args={[0.3, 0.014, 0.36]} />
        </mesh>
        <mesh position={[-0.165, 0, -0.1]} material={glowMat}>
          <boxGeometry args={[0.05, 0.03, 0.13]} />
        </mesh>
        <sprite scale={[1.3, 1.3, 1]} position={[0, 0.08, 0]} material={haloMat} />
      </group>
      <group ref={second} visible={false} scale={0.82}>
        <mesh material={paleMat} castShadow>
          <boxGeometry args={[0.25, 0.018, 0.33]} />
        </mesh>
        <mesh position={[0.1, 0.004, -0.12]} material={paleMat}>
          <boxGeometry args={[0.09, 0.018, 0.07]} />
        </mesh>
      </group>
    </>
  );
}
