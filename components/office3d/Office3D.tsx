"use client";

import { BakeShadows, OrbitControls, OrthographicCamera } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Component, Fragment, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { AGENTS, type AgentId, type AgentStatus } from "@/config/agents";
import { deskToWorld } from "@/lib/office-view";
import { STATUS_TEXT, StatusBubble } from "../StatusBubble";
import { Agent3D, BUBBLE_ANCHOR, PLATE_ANCHOR } from "./Agent3D";
import { Room } from "./Room";

const TARGET = new THREE.Vector3(0, 0.9, 0.1);
const HOME = new THREE.Vector3()
  .setFromSphericalCoords(40, THREE.MathUtils.degToRad(54), THREE.MathUtils.degToRad(26))
  .add(TARGET);
const Y_AXIS = new THREE.Vector3(0, 1, 0);

/** Zoom that fits the whole room into the canvas. */
const fitZoom = (w: number, h: number) => Math.min(w / 27.5, h / 17);

function CameraRig({ resetSignal, still }: { resetSignal: number; still: boolean }) {
  const controls = useRef<OrbitControlsImpl>(null);
  const camera = useThree((s) => s.camera) as THREE.OrthographicCamera;
  const size = useThree((s) => s.size);
  const fit = fitZoom(size.width, size.height);
  const drift = useRef(0);
  const busy = useRef(false);

  // (Re)frame the room on load, on resize and on "Reset view".
  useEffect(() => {
    camera.position.copy(HOME);
    camera.zoom = fit;
    camera.updateProjectionMatrix();
    drift.current = 0;
    const c = controls.current;
    if (c) {
      c.target.copy(TARGET);
      c.minZoom = fit * 0.8;
      c.maxZoom = fit * 3.5;
      c.update();
    }
  }, [camera, fit, resetSignal]);

  // Slow, small camera drift around the room while the owner is not dragging.
  useFrame(({ clock }) => {
    const c = controls.current;
    if (!c || still || busy.current) return;
    const next = Math.sin(clock.elapsedTime * 0.11) * 0.045;
    const delta = next - drift.current;
    drift.current = next;
    camera.position.sub(c.target).applyAxisAngle(Y_AXIS, delta).add(c.target);
    c.update();
  });

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      enableDamping
      dampingFactor={0.12}
      rotateSpeed={0.6}
      zoomSpeed={0.9}
      screenSpacePanning
      minPolarAngle={THREE.MathUtils.degToRad(28)}
      maxPolarAngle={THREE.MathUtils.degToRad(74)}
      minAzimuthAngle={THREE.MathUtils.degToRad(4)}
      maxAzimuthAngle={THREE.MathUtils.degToRad(84)}
      onStart={() => (busy.current = true)}
      onEnd={() => (busy.current = false)}
    />
  );
}

type LabelEls = RefObject<Record<string, HTMLElement | null>>;
const LABELS = AGENTS.flatMap((agent) => {
  const { x, z } = deskToWorld(agent.desk);
  return [
    { key: `${agent.id}:bubble`, at: [x + BUBBLE_ANCHOR[0], BUBBLE_ANCHOR[1], z + BUBBLE_ANCHOR[2]] as const },
    { key: `${agent.id}:plate`, at: [x + PLATE_ANCHOR[0], PLATE_ANCHOR[1], z + PLATE_ANCHOR[2]] as const },
  ];
});

/** Keeps the DOM status bubbles and name plates glued to their spots in the 3D scene. */
function LabelSync({ els }: { els: LabelEls }) {
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, size }) => {
    for (const l of LABELS) {
      const el = els.current[l.key];
      if (!el) continue;
      v.set(l.at[0], l.at[1], l.at[2]).project(camera);
      const px = ((v.x + 1) / 2) * size.width;
      const py = ((1 - v.y) / 2) * size.height;
      el.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px) translate(-50%, -50%)`;
      el.style.visibility = "visible";
    }
  });
  return null;
}

/** Reports once if the scene keeps rendering very slowly (only while the tab is visible). */
function SlowWatch({ onSlow }: { onSlow: () => void }) {
  const s = useRef({ t: 0, frames: 0, bad: 0, warm: 0, fired: false });
  useFrame((_, dt) => {
    const st = s.current;
    if (st.fired || document.visibilityState !== "visible" || dt > 0.5) return;
    if (st.warm < 3) {
      st.warm += dt;
      return;
    }
    st.t += dt;
    st.frames += 1;
    if (st.t < 4) return;
    const fps = st.frames / st.t;
    st.t = 0;
    st.frames = 0;
    st.bad = fps < 16 ? st.bad + 1 : 0;
    if (st.bad >= 2) {
      st.fired = true;
      onSlow();
    }
  });
  return null;
}

class SceneBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export default function Office3D({
  statuses,
  selected,
  onSelect,
  onSlow,
  onFailed,
}: {
  statuses: Record<AgentId, AgentStatus>;
  selected: AgentId | null;
  onSelect: (id: AgentId) => void;
  /** The scene renders too slowly on this device. */
  onSlow?: () => void;
  /** WebGL failed or the context was lost. */
  onFailed: () => void;
}) {
  const [resetSignal, setResetSignal] = useState(0);
  const [still, setStill] = useState(false);
  const labelEls = useRef<Record<string, HTMLElement | null>>({});

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setStill(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  return (
    <div className="office3d relative isolate aspect-[5/3] w-full min-w-[760px] overflow-hidden rounded-[18px] [container-type:inline-size]">
      <SceneBoundary onError={onFailed}>
        <Canvas
          shadows="soft"
          style={{ position: "absolute", inset: 0 }}
          dpr={[1, 1.75]}
          gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
          onCreated={({ gl }) => {
            gl.domElement.addEventListener("webglcontextlost", onFailed, { once: true });
          }}
          aria-label="3D view of the office. Each team member has a button below their desk."
        >
          <OrthographicCamera makeDefault position={HOME.toArray()} near={0.1} far={200} />
          <CameraRig resetSignal={resetSignal} still={still} />

          {/* soft morning light coming in through the paper windows */}
          <hemisphereLight args={["#fff6e6", "#c9ad85", 1.15]} />
          <directionalLight
            position={[-7, 13, -9]}
            color="#ffe3b5"
            intensity={2.1}
            castShadow
            shadow-mapSize={[2048, 2048]}
            shadow-bias={-0.0004}
            shadow-normalBias={0.04}
            shadow-radius={5}
          >
            <orthographicCamera attach="shadow-camera" args={[-15, 15, 12, -12, 1, 45]} />
          </directionalLight>
          <directionalLight position={[8, 9, 12]} color="#e6edff" intensity={0.75} />

          <Room />
          {AGENTS.map((agent, i) => (
            <Agent3D
              key={agent.id}
              agent={agent}
              index={i}
              status={statuses[agent.id]}
              selected={selected === agent.id}
              onSelect={() => onSelect(agent.id)}
              still={still}
            />
          ))}

          {/* shadows are rendered once: the furniture never moves */}
          <LabelSync els={labelEls} />
          <BakeShadows />
          {onSlow && <SlowWatch onSlow={onSlow} />}
        </Canvas>
      </SceneBoundary>

      {/* live status bubbles and brush-stroke name plates, as real buttons */}
      <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
        {AGENTS.map((agent) => {
          const status = statuses[agent.id];
          return (
            <Fragment key={agent.id}>
              <div
                ref={(el) => void (labelEls.current[`${agent.id}:bubble`] = el)}
                className={`office3d-label ${status === "idle" ? "" : "z-10"}`}
              >
                <div className={`ink-bubble ink-bubble-${status}`}>
                  <StatusBubble status={status} />
                </div>
              </div>
              <div ref={(el) => void (labelEls.current[`${agent.id}:plate`] = el)} className="office3d-label">
                <button
                  type="button"
                  onClick={() => onSelect(agent.id)}
                  aria-pressed={selected === agent.id}
                  aria-label={`${agent.name}, ${agent.role}. Status: ${STATUS_TEXT[status]}. Open panel.`}
                  className={`ink-plate pointer-events-auto ${selected === agent.id ? "ink-plate-selected" : ""}`}
                >
                  <svg viewBox="0 0 120 30" preserveAspectRatio="none" aria-hidden className="ink-plate-stroke">
                    <path
                      d="M3 13 C10 5 30 4 58 5 C84 3 108 5 116 9 C120 12 118 19 113 22 C96 27 60 27 34 26 C20 28 8 26 4 22 C1 19 1 15 3 13 Z"
                      fill={agent.color}
                    />
                    <path
                      d="M104 4 L119 6 M108 26 L120 23 M1 10 L8 6"
                      stroke={agent.color}
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      opacity="0.55"
                      fill="none"
                    />
                  </svg>
                  <span className="ink-plate-name">{agent.name}</span>
                  <span className="ink-plate-role">{agent.role}</span>
                </button>
              </div>
            </Fragment>
          );
        })}
      </div>

      <div className="pointer-events-none absolute inset-x-3 top-3 z-30 flex items-start justify-between gap-2">
        <span className="rounded-full bg-white/70 px-2.5 py-1 text-[11px] text-muted shadow-sm backdrop-blur">
          Drag to rotate · scroll to zoom · right-drag to move
        </span>
        <button
          type="button"
          onClick={() => setResetSignal((n) => n + 1)}
          className="pointer-events-auto rounded-full border border-line bg-white/85 px-3 py-1 text-xs font-medium text-ink shadow-sm backdrop-blur transition hover:bg-white focus-visible:ring-2 focus-visible:ring-accent"
        >
          Reset view
        </button>
      </div>
    </div>
  );
}
