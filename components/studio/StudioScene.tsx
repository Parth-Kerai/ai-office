"use client";

import { OrbitControls, PerspectiveCamera } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Component, useEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { keyLightDirection } from "@/lib/studio/clock";
import { EnvProvider, useEnv, type StudioEnv } from "./env";
import { Garden } from "./Garden";
import { driveGlow } from "./paper";
import { PaperPerson, type Mood, type PersonLook } from "./PaperPerson";
import { Reception } from "./Reception";
import { Sky } from "./Sky";

export type StudioView = "room" | "maya";

export interface CameraSpot {
  pos: [number, number, number];
  target: [number, number, number];
}

/** Where the camera stands for each view, and what it looks at. */
const VIEWS: Record<StudioView, CameraSpot> = {
  room: { pos: [4.7, 3.7, 11.2], target: [-0.1, 1.2, 0.7] },
  maya: { pos: [0.85, 1.5, 1.5], target: [0.05, 1.14, -0.84] },
};

/** Where Maya sits (her chair), and the point above her head for her name label. */
export const MAYA_SEAT: [number, number, number] = [0, 0, -0.96];
const ANCHORS: Record<string, [number, number, number]> = {
  maya: [0, 1.5, -0.96],
};

function CameraRig({ view, resetSignal, shiftPx, custom }: { view: StudioView; resetSignal: number; shiftPx: number; custom?: CameraSpot | null }) {
  const { still } = useEnv();
  const controls = useRef<OrbitControlsImpl>(null);
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const size = useThree((s) => s.size);
  const flight = useRef<{ fromPos: THREE.Vector3; fromTarget: THREE.Vector3; toPos: THREE.Vector3; toTarget: THREE.Vector3; t: number } | null>(null);
  const first = useRef(true);

  // The chat panel covers part of the screen: slide the picture so the room stays centred in the free part.
  useEffect(() => {
    if (shiftPx > 0) camera.setViewOffset(size.width, size.height, shiftPx / 2, 0, size.width, size.height);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
  }, [camera, size.width, size.height, shiftPx]);

  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    const v = custom ?? VIEWS[view];
    if (first.current || still) {
      first.current = false;
      flight.current = null;
      camera.position.set(...v.pos);
      c.target.set(...v.target);
      c.update();
      return;
    }
    flight.current = { fromPos: camera.position.clone(), fromTarget: c.target.clone(), toPos: new THREE.Vector3(...v.pos), toTarget: new THREE.Vector3(...v.target), t: 0 };
  }, [view, resetSignal, still, camera, custom]);

  useFrame((_, dt) => {
    const f = flight.current;
    const c = controls.current;
    if (!f || !c) return;
    f.t = Math.min(1, f.t + dt / 1.7);
    const e = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (-2 * f.t + 2) ** 3 / 2;
    camera.position.lerpVectors(f.fromPos, f.toPos, e);
    c.target.lerpVectors(f.fromTarget, f.toTarget, e);
    c.update();
    if (f.t >= 1) flight.current = null;
  });

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      enableDamping
      dampingFactor={0.1}
      enablePan={false}
      rotateSpeed={0.55}
      zoomSpeed={0.8}
      minDistance={0.5}
      maxDistance={17}
      minPolarAngle={0.55}
      maxPolarAngle={1.5}
      minAzimuthAngle={-1.05}
      maxAzimuthAngle={1.15}
      onStart={() => (flight.current = null)}
    />
  );
}

/** Sun or moon, and soft light from the sky. All of it follows the time of day. */
function Lights() {
  const { light, sun } = useEnv();
  const key = useRef<THREE.DirectionalLight>(null);
  const dir = keyLightDirection(sun, light.night);
  useEffect(() => {
    const l = key.current;
    if (!l) return;
    l.position.set(dir[0] * 22, dir[1] * 22, dir[2] * 22);
    l.target.position.set(0, 0.6, 0.5);
    l.target.updateMatrixWorld();
  }, [dir]);
  useFrame(() => driveGlow(light.lamps));
  return (
    <>
      <hemisphereLight args={[light.fillSky, light.fillGround, light.fillIntensity]} />
      {/* a soft light from the viewer's side, like light bouncing off the garden: it keeps faces readable */}
      <directionalLight position={[3, 3.2, 9]} color={light.fillSky} intensity={0.25 + 0.75 * (1 - light.night)} />
      <directionalLight
        ref={key}
        color={light.keyColor}
        intensity={light.keyIntensity}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0003}
        shadow-normalBias={0.03}
      >
        <orthographicCamera attach="shadow-camera" args={[-11, 11, 10, -10, 1, 50]} />
      </directionalLight>
    </>
  );
}

/** Keeps DOM labels glued to their spots in the scene. */
function AnchorSync({ els }: { els: RefObject<Record<string, HTMLElement | null>> }) {
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, size }) => {
    for (const [key, at] of Object.entries(ANCHORS)) {
      const el = els.current?.[key];
      if (!el) continue;
      v.set(at[0], at[1], at[2]).project(camera);
      const px = ((v.x + 1) / 2) * size.width;
      const py = ((1 - v.y) / 2) * size.height;
      el.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px)`;
      el.style.visibility = v.z < 1 ? "visible" : "hidden";
    }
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

export interface StudioSceneProps {
  env: StudioEnv;
  view: StudioView;
  resetSignal: number;
  /** Pixels of the screen covered by a panel on the right. */
  shiftPx: number;
  /** Preview only: a camera position from the address bar. */
  customCam?: CameraSpot | null;
  maya: { look: PersonLook; mood: Mood; accent: string; attention: number };
  bonsaiGrowth: number;
  onPickMaya: () => void;
  onFps: (fps: number) => void;
  onFailed: (message: string) => void;
  anchors: RefObject<Record<string, HTMLElement | null>>;
}

export default function StudioScene({ env, view, resetSignal, shiftPx, customCam, maya, bonsaiGrowth, onPickMaya, onFps, onFailed, anchors }: StudioSceneProps) {
  return (
    <SceneBoundary onError={onFailed}>
      <Canvas
        shadows="percentage"
        dpr={[1, 1.5]}
        gl={{ antialias: true, powerPreference: "high-performance" }}
        style={{ position: "absolute", inset: 0 }}
        onCreated={({ gl }) => {
          gl.domElement.addEventListener("webglcontextlost", () => onFailed("The graphics card stopped the 3D view."), { once: true });
        }}
        aria-label="3D view of the reception room. Maya sits at the reception desk."
      >
        <EnvProvider value={env}>
          <PerspectiveCamera makeDefault fov={38} near={0.1} far={170} position={VIEWS.room.pos} />
          <CameraRig view={view} resetSignal={resetSignal} shiftPx={shiftPx} custom={customCam} />
          <Lights />
          <Sky />
          <Garden />
          <Reception accent={maya.accent} bonsaiGrowth={bonsaiGrowth} />
          <PaperPerson at={MAYA_SEAT} look={maya.look} mood={maya.mood} attention={maya.attention} onPick={onPickMaya} />
          <AnchorSync els={anchors} />
          <FpsMeter onFps={onFps} />
        </EnvProvider>
      </Canvas>
    </SceneBoundary>
  );
}
