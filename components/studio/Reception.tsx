"use client";

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { Box, Cyl, Dynamic, StaticBatch, Steam, type V3 } from "./bits";
import { useEnv } from "./env";
import { StoneLantern } from "./Garden";
import { Bonsai, Fern, Kokedama, PlanterRow, Pot, TallPlant, Vine, VineRow } from "./Greenery";
import { FloorLamp, PaperLantern, Screen, ServerRack, Shoji, plaster, wood, woodDark, woodLight, JobsBoard } from "./kit";
import { dataGlassMat, glassMat, mossMat, sandMat, tatamiMat } from "./mats";
import { INK, glow, loft, matte, paper, screenTexture } from "./paper";

/** The reception is the largest room. The front (towards the viewer) is open, like a paper diorama. */
export const ROOM = { w: 9, d: 7, h: 3 } as const;
const X0 = -ROOM.w / 2;
const X1 = ROOM.w / 2;
const Z0 = -ROOM.d / 2;
const Z1 = ROOM.d / 2;

const ROCK = new THREE.DodecahedronGeometry(1, 0);
const BLOB = new THREE.IcosahedronGeometry(1, 1);

function Shell() {
  const T = 0.1;
  return (
    <group>
      {/* ----- back wall: moss wall on the left, a wide window onto the courtyard on the right ----- */}
      <Box size={[3.7, ROOM.h, T]} at={[X0 + 1.85, ROOM.h / 2, Z0 - T / 2]} mat={plaster()} />
      <Box size={[0.9, ROOM.h, T]} at={[X1 - 0.45, ROOM.h / 2, Z0 - T / 2]} mat={plaster()} />
      <Box size={[4.4, 0.7, T]} at={[1.4, 0.35, Z0 - T / 2]} mat={woodLight()} />
      <Box size={[4.4, 0.55, T]} at={[1.4, ROOM.h - 0.275, Z0 - T / 2]} mat={plaster()} />
      <Box size={[4.5, 0.06, 0.22]} at={[1.4, 0.72, Z0 + 0.04]} mat={wood()} />
      <mesh position={[1.4, 1.58, Z0 - 0.03]} material={glassMat()}>
        <planeGeometry args={[4.4, 1.72]} />
      </mesh>
      <Shoji at={[-0.22, 1.58, Z0 + 0.02]} w={1.12} h={1.7} />
      <Shoji at={[3.02, 1.58, Z0 + 0.02]} w={1.12} h={1.7} />
      {Array.from({ length: 21 }, (_, i) => (
        <Box key={i} size={[0.02, 0.4, 0.02]} at={[-0.6 + i * 0.2, ROOM.h - 0.28, Z0 + 0.012]} mat={woodDark()} cast={false} />
      ))}
      {[X0, -0.82, 3.62, X1].map((x) => (
        <Box key={x} size={[0.14, ROOM.h, 0.14]} at={[x, ROOM.h / 2, Z0]} mat={wood()} />
      ))}

      {/* ----- left wall: paper screens with a glass "data wall" between them ----- */}
      <Box size={[T, 0.3, ROOM.d]} at={[X0 - T / 2, 0.15, 0]} mat={woodLight()} />
      <Box size={[T, 0.42, ROOM.d]} at={[X0 - T / 2, ROOM.h - 0.21, 0]} mat={plaster()} />
      <Shoji at={[X0 + 0.01, 1.44, -2.95]} rotY={Math.PI / 2} w={1.06} h={2.26} rows={8} />
      <Shoji at={[X0 + 0.01, 1.44, -1.87]} rotY={Math.PI / 2} w={1.06} h={2.26} rows={8} />
      <mesh position={[X0 - 0.02, 1.44, -0.2]} rotation={[0, Math.PI / 2, 0]} material={glassMat()}>
        <planeGeometry args={[2.16, 2.26]} />
      </mesh>
      <mesh position={[X0 + 0.01, 1.44, -0.2]} rotation={[0, Math.PI / 2, 0]} material={dataGlassMat()}>
        <planeGeometry args={[2.1, 2.2]} />
      </mesh>
      <Shoji at={[X0 + 0.01, 1.44, 1.52]} rotY={Math.PI / 2} w={1.2} h={2.26} rows={8} />
      <Shoji at={[X0 + 0.01, 1.44, 2.78]} rotY={Math.PI / 2} w={1.2} h={2.26} rows={8} />
      {[Z0, -1.32, 0.9, Z1].map((z) => (
        <Box key={z} size={[0.14, ROOM.h, 0.14]} at={[X0, ROOM.h / 2, z]} mat={wood()} />
      ))}

      {/* ----- right side: a low wood-and-glass partition with a planter on top ----- */}
      <Box size={[T, 0.5, 5.4]} at={[X1 + T / 2, 0.25, -0.8]} mat={woodLight()} />
      <mesh position={[X1 + T / 2, 0.74, -0.8]} rotation={[0, Math.PI / 2, 0]} material={glassMat()}>
        <planeGeometry args={[5.4, 0.48]} />
      </mesh>
      <Box size={[0.3, 0.14, 5.4]} at={[X1 + T / 2, 1.05, -0.8]} mat={woodDark()} />
      <PlanterRow from={[X1 + T / 2, 1.12, -3.2]} to={[X1 + T / 2, 1.12, 1.6]} count={7} seed={3} scale={0.55} />
      <Box size={[0.14, ROOM.h, 0.14]} at={[X1, ROOM.h / 2, 1.9]} mat={wood()} />
      <Box size={[0.14, ROOM.h, 0.14]} at={[X1, ROOM.h / 2, Z1]} mat={wood()} />

      {/* ----- beams: around the top, and one across the room (the front stays open to the viewer) ----- */}
      <Box size={[ROOM.w + 0.3, 0.2, 0.18]} at={[0, ROOM.h + 0.1, Z0]} mat={woodDark()} />
      <Box size={[0.18, 0.2, ROOM.d + 0.3]} at={[X0, ROOM.h + 0.1, 0]} mat={woodDark()} />
      <Box size={[0.18, 0.2, ROOM.d + 0.3]} at={[X1, ROOM.h + 0.1, 0]} mat={woodDark()} />
      <Box size={[ROOM.w + 0.3, 0.18, 0.16]} at={[0, ROOM.h - 0.02, -1.2]} mat={woodDark()} />
    </group>
  );
}

/** The moss wall with its glowing screens (the team, the jobs board, a node map), an LED strip and vines. */
function MossWall() {
  const tufts: V3[] = [[-1.25, 0.55, 0], [-0.3, -0.7, 0], [0.95, 0.15, 0], [1.3, -0.65, 0]];
  return (
    <group position={[X0 + 1.85, 1.5, Z0 + 0.06]}>
      <Box size={[3.1, 2.0, 0.06]} at={[0, 0, -0.02]} mat={woodDark()} />
      <Box size={[2.98, 1.88, 0.07]} at={[0, 0, 0.01]} mat={mossMat()} />
      {tufts.map((p, i) => (
        <group key={i} position={[p[0], p[1], 0.06]} rotation={[Math.PI / 2.4, 0, 0]}>
          <Fern at={[0, 0, 0]} scale={0.34} seed={i + 20} fronds={7} />
        </group>
      ))}
      <Screen at={[-0.85, 0.3, 0.07]} kind="live-team" />
      {/* the jobs board: click it to see every job and pick one */}
      <JobsBoard at={[0.12, -0.2, 0.07]} w={0.86} h={0.54} />
      <Screen at={[0.95, 0.42, 0.07]} kind="nodes" w={0.56} h={0.36} />
      <Box size={[2.9, 0.02, 0.03]} at={[0, -1.03, 0.06]} mat={glow("#cfe8a8", "lamp", 2)} cast={false} />
      <VineRow from={[-1.4, 0.98, 0.09]} to={[1.4, 0.98, 0.09]} count={7} seed={2} min={0.3} max={0.85} />
    </group>
  );
}

/** Maya's desk. Its accent stripe and the chair cushion carry her colour. */
function ReceptionDesk({ accent, growth }: { accent: string; growth: number }) {
  const display = useMemo(
    () => new THREE.MeshStandardMaterial({ map: screenTexture("welcome"), emissiveMap: screenTexture("welcome"), emissive: "#ffffff", emissiveIntensity: 0.75, transparent: true, opacity: 0.86, side: THREE.DoubleSide, roughness: 0.2 }),
    [],
  );
  const shade = useMemo(() => loft([{ y: 0, rx: 0.09, rz: 0.09 }, { y: 0.14, rx: 0.055, rz: 0.055 }], 12, 2, "top"), []);
  return (
    <group position={[0, 0, -0.38]}>
      <Box size={[2.56, 0.05, 0.82]} at={[0, 0.715, 0]} mat={woodLight()} />
      <Box size={[2.5, 0.69, 0.04]} at={[0, 0.345, 0.385]} mat={woodDark()} />
      {Array.from({ length: 30 }, (_, i) => (
        <Box key={i} size={[0.028, 0.62, 0.03]} at={[-1.16 + i * 0.08, 0.36, 0.43]} mat={woodLight()} cast={false} />
      ))}
      <Box size={[0.04, 0.69, 0.78]} at={[-1.23, 0.345, 0]} mat={wood()} />
      <Box size={[0.04, 0.69, 0.78]} at={[1.23, 0.345, 0]} mat={wood()} />
      <Box size={[2.5, 0.035, 0.012]} at={[0, 0.61, 0.447]} mat={paper(accent)} cast={false} />
      <Box size={[2.44, 0.014, 0.02]} at={[0, 0.682, 0.44]} mat={glow(INK.lamp, "lamp", 2.4)} cast={false} />

      {/* built-in planter at the left end */}
      <Box size={[0.4, 0.2, 0.5]} at={[-1.02, 0.84, 0.08]} mat={woodDark()} />
      <Fern at={[-1.02, 0.94, 0.08]} scale={0.62} seed={41} />
      <Fern at={[-0.95, 0.94, 0.22]} scale={0.42} seed={42} fronds={8} />
      <Vine at={[-1.1, 0.9, 0.34]} length={0.42} seed={43} leaf={0.06} />

      {/* keyboard, desk lamp, the small plant Maya waters */}
      <Box size={[0.38, 0.014, 0.13]} at={[0, 0.748, -0.18]} mat={matte("#35353c")} cast={false} />
      <Box size={[0.36, 0.004, 0.11]} at={[0, 0.756, -0.18]} mat={matte("#4a4a55")} cast={false} />
      <group position={[-0.62, 0.74, -0.16]}>
        <Cyl d={0.12} h={0.02} at={[0, 0.01, 0]} mat={woodDark()} />
        <Cyl d={0.014} h={0.3} at={[0, 0.16, 0]} mat={matte("#2e2e33")} low />
        <mesh geometry={shade} position={[0, 0.27, 0]} material={glow(INK.lamp, "lamp", 2.2)} />
      </group>
      <group position={[0.52, 0.74, -0.06]}>
        <Pot d={0.13} h={0.1} color={INK.indigoDeep} />
        <Fern at={[0, 0.1, 0]} scale={0.3} seed={44} fronds={8} />
      </group>

      {/* a glass display on a wooden foot, turned towards Maya */}
      <group position={[0.92, 0.74, 0.0]} rotation={[0, -0.62, 0]}>
        <Box size={[0.3, 0.025, 0.1]} at={[0, 0.012, 0]} mat={woodDark()} />
        <mesh position={[0, 0.2, 0]} material={display}>
          <planeGeometry args={[0.52, 0.33]} />
        </mesh>
        <Box size={[0.54, 0.012, 0.012]} at={[0, 0.37, 0]} mat={matte("#2b2b30")} cast={false} />
      </group>

      {/* the bonsai that grows with every finished job */}
      <Bonsai at={[1.02, 0.74, 0.26]} growth={growth} />

      {/* chair with a cushion in Maya's colour */}
      <group position={[0, 0, -0.58]}>
        <Box size={[0.46, 0.04, 0.44]} at={[0, 0.43, 0]} mat={wood()} />
        <Box size={[0.42, 0.045, 0.4]} at={[0, 0.47, 0]} mat={paper(accent)} />
        {[[-0.2, -0.19], [0.2, -0.19], [-0.2, 0.19], [0.2, 0.19]].map(([x, z], i) => (
          <Box key={i} size={[0.04, 0.43, 0.04]} at={[x, 0.215, z]} mat={wood()} />
        ))}
        <Box size={[0.44, 0.34, 0.035]} at={[0, 0.72, -0.21]} rot={[-0.08, 0, 0]} mat={wood()} />
      </group>
    </group>
  );
}

/** The tea corner: tatami, a low table, cushions and a floor lamp. In winter the table becomes a kotatsu. */
function TeaCorner() {
  const { look } = useEnv();
  const pot = useMemo(() => loft([{ y: 0, rx: 0.05, rz: 0.05 }, { y: 0.035, rx: 0.085, rz: 0.085 }, { y: 0.08, rx: 0.08, rz: 0.08 }, { y: 0.11, rx: 0.04, rz: 0.04 }], 10), []);
  return (
    <group position={[-3.05, 0, 2.2]}>
      <Box size={[2.5, 0.1, 2.2]} at={[0, 0.05, 0]} mat={woodDark()} />
      <Box size={[1.2, 0.02, 2.12]} at={[-0.61, 0.105, 0]} mat={tatamiMat()} cast={false} />
      <Box size={[1.2, 0.02, 2.12]} at={[0.61, 0.105, 0]} mat={tatamiMat()} cast={false} />
      {look.kotatsu && <Box size={[1.25, 0.2, 0.95]} at={[0, 0.3, 0]} mat={paper("#b5473a", { folded: true })} />}
      <Box size={[0.95, 0.04, 0.65]} at={[0, 0.42, 0]} mat={wood()} />
      {[[-0.4, -0.26], [0.4, -0.26], [-0.4, 0.26], [0.4, 0.26]].map(([x, z], i) => (
        <Box key={i} size={[0.05, 0.3, 0.05]} at={[x, 0.26, z]} mat={wood()} />
      ))}
      <group position={[0.05, 0.44, 0]}>
        <mesh geometry={pot} material={matte("#2f3136", { roughness: 0.6 })} castShadow />
        <Cyl d={0.016} h={0.08} at={[0.1, 0.07, 0]} rot={[0, 0, -0.9]} mat={matte("#2f3136")} low />
        <Steam at={[0.13, 0.1, 0]} scale={1.3} />
        {[[-0.22, 0.12], [-0.2, -0.14]].map(([x, z], i) => (
          <group key={i} position={[x, 0, z]}>
            <Cyl d={0.062} h={0.05} at={[0, 0.025, 0]} mat={paper("#efe9dc")} />
            <Cyl d={0.05} h={0.004} at={[0, 0.047, 0]} mat={matte("#9fb86a")} cast={false} />
            <Steam at={[0, 0.06, 0]} scale={0.8} />
          </group>
        ))}
        {look.camellia && (
          <group position={[0.3, 0, -0.15]}>
            <Cyl d={0.05} h={0.11} at={[0, 0.055, 0]} mat={paper(INK.indigoDeep)} />
            <mesh geometry={BLOB} scale={0.045} position={[0, 0.16, 0]} material={paper("#d8334a", { folded: true })} />
            <mesh geometry={BLOB} scale={0.018} position={[0, 0.185, 0.02]} material={paper(INK.gold, { folded: true })} />
          </group>
        )}
      </group>
      <Box size={[0.52, 0.07, 0.52]} at={[0, 0.15, 0.72]} rot={[0, 0.08, 0]} mat={paper(INK.sakuraDeep, { folded: true })} />
      <Box size={[0.52, 0.07, 0.52]} at={[0, 0.15, -0.72]} rot={[0, -0.1, 0]} mat={paper(INK.indigo, { folded: true })} />
      <FloorLamp at={[-0.98, 0.1, 0.82]} />
      {look.windChime && (
        <group position={[1.0, 2.86, -0.8]}>
          <Cyl d={0.004} h={0.34} at={[0, -0.17, 0]} mat={matte("#3a2c22")} low cast={false} />
          <mesh position={[0, -0.4, 0]} material={glow("#bfe8f2", "screen", 0.5, undefined, { transparent: true, opacity: 0.7 })}>
            <sphereGeometry args={[0.06, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.62]} />
          </mesh>
          <Box size={[0.035, 0.16, 0.002]} at={[0, -0.6, 0]} mat={paper(INK.sakura, { thin: true })} cast={false} />
        </group>
      )}
    </group>
  );
}

/** The indoor zen garden: raked sand, three stones, moss and a bamboo spout over a stone basin. */
function ZenGarden() {
  const { still } = useEnv();
  const ripple = useRef<THREE.Mesh>(null);
  const rippleMat = useMemo(() => new THREE.MeshBasicMaterial({ color: "#e6fbff", transparent: true, opacity: 0.5, depthWrite: false }), []);
  useFrame(({ clock }) => {
    const m = ripple.current;
    if (!m) return;
    const t = still ? 0.4 : (clock.elapsedTime * 0.5) % 1;
    m.scale.setScalar(0.25 + t * 0.75);
    rippleMat.opacity = 0.55 * (1 - t);
  });
  const bamboo = matte("#9fb35f");
  const rocks: { p: V3; s: V3; r: V3 }[] = [
    { p: [-0.55, 0.3, -0.25], s: [0.26, 0.24, 0.2], r: [0.2, 0.4, 0] },
    { p: [-0.15, 0.22, 0.2], s: [0.15, 0.11, 0.14], r: [0, 1.2, 0.3] },
    { p: [0.05, 0.2, -0.45], s: [0.11, 0.08, 0.12], r: [0.5, 2, 0] },
  ];
  return (
    <group position={[3.0, 0, 2.2]}>
      <Box size={[2.3, 0.16, 1.7]} at={[0, 0.08, 0]} mat={woodDark()} />
      <Box size={[2.18, 0.02, 1.58]} at={[0, 0.165, 0]} mat={sandMat()} cast={false} />
      {rocks.map((r, i) => (
        <mesh key={i} geometry={ROCK} position={r.p} scale={r.s} rotation={r.r} material={matte(INK.stoneDark, { folded: true })} castShadow />
      ))}
      <mesh geometry={BLOB} position={[-0.6, 0.17, 0.05]} scale={[0.34, 0.07, 0.24]} material={paper(INK.moss, { folded: true })} />
      <mesh geometry={BLOB} position={[0.72, 0.17, 0.48]} scale={[0.3, 0.06, 0.2]} material={paper(INK.moss, { folded: true })} />
      <group position={[0.68, 0.17, -0.28]}>
        <Cyl d={0.44} h={0.2} at={[0, 0.1, 0]} mat={matte(INK.stone, { folded: true })} low />
        <mesh position={[0, 0.203, 0]} rotation={[-Math.PI / 2, 0, 0]} material={matte(INK.water, { roughness: 0.15 })}>
          <circleGeometry args={[0.17, 16]} />
        </mesh>
        <Dynamic>
          <mesh ref={ripple} position={[0, 0.206, 0]} rotation={[-Math.PI / 2, 0, 0]} material={rippleMat}>
            <ringGeometry args={[0.13, 0.15, 20]} />
          </mesh>
        </Dynamic>
        <Cyl d={0.05} h={0.62} at={[0.3, 0.31, -0.1]} mat={bamboo} low />
        <Cyl d={0.035} h={0.4} at={[0.14, 0.52, -0.05]} rot={[0.3, 0, 1.25]} mat={bamboo} low />
        <Cyl d={0.008} h={0.26} at={[-0.02, 0.34, 0.0]} mat={matte("#cdeff5", { roughness: 0.2 })} low cast={false} />
      </group>
      <StoneLantern at={[-0.82, 0.16, 0.48]} scale={0.42} />
      <Fern at={[0.95, 0.18, 0.55]} scale={0.5} seed={51} />
    </group>
  );
}

/** A hanging scroll with an ink circle. */
function Scroll({ at }: { at: V3 }) {
  return (
    <group position={at}>
      <Box size={[0.5, 1.2, 0.01]} at={[0, 0, 0]} mat={paper(INK.paper)} cast={false} />
      <Cyl d={0.03} h={0.58} at={[0, 0.61, 0.01]} rot={[0, 0, Math.PI / 2]} mat={woodDark()} low />
      <Cyl d={0.03} h={0.58} at={[0, -0.61, 0.01]} rot={[0, 0, Math.PI / 2]} mat={woodDark()} low />
      <mesh position={[0, 0.1, 0.008]} material={matte(INK.ink)}>
        <torusGeometry args={[0.15, 0.018, 6, 40, Math.PI * 1.86]} />
      </mesh>
      <Box size={[0.05, 0.05, 0.004]} at={[0.15, -0.38, 0.008]} mat={paper("#c8402a")} cast={false} />
    </group>
  );
}

/** The reception room: Maya's desk, the tea corner, the zen garden, and plants and screens everywhere. */
export function Reception({ accent, bonsaiGrowth }: { accent: string; bonsaiGrowth: number }) {
  const { look } = useEnv();
  return (
    <StaticBatch version={`${accent}:${bonsaiGrowth}:${look.kotatsu}:${look.camellia}:${look.windChime}`}>
      <Shell />
      <MossWall />
      <ReceptionDesk accent={accent} growth={bonsaiGrowth} />
      <TeaCorner />
      <ZenGarden />
      <ServerRack at={[3.75, 0, -2.95]} wallH={2.95} />
      <Scroll at={[X1 - 0.45, 1.7, Z0 + 0.012]} />

      <PaperLantern at={[-2.9, ROOM.h - 0.1, -1.2]} drop={0.3} />
      <PaperLantern at={[2.7, ROOM.h - 0.1, -1.2]} drop={0.42} size={0.9} tint="#ffcfa6" />
      <PaperLantern at={[X0 + 0.5, ROOM.h, 2.0]} drop={0.46} size={0.85} tint="#ffd9b8" />
      <Box size={[0.5, 0.06, 0.06]} at={[X0 + 0.3, ROOM.h + 0.03, 2.0]} mat={woodDark()} />
      <PaperLantern at={[X1 - 0.5, ROOM.h, 0.6]} drop={0.4} />
      <Box size={[0.5, 0.06, 0.06]} at={[X1 - 0.3, ROOM.h + 0.03, 0.6]} mat={woodDark()} />

      <Kokedama at={[-1.25, ROOM.h - 0.1, -1.2]} drop={0.5} seed={1} />
      <Kokedama at={[1.3, ROOM.h - 0.1, -1.2]} drop={0.34} seed={2} />
      <Kokedama at={[2.05, ROOM.h - 0.1, -1.2]} drop={0.62} seed={3} />
      <VineRow from={[-0.5, ROOM.h - 0.1, -1.12]} to={[0.6, ROOM.h - 0.1, -1.12]} count={3} seed={7} min={0.18} max={0.4} />

      <TallPlant at={[-3.95, 0, -2.95]} height={1.7} seed={1} />
      <TallPlant at={[-0.6, 0, -3.05]} height={1.2} seed={2} potColor={INK.indigo} />
      <group position={[4.0, 0, 3.0]}>
        <Pot d={0.4} h={0.32} color={INK.indigoDeep} />
        <Fern at={[0, 0.32, 0]} scale={0.9} seed={71} fronds={13} />
      </group>
    </StaticBatch>
  );
}
