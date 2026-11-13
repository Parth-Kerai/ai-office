import * as THREE from "three";

/**
 * Shared building blocks of the 3D office: the colour palette, a few small textures drawn in code
 * (no image files), cached materials, and helpers that build "paper" shapes.
 * Everything is shared so the whole office uses a handful of textures and materials (fast to draw).
 */

/** Sumi-e palette: warm wood and rich greens, with ink accents. */
export const INK = {
  sakura: "#f2a3b8",
  sakuraDeep: "#e27a98",
  matcha: "#8fae5d",
  matchaDeep: "#4f7d3a",
  moss: "#5c8a3c",
  fern: "#3f7a44",
  indigo: "#3b4a8a",
  indigoDeep: "#27315f",
  gold: "#d9a938",
  ink: "#2a2a33",
  paper: "#fbf4e6",
  paperWarm: "#f6e9d0",
  plaster: "#f3ead9",
  wood: "#c7996a",
  woodLight: "#e2c193",
  woodDark: "#7c5536",
  cedar: "#9a6740",
  stone: "#9a9a94",
  stoneDark: "#6f706c",
  water: "#3d8f96",
  lamp: "#ffd9a0",
  screen: "#8fe3d0",
} as const;

/** Small seeded random generator so the scene looks the same on every load. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- textures (drawn once, shared) ----------

const cache = new Map<string, unknown>();
function once<T>(key: string, make: () => T): T {
  if (!cache.has(key)) cache.set(key, make());
  return cache.get(key) as T;
}

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!];
}

function finish(c: HTMLCanvasElement, repeat?: [number, number], srgb = true): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(c);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  if (repeat) {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat[0], repeat[1]);
  }
  return tex;
}

/** Washi paper: near-white with soft fibres and specks. Multiplied with a colour, and used as a bump map. */
export function washiTexture(): THREE.CanvasTexture {
  return once("washi", () => {
    const [c, g] = canvas(256, 256);
    const rnd = seeded(11);
    g.fillStyle = "#f4f4f4";
    g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 2600; i++) {
      const v = 225 + Math.floor(rnd() * 30);
      g.fillStyle = `rgba(${v},${v},${v},${0.25 + rnd() * 0.4})`;
      g.fillRect(rnd() * 256, rnd() * 256, 1 + rnd() * 2, 1 + rnd() * 2);
    }
    for (let i = 0; i < 150; i++) {
      // long pale and dark fibres
      const dark = rnd() < 0.45;
      g.strokeStyle = dark ? `rgba(150,140,125,${0.1 + rnd() * 0.14})` : `rgba(255,255,255,${0.35 + rnd() * 0.4})`;
      g.lineWidth = 0.6 + rnd() * 0.9;
      const x = rnd() * 256;
      const y = rnd() * 256;
      const a = rnd() * Math.PI * 2;
      const len = 10 + rnd() * 34;
      g.beginPath();
      g.moveTo(x, y);
      g.quadraticCurveTo(x + Math.cos(a) * len * 0.5 + (rnd() - 0.5) * 8, y + Math.sin(a) * len * 0.5 + (rnd() - 0.5) * 8, x + Math.cos(a) * len, y + Math.sin(a) * len);
      g.stroke();
    }
    return finish(c, [1, 1]);
  });
}

/** Warm wooden floor planks, running along x. */
export function plankTexture(): THREE.CanvasTexture {
  return once("planks", () => {
    const [c, g] = canvas(512, 512);
    const rnd = seeded(7);
    const rows = 8;
    const rh = 512 / rows;
    for (let r = 0; r < rows; r++) {
      let x = -rnd() * 200;
      while (x < 512) {
        const len = 170 + rnd() * 150;
        const light = 0.9 + rnd() * 0.16;
        g.fillStyle = `rgb(${Math.round(214 * light)}, ${Math.round(170 * light)}, ${Math.round(120 * light)})`;
        g.fillRect(x, r * rh, len, rh);
        g.strokeStyle = "rgba(96,62,34,0.16)";
        g.lineWidth = 1;
        for (let k = 0; k < 5; k++) {
          const y = r * rh + 6 + rnd() * (rh - 12);
          g.beginPath();
          g.moveTo(x, y);
          g.bezierCurveTo(x + len * 0.3, y + (rnd() - 0.5) * 7, x + len * 0.6, y + (rnd() - 0.5) * 7, x + len, y + (rnd() - 0.5) * 4);
          g.stroke();
        }
        g.fillStyle = "rgba(70,44,24,0.5)";
        g.fillRect(x + len - 1.5, r * rh, 1.5, rh);
        x += len;
      }
      g.fillStyle = "rgba(70,44,24,0.5)";
      g.fillRect(0, r * rh, 512, 1.5);
    }
    return finish(c, [3, 3]);
  });
}

/** Tatami: woven rush with a dark cloth border between mats. */
export function tatamiTexture(): THREE.CanvasTexture {
  return once("tatami", () => {
    const [c, g] = canvas(256, 256);
    const rnd = seeded(3);
    g.fillStyle = "#cfd09a";
    g.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += 2) {
      g.fillStyle = `rgba(${150 + rnd() * 40},${155 + rnd() * 40},${90 + rnd() * 30},0.35)`;
      g.fillRect(0, y, 256, 1);
    }
    g.fillStyle = "#3f5a3a";
    g.fillRect(0, 0, 256, 9);
    g.fillRect(0, 247, 256, 9);
    return finish(c, [1, 1]);
  });
}

/** Moss: deep greens in soft clumps. */
export function mossTexture(): THREE.CanvasTexture {
  return once("moss", () => {
    const [c, g] = canvas(256, 256);
    const rnd = seeded(19);
    g.fillStyle = "#4c7a34";
    g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 900; i++) {
      const r = 3 + rnd() * 9;
      const shade = rnd();
      g.fillStyle = shade < 0.33 ? "rgba(58,104,44,0.55)" : shade < 0.66 ? "rgba(112,158,72,0.5)" : "rgba(86,134,54,0.55)";
      g.beginPath();
      g.arc(rnd() * 256, rnd() * 256, r, 0, Math.PI * 2);
      g.fill();
    }
    return finish(c, [2, 2]);
  });
}

/** Raked sand for the zen garden. */
export function sandTexture(): THREE.CanvasTexture {
  return once("sand", () => {
    const [c, g] = canvas(256, 256);
    g.fillStyle = "#e9dfc8";
    g.fillRect(0, 0, 256, 256);
    g.strokeStyle = "rgba(150,132,100,0.4)";
    g.lineWidth = 2;
    for (let y = 6; y < 256; y += 12) {
      g.beginPath();
      g.moveTo(0, y);
      for (let x = 0; x <= 256; x += 16) g.lineTo(x, y + Math.sin((x / 256) * Math.PI * 4) * 3);
      g.stroke();
    }
    return finish(c, [1, 1]);
  });
}

/** Gravel and moss for the ground outside. */
export function groundTexture(): THREE.CanvasTexture {
  return once("ground", () => {
    const [c, g] = canvas(256, 256);
    const rnd = seeded(41);
    g.fillStyle = "#8f9a78";
    g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 2200; i++) {
      const v = rnd();
      g.fillStyle = v < 0.5 ? `rgba(120,138,92,${0.3 + rnd() * 0.3})` : `rgba(170,172,150,${0.25 + rnd() * 0.3})`;
      g.beginPath();
      g.arc(rnd() * 256, rnd() * 256, 1 + rnd() * 3, 0, Math.PI * 2);
      g.fill();
    }
    return finish(c, [14, 14]);
  });
}

export type ScreenKind = "status" | "chart" | "nodes" | "welcome";

/** A softly glowing screen: a few calm shapes on a dark panel. Purely decorative in the preview. */
export function screenTexture(kind: ScreenKind): THREE.CanvasTexture {
  return once(`screen:${kind}`, () => {
    const [c, g] = canvas(256, 160);
    const rnd = seeded(kind.length * 31);
    g.fillStyle = "#0e1c24";
    g.fillRect(0, 0, 256, 160);
    g.lineCap = "round";
    if (kind === "status") {
      for (let i = 0; i < 4; i++) {
        g.fillStyle = i === 2 ? "#ffd27a" : "#7fe6b0";
        g.beginPath();
        g.arc(34, 30 + i * 33, 9, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = "rgba(190,235,225,0.75)";
        g.fillRect(58, 24 + i * 33, 90 + rnd() * 80, 6);
        g.fillStyle = "rgba(190,235,225,0.35)";
        g.fillRect(58, 35 + i * 33, 50 + rnd() * 60, 4);
      }
    } else if (kind === "chart") {
      g.strokeStyle = "rgba(143,227,208,0.25)";
      g.lineWidth = 1;
      for (let y = 30; y < 150; y += 28) { g.beginPath(); g.moveTo(18, y); g.lineTo(238, y); g.stroke(); }
      g.strokeStyle = "#8fe3d0";
      g.lineWidth = 4;
      g.beginPath();
      let y = 110;
      g.moveTo(20, y);
      for (let x = 44; x <= 236; x += 24) { y = Math.max(30, Math.min(130, y - 14 + rnd() * 22)); g.lineTo(x, y); }
      g.stroke();
      g.fillStyle = "#f2a3b8";
      for (let i = 0; i < 6; i++) g.fillRect(28 + i * 36, 150 - (12 + rnd() * 26), 16, 30);
    } else if (kind === "nodes") {
      const pts: [number, number][] = [[36, 80], [96, 44], [96, 116], [160, 80], [220, 50], [220, 112]];
      g.strokeStyle = "rgba(143,227,208,0.7)";
      g.lineWidth = 3;
      for (const [a, b] of [[0, 1], [0, 2], [1, 3], [2, 3], [3, 4], [3, 5]]) {
        g.beginPath();
        g.moveTo(pts[a][0], pts[a][1]);
        g.bezierCurveTo((pts[a][0] + pts[b][0]) / 2, pts[a][1], (pts[a][0] + pts[b][0]) / 2, pts[b][1], pts[b][0], pts[b][1]);
        g.stroke();
      }
      const colours = ["#ffd27a", "#8fe3d0", "#f2a3b8", "#8fe3d0", "#b7a6ff", "#7fe6b0"];
      pts.forEach(([x, y], i) => {
        g.fillStyle = colours[i];
        g.beginPath();
        g.roundRect(x - 17, y - 13, 34, 26, 7);
        g.fill();
      });
    } else {
      g.fillStyle = "rgba(143,227,208,0.9)";
      g.font = "600 30px 'Segoe UI', system-ui, sans-serif";
      g.textAlign = "center";
      g.fillText("ようこそ", 128, 70);
      g.fillStyle = "rgba(230,245,240,0.75)";
      g.font = "500 17px 'Segoe UI', system-ui, sans-serif";
      g.fillText("Welcome to the studio", 128, 104);
      g.fillStyle = "#f2a3b8";
      g.fillRect(98, 122, 60, 4);
    }
    return finish(c);
  });
}

/** Faint glowing lines for the glass "data wall". Transparent background. */
export function dataGlassTexture(): THREE.CanvasTexture {
  return once("dataglass", () => {
    const [c, g] = canvas(256, 512);
    const rnd = seeded(77);
    g.clearRect(0, 0, 256, 512);
    g.lineCap = "round";
    for (let i = 0; i < 9; i++) {
      const y = 40 + i * 52;
      g.strokeStyle = `rgba(143,227,208,${0.35 + rnd() * 0.35})`;
      g.lineWidth = 2.5;
      g.beginPath();
      let x = 20;
      g.moveTo(x, y);
      while (x < 230) {
        const step = 22 + rnd() * 40;
        const dy = rnd() < 0.5 ? 0 : (rnd() - 0.5) * 36;
        g.lineTo(x + step * 0.5, y + dy);
        g.lineTo(x + step, y + dy);
        x += step;
      }
      g.stroke();
      g.fillStyle = rnd() < 0.5 ? "rgba(242,163,184,0.9)" : "rgba(255,210,122,0.9)";
      g.beginPath();
      g.arc(20 + rnd() * 210, y, 5, 0, Math.PI * 2);
      g.fill();
    }
    return finish(c);
  });
}

// ---------- materials (cached by what they look like) ----------

interface PaperOptions {
  /** Flat facets, like folded paper. */
  folded?: boolean;
  /** Both sides visible (thin sheets). */
  thin?: boolean;
  roughness?: number;
  /** Scales the paper grain. */
  grain?: number;
  /** No visible fibres, only a faint grain: for skin and small face pieces. */
  smooth?: boolean;
}

/** Paper of any colour, with the washi grain. */
export function paper(color: string, opts: PaperOptions = {}): THREE.MeshStandardMaterial {
  const key = `paper:${color}:${opts.folded ? 1 : 0}:${opts.thin ? 1 : 0}:${opts.roughness ?? ""}:${opts.grain ?? ""}:${opts.smooth ? 1 : 0}`;
  return once(key, () => {
    const washi = washiTexture();
    return new THREE.MeshStandardMaterial({
      color,
      map: opts.smooth ? null : washi,
      bumpMap: washi,
      bumpScale: opts.smooth ? 0.08 : (opts.grain ?? 0.6),
      roughness: opts.roughness ?? 0.92,
      metalness: 0,
      flatShading: !!opts.folded,
      side: opts.thin ? THREE.DoubleSide : THREE.FrontSide,
    });
  });
}

/** Plain matte material without the paper grain (wood, stone, pots). */
export function matte(color: string, opts: { folded?: boolean; roughness?: number; thin?: boolean } = {}): THREE.MeshStandardMaterial {
  const key = `matte:${color}:${opts.folded ? 1 : 0}:${opts.roughness ?? ""}:${opts.thin ? 1 : 0}`;
  return once(key, () => new THREE.MeshStandardMaterial({
    color, roughness: opts.roughness ?? 0.85, metalness: 0, flatShading: !!opts.folded, side: opts.thin ? THREE.DoubleSide : THREE.FrontSide,
  }));
}

/**
 * Things that glow. `group` decides what drives the brightness:
 * "lamp" follows the time of day (off at noon, full at night); "screen" always glows softly.
 */
export type GlowGroup = "lamp" | "screen";
const glowing: { mat: THREE.MeshStandardMaterial; group: GlowGroup; base: number }[] = [];

export function glow(color: string, group: GlowGroup, base = 1, map?: THREE.Texture, opts: { transparent?: boolean; opacity?: number } = {}): THREE.MeshStandardMaterial {
  const key = `glow:${color}:${group}:${base}:${map?.uuid ?? ""}:${opts.opacity ?? ""}`;
  return once(key, () => {
    const mat = new THREE.MeshStandardMaterial({
      color: map ? "#ffffff" : color,
      map: map ?? null,
      emissive: color,
      emissiveMap: map ?? null,
      emissiveIntensity: base,
      roughness: 0.7,
      transparent: !!opts.transparent,
      opacity: opts.opacity ?? 1,
      side: THREE.DoubleSide,
      depthWrite: !opts.transparent,
    });
    glowing.push({ mat, group, base });
    return mat;
  });
}

/** Called every frame with the lamp level (0 day, 1 night). */
export function driveGlow(lamps: number): void {
  for (const g of glowing) {
    // Lamps keep a faint warmth by day so paper lanterns never look dead; screens brighten a little at night.
    g.mat.emissiveIntensity = g.group === "lamp" ? g.base * (0.12 + 0.88 * lamps) : g.base * (0.55 + 0.45 * lamps);
  }
}

// ---------- geometry helpers ----------

/** One horizontal slice of a lofted shape: an ellipse at height y. */
export interface Ring {
  y: number;
  rx: number;
  rz: number;
  cx?: number;
  cz?: number;
}

/** Smooths a list of rings (Catmull-Rom), adding `between` rings between each pair. */
export function smoothRings(rings: Ring[], between: number): Ring[] {
  const out: Ring[] = [];
  const at = (i: number) => rings[Math.max(0, Math.min(rings.length - 1, i))];
  const cr = (p0: number, p1: number, p2: number, p3: number, t: number) =>
    0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
  for (let i = 0; i < rings.length - 1; i++) {
    for (let k = 0; k <= between; k++) {
      const t = k / (between + 1);
      const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      out.push({
        y: b.y + (c.y - b.y) * t,
        rx: Math.max(0.0005, cr(a.rx, b.rx, c.rx, d.rx, t)),
        rz: Math.max(0.0005, cr(a.rz, b.rz, c.rz, d.rz, t)),
        cx: cr(a.cx ?? 0, b.cx ?? 0, c.cx ?? 0, d.cx ?? 0, t),
        cz: cr(a.cz ?? 0, b.cz ?? 0, c.cz ?? 0, d.cz ?? 0, t),
      });
    }
  }
  out.push({ ...rings[rings.length - 1] });
  return out;
}

/** A point on a ring. theta 0 is +x, theta 90 degrees is the front (+z). `power` above 2 makes it boxier. */
function ringXZ(r: Ring, theta: number, power: number): [number, number] {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const e = 2 / power;
  return [(r.cx ?? 0) + r.rx * Math.sign(c) * Math.abs(c) ** e, (r.cz ?? 0) + r.rz * Math.sign(s) * Math.abs(s) ** e];
}

/** The ring at any height, interpolated between its neighbours. */
export function ringAt(rings: Ring[], y: number): Ring {
  if (y <= rings[0].y) return rings[0];
  for (let i = 0; i < rings.length - 1; i++) {
    const a = rings[i];
    const b = rings[i + 1];
    if (y <= b.y) {
      const t = (y - a.y) / (b.y - a.y || 1);
      return { y, rx: a.rx + (b.rx - a.rx) * t, rz: a.rz + (b.rz - a.rz) * t, cx: (a.cx ?? 0) + ((b.cx ?? 0) - (a.cx ?? 0)) * t, cz: (a.cz ?? 0) + ((b.cz ?? 0) - (a.cz ?? 0)) * t };
    }
  }
  return rings[rings.length - 1];
}

/** A point on the lofted surface, pushed outwards by `out` metres. */
export function surfacePoint(rings: Ring[], y: number, theta: number, out = 0, power = 2): THREE.Vector3 {
  const r = ringAt(rings, y);
  const [x, z] = ringXZ(r, theta, power);
  const cx = r.cx ?? 0;
  const cz = r.cz ?? 0;
  const len = Math.hypot(x - cx, z - cz) || 1;
  return new THREE.Vector3(x + ((x - cx) / len) * out, y, z + ((z - cz) / len) * out);
}

/** Outward direction of the surface at a point (for placing things flat on it). */
export function surfaceNormal(rings: Ring[], y: number, theta: number, power = 2): THREE.Vector3 {
  const d = 0.004;
  const p = surfacePoint(rings, y, theta, 0, power);
  const du = surfacePoint(rings, y, theta + 0.05, 0, power).sub(p);
  const dv = surfacePoint(rings, Math.min(rings[rings.length - 1].y, y + d), theta, 0, power).sub(surfacePoint(rings, Math.max(rings[0].y, y - d), theta, 0, power));
  return dv.cross(du).normalize();
}

/** A closed shape made by stacking rings: bodies, sleeves, heads, pots, lanterns. */
export function loft(rings: Ring[], segments = 10, power = 2, caps: "both" | "top" | "bottom" | "none" = "both"): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const cols = segments + 1;
  const y0 = rings[0].y;
  const h = rings[rings.length - 1].y - y0 || 1;
  rings.forEach((r) => {
    for (let j = 0; j <= segments; j++) {
      const [x, z] = ringXZ(r, (j / segments) * Math.PI * 2, power);
      pos.push(x, r.y, z);
      uv.push((j / segments) * 2, ((r.y - y0) / h) * 2);
    }
  });
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < segments; j++) {
      const a = i * cols + j;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const capAt = (ringIndex: number, up: boolean) => {
    const r = rings[ringIndex];
    const centre = pos.length / 3;
    pos.push(r.cx ?? 0, r.y, r.cz ?? 0);
    uv.push(0.5, up ? 1 : 0);
    for (let j = 0; j < segments; j++) {
      const a = ringIndex * cols + j;
      if (up) idx.push(centre, a + 1, a);
      else idx.push(centre, a, a + 1);
    }
  };
  if (caps === "both" || caps === "bottom") capAt(0, false);
  if (caps === "both" || caps === "top") capAt(rings.length - 1, true);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * A sheet that hugs a lofted shape, like a cut-paper layer of hair lying on a head.
 * It covers the angles from..to (radians; 90 degrees is the front) and reaches from `top`
 * down to `edge(theta)`, floating `out` metres above the surface.
 */
export function shell(
  rings: Ring[],
  opts: { from: number; to: number; top: number | ((theta: number) => number); edge: (theta: number) => number; out: number; cols?: number; rows?: number; power?: number },
): THREE.BufferGeometry {
  const cols = opts.cols ?? 28;
  const rows = opts.rows ?? 8;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= cols; i++) {
    const theta = opts.from + ((opts.to - opts.from) * i) / cols;
    const low = opts.edge(theta);
    const high = typeof opts.top === "number" ? opts.top : opts.top(theta);
    for (let j = 0; j <= rows; j++) {
      const y = high + ((low - high) * j) / rows;
      const p = surfacePoint(rings, y, theta, opts.out, opts.power ?? 2);
      pos.push(p.x, p.y, p.z);
      uv.push((i / cols) * 2, (j / rows) * 2);
    }
  }
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const a = i * (rows + 1) + j;
      const b = a + 1;
      const c = a + rows + 1;
      const d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A flat cut-paper piece with a little thickness, from a 2D outline. */
export function cut(shape: THREE.Shape, thickness = 0.0015, curveSegments = 10): THREE.BufferGeometry {
  return new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, curveSegments });
}

/** An ellipse outline, for cut-paper pieces. */
export function ellipseShape(rx: number, ry: number, cx = 0, cy = 0): THREE.Shape {
  const s = new THREE.Shape();
  s.absellipse(cx, cy, rx, ry, 0, Math.PI * 2, false, 0);
  return s;
}
