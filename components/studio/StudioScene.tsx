"use client";

import { OrbitControls, PerspectiveCamera } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Component, memo, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { AGENTS, type AgentId } from "@/config/agents";
import { OVERVIEW, ROOM_BY_ID, introAt, labelOf, seatOf, type CameraSpot } from "@/lib/studio/building";
import { newParty, partyOnJob, type Party } from "@/lib/studio/choreo";
import { followOffset, followSpot, followTime, newTracker, smoothDamp, type Tracker } from "@/lib/studio/follow";
import type { SceneFeed } from "@/lib/studio/live";
import { CAST } from "@/lib/studio/cast";
import { keyLightDirection } from "@/lib/studio/clock";
import { Building } from "./Building";
import { Choreographer, type Walkers } from "./Choreo";
import { ActionsProvider, EnvProvider, useEnv, type SceneActions, type StudioEnv } from "./env";
import { Garden } from "./Garden";
import { drawLiveScreens } from "./liveScreens";
import { INK, driveGlow } from "./paper";
import { PaperPerson, type Mood } from "./PaperPerson";
import type { HanaAlert } from "./rooms";
import { Sky } from "./Sky";

const INTRO_SECONDS = 9;
const ACCENTS = Object.fromEntries(AGENTS.map((a) => [a.id, a.color])) as Record<AgentId, string>;

/** One flight of the camera. A "follow" flight ends at a person, who may be walking meanwhile. */
interface Flight { fromPos: THREE.Vector3; fromTarget: THREE.Vector3; toPos: THREE.Vector3; toTarget: THREE.Vector3; t: number; seconds: number; follow: boolean }

function CameraRig({ spot, flightKey, shiftPx, intro, onIntroDone, follow, tracker, walkers }: {
  spot: CameraSpot; flightKey: string; shiftPx: number; intro: boolean; onIntroDone: () => void;
  /** "Follow the job": stay with whoever has the folder (see `lib/studio/follow.ts`). */
  follow: boolean; tracker: Tracker; walkers: Walkers;
}) {
  const { still } = useEnv();
  const controls = useRef<OrbitControlsImpl>(null);
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const size = useThree((s) => s.size);
  const flight = useRef<Flight | null>(null);
  // Following: `locked` once the camera has reached the person; from then on it moves by as much as they move,
  // so the angle and zoom the viewer chose by dragging are kept.
  const fo = useRef({ locked: false, vel: [0, 0, 0], off: [0, 0, 0], offVel: [0, 0, 0] });
  const tmp = useMemo(() => ({ t: new THREE.Vector3(), d: new THREE.Vector3() }), []);
  /** Where the person with the job is now, and how far they have stood up. */
  const subject = (): { p: [number, number, number]; stand: number } | null => {
    const who = tracker.who;
    if (!who) return null;
    const m = walkers[who].m;
    return m ? { p: m.pos, stand: m.stand } : { p: seatOf(who), stand: 0 };
  };
  const first = useRef(true);
  const introT = useRef(0);
  const done = useRef(onIntroDone);
  done.current = onIntroDone;

  // A panel covers part of the screen: slide the picture so the scene stays centred in the free part.
  useEffect(() => {
    if (shiftPx > 0) camera.setViewOffset(size.width, size.height, shiftPx / 2, 0, size.width, size.height);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
  }, [camera, size.width, size.height, shiftPx]);

  useEffect(() => {
    const c = controls.current;
    if (!c || intro) return;
    fo.current.locked = false;
    if (follow && tracker.who) {
      // The frame loop flies to the person. (With nobody to follow yet, the camera goes to the whole floor below.)
      first.current = false;
      flight.current = null;
      return;
    }
    if (first.current || still) {
      first.current = false;
      flight.current = null;
      camera.position.set(...spot.pos);
      c.target.set(...spot.target);
      c.update();
      return;
    }
    const toPos = new THREE.Vector3(...spot.pos);
    // longer trips take a little longer, so the flight never feels like a jump
    const seconds = THREE.MathUtils.clamp(0.9 + camera.position.distanceTo(toPos) / 22, 1.1, 2.4);
    flight.current = { fromPos: camera.position.clone(), fromTarget: c.target.clone(), toPos, toTarget: new THREE.Vector3(...spot.target), t: 0, seconds, follow: false };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flightKey, still, camera, intro, follow]);

  useFrame((_, dt) => {
    const c = controls.current;
    if (!c) return;
    if (intro) {
      // the opening glide: through the gate, past the koi pond, into the reception
      first.current = false;
      introT.current = Math.min(1, introT.current + Math.min(dt, 0.05) / INTRO_SECONDS);
      const at = introAt(introT.current);
      camera.position.set(...at.pos);
      c.target.set(...at.target);
      c.update();
      if (introT.current >= 1) done.current();
      return;
    }
    const sub = follow ? subject() : null;
    if (sub) {
      const st = fo.current;
      const view = followSpot([sub.p[0], sub.p[1] + 0.2 * sub.stand, sub.p[2]]);
      if (!st.locked && still) {
        // "reduce motion": no flight, straight to the person
        camera.position.set(...view.pos);
        c.target.set(...view.target);
        c.update();
        fo.current = { locked: true, vel: [0, 0, 0], off: followOffset(sub.p), offVel: [0, 0, 0] };
      } else if (!st.locked && !flight.current) {
        const toPos = new THREE.Vector3(...view.pos);
        const seconds = THREE.MathUtils.clamp(0.9 + camera.position.distanceTo(toPos) / 22, 1.1, 2.4);
        flight.current = { fromPos: camera.position.clone(), fromTarget: c.target.clone(), toPos, toTarget: new THREE.Vector3(...view.target), t: 0, seconds, follow: true };
      } else if (flight.current?.follow) {
        // the person may be walking while the camera flies over: aim at where they are now
        flight.current.toPos.set(...view.pos);
        flight.current.toTarget.set(...view.target);
      } else if (st.locked) {
        const step = Math.min(dt, 0.1);
        const want = view.target;
        const off = followOffset(sub.p);
        const time = still ? 0.0001 : followTime(tmp.t.set(...want).distanceTo(c.target));
        const cur = [c.target.x, c.target.y, c.target.z];
        for (let k = 0; k < 3; k++) {
          const [n, v] = smoothDamp(cur[k], want[k], st.vel[k], time, step);
          const [o, ov] = smoothDamp(st.off[k], off[k], st.offVel[k], still ? 0.0001 : 0.9, step);
          tmp.d.setComponent(k, n - cur[k] + (o - st.off[k]));
          cur[k] = n;
          st.vel[k] = v;
          st.off[k] = o;
          st.offVel[k] = ov;
        }
        c.target.set(cur[0], cur[1], cur[2]);
        camera.position.add(tmp.d);
        c.update();
        return;
      }
    }
    const f = flight.current;
    if (!f) return;
    f.t = Math.min(1, f.t + dt / f.seconds);
    const e = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (-2 * f.t + 2) ** 3 / 2;
    camera.position.lerpVectors(f.fromPos, f.toPos, e);
    // rise a little in the middle of a long flight, like stepping back before walking over
    camera.position.y += Math.sin(Math.PI * e) * Math.min(4, f.fromPos.distanceTo(f.toPos) * 0.12);
    c.target.lerpVectors(f.fromTarget, f.toTarget, e);
    c.update();
    if (f.t >= 1) {
      flight.current = null;
      if (f.follow && sub) fo.current = { locked: true, vel: [0, 0, 0], off: followOffset(sub.p), offVel: [0, 0, 0] };
    }
  });

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      enabled={!intro}
      enableDamping
      dampingFactor={0.1}
      enablePan={false}
      rotateSpeed={0.55}
      zoomSpeed={0.8}
      minDistance={0.6}
      maxDistance={52}
      minPolarAngle={0.4}
      maxPolarAngle={1.5}
      minAzimuthAngle={-1.1}
      maxAzimuthAngle={1.1}
      onStart={() => {
        // Dragging takes the camera over. While following, the camera then keeps that angle and stays with the person.
        if (flight.current?.follow) {
          const s = subject();
          fo.current = { locked: true, vel: [0, 0, 0], off: s ? followOffset(s.p) : [0, 0, 0], offVel: [0, 0, 0] };
        }
        flight.current = null;
      }}
    />
  );
}

/** Sun or moon, and soft light from the sky. All of it follows the time of day. */
function Lights() {
  const { light, sun } = useEnv();
  const key = useRef<THREE.DirectionalLight>(null);
  const gl = useThree((s) => s.gl);
  const frame = useRef(0);
  const dir = keyLightDirection(sun, light.night);
  useEffect(() => {
    const l = key.current;
    if (!l) return;
    l.position.set(dir[0] * 44, dir[1] * 44, dir[2] * 44 - 5);
    l.target.position.set(0, 0.5, -5);
    l.target.updateMatrixWorld();
  }, [dir]);
  // Shadows are redrawn every second frame: nobody sees the difference, and it saves a lot of work.
  useEffect(() => {
    gl.shadowMap.autoUpdate = false;
    gl.shadowMap.needsUpdate = true;
    return () => {
      gl.shadowMap.autoUpdate = true;
    };
  }, [gl]);
  useFrame(() => {
    driveGlow(light.lamps);
    frame.current += 1;
    if (frame.current % 2 === 0) gl.shadowMap.needsUpdate = true;
  });
  return (
    <>
      <hemisphereLight args={[light.fillSky, light.fillGround, light.fillIntensity]} />
      {/* a soft light from the viewer's side, like light bouncing off the garden: it keeps faces readable */}
      <directionalLight position={[3, 3.2, 9]} color={light.fillSky} intensity={0.25 + 0.75 * (1 - light.night)} />
      <directionalLight ref={key} color={light.keyColor} intensity={light.keyIntensity} castShadow shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004} shadow-normalBias={0.05}>
        <orthographicCamera attach="shadow-camera" args={[-25, 25, 19, -17, 1, 100]} />
      </directionalLight>
    </>
  );
}

/**
 * Four warm lamps that are always the same four lights: they stand in the room the viewer is in,
 * or spread over the whole floor in the overview. Lanterns everywhere still glow by themselves.
 */
function LampPool({ focus }: { focus: AgentId | null }) {
  const { light } = useEnv();
  const lamps = useMemo(() => {
    if (!focus) {
      return [[-12, 3.6, -1.5, 1.7, 24], [12, 3.6, -1.5, 1.7, 24], [-7, 4.2, -9.5, 1.7, 24], [7, 4.2, -9.5, 1.7, 24]];
    }
    const r = ROOM_BY_ID[focus];
    const [sx, sy, sz] = seatOf(focus);
    return [
      [r.x - r.w * 0.28, r.floor + 2.25, r.z - r.d * 0.1, 1, 9],
      [r.x + r.w * 0.28, r.floor + 2.25, r.z, 1, 9],
      [sx - 0.6, sy + 1.05, sz + 0.5, 0.42, 4],
      [r.x - r.w * 0.33, r.floor + 0.8, r.z + r.d * 0.34, 0.45, 4.5],
    ];
  }, [focus]);
  // By day the lamps are off, and switched-off lamps are taken out completely: that saves work on every pixel.
  if (light.lamps < 0.03) return null;
  return (
    <>
      {lamps.map(([x, y, z, power, reach], i) => (
        <pointLight key={i} position={[x, y, z]} color={INK.lamp} intensity={power * light.lamps * 9} distance={reach} decay={1.6} />
      ))}
    </>
  );
}

/** Keeps DOM labels glued to their people in the scene. */
function AnchorSync({ els, walkers }: { els: RefObject<Record<string, HTMLElement | null>>; walkers: Walkers }) {
  const v = useMemo(() => new THREE.Vector3(), []);
  const points = useMemo(() => AGENTS.map((a) => ({ id: a.id, at: labelOf(a.id) })), []);
  useFrame(({ camera, size }) => {
    for (const p of points) {
      const el = els.current?.[p.id];
      if (!el) continue;
      // the label follows a person who is walking, and rises when they stand
      const m = walkers[p.id].m;
      if (m) v.set(m.pos[0], m.pos[1] + 1.52 + 0.4 * m.stand, m.pos[2]);
      else v.set(p.at[0], p.at[1], p.at[2]);
      const dist = camera.position.distanceTo(v);
      v.project(camera);
      const px = ((v.x + 1) / 2) * size.width;
      const py = ((1 - v.y) / 2) * size.height;
      el.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px)`;
      el.style.visibility = v.z < 1 && dist > 1.9 ? "visible" : "hidden";
      el.dataset.far = dist > 24 ? "1" : "0";
    }
  });
  return null;
}

/**
 * Keeps the office above 30 frames per second on slower graphics or very large screens:
 * when the picture gets slow it is drawn a little less sharp (85%, then 72% of full sharpness),
 * and it goes back to full sharpness when there is room again.
 */
function AdaptiveSharpness() {
  const setDpr = useThree((s) => s.setDpr);
  const s = useRef({ t: 0, n: 0, level: 0, calm: 0, holdUntil: 0, clock: 0 });
  useFrame((_, dt) => {
    if (dt > 0.4) return;
    const st = s.current;
    st.t += dt;
    st.n += 1;
    st.clock += dt;
    if (st.t < 2) return;
    const fps = st.n / st.t;
    st.t = 0;
    st.n = 0;
    const levels = [1, 0.85, 0.72];
    const full = Math.min(window.devicePixelRatio || 1, 1.5);
    if (fps < 33 && st.level < levels.length - 1) {
      st.level += 1;
      st.calm = 0;
      st.holdUntil = st.clock + 60; // stay there for a minute, so the picture never flickers between two sharpnesses
      setDpr(full * levels[st.level]);
    } else if (fps > 52 && st.level > 0 && st.clock > st.holdUntil) {
      st.calm += 1;
      if (st.calm >= 4) {
        st.level -= 1;
        st.calm = 0;
        setDpr(full * levels[st.level]);
      }
    } else st.calm = 0;
  });
  return null;
}

/** Reports the frame rate once a second (the owner's budget is 30 or more). */
function FpsMeter({ onFps }: { onFps: (fps: number) => void }) {
  const s = useRef({ t: 0, n: 0 });
  useFrame((_, dt) => {
    if (dt > 0.4) return; // a pause while the page loads or the tab is hidden is not a slow frame
    s.current.t += dt;
    s.current.n += 1;
    if (s.current.t >= 1) {
      onFps(Math.round(s.current.n / s.current.t));
      s.current = { t: 0, n: 0 };
    }
  });
  return null;
}

class SceneBoundary extends Component<{ onError: (message: string) => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    this.props.onError(error.message);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

const SkyOnce = memo(Sky);
const GardenOnce = memo(Garden);

/** All ten people. Each is redrawn only when their own state changes. */
const People = memo(function People({ moods, attention, habit, walkers, party, chatting, onPickAgent }: { moods: Record<AgentId, Mood>; attention: Partial<Record<AgentId, number>>; habit: Habit | null; walkers: Walkers; party: Party; chatting: AgentId | null; onPickAgent: (id: AgentId) => void }) {
  const picks = useMemo(() => Object.fromEntries(AGENTS.map((a) => [a.id, () => onPickAgent(a.id)])) as Record<AgentId, () => void>, [onPickAgent]);
  const seats = useMemo(() => Object.fromEntries(AGENTS.map((a) => [a.id, seatOf(a.id)])) as Record<AgentId, [number, number, number]>, []);
  return (
    <>
      {AGENTS.map((a) => (
        <PaperPerson key={a.id} at={seats[a.id]} look={CAST[a.id]} mood={moods[a.id]} attention={attention[a.id] ?? 0} act={habit?.id === a.id ? habit : undefined} walk={walkers[a.id]} party={party} chatting={chatting === a.id} onPick={picks[a.id]} />
      ))}
    </>
  );
});

/** Preview: ask one person to sip tea or water their plant now. */
export interface Habit {
  id: AgentId;
  kind: "sip" | "water";
  n: number;
}

export interface StudioSceneProps {
  env: StudioEnv;
  habit: Habit | null;
  /** Where the camera should be. A new `flightKey` starts a flight to it. */
  spot: CameraSpot;
  flightKey: string;
  /** The room the viewer is in, or null for the whole floor. */
  focus: AgentId | null;
  /** Pixels of the screen covered by a panel on the right. */
  shiftPx: number;
  /** Play the opening glide through the gate. */
  intro: boolean;
  onIntroDone: () => void;
  /** What the office shows: who does what, who has the job, what the wall screens say. Real or sample. */
  feed: SceneFeed;
  /** Changes when another job (or sample moment) is looked at: people and folders then jump into place. */
  jobKey: string;
  moods: Record<AgentId, Mood>;
  /** Who is writing an answer in the chat right now. */
  chatting: AgentId | null;
  attention: Partial<Record<AgentId, number>>;
  bonsaiGrowth: number;
  hanaAlert: HanaAlert;
  onPickAgent: (id: AgentId) => void;
  onPickRoom: (id: AgentId) => void;
  /** The jobs board on a wall was clicked. */
  onOpenBoard: () => void;
  /** Sam's cabinet was clicked. */
  onOpenSettings: () => void;
  /** "Follow the job": the camera stays with whoever has the job folder. */
  follow: boolean;
  /** Who has the job folder now (the person fetching it, or the person whose desk it lies on). */
  onFollowWho: (id: AgentId | null) => void;
  onFps: (fps: number) => void;
  onFailed: (message: string) => void;
  anchors: RefObject<Record<string, HTMLElement | null>>;
}

export default function StudioScene(p: StudioSceneProps) {
  const walkers = useMemo(() => Object.fromEntries(AGENTS.map((a) => [a.id, { m: null }])) as Walkers, []);
  // The team's cheer for a finished job waits until Sam has collected the folder (see `Party`).
  const party = useMemo(newParty, []);
  const tracker = useMemo(newTracker, []);
  const finished = p.feed.job?.stage === "done";
  useLayoutEffect(() => partyOnJob(party, finished), [party, finished, p.jobKey]);
  const actions = useMemo<SceneActions>(() => ({ openBoard: p.onOpenBoard, openSettings: p.onOpenSettings }), [p.onOpenBoard, p.onOpenSettings]);
  // the wall screens are redrawn whenever what they show changes
  useEffect(() => drawLiveScreens(p.feed), [p.feed]);
  return (
    <SceneBoundary onError={p.onFailed}>
      <Canvas
        shadows="percentage"
        dpr={[1, 1.5]}
        gl={{ antialias: true, powerPreference: "high-performance" }}
        style={{ position: "absolute", inset: 0 }}
        onCreated={({ gl }) => {
          gl.domElement.addEventListener("webglcontextlost", () => p.onFailed("The graphics card stopped the 3D view."), { once: true });
        }}
        aria-label="3D view of the office: ten rooms around a courtyard garden."
      >
        <ActionsProvider value={actions}>
        <EnvProvider value={p.env}>
          <PerspectiveCamera makeDefault fov={38} near={0.1} far={320} position={OVERVIEW.pos} />
          <CameraRig spot={p.spot} flightKey={p.flightKey} shiftPx={p.shiftPx} intro={p.intro} onIntroDone={p.onIntroDone} follow={p.follow} tracker={tracker} walkers={walkers} />
          <Lights />
          <LampPool focus={p.focus} />
          <SkyOnce />
          <GardenOnce />
          <Building accents={ACCENTS} bonsaiGrowth={p.bonsaiGrowth} hanaAlert={p.hanaAlert} onPickRoom={p.onPickRoom} />
          <People moods={p.moods} attention={p.attention} habit={p.habit} walkers={walkers} party={party} chatting={p.chatting} onPickAgent={p.onPickAgent} />
          <Choreographer jobKey={p.jobKey} holder={p.feed.holder} copy={p.feed.copy} waiting={p.feed.holder !== null && p.feed.waiting.includes(p.feed.holder)} finished={finished} walkers={walkers} party={party} tracker={tracker} onSubject={p.onFollowWho} />
          <AnchorSync els={p.anchors} walkers={walkers} />
          <AdaptiveSharpness />
          <FpsMeter onFps={p.onFps} />
        </EnvProvider>
        </ActionsProvider>
      </Canvas>
    </SceneBoundary>
  );
}
