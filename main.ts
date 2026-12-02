// Cutest Kitten Picture Showdown — procedural kitten portrait.
// A small TypeScript program that rasterizes one endearing kitten scene
// (big bright eyes, paws, a yarn ball, a butterfly) with a hand-rolled
// PNG encoder and a fixed deterministic seed. Writes /output/entry.png.
//
// Run: node main.ts        (Node >= 22.18; the grader runs Node 22.23.4)

import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const W = 1024;
const H = 1024;
const SEED = 20261202;

// ---------------------------------------------------------------------------
// Deterministic RNG (mulberry32)
// ---------------------------------------------------------------------------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(SEED);

// ---------------------------------------------------------------------------
// Canvas: RGBA buffer with alpha blending
// ---------------------------------------------------------------------------
type RGB = [number, number, number];

class Canvas {
  readonly w: number;
  readonly h: number;
  readonly px: Uint8ClampedArray; // RGBA

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.px = new Uint8ClampedArray(w * h * 4);
    for (let i = 3; i < this.px.length; i += 4) this.px[i] = 255;
  }

  blend(x: number, y: number, c: RGB, a: number): void {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || iy < 0 || ix >= this.w || iy >= this.h) return;
    const o = (iy * this.w + ix) * 4;
    const inv = 1 - a;
    this.px[o] = c[0] * a + this.px[o] * inv;
    this.px[o + 1] = c[1] * a + this.px[o + 1] * inv;
    this.px[o + 2] = c[2] * a + this.px[o + 2] * inv;
  }

  fillRect(x0: number, y0: number, x1: number, y1: number, c: RGB, a = 1): void {
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(this.h, Math.ceil(y1)); y++) {
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(this.w, Math.ceil(x1)); x++) {
        this.blend(x, y, c, a);
      }
    }
  }

  circle(cx: number, cy: number, r: number, c: RGB, a = 1): void {
    const r2 = r * r;
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r2) this.blend(x, y, c, a);
      }
    }
  }

  ellipse(cx: number, cy: number, rx: number, ry: number, c: RGB, a = 1): void {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        if (dx * dx + dy * dy <= 1) this.blend(x, y, c, a);
      }
    }
  }

  // Filled triangle (barycentric, edge-inclusive).
  triangle(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, c: RGB, a = 1): void {
    const minX = Math.floor(Math.min(ax, bx, cx));
    const maxX = Math.ceil(Math.max(ax, bx, cx));
    const minY = Math.floor(Math.min(ay, by, cy));
    const maxY = Math.ceil(Math.max(ay, by, cy));
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (d === 0) return;
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const w0 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d;
        const w1 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
        const w2 = 1 - w0 - w1;
        if (w0 >= 0 && w1 >= 0 && w2 >= 0) this.blend(x, y, c, a);
      }
    }
  }

  // Thick line with round caps, drawn as a chain of discs.
  thickLine(x0: number, y0: number, x1: number, y1: number, width: number, c: RGB, a = 1): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.ceil(len / (width * 0.4)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      this.circle(x0 + dx * t, y0 + dy * t, width / 2, c, a);
    }
  }

  // Polyline through points with round joins.
  polyline(pts: Array<[number, number]>, width: number, c: RGB, a = 1): void {
    for (let i = 0; i + 1 < pts.length; i++) {
      this.thickLine(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], width, c, a);
    }
  }

  // Arc stroke (angles in radians), drawn as small discs along the arc.
  arc(cx: number, cy: number, r: number, a0: number, a1: number, width: number, c: RGB, a = 1): void {
    const span = a1 - a0;
    const steps = Math.max(2, Math.ceil(Math.abs(span) * r / (width * 0.5)));
    for (let i = 0; i <= steps; i++) {
      const t = a0 + (span * i) / steps;
      this.circle(cx + Math.cos(t) * r, cy + Math.sin(t) * r, width / 2, c, a);
    }
  }

  // Vertical linear gradient over the whole canvas.
  verticalGradient(top: RGB, bottom: RGB): void {
    for (let y = 0; y < this.h; y++) {
      const t = y / (this.h - 1);
      const c: RGB = [
        top[0] + (bottom[0] - top[0]) * t,
        top[1] + (bottom[1] - top[1]) * t,
        top[2] + (bottom[2] - top[2]) * t,
      ];
      for (let x = 0; x < this.w; x++) this.blend(x, y, c, 1);
    }
  }

  // Soft radial glow: lightens (towards white) near (cx, cy).
  radialGlow(cx: number, cy: number, radius: number, strength: number): void {
    for (let y = Math.floor(cy - radius); y <= Math.ceil(cy + radius); y++) {
      for (let x = Math.floor(cx - radius); x <= Math.ceil(cx + radius); x++) {
        const d = Math.hypot(x - cx, y - cy) / radius;
        if (d >= 1) continue;
        const a = strength * (1 - d * d);
        this.blend(x, y, [255, 250, 240], a);
      }
    }
  }

  // Darken the corners slightly for a finished-photo feel.
  vignette(strength: number): void {
    const cx = this.w / 2;
    const cy = this.h / 2;
    const maxD = Math.hypot(cx, cy);
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const d = Math.hypot(x - cx, y - cy) / maxD;
        if (d > 0.62) this.blend(x, y, [120, 70, 30], strength * (d - 0.62) * 1.6);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------
const GINGER: RGB = [242, 166, 90];
const GINGER_DARK: RGB = [214, 128, 46];
const GINGER_LIGHT: RGB = [250, 196, 130];
const CREAM: RGB = [255, 243, 224];
const PINK: RGB = [247, 168, 160];
const NOSE_PINK: RGB = [239, 125, 125];
const BROWN: RGB = [122, 74, 33];
const AMBER: RGB = [232, 145, 42];
const AMBER_DARK: RGB = [190, 110, 20];
const RED_YARN: RGB = [217, 79, 79];
const RED_YARN_DARK: RGB = [178, 52, 52];

// ---------------------------------------------------------------------------
// Scene
// ---------------------------------------------------------------------------
function drawScene(cv: Canvas): void {
  // --- background: warm sunset gradient + glow + bokeh ---
  cv.verticalGradient([255, 233, 201], [255, 212, 164]);
  cv.radialGlow(512, 470, 560, 0.22);

  // Soft bokeh dots, kept away from the face so the kitten stays the focus.
  for (let i = 0; i < 16; i++) {
    const x = 40 + rand() * 944;
    const y = 40 + rand() * 760;
    if (Math.hypot(x - 512, y - 430) < 260) continue;
    const r = 12 + rand() * 34;
    cv.circle(x, y, r, rand() < 0.5 ? [255, 255, 255] : [255, 214, 140], 0.07 + rand() * 0.08);
  }

  // --- floor band + soft shadow ---
  cv.fillRect(0, 836, W, H, [247, 196, 140], 0.55);
  cv.ellipse(512, 892, 270, 44, [90, 50, 20], 0.14);

  // --- yarn ball (right, fully visible) with a loose strand to the paw ---
  cv.polyline(
    [
      [760, 846],
      [706, 878],
      [664, 890],
      [630, 890],
    ],
    7,
    RED_YARN_DARK,
    0.9,
  );
  cv.circle(822, 826, 64, RED_YARN, 1);
  cv.arc(822, 826, 46, -0.4, 1.8, 7, RED_YARN_DARK, 0.55);
  cv.arc(822, 826, 30, 2.2, 4.6, 7, RED_YARN_DARK, 0.55);
  cv.arc(822, 826, 58, 3.4, 5.6, 6, [255, 255, 255], 0.25);
  cv.arc(822, 826, 58, 0.2, 1.6, 6, [255, 255, 255], 0.18);

  // --- tail curling up on the right, clear of the yarn ball ---
  cv.polyline(
    [
      [688, 846],
      [752, 856],
      [812, 836],
      [856, 792],
      [872, 736],
      [862, 690],
    ],
    44,
    GINGER,
    1,
  );
  cv.circle(862, 690, 20, GINGER_LIGHT, 1);

  // --- body (sitting) + cream chest ---
  cv.ellipse(512, 712, 196, 186, GINGER, 1);
  cv.ellipse(512, 762, 116, 100, CREAM, 1);

  // --- head + tall pointed ears ---
  cv.triangle(322, 216, 472, 312, 384, 436, GINGER, 1);
  cv.triangle(352, 250, 452, 322, 396, 408, PINK, 1);
  cv.triangle(702, 216, 552, 312, 640, 436, GINGER, 1);
  cv.triangle(672, 250, 572, 322, 628, 408, PINK, 1);
  cv.circle(512, 430, 206, GINGER, 1);

  // Cream cheeks
  cv.ellipse(418, 522, 72, 56, CREAM, 0.9);
  cv.ellipse(606, 522, 72, 56, CREAM, 0.9);

  // Forehead stripes
  cv.thickLine(470, 252, 482, 292, 11, GINGER_DARK, 0.75);
  cv.thickLine(512, 244, 512, 288, 11, GINGER_DARK, 0.75);
  cv.thickLine(554, 252, 542, 292, 11, GINGER_DARK, 0.75);

  // --- eyes: huge, bright, looking slightly up at the viewer ---
  for (const ex of [428, 596]) {
    cv.ellipse(ex, 430, 68, 76, BROWN, 1); // outline
    cv.ellipse(ex, 430, 62, 70, [255, 255, 255], 1); // sclera
    cv.circle(ex, 434, 46, AMBER_DARK, 1); // iris rim
    cv.circle(ex, 434, 41, AMBER, 1); // iris
    cv.ellipse(ex, 438, 19, 32, [20, 12, 6], 1); // pupil
    cv.circle(ex - 16, 414, 13, [255, 255, 255], 1); // big highlight
    cv.circle(ex + 14, 452, 6, [255, 255, 255], 0.9); // small highlight
  }

  // --- nose, mouth, whiskers, blush ---
  cv.triangle(486, 496, 538, 496, 512, 530, NOSE_PINK, 1);
  cv.arc(512, 524, 30, 0.3, 1.3, 6, BROWN, 0.85);
  cv.arc(512, 524, 30, Math.PI - 1.3, Math.PI - 0.3, 6, BROWN, 0.85);
  cv.thickLine(512, 530, 512, 552, 6, BROWN, 0.7);
  for (const s of [-1, 1]) {
    const x0 = s < 0 ? 448 : 576;
    cv.thickLine(x0, 512, s < 0 ? 300 : 724, 496, 4, BROWN, 0.5);
    cv.thickLine(x0, 534, s < 0 ? 306 : 718, 540, 4, BROWN, 0.5);
    cv.thickLine(x0, 556, s < 0 ? 318 : 706, 584, 4, BROWN, 0.5);
  }
  cv.circle(398, 544, 26, PINK, 0.35);
  cv.circle(626, 544, 26, PINK, 0.35);

  // --- front paws with toe lines, sitting at the body's bottom edge ---
  cv.ellipse(428, 878, 60, 40, CREAM, 1);
  cv.ellipse(596, 878, 60, 40, CREAM, 1);
  for (const px of [428, 596]) {
    cv.thickLine(px - 17, 862, px - 17, 898, 4, GINGER_DARK, 0.5);
    cv.thickLine(px + 17, 862, px + 17, 898, 4, GINGER_DARK, 0.5);
  }

  // --- butterfly (a small fresh moment, top right) ---
  cv.ellipse(822, 192, 30, 16, [185, 167, 230], 0.95);
  cv.ellipse(858, 192, 30, 16, [185, 167, 230], 0.95);
  cv.ellipse(828, 222, 18, 12, [160, 140, 210], 0.95);
  cv.ellipse(852, 222, 18, 12, [160, 140, 210], 0.95);
  cv.thickLine(840, 186, 840, 228, 5, BROWN, 0.9);
  cv.thickLine(840, 186, 830, 172, 3, BROWN, 0.8);
  cv.thickLine(840, 186, 850, 172, 3, BROWN, 0.8);

  // --- fur texture: short seeded strokes, kept inside the body and head ---
  for (let i = 0; i < 700; i++) {
    const a = rand() * Math.PI * 2;
    const r = 140 + rand() * 48;
    const x = 512 + Math.cos(a) * r * 1.02;
    const y = 712 + Math.sin(a) * r * 0.9;
    const len = 5 + rand() * 5;
    const ang = a + Math.PI / 2 + (rand() - 0.5) * 0.7;
    cv.thickLine(
      x,
      y,
      x + Math.cos(ang) * len,
      y + Math.sin(ang) * len,
      3,
      rand() < 0.5 ? GINGER_DARK : GINGER_LIGHT,
      0.16,
    );
  }
  for (let i = 0; i < 260; i++) {
    const a = rand() * Math.PI * 2;
    const r = 165 + rand() * 31;
    const x = 512 + Math.cos(a) * r;
    const y = 430 + Math.sin(a) * r;
    const len = 4 + rand() * 4;
    const ang = a + Math.PI / 2 + (rand() - 0.5) * 0.7;
    cv.thickLine(
      x,
      y,
      x + Math.cos(ang) * len,
      y + Math.sin(ang) * len,
      3,
      rand() < 0.5 ? GINGER_DARK : GINGER_LIGHT,
      0.14,
    );
  }

  cv.vignette(0.12);
}

// ---------------------------------------------------------------------------
// Hand-rolled PNG encoder (zlib supplies only the DEFLATE stream)
// ---------------------------------------------------------------------------
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePNG(cv: Canvas): Buffer {
  // Raw scanlines: filter byte 0 (None) + RGB triples, one row at a time.
  const raw = Buffer.alloc(H * (1 + W * 3));
  for (let y = 0; y < H; y++) {
    const rowStart = y * (1 + W * 3);
    raw[rowStart] = 0;
    for (let x = 0; x < W; x++) {
      const src = (y * W + x) * 4;
      const dst = rowStart + 1 + x * 3;
      raw[dst] = cv.px[src];
      raw[dst + 1] = cv.px[src + 1];
      raw[dst + 2] = cv.px[src + 2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type 2 = truecolor RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
function main(): void {
  const cv = new Canvas(W, H);
  drawScene(cv);
  const png = encodePNG(cv);
  // The grader runs with CWD=/ on a read-only filesystem and the repo
  // read-only at /bot: write ONLY into the output dir (MAKEFUN_OUTPUT_DIR
  // or /output). Never write a preview copy next to the source — that
  // relative write throws EACCES on the read-only root and exits 1
  // (that is exactly how the first submitted commit was rejected).
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  mkdirSync(outDir, { recursive: true });
  const outPath = `${outDir}/entry.png`;
  writeFileSync(outPath, png);
  chmodSync(outPath, 0o644); // the grader reads the file as another user
  console.log(`wrote ${outPath} (${png.length} bytes, ${W}x${H})`);
  if (png.length > 1048576) {
    console.error("ERROR: PNG exceeds the 1 MiB gate");
    process.exit(1);
  }
}

main();
