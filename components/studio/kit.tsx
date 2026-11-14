"use client";

import { useMemo } from "react";
import * as THREE from "three";
import { Box, Cyl, Dynamic, type V3 } from "./bits";
import { useSceneActions } from "./env";
import { Fern, PlanterRow, Pot, Vine, VineRow } from "./Greenery";
import { LIVE_KINDS, liveScreenMat, type LiveKind } from "./liveScreens";
import { dataGlassMat, glassMat, mossMat, panelTexture, screenMat, sheetMat, type PanelKind } from "./mats";
import { INK, glow, loft, matte, paper, screenTexture, seeded, type ScreenKind } from "./paper";

/**
 * The kit every room is built from: walls, paper screens, desks, shelves, lanterns, screens.
 * One kit means one look: the same desk size, the same post and beam sizes, the same spacing everywhere.
 */

export const wood = () => matte(INK.wood, { roughness: 0.78 });
export const woodLight = () => matte(INK.woodLight, { roughness: 0.75 });
export const woodDark = () => matte(INK.woodDark, { roughness: 0.8 });
export const plaster = () => paper(INK.plaster, { grain: 0.35 });
const T = 0.1; // wall thickness

/** One sliding paper screen. `w` runs along its local x. The paper glows softly in the evening. */
export function Shoji({ at, rotY = 0, w, h, cols = 4, rows = 6 }: { at: V3; rotY?: number; w: number; h: number; cols?: number; rows?: number }) {
  const t = 0.016;
  return (
    <group position={at} rotation={[0, rotY, 0]}>
      <Box size={[w, h, 0.012]} at={[0, 0, 0]} mat={glow(INK.paperWarm, "lamp", 0.42)} />
      {Array.from({ length: cols - 1 }, (_, i) => (
        <Box key={`c${i}`} size={[t, h, 0.014]} at={[-w / 2 + (w * (i + 1)) / cols, 0, 0.012]} mat={woodDark()} cast={false} />
      ))}
      {Array.from({ length: rows - 1 }, (_, j) => (
        <Box key={`r${j}`} size={[w, t, 0.014]} at={[0, -h / 2 + (h * (j + 1)) / rows, 0.012]} mat={woodDark()} cast={false} />
      ))}
      <Box size={[w + 0.05, 0.05, 0.04]} at={[0, h / 2, 0.005]} mat={woodDark()} />
      <Box size={[w + 0.05, 0.06, 0.04]} at={[0, -h / 2, 0.005]} mat={woodDark()} />
      <Box size={[0.045, h, 0.04]} at={[-w / 2, 0, 0.005]} mat={woodDark()} />
      <Box size={[0.045, h, 0.04]} at={[w / 2, 0, 0.005]} mat={woodDark()} />
    </group>
  );
}

const OLD_KINDS = ["status", "chart", "nodes", "welcome"];

/** A wall screen in a slim dark frame. The "live-" kinds show what is really going on in the office. */
export function Screen({ at, rotY = 0, w = 0.62, h = 0.4, kind }: { at: V3; rotY?: number; w?: number; h?: number; kind: ScreenKind | PanelKind | LiveKind }) {
  const mat = (LIVE_KINDS as string[]).includes(kind)
    ? liveScreenMat(kind as LiveKind)
    : OLD_KINDS.includes(kind) ? glow(INK.screen, "screen", 0.9, screenTexture(kind as ScreenKind)) : screenMat(kind as PanelKind);
  return (
    <group position={at} rotation={[0, rotY, 0]}>
      <Box size={[w + 0.05, h + 0.05, 0.03]} at={[0, 0, 0]} mat={matte("#2b2b30")} />
      <mesh position={[0, 0, 0.017]} material={mat}>
        <planeGeometry args={[w, h]} />
      </mesh>
    </group>
  );
}

const CLICK = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });

/** The jobs board on a wall: the live list of jobs. Clicking it opens the full board, where a job can be picked. */
export function JobsBoard({ at, rotY = 0, w, h }: { at: V3; rotY?: number; w: number; h: number }) {
  const { openBoard } = useSceneActions();
  const hover = (on: boolean) => () => void (document.body.style.cursor = on ? "pointer" : "");
  return (
    <>
      <Screen at={at} rotY={rotY} w={w} h={h} kind="live-jobs" />
      <Dynamic at={at} rot={[0, rotY, 0]}>
        <mesh
          position={[0, 0, 0.03]}
          material={CLICK}
          onClick={(e) => {
            e.stopPropagation();
            openBoard();
          }}
          onPointerOver={(e) => {
            e.stopPropagation();
            hover(true)();
          }}
          onPointerOut={hover(false)}
        >
          <planeGeometry args={[w + 0.05, h + 0.05]} />
        </mesh>
      </Dynamic>
    </>
  );
}

/** An invisible plate over Sam's cabinet: clicking the cabinet opens the settings. */
export function SettingsSpot({ at, w, h }: { at: V3; w: number; h: number }) {
  const { openSettings } = useSceneActions();
  const hover = (on: boolean) => () => void (document.body.style.cursor = on ? "pointer" : "");
  return (
    <Dynamic at={at}>
      <mesh
        material={CLICK}
        onClick={(e) => {
          e.stopPropagation();
          openSettings();
        }}
        onPointerOver={(e) => {
          e.stopPropagation();
          hover(true)();
        }}
        onPointerOut={hover(false)}
      >
        <planeGeometry args={[w, h]} />
      </mesh>
    </Dynamic>
  );
}

/** A sheet of paper pinned to a wall or lying on a table (blueprints, sticky notes, an agenda). */
export function Sheet({ at, rot, w, h, kind }: { at: V3; rot?: V3; w: number; h: number; kind: PanelKind }) {
  return (
    <mesh position={at} rotation={rot} material={sheetMat(kind)} receiveShadow>
      <planeGeometry args={[w, h]} />
    </mesh>
  );
}

/** A round paper lantern hanging from a beam. */
export function PaperLantern({ at, drop = 0.4, size = 1, tint = INK.lamp }: { at: V3; drop?: number; size?: number; tint?: string }) {
  const geo = useMemo(
    () =>
      loft(
        [
          { y: -0.2, rx: 0.07, rz: 0.07 }, { y: -0.17, rx: 0.13, rz: 0.13 }, { y: -0.09, rx: 0.185, rz: 0.185 }, { y: 0, rx: 0.2, rz: 0.2 },
          { y: 0.09, rx: 0.185, rz: 0.185 }, { y: 0.17, rx: 0.13, rz: 0.13 }, { y: 0.2, rx: 0.07, rz: 0.07 },
        ],
        12,
      ),
    [],
  );
  return (
    <group position={at}>
      <Cyl d={0.008} h={drop} at={[0, -drop / 2, 0]} mat={matte("#3a2c22")} low cast={false} />
      <group position={[0, -drop - 0.2 * size, 0]} scale={size}>
        <mesh geometry={geo} material={glow(tint, "lamp", 1.5)} />
        <Cyl d={0.15} h={0.03} at={[0, 0.21, 0]} mat={matte("#2e241c")} cast={false} />
        <Cyl d={0.15} h={0.03} at={[0, -0.21, 0]} mat={matte("#2e241c")} cast={false} />
      </group>
    </group>
  );
}

/** A standing paper lamp. */
export function FloorLamp({ at }: { at: V3 }) {
  return (
    <group position={at}>
      <Box size={[0.24, 0.5, 0.24]} at={[0, 0.3, 0]} mat={glow(INK.lamp, "lamp", 1.5)} />
      {[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, z], i) => (
        <Box key={i} size={[0.025, 0.62, 0.025]} at={[x * 0.125, 0.31, z * 0.125]} mat={woodDark()} />
      ))}
      <Box size={[0.3, 0.02, 0.3]} at={[0, 0.63, 0]} mat={woodDark()} />
    </group>
  );
}

export type BackStyle = "window" | "shoji" | "plaster" | "moss";
export type LeftStyle = "shoji" | "glass" | "plaster";

/**
 * Walls, posts and beams of one room. The room is centred on its own origin, floor at y = 0.
 * The front is open to the viewer; the right side is a low partition with a planter, so the view stays clear.
 */
export function RoomShell({ w, d, h, back = "plaster", left = "shoji", seed = 1 }: { w: number; d: number; h: number; back?: BackStyle; left?: LeftStyle; seed?: number }) {
  const x0 = -w / 2;
  const x1 = w / 2;
  const z0 = -d / 2;
  const z1 = d / 2;
  const panelH = 2.26;
  const panelY = 0.3 + panelH / 2;
  const nBack = Math.max(2, Math.floor((w - 0.3) / 1.15));
  const backPanel = (w - 0.3) / nBack;
  const nLeft = Math.max(2, Math.floor((d - 0.3) / 1.15));
  const leftPanel = (d - 0.3) / nLeft;
  const winW = w * 0.62;
  return (
    <group>
      {/* ----- back wall ----- */}
      {(back === "plaster" || back === "moss") && (
        <>
          <Box size={[w, h, T]} at={[0, h / 2, z0 - T / 2]} mat={plaster()} />
          <Box size={[w - 0.2, 0.42, 0.03]} at={[0, 0.21, z0 + 0.015]} mat={woodLight()} cast={false} />
        </>
      )}
      {back === "moss" && (
        <group position={[0, 1.55, z0 + 0.05]}>
          <Box size={[w - 0.9, 1.9, 0.05]} at={[0, 0, -0.01]} mat={woodDark()} />
          <Box size={[w - 1.02, 1.78, 0.07]} at={[0, 0, 0.01]} mat={mossMat()} />
          <Box size={[w - 1.1, 0.02, 0.03]} at={[0, -0.98, 0.06]} mat={glow("#cfe8a8", "lamp", 2)} cast={false} />
        </group>
      )}
      {back === "shoji" && (
        <>
          <Box size={[w, 0.3, T]} at={[0, 0.15, z0 - T / 2]} mat={woodLight()} />
          <Box size={[w, h - 0.3 - panelH, T]} at={[0, h - (h - 0.3 - panelH) / 2, z0 - T / 2]} mat={plaster()} />
          {Array.from({ length: nBack }, (_, i) => (
            <Shoji key={i} at={[x0 + 0.15 + backPanel * (i + 0.5), panelY, z0 + 0.01]} w={backPanel - 0.04} h={panelH} rows={8} />
          ))}
        </>
      )}
      {back === "window" && (
        <>
          <Box size={[(w - winW) / 2, h, T]} at={[x0 + (w - winW) / 4, h / 2, z0 - T / 2]} mat={plaster()} />
          <Box size={[(w - winW) / 2, h, T]} at={[x1 - (w - winW) / 4, h / 2, z0 - T / 2]} mat={plaster()} />
          <Box size={[winW, 0.7, T]} at={[0, 0.35, z0 - T / 2]} mat={woodLight()} />
          <Box size={[winW, h - 2.42, T]} at={[0, h - (h - 2.42) / 2, z0 - T / 2]} mat={plaster()} />
          <Box size={[winW + 0.1, 0.06, 0.22]} at={[0, 0.72, z0 + 0.04]} mat={wood()} />
          <mesh position={[0, 1.57, z0 - 0.03]} material={glassMat()}>
            <planeGeometry args={[winW, 1.7]} />
          </mesh>
          <Shoji at={[-winW / 2 + 0.5, 1.57, z0 + 0.02]} w={0.96} h={1.68} cols={3} />
          <Shoji at={[winW / 2 - 0.5, 1.57, z0 + 0.02]} w={0.96} h={1.68} cols={3} />
        </>
      )}

      {/* ----- left wall ----- */}
      {left === "plaster" ? (
        <Box size={[T, h, d]} at={[x0 - T / 2, h / 2, 0]} mat={plaster()} />
      ) : (
        <>
          <Box size={[T, 0.3, d]} at={[x0 - T / 2, 0.15, 0]} mat={woodLight()} />
          <Box size={[T, h - 0.3 - panelH, d]} at={[x0 - T / 2, h - (h - 0.3 - panelH) / 2, 0]} mat={plaster()} />
          {Array.from({ length: nLeft }, (_, i) => {
            const z = z0 + 0.15 + leftPanel * (i + 0.5);
            const isGlass = left === "glass" && i > 0 && i < nLeft - 1 && Math.abs(i - (nLeft - 1) / 2) < 1.1;
            return isGlass ? (
              <group key={i}>
                <mesh position={[x0 - 0.02, panelY, z]} rotation={[0, Math.PI / 2, 0]} material={glassMat()}>
                  <planeGeometry args={[leftPanel, panelH]} />
                </mesh>
                <mesh position={[x0 + 0.01, panelY, z]} rotation={[0, Math.PI / 2, 0]} material={dataGlassMat()}>
                  <planeGeometry args={[leftPanel - 0.06, panelH - 0.06]} />
                </mesh>
              </group>
            ) : (
              <Shoji key={i} at={[x0 + 0.01, panelY, z]} rotY={Math.PI / 2} w={leftPanel - 0.04} h={panelH} rows={8} />
            );
          })}
        </>
      )}

      {/* ----- right side: low wood-and-glass partition with a planter ----- */}
      <Box size={[T, 0.5, d - 1.6]} at={[x1 + T / 2, 0.25, -0.8]} mat={woodLight()} />
      <mesh position={[x1 + T / 2, 0.74, -0.8]} rotation={[0, Math.PI / 2, 0]} material={glassMat()}>
        <planeGeometry args={[d - 1.6, 0.48]} />
      </mesh>
      <Box size={[0.3, 0.14, d - 1.6]} at={[x1 + T / 2, 1.05, -0.8]} mat={woodDark()} />
      <PlanterRow from={[x1 + T / 2, 1.12, z0 + 0.5]} to={[x1 + T / 2, 1.12, z1 - 2.0]} count={Math.max(3, Math.round((d - 2) / 1.1))} seed={seed + 3} scale={0.55} />

      {/* ----- posts and beams ----- */}
      {[[x0, z0], [x1, z0], [x0, z1], [x1, z1], [x1, z1 - 1.6]].map(([x, z], i) => (
        <Box key={i} size={[0.14, h, 0.14]} at={[x, h / 2, z]} mat={wood()} />
      ))}
      <Box size={[w + 0.3, 0.2, 0.18]} at={[0, h + 0.1, z0]} mat={woodDark()} />
      <Box size={[0.18, 0.2, d + 0.3]} at={[x0, h + 0.1, 0]} mat={woodDark()} />
      <Box size={[0.18, 0.2, d + 0.3]} at={[x1, h + 0.1, 0]} mat={woodDark()} />
      <Box size={[w + 0.3, 0.18, 0.16]} at={[0, h - 0.02, z0 + d * 0.33]} mat={woodDark()} />
    </group>
  );
}

/** A wooden chair with a cushion in the agent's colour. */
export function Chair({ accent, at, rotY = 0, back = true }: { accent: string; at?: V3; rotY?: number; back?: boolean }) {
  return (
    <group position={at} rotation={[0, rotY, 0]}>
      <Box size={[0.46, 0.04, 0.44]} at={[0, 0.43, 0]} mat={wood()} />
      <Box size={[0.42, 0.045, 0.4]} at={[0, 0.47, 0]} mat={paper(accent)} />
      {[[-0.2, -0.19], [0.2, -0.19], [-0.2, 0.19], [0.2, 0.19]].map(([x, z], i) => (
        <Box key={i} size={[0.04, 0.43, 0.04]} at={[x, 0.215, z]} mat={wood()} />
      ))}
      {back && <Box size={[0.44, 0.34, 0.035]} at={[0, 0.72, -0.21]} rot={[-0.08, 0, 0]} mat={wood()} />}
    </group>
  );
}

/** The small plant on every desk: the agent waters it now and then. */
export function DeskPlant({ at, seed = 1 }: { at: V3; seed?: number }) {
  return (
    <group position={at}>
      <Pot d={0.13} h={0.1} color={INK.indigoDeep} />
      <Fern at={[0, 0.1, 0]} scale={0.3} seed={seed} fronds={8} />
    </group>
  );
}

/**
 * The standard desk with its chair. Its centre is this group's origin; the person sits at [0, 0, -0.58].
 * The stripe on the front and the cushion carry the agent's colour.
 */
export function WorkDesk({ accent, w = 1.9, lamp = true, plant = true }: { accent: string; w?: number; lamp?: boolean; plant?: boolean }) {
  const shade = useMemo(() => loft([{ y: 0, rx: 0.09, rz: 0.09 }, { y: 0.14, rx: 0.055, rz: 0.055 }], 12, 2, "top"), []);
  const nSlats = Math.round((w - 0.1) / 0.08);
  return (
    <group>
      <Box size={[w, 0.05, 0.82]} at={[0, 0.715, 0]} mat={woodLight()} />
      <Box size={[w - 0.06, 0.69, 0.04]} at={[0, 0.345, 0.385]} mat={woodDark()} />
      {Array.from({ length: nSlats }, (_, i) => (
        <Box key={i} size={[0.028, 0.62, 0.03]} at={[-(nSlats - 1) * 0.04 + i * 0.08, 0.36, 0.43]} mat={woodLight()} cast={false} />
      ))}
      <Box size={[0.04, 0.69, 0.78]} at={[-w / 2 + 0.05, 0.345, 0]} mat={wood()} />
      <Box size={[0.04, 0.69, 0.78]} at={[w / 2 - 0.05, 0.345, 0]} mat={wood()} />
      <Box size={[w - 0.06, 0.035, 0.012]} at={[0, 0.61, 0.447]} mat={paper(accent)} cast={false} />
      <Box size={[w - 0.12, 0.014, 0.02]} at={[0, 0.682, 0.44]} mat={glow(INK.lamp, "lamp", 2.4)} cast={false} />

      {/* keyboard */}
      <Box size={[0.38, 0.014, 0.13]} at={[0, 0.748, -0.18]} mat={matte("#35353c")} cast={false} />
      <Box size={[0.36, 0.004, 0.11]} at={[0, 0.756, -0.18]} mat={matte("#4a4a55")} cast={false} />

      {lamp && (
        <group position={[-w / 2 + 0.3, 0.74, -0.16]}>
          <Cyl d={0.12} h={0.02} at={[0, 0.01, 0]} mat={woodDark()} />
          <Cyl d={0.014} h={0.3} at={[0, 0.16, 0]} mat={matte("#2e2e33")} low />
          <mesh geometry={shade} position={[0, 0.27, 0]} material={glow(INK.lamp, "lamp", 2.2)} />
        </group>
      )}

      {/* the small plant the agent waters now and then */}
      {plant && <DeskPlant at={[0.52, 0.74, -0.06]} seed={Math.round(w * 10)} />}
      <Chair accent={accent} at={[0, 0, -0.58]} />
    </group>
  );
}

const BOOK_COLORS = [INK.indigo, "#b5473a", INK.matchaDeep, INK.gold, "#6a4a7a", "#d9c7a0", INK.sakuraDeep, "#3f6a78"];

/** A bookshelf filled with paper books. `w` runs along local x; it stands with its back at z = 0. */
export function Shelf({ at, rotY = 0, w, h, levels = 4, seed = 1, fill = 0.9 }: { at: V3; rotY?: number; w: number; h: number; levels?: number; seed?: number; fill?: number }) {
  const books = useMemo(() => {
    const rnd = seeded(seed * 131);
    const out: { p: V3; s: V3; c: string; lean: number }[] = [];
    const gap = (h - 0.1) / levels;
    for (let l = 0; l < levels; l++) {
      let x = -w / 2 + 0.07;
      while (x < -w / 2 + 0.07 + (w - 0.16) * fill) {
        const t = 0.035 + rnd() * 0.04;
        const bh = gap * (0.55 + rnd() * 0.3);
        if (rnd() < 0.12) { x += 0.1; continue; }
        out.push({ p: [x + t / 2, 0.07 + l * gap + bh / 2, 0.14], s: [t, bh, 0.19 + rnd() * 0.04], c: BOOK_COLORS[Math.floor(rnd() * BOOK_COLORS.length)], lean: rnd() < 0.08 ? 0.18 : 0 });
        x += t + 0.004;
      }
    }
    return out;
  }, [w, h, levels, seed, fill]);
  const gap = (h - 0.1) / levels;
  return (
    <group position={at} rotation={[0, rotY, 0]}>
      <Box size={[w, h, 0.03]} at={[0, h / 2, 0.015]} mat={woodDark()} />
      <Box size={[0.05, h, 0.3]} at={[-w / 2 + 0.025, h / 2, 0.15]} mat={wood()} />
      <Box size={[0.05, h, 0.3]} at={[w / 2 - 0.025, h / 2, 0.15]} mat={wood()} />
      {Array.from({ length: levels + 1 }, (_, l) => (
        <Box key={l} size={[w, 0.04, 0.3]} at={[0, 0.04 + l * gap, 0.15]} mat={wood()} />
      ))}
      {books.map((b, i) => (
        <Box key={i} size={b.s} at={b.p} rot={[0, 0, b.lean]} mat={paper(b.c)} cast={false} />
      ))}
    </group>
  );
}

/** A low cabinet with drawers; each drawer has a tiny status light. */
export function Drawers({ at, rotY = 0, w, h, cols, rows, color = "#33363d" }: { at: V3; rotY?: number; w: number; h: number; cols: number; rows: number; color?: string }) {
  return (
    <group position={at} rotation={[0, rotY, 0]}>
      <Box size={[w, h, 0.5]} at={[0, h / 2, 0.25]} mat={matte(color, { roughness: 0.6 })} />
      {Array.from({ length: cols * rows }, (_, i) => {
        const c = i % cols;
        const r = Math.floor(i / cols);
        const dw = (w - 0.08) / cols;
        const dh = (h - 0.08) / rows;
        return (
          <group key={i} position={[-w / 2 + 0.04 + dw * (c + 0.5), 0.04 + dh * (r + 0.5), 0.5]}>
            <Box size={[dw - 0.03, dh - 0.03, 0.02]} at={[0, 0, 0.005]} mat={woodLight()} cast={false} />
            <Box size={[0.07, 0.014, 0.02]} at={[0, -dh * 0.18, 0.02]} mat={matte("#2b2b30")} cast={false} />
            <Box size={[0.018, 0.018, 0.008]} at={[dw / 2 - 0.05, dh * 0.24, 0.018]} mat={glow((i * 7) % 5 === 2 ? "#ffd27a" : "#7fe6b0", "screen", 2.2)} cast={false} />
          </group>
        );
      })}
    </group>
  );
}

/** A small server rack with status lights, ferns on top and a vine following its cable up the wall. */
export function ServerRack({ at, h = 1.45, wallH = 2.9 }: { at: V3; h?: number; wallH?: number }) {
  const rows = Math.floor((h - 0.3) / 0.19);
  return (
    <group position={at}>
      <Box size={[0.62, h, 0.6]} at={[0, h / 2, 0]} mat={matte("#33363d", { roughness: 0.55 })} />
      {Array.from({ length: rows }, (_, r) => (
        <group key={r}>
          <Box size={[0.54, 0.012, 0.01]} at={[0, 0.2 + r * 0.19, 0.303]} mat={matte("#1f2126")} cast={false} />
          {[0, 1, 2, 3, 4].map((c) => (
            <Box key={c} size={[0.03, 0.014, 0.006]} at={[-0.16 + c * 0.08, 0.3 + r * 0.19, 0.306]} mat={glow((r * 5 + c) % 7 === 3 ? "#ffd27a" : "#7fe6b0", "screen", 2.4)} cast={false} />
          ))}
        </group>
      ))}
      <Box size={[0.5, 0.1, 0.48]} at={[0, h + 0.05, 0]} mat={woodDark()} />
      <Fern at={[-0.1, h + 0.1, 0.03]} scale={0.7} seed={61} />
      <Fern at={[0.14, h + 0.1, -0.08]} scale={0.5} seed={62} fronds={8} />
      <Vine at={[0.24, h + 0.07, 0.26]} length={0.7} seed={63} />
      <Cyl d={0.022} h={wallH - h} at={[0.26, h + (wallH - h) / 2, -0.28]} mat={matte("#26282d")} low cast={false} />
      <VineRow from={[0.26, wallH, -0.24]} to={[0.26, h + 0.25, -0.24]} count={3} seed={64} min={0.25} max={0.5} />
    </group>
  );
}

/** A framed moss panel with an LED strip underneath: a small "living screen". */
export function MossPanel({ at, rotY = 0, w, h }: { at: V3; rotY?: number; w: number; h: number }) {
  return (
    <group position={at} rotation={[0, rotY, 0]}>
      <Box size={[w + 0.08, h + 0.08, 0.04]} at={[0, 0, 0]} mat={woodDark()} />
      <Box size={[w, h, 0.06]} at={[0, 0, 0.015]} mat={mossMat()} />
      <Box size={[w, 0.018, 0.025]} at={[0, -h / 2 - 0.07, 0.03]} mat={glow("#cfe8a8", "lamp", 2)} cast={false} />
    </group>
  );
}

/** Used by textures that must exist before a room draws (keeps first paint smooth). */
export function warmUpPanels(): void {
  (["jobs", "cost", "checks", "shield", "runs", "blueprint", "blueprint2", "bars", "notes", "agenda"] as PanelKind[]).forEach(panelTexture);
}
