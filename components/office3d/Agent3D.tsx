"use client";

import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { AgentDef, AgentLook, AgentStatus } from "@/config/agents";
import { deskToWorld } from "@/lib/office-view";
import { Clay } from "./parts";
import { INK } from "./textures";

type V3 = [number, number, number];

const DARK = "#1f2933";
const UP = new THREE.Vector3(0, 1, 0);
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpDir = new THREE.Vector3();

// Character-local layout: the character sits at the origin facing +z, the desk is in front.
const DESK_Z = 0.78;
const DESK_TOP = 0.8;
const SHOULDER_L = new THREE.Vector3(-0.3, 1.13, 0.04);
const SHOULDER_R = new THREE.Vector3(0.3, 1.13, 0.04);
const KEYS_L = new THREE.Vector3(-0.17, DESK_TOP + 0.09, 0.5);
const KEYS_R = new THREE.Vector3(0.17, DESK_TOP + 0.09, 0.5);
const REST_L = new THREE.Vector3(-0.24, DESK_TOP + 0.07, 0.42);
const REST_R = new THREE.Vector3(0.24, DESK_TOP + 0.07, 0.42);
const CUP_HOME = new THREE.Vector3(0.62, DESK_TOP + 0.07, 0.6);
const CUP_MOUTH = new THREE.Vector3(0.06, 1.42, 0.4);
const WAVE = new THREE.Vector3(-0.52, 1.82, 0.12);
const MONITOR_YAW = -0.62;

/** Where the DOM labels sit, relative to the agent group (see Labels in Office3D). */
export const BUBBLE_ANCHOR: V3 = [0, 2.5, 0];
export const PLATE_ANCHOR: V3 = [0, 0.2, DESK_Z + 0.75];

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Stretch a unit-length limb mesh between two points. */
function placeLimb(mesh: THREE.Mesh | null, a: THREE.Vector3, b: THREE.Vector3) {
  if (!mesh) return;
  tmpDir.subVectors(b, a);
  const len = tmpDir.length();
  mesh.position.copy(a).addScaledVector(tmpDir, 0.5);
  mesh.quaternion.setFromUnitVectors(UP, tmpDir.normalize());
  mesh.scale.set(1, len, 1);
}

function Hair({ look }: { look: AgentLook }) {
  const { hair, hairStyle } = look;
  const r = 0.345;
  const capTheta = hairStyle === "crop" ? 0.4 : 0.5;
  return (
    <group>
      {/* cap, tilted back so the forehead shows */}
      <mesh rotation={[-0.42, 0, 0]} castShadow>
        <sphereGeometry args={[r, 20, 12, 0, Math.PI * 2, 0, Math.PI * capTheta]} />
        <Clay color={hair} />
      </mesh>
      {hairStyle === "bun" && (
        <mesh position={[0, 0.38, -0.08]} castShadow>
          <sphereGeometry args={[0.15, 12, 10]} />
          <Clay color={hair} />
        </mesh>
      )}
      {hairStyle === "bob" && (
        <mesh position={[0, -0.04, -0.05]} rotation={[-0.75, 0, 0]} scale={[1.06, 1.12, 1.02]}>
          <sphereGeometry args={[r, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.56]} />
          <Clay color={hair} />
        </mesh>
      )}
      {hairStyle === "long" && (
        <mesh position={[0, -0.28, -0.17]} castShadow>
          <capsuleGeometry args={[0.27, 0.42, 4, 12]} />
          <Clay color={hair} />
        </mesh>
      )}
      {hairStyle === "ponytail" && (
        <mesh position={[0.1, -0.02, -0.4]} rotation={[0.9, 0, -0.2]} castShadow>
          <capsuleGeometry args={[0.09, 0.26, 4, 8]} />
          <Clay color={hair} />
        </mesh>
      )}
      {hairStyle === "spiky" &&
        [-0.2, -0.1, 0, 0.1, 0.2].map((x, i) => (
          <mesh key={x} position={[x, 0.3 - Math.abs(x) * 0.5, 0.02 - (i % 2) * 0.1]} rotation={[-0.3, 0, -x * 2.2]}>
            <coneGeometry args={[0.075, 0.22, 6]} />
            <Clay color={hair} />
          </mesh>
        ))}
      {hairStyle === "curly" &&
        Array.from({ length: 11 }, (_, i) => {
          const a = (i / 11) * Math.PI * 2;
          const top = i % 2 === 0;
          return (
            <mesh
              key={i}
              position={[Math.cos(a) * (top ? 0.2 : 0.31), top ? 0.3 : 0.13, Math.sin(a) * (top ? 0.2 : 0.31) - 0.07]}
              castShadow
            >
              <sphereGeometry args={[0.13, 10, 8]} />
              <Clay color={hair} />
            </mesh>
          );
        })}
      {hairStyle === "waves" &&
        [-0.2, -0.07, 0.07, 0.2].map((x) => (
          <mesh key={x} position={[x, 0.25 - Math.abs(x) * 0.35, 0.2]}>
            <sphereGeometry args={[0.095, 10, 8]} />
            <Clay color={hair} />
          </mesh>
        ))}
    </group>
  );
}

function Accessory({ look }: { look: AgentLook }) {
  switch (look.accessory) {
    case "glasses":
      return (
        <group position={[0, 0.03, 0.31]}>
          {[-0.125, 0.125].map((x) => (
            <mesh key={x} position={[x, 0, 0]}>
              <torusGeometry args={[0.085, 0.013, 6, 18]} />
              <Clay color={DARK} />
            </mesh>
          ))}
          <mesh rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.01, 0.01, 0.09, 5]} />
            <Clay color={DARK} />
          </mesh>
        </group>
      );
    case "headset":
      return (
        <group>
          <mesh rotation={[0, Math.PI / 2, 0]}>
            <torusGeometry args={[0.365, 0.022, 6, 20, Math.PI]} />
            <Clay color="#2d3748" />
          </mesh>
          {[-0.36, 0.36].map((x) => (
            <mesh key={x} position={[x, -0.02, 0]} scale={[0.6, 1, 1]}>
              <sphereGeometry args={[0.09, 10, 8]} />
              <Clay color="#2d3748" />
            </mesh>
          ))}
          <mesh position={[-0.3, -0.14, 0.17]} rotation={[1.1, 0, 0.5]}>
            <cylinderGeometry args={[0.012, 0.012, 0.3, 5]} />
            <Clay color="#2d3748" />
          </mesh>
          <mesh position={[-0.2, -0.2, 0.3]}>
            <sphereGeometry args={[0.035, 8, 6]} />
            <Clay color="#2d3748" />
          </mesh>
        </group>
      );
    case "beanie":
      return (
        <group rotation={[-0.3, 0, 0]}>
          <mesh>
            <sphereGeometry args={[0.37, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.46]} />
            <Clay color="#3a6ea5" />
          </mesh>
          <mesh position={[0, 0.06, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[0.36, 0.045, 8, 22]} />
            <Clay color="#2f5d8c" />
          </mesh>
          <mesh position={[0, 0.4, 0]}>
            <sphereGeometry args={[0.075, 10, 8]} />
            <Clay color="#2f5d8c" />
          </mesh>
        </group>
      );
    case "pencil":
      return (
        <group position={[0.34, 0.1, 0.02]} rotation={[0.5, 0, -0.15]}>
          <mesh>
            <cylinderGeometry args={[0.02, 0.02, 0.34, 6]} />
            <Clay color="#f2c94c" />
          </mesh>
          <mesh position={[0, -0.2, 0]} rotation={[Math.PI, 0, 0]}>
            <coneGeometry args={[0.02, 0.06, 6]} />
            <Clay color="#3a2a20" />
          </mesh>
        </group>
      );
    case "earring":
      return (
        <mesh position={[-0.33, -0.12, 0.04]}>
          <sphereGeometry args={[0.035, 8, 6]} />
          <Clay color="#f2c94c" emissive="#f2c94c" glow={0.3} />
        </mesh>
      );
    default:
      return null;
  }
}

/** A flat ink swirl, drawn like a single brush stroke. */
function useSwirlGeometry() {
  return useMemo(() => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 46; i++) {
      const a = i * 0.3;
      const r = 0.035 + i * 0.0062;
      pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0));
    }
    return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 90, 0.026, 6, false);
  }, []);
}

const SPLASH_COLORS = [INK.sakura, INK.matcha, INK.indigo, INK.gold, INK.sakuraDeep, INK.matchaDeep, INK.gold, INK.indigo];
const SPLASH_SECONDS = 1.6;

export function Agent3D({
  agent,
  index,
  status,
  selected,
  onSelect,
  still,
}: {
  agent: AgentDef;
  index: number;
  status: AgentStatus;
  selected: boolean;
  onSelect: () => void;
  /** No idle motion (prefers-reduced-motion). */
  still: boolean;
}) {
  const { x, z } = deskToWorld(agent.desk);
  const { look } = agent;
  const [hovered, setHovered] = useState(false);

  const body = useRef<THREE.Group>(null);
  const head = useRef<THREE.Group>(null);
  const armL = useRef<THREE.Mesh>(null);
  const armR = useRef<THREE.Mesh>(null);
  const handL = useRef<THREE.Mesh>(null);
  const handR = useRef<THREE.Mesh>(null);
  const cup = useRef<THREE.Group>(null);
  const swirl = useRef<THREE.Group>(null);
  const splash = useRef<THREE.Group>(null);
  const ring = useRef<THREE.Mesh>(null);

  const swirlGeo = useSwirlGeometry();
  useEffect(() => () => swirlGeo.dispose(), [swirlGeo]);

  const anim = useRef({
    l: REST_L.clone(),
    r: REST_R.clone(),
    cup: CUP_HOME.clone(),
    yaw: 0,
    pitch: 0,
    splashAt: -1,
    prev: status,
  });

  useEffect(() => () => void (document.body.style.cursor = ""), []);

  useFrame(({ clock }, dt) => {
    const a = anim.current;
    const t = clock.elapsedTime + index * 3.7;
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * 9);

    // ink splash when the agent finishes
    if (a.prev !== status) {
      if (status === "done") a.splashAt = clock.elapsedTime;
      a.prev = status;
    }
    if (splash.current) {
      const p = a.splashAt < 0 ? 1 : (clock.elapsedTime - a.splashAt) / SPLASH_SECONDS;
      splash.current.visible = p < 1;
      if (p < 1) {
        const e = 1 - Math.pow(1 - p, 3);
        splash.current.children.forEach((child, i) => {
          const m = child as THREE.Mesh;
          const ang = (i / SPLASH_COLORS.length) * Math.PI * 2 + index;
          const dist = i === 0 ? 0 : (0.7 + (i % 3) * 0.45) * e;
          m.position.set(Math.cos(ang) * dist, 0.02 + i * 0.002, 0.35 + Math.sin(ang) * dist);
          const s = i === 0 ? 0.4 + e * 1.9 : 0.25 + e * (0.5 + (i % 2) * 0.35);
          m.scale.setScalar(s);
          (m.material as THREE.MeshBasicMaterial).opacity = (i === 0 ? 0.5 : 0.85) * (1 - p) * (1 - p * 0.3);
        });
      }
    }

    // targets for hands, cup and head
    let yaw = 0;
    let pitch = 0;
    tmpA.copy(REST_L);
    tmpB.copy(REST_R);
    let cupT = 0; // 0 = on desk, 1 = at mouth
    let reach = 0; // right hand on the cup

    const typing = (speed: number) => {
      tmpA.copy(KEYS_L);
      tmpB.copy(KEYS_R);
      tmpA.y += Math.max(0, Math.sin(t * speed)) * 0.035;
      tmpB.y += Math.max(0, Math.sin(t * speed + 1.9)) * 0.035;
      tmpA.x += Math.sin(t * speed * 0.31) * 0.05;
      tmpB.x += Math.sin(t * speed * 0.27 + 1) * 0.05;
    };
    const sip = (s: number) => {
      reach = smooth(0, 0.14, s) * (1 - smooth(0.86, 1, s));
      cupT = smooth(0.16, 0.4, s) * (1 - smooth(0.62, 0.84, s));
      pitch = -0.16 * smooth(0.36, 0.44, s) * (1 - smooth(0.58, 0.66, s));
    };

    if (still) {
      // keep the resting pose
    } else if (status === "thinking") {
      typing(17);
      yaw = MONITOR_YAW * 0.6 + Math.sin(t * 0.7) * 0.08;
      pitch = Math.sin(t * 1.3) * 0.04;
    } else if (status === "waiting") {
      tmpA.copy(WAVE);
      tmpA.x += Math.sin(t * 5.5) * 0.11;
      yaw = 0.3;
      pitch = -0.05;
    } else if (status === "error") {
      pitch = 0.3;
      yaw = Math.sin(t * 2.2) * 0.1;
    } else if (status === "done") {
      const c = (t % 9) / 9;
      if (c < 0.6) sip(c / 0.6);
      yaw = 0.25;
      pitch += Math.sin(t * 1.2) * 0.03;
    } else {
      // idle: type for a while, read the screen, sip tea
      const c = t % 17;
      if (c < 7.5) {
        typing(9);
        yaw = MONITOR_YAW * 0.35;
      } else if (c < 11) {
        yaw = MONITOR_YAW * smooth(7.5, 8.2, c) * (1 - smooth(10.3, 11, c)) + Math.sin(t * 0.9) * 0.03;
        pitch = 0.04;
      } else {
        sip((c - 11) / 6);
      }
    }

    // right hand follows the cup while holding it
    a.cup.lerpVectors(CUP_HOME, CUP_MOUTH, cupT);
    if (reach > 0) tmpB.lerp(tmpDir.copy(a.cup).setX(a.cup.x + 0.04), reach);

    a.l.lerp(tmpA, k);
    a.r.lerp(tmpB, k);
    a.yaw += (yaw - a.yaw) * k * 0.6;
    a.pitch += (pitch - a.pitch) * k * 0.6;

    handL.current?.position.copy(a.l);
    handR.current?.position.copy(a.r);
    placeLimb(armL.current, SHOULDER_L, a.l);
    placeLimb(armR.current, SHOULDER_R, a.r);
    if (cup.current) {
      cup.current.position.copy(a.cup);
      cup.current.rotation.x = -cupT * 0.5;
    }
    if (head.current) {
      head.current.rotation.set(a.pitch, a.yaw, 0);
      head.current.position.y = 1.52 + (still ? 0 : Math.sin(t * 1.6) * 0.008);
    }
    if (body.current && !still) {
      const breath = 1 + Math.sin(t * 1.6) * 0.012;
      body.current.scale.set(1.12, breath, 1);
    }
    if (swirl.current) {
      swirl.current.visible = status === "thinking";
      if (!still) swirl.current.rotation.z = -t * 2.4;
    }
    if (ring.current) {
      const target = selected ? 0.42 : hovered ? 0.2 : 0;
      const m = ring.current.material as THREE.MeshBasicMaterial;
      m.opacity += (target - m.opacity) * k;
      ring.current.visible = m.opacity > 0.01;
    }
  });

  return (
    <group
      position={[x, 0, z]}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        setHovered(true);
        document.body.style.cursor = "pointer";
      }}
      onPointerOut={() => {
        setHovered(false);
        document.body.style.cursor = "";
      }}
    >
      {/* easy click target around the desk and character */}
      <mesh position={[0, 0.95, 0.35]}>
        <boxGeometry args={[2.3, 1.9, 2.0]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>

      {/* selection / hover glow on the floor */}
      <mesh ref={ring} position={[0, 0.03, 0.35]} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
        <ringGeometry args={[1.25, 1.62, 40]} />
        <meshBasicMaterial color={agent.color} transparent opacity={0} depthWrite={false} />
      </mesh>

      {/* ink splash (plays when the status turns to done) */}
      <group ref={splash} visible={false}>
        {SPLASH_COLORS.map((c, i) => (
          <mesh key={i} rotation={[-Math.PI / 2, 0, i * 1.3]}>
            {i === 0 ? <ringGeometry args={[0.72, 1, 28]} /> : <circleGeometry args={[0.4, 9]} />}
            <meshBasicMaterial color={i === 0 ? agent.color : c} transparent opacity={0} depthWrite={false} />
          </mesh>
        ))}
      </group>

      {/* stool with a low back */}
      <mesh position={[0, 0.52, -0.02]} castShadow>
        <cylinderGeometry args={[0.34, 0.3, 0.12, 14]} />
        <Clay color={INK.woodLight} />
      </mesh>
      <mesh position={[0, 0.24, -0.02]}>
        <cylinderGeometry args={[0.07, 0.2, 0.48, 8]} />
        <Clay color={INK.woodDark} />
      </mesh>
      <mesh position={[0, 0.95, -0.36]} castShadow>
        <boxGeometry args={[0.66, 0.7, 0.08]} />
        <Clay color="#59606e" />
      </mesh>

      {/* character */}
      <group ref={body} position={[0, 0, 0]} scale={[1.12, 1, 1]}>
        <mesh position={[0, 0.96, 0]} castShadow>
          <capsuleGeometry args={[0.27, 0.32, 6, 14]} />
          <Clay color={look.shirt} />
        </mesh>
      </group>
      {/* collar */}
      <mesh position={[0, 1.2, 0.2]} rotation={[0.5, 0, Math.PI]}>
        <coneGeometry args={[0.1, 0.14, 3]} />
        <Clay color="#ffffff" />
      </mesh>
      {look.accessory === "bowtie" && (
        <group position={[0, 1.2, 0.26]}>
          {[-1, 1].map((s) => (
            <mesh key={s} position={[s * 0.06, 0, 0]} rotation={[0, 0, s * (Math.PI / 2)]}>
              <coneGeometry args={[0.055, 0.12, 4]} />
              <Clay color="#7a2e3a" />
            </mesh>
          ))}
        </group>
      )}
      <group ref={head} position={[0, 1.52, 0]}>
        <mesh castShadow>
          <sphereGeometry args={[0.33, 22, 16]} />
          <Clay color={look.skin} />
        </mesh>
        {[-0.33, 0.33].map((ex) => (
          <mesh key={ex} position={[ex, 0, 0]}>
            <sphereGeometry args={[0.06, 8, 6]} />
            <Clay color={look.skin} />
          </mesh>
        ))}
        {[-0.125, 0.125].map((ex) => (
          <group key={ex}>
            <mesh position={[ex, 0.03, 0.305]}>
              <sphereGeometry args={[0.036, 8, 6]} />
              <Clay color={DARK} />
            </mesh>
            <mesh position={[ex * 1.55, -0.07, 0.275]} scale={[1, 0.7, 0.4]}>
              <sphereGeometry args={[0.05, 8, 6]} />
              <meshStandardMaterial color="#f28b82" transparent opacity={0.5} roughness={1} />
            </mesh>
          </group>
        ))}
        {/* smile */}
        <mesh position={[0, -0.085, 0.305]} rotation={[0.15, 0, Math.PI]}>
          <torusGeometry args={[0.065, 0.012, 5, 12, Math.PI]} />
          <Clay color={DARK} />
        </mesh>
        <Hair look={look} />
        <Accessory look={look} />
      </group>
      {/* arms and hands */}
      <mesh ref={armL} castShadow>
        <capsuleGeometry args={[0.085, 1, 3, 8]} />
        <Clay color={look.shirt} />
      </mesh>
      <mesh ref={armR} castShadow>
        <capsuleGeometry args={[0.085, 1, 3, 8]} />
        <Clay color={look.shirt} />
      </mesh>
      <mesh ref={handL}>
        <sphereGeometry args={[0.085, 10, 8]} />
        <Clay color={look.skin} />
      </mesh>
      <mesh ref={handR}>
        <sphereGeometry args={[0.085, 10, 8]} />
        <Clay color={look.skin} />
      </mesh>

      {/* thinking: a turning ink-brush swirl */}
      <group position={[0.62, 2.0, 0]} rotation={[-0.35, 0.4, 0]}>
        <group ref={swirl} visible={false}>
          <mesh geometry={swirlGeo}>
            <meshBasicMaterial color={INK.indigo} />
          </mesh>
          <mesh geometry={swirlGeo} scale={0.55} position={[0, 0, 0.03]} rotation={[0, 0, 2.2]}>
            <meshBasicMaterial color={agent.color} />
          </mesh>
          {[INK.sakura, INK.gold, INK.matcha].map((c, i) => (
            <mesh key={c} position={[Math.cos(i * 2.1) * 0.42, Math.sin(i * 2.1) * 0.42, 0]}>
              <circleGeometry args={[0.045 + i * 0.012, 8]} />
              <meshBasicMaterial color={c} />
            </mesh>
          ))}
        </group>
      </group>

      {/* desk */}
      <group position={[0, 0, DESK_Z]}>
        <mesh position={[0, DESK_TOP - 0.04, 0]} castShadow receiveShadow>
          <boxGeometry args={[agent.id === "maya" ? 2.3 : 2.0, 0.08, 0.92]} />
          <Clay color={INK.wood} />
        </mesh>
        {[-1, 1].map((s) => (
          <mesh key={s} position={[s * 0.86, (DESK_TOP - 0.08) / 2, 0]} castShadow>
            <boxGeometry args={[0.1, DESK_TOP - 0.08, 0.8]} />
            <Clay color={INK.woodDark} />
          </mesh>
        ))}
        {/* front modesty panel in the agent's colour, like an ink wash */}
        <mesh position={[0, 0.45, 0.4]}>
          <boxGeometry args={[1.62, 0.5, 0.04]} />
          <Clay color={INK.woodLight} />
        </mesh>
        <mesh position={[0, 0.45, 0.425]}>
          <planeGeometry args={[1.3, 0.14]} />
          <meshStandardMaterial color={agent.color} roughness={1} />
        </mesh>
        {/* slim monitor, turned to the character */}
        <group position={[-0.58, DESK_TOP, 0.02]} rotation={[0, 2.45, 0]}>
          <mesh position={[0, 0.36, 0]} castShadow>
            <boxGeometry args={[0.78, 0.46, 0.035]} />
            <Clay color="#2d3340" />
          </mesh>
          <mesh position={[0, 0.36, 0.019]}>
            <planeGeometry args={[0.72, 0.4]} />
            <meshStandardMaterial color="#dbeeff" emissive="#9cc8ff" emissiveIntensity={0.9} roughness={0.6} />
          </mesh>
          <mesh position={[0, 0.36, -0.019]} rotation={[0, Math.PI, 0]}>
            <circleGeometry args={[0.05, 12]} />
            <meshStandardMaterial color={agent.color} emissive={agent.color} emissiveIntensity={0.8} />
          </mesh>
          <mesh position={[0, 0.08, -0.02]}>
            <boxGeometry args={[0.05, 0.16, 0.03]} />
            <Clay color="#2d3340" />
          </mesh>
          <mesh position={[0, 0.01, -0.02]}>
            <boxGeometry args={[0.26, 0.02, 0.16]} />
            <Clay color="#2d3340" />
          </mesh>
        </group>
        {/* keyboard and papers */}
        <mesh position={[0, DESK_TOP + 0.015, -0.27]}>
          <boxGeometry args={[0.6, 0.03, 0.2]} />
          <Clay color="#eef0f3" />
        </mesh>
        <mesh position={[-0.05, DESK_TOP + 0.006, 0.18]} rotation={[0, 0.25, 0]}>
          <boxGeometry args={[0.3, 0.012, 0.4]} />
          <Clay color="#fffdf6" />
        </mesh>
        {/* a little green on every desk; a warm lamp on some */}
        {index % 3 === 0 ? (
          <group position={[0.78, DESK_TOP, 0.22]}>
            <mesh position={[0, 0.02, 0]}>
              <cylinderGeometry args={[0.09, 0.1, 0.04, 10]} />
              <Clay color={INK.woodDark} />
            </mesh>
            <mesh position={[0, 0.2, 0]}>
              <cylinderGeometry args={[0.012, 0.012, 0.36, 5]} />
              <Clay color={INK.woodDark} />
            </mesh>
            <mesh position={[0, 0.42, 0]}>
              <sphereGeometry args={[0.11, 12, 10]} />
              <meshStandardMaterial color="#fff1d0" emissive="#ffc46b" emissiveIntensity={1.3} roughness={1} />
            </mesh>
          </group>
        ) : (
          <mesh position={[0.8, DESK_TOP + 0.06, 0.24]} castShadow>
            <cylinderGeometry args={[0.09, 0.07, 0.12, 10]} />
            <Clay color={index % 2 ? INK.indigo : "#8a5e3a"} />
          </mesh>
        )}
        {index % 3 !== 0 && (
          <mesh position={[0.8, DESK_TOP + 0.2, 0.24]} scale={[1, 0.8, 1]}>
            <icosahedronGeometry args={[0.15, 1]} />
            <meshStandardMaterial color={index % 2 ? INK.sakura : "#6fa055"} roughness={1} flatShading />
          </mesh>
        )}
      </group>

      {/* tea cup (lifted when sipping) */}
      <group ref={cup} position={CUP_HOME.toArray() as V3}>
        <mesh castShadow>
          <cylinderGeometry args={[0.07, 0.055, 0.13, 12]} />
          <Clay color={agent.color} />
        </mesh>
        <mesh position={[0, 0.058, 0]}>
          <cylinderGeometry args={[0.058, 0.058, 0.012, 12]} />
          <Clay color="#9db36a" />
        </mesh>
      </group>
    </group>
  );
}
