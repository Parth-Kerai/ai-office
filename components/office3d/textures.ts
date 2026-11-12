import * as THREE from "three";

/** Sumi-e accent palette used across the 3D office. */
export const INK = {
  sakura: "#f2a3b8",
  sakuraDeep: "#e27a98",
  matcha: "#8fae5d",
  matchaDeep: "#5f8a45",
  indigo: "#3b4a8a",
  gold: "#d9a938",
  black: "#2a2a33",
  paper: "#fff7e8",
  wood: "#c99c6b",
  woodLight: "#e0bd8d",
  woodDark: "#8a5e3a",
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

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!];
}

function finish(c: HTMLCanvasElement, repeat?: [number, number]): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  if (repeat) {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat[0], repeat[1]);
  }
  return tex;
}

/** Warm wooden floor planks. */
export function plankTexture(repeat: [number, number]): THREE.CanvasTexture {
  const [c, g] = canvas(512, 512);
  const rnd = seeded(7);
  const rows = 8;
  const rh = 512 / rows;
  for (let r = 0; r < rows; r++) {
    let x = -rnd() * 200;
    while (x < 512) {
      const len = 170 + rnd() * 150;
      const light = 0.92 + rnd() * 0.14;
      g.fillStyle = `rgb(${Math.round(222 * light)}, ${Math.round(184 * light)}, ${Math.round(138 * light)})`;
      g.fillRect(x, r * rh, len, rh);
      g.strokeStyle = "rgba(120, 78, 40, 0.07)";
      g.lineWidth = 1;
      for (let i = 0; i < 5; i++) {
        const y = r * rh + 6 + rnd() * (rh - 12);
        g.beginPath();
        g.moveTo(x + 4, y);
        g.bezierCurveTo(x + len * 0.3, y + rnd() * 5 - 2.5, x + len * 0.6, y + rnd() * 5 - 2.5, x + len - 4, y);
        g.stroke();
      }
      g.fillStyle = "rgba(110, 70, 36, 0.3)";
      g.fillRect(x + len - 1.5, r * rh, 1.5, rh);
      x += len;
    }
    g.fillStyle = "rgba(110, 70, 36, 0.3)";
    g.fillRect(0, r * rh, 512, 1.5);
  }
  return finish(c, repeat);
}

/** Tatami mats laid out in a cols x rows grid with dark cloth borders. */
export function tatamiTexture(cols: number, rows: number): THREE.CanvasTexture {
  const mw = 256;
  const mh = 192;
  const [c, g] = canvas(cols * mw, rows * mh);
  const rnd = seeded(11);
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const x = i * mw;
      const y = j * mh;
      const tint = rnd() * 10;
      g.fillStyle = `rgb(${206 + tint}, ${212 + tint}, ${158 + tint})`;
      g.fillRect(x, y, mw, mh);
      g.strokeStyle = "rgba(118, 132, 70, 0.22)";
      g.lineWidth = 1;
      for (let k = 4; k < mh; k += 4) {
        g.beginPath();
        g.moveTo(x, y + k);
        g.lineTo(x + mw, y + k);
        g.stroke();
      }
      g.strokeStyle = "#4b5c3c";
      g.lineWidth = 12;
      g.strokeRect(x + 6, y + 6, mw - 12, mh - 12);
    }
  }
  return finish(c);
}

/** Raked sand for the small rock garden. */
export function sandTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(512, 320);
  g.fillStyle = "#efe6d2";
  g.fillRect(0, 0, 512, 320);
  g.strokeStyle = "rgba(170, 150, 110, 0.45)";
  g.lineWidth = 2;
  for (let y = 14; y < 320; y += 14) {
    g.beginPath();
    g.moveTo(0, y);
    for (let x = 0; x <= 512; x += 32) g.lineTo(x, y + Math.sin(x / 60 + y / 40) * 4);
    g.stroke();
  }
  for (const [cx, cy] of [
    [150, 150],
    [360, 190],
  ]) {
    for (let r = 44; r < 90; r += 12) {
      g.beginPath();
      g.ellipse(cx, cy, r, r * 0.7, 0, 0, Math.PI * 2);
      g.stroke();
    }
  }
  return finish(c);
}

function brush(
  g: CanvasRenderingContext2D,
  pts: [number, number][],
  color: string,
  width: number,
  alpha = 0.9,
) {
  g.save();
  g.strokeStyle = color;
  g.lineCap = "round";
  g.lineJoin = "round";
  // A few offset passes with falling opacity give a dry-brush edge.
  for (let pass = 0; pass < 4; pass++) {
    g.globalAlpha = alpha * (pass === 0 ? 0.85 : 0.22);
    g.lineWidth = width * (1 - pass * 0.16);
    g.beginPath();
    pts.forEach(([x, y], i) => {
      const ox = pass * 1.6;
      const oy = pass * -1.3;
      if (i === 0) g.moveTo(x + ox, y + oy);
      else {
        const [px, py] = pts[i - 1];
        g.quadraticCurveTo(px + ox, py + oy, (px + x) / 2 + ox, (py + y) / 2 + oy);
      }
    });
    const [lx, ly] = pts[pts.length - 1];
    g.lineTo(lx, ly);
    g.stroke();
  }
  g.restore();
}

/** The whiteboard: a workflow sketched in colourful ink over a mountain wash. */
export function inkBoardTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(768, 448);
  const rnd = seeded(23);
  g.fillStyle = "#fbf6ea";
  g.fillRect(0, 0, 768, 448);

  // indigo mountain wash
  g.globalAlpha = 0.22;
  g.fillStyle = INK.indigo;
  g.beginPath();
  g.moveTo(0, 448);
  g.lineTo(0, 330);
  g.quadraticCurveTo(120, 220, 220, 310);
  g.quadraticCurveTo(330, 170, 450, 300);
  g.quadraticCurveTo(560, 230, 768, 340);
  g.lineTo(768, 448);
  g.fill();
  g.globalAlpha = 0.14;
  g.fillStyle = INK.matchaDeep;
  g.beginPath();
  g.moveTo(0, 448);
  g.lineTo(0, 380);
  g.quadraticCurveTo(260, 320, 420, 390);
  g.quadraticCurveTo(600, 340, 768, 400);
  g.lineTo(768, 448);
  g.fill();
  g.globalAlpha = 1;

  // gold sun
  g.globalAlpha = 0.85;
  g.fillStyle = INK.gold;
  g.beginPath();
  g.arc(650, 92, 42, 0, Math.PI * 2);
  g.fill();
  g.globalAlpha = 1;

  // workflow boxes joined by brushed arrows
  const boxes: [number, number, string][] = [
    [70, 110, INK.indigo],
    [270, 110, INK.matchaDeep],
    [470, 110, INK.sakuraDeep],
    [270, 240, INK.gold],
  ];
  for (const [x, y, col] of boxes) {
    brush(g, [[x, y], [x + 120, y - 2], [x + 122, y + 62], [x + 2, y + 64], [x, y]], col, 7);
    brush(g, [[x + 22, y + 24], [x + 96, y + 23]], INK.black, 3.5, 0.7);
    brush(g, [[x + 22, y + 42], [x + 70, y + 41]], INK.black, 3.5, 0.5);
  }
  brush(g, [[196, 142], [262, 142]], INK.black, 5);
  brush(g, [[396, 142], [462, 142]], INK.black, 5);
  brush(g, [[330, 178], [330, 234]], INK.black, 5);
  brush(g, [[250, 132], [264, 142], [250, 152]], INK.black, 4);
  brush(g, [[450, 132], [464, 142], [450, 152]], INK.black, 4);

  // sakura branch
  brush(g, [[30, 430], [110, 380], [150, 330], [230, 318]], "#5a3d2e", 7);
  brush(g, [[150, 330], [170, 280]], "#5a3d2e", 4);
  for (let i = 0; i < 16; i++) {
    const t = rnd();
    const x = 60 + t * 180 + rnd() * 24 - 12;
    const y = 410 - t * 110 + rnd() * 36 - 30;
    g.globalAlpha = 0.6 + rnd() * 0.35;
    g.fillStyle = rnd() > 0.4 ? INK.sakura : INK.sakuraDeep;
    g.beginPath();
    g.arc(x, y, 6 + rnd() * 6, 0, Math.PI * 2);
    g.fill();
  }
  g.globalAlpha = 1;

  // red seal
  g.fillStyle = "#c8443c";
  g.fillRect(700, 380, 34, 34);
  return finish(c);
}
