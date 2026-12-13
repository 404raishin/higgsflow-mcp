// Finds by itself where a 9:16 slice of a wide film should look, shot by shot, and which shots cannot be sliced at all
// because words run across them. No model and no download: it goes by what stands out in the picture (colour, sharpness,
// movement), so it is a good guess, not an understanding of the story. A path given by hand always wins.
import { spawn } from "node:child_process";
import { FFMPEG, type Media, run } from "./media.js";

// The size frames are looked at in, and how often.
const W = 640;
const H = 360;
const CELL = 8;
const COLS = W / CELL;
const ROWS = H / CELL;
const FPS = 4;
// Where a slice may sit is tried in this many steps across the picture.
const STEPS = 41;

export interface Shot {
  from: number;
  to: number;
  /** Words run past the edges of the slice, so the whole picture is needed. */
  words: boolean;
  /** Something in another part of the picture stands out about as much, so one slice is likely to miss what matters. */
  unsure: boolean;
  path: { at: number; x: number }[];
}

// Runs of letters in a frame: shapes of one height and one tone side by side. Filmed things are shaded and differ by 15
// levels and more where the letters of a title differ by 5, so hardly anything but printed words passes. Answers with the span of each line, in fractions of the width.
export function wordSpans(gray: Uint8Array): { left: number; right: number }[] {
  const spans: { left: number; right: number }[] = [];
  const mean = blurred(gray, 14);
  for (const sign of [1, -1]) {
    const mark = new Uint8Array(W * H);
    for (let i = 0; i < mark.length; i++) mark[i] = sign * (gray[i] - mean[i]) > 28 ? 1 : 0;
    const letters = glyphs(shapes(mark, gray, sign));
    const used = new Set<number>();
    letters.sort((a, b) => a.x0 - b.x0);
    letters.forEach((first, i) => {
      if (used.has(i)) return;
      const line = [i];
      let last = first;
      for (let j = i + 1; j < letters.length; j++) {
        const c = letters[j];
        if (used.has(j) || c.x0 - last.x1 > 1.6 * first.h) continue;
        const overlap = Math.min(c.y1, last.y1) - Math.max(c.y0, last.y0);
        if (overlap < 0.5 * Math.min(c.h, last.h) || c.h > 2.2 * last.h || last.h > 2.2 * c.h || Math.abs(c.tone - first.tone) > 12) continue;
        line.push(j);
        last = c;
      }
      const wide = last.x1 - first.x0;
      if (line.length < 3 || wide < 2.5 * first.h || !level(line.map((j) => letters[j]))) return;
      line.forEach((j) => used.add(j));
      spans.push({ left: first.x0 / W, right: last.x1 / W });
    });
  }
  return spans;
}

// Words laid over a film stand on one straight line across the picture; fence posts and tiles run off in perspective.
// Medians, so that the tail of a "p" does not count.
function level(line: Shape[]): boolean {
  const h = median(line.map((s) => s.h));
  const slopes = line.flatMap((a, i) => line.slice(i + 1).map((b) => (b.y1 - a.y1) / Math.max(1, b.x0 - a.x0)));
  const foot = median(line.map((s) => s.y1));
  const on = line.filter((s) => Math.abs(s.y1 - foot) <= Math.max(1.5, 0.12 * h)).length;
  return on >= Math.max(3, 0.7 * line.length) && Math.abs(median(slopes)) * (line.at(-1)!.x0 - line[0].x0) <= Math.max(1, 0.08 * h);
}

const median = (v: number[]): number => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];

// Chinese, Japanese and Korean characters, and the dots of "i" and "ä", are several shapes: those that sit over or
// inside one another are put together first.
function glyphs(parts: Shape[]): Shape[] {
  const out: Shape[] = [];
  for (const p of parts.sort((a, b) => b.h * (b.x1 - b.x0) - a.h * (a.x1 - a.x0))) {
    const on = out.find((g) => {
      const w = Math.max(g.x1 - g.x0, g.h);
      const across = Math.min(g.x1, p.x1) - Math.max(g.x0, p.x0);
      const gap = Math.max(g.y0, p.y0) - Math.min(g.y1, p.y1);
      return Math.abs(g.tone - p.tone) <= 20 && across >= 0.5 * (p.x1 - p.x0) && gap <= 0.3 * w && Math.max(g.y1, p.y1) - Math.min(g.y0, p.y0) <= 1.5 * w;
    });
    if (!on) out.push({ ...p });
    else Object.assign(on, { x0: Math.min(on.x0, p.x0), x1: Math.max(on.x1, p.x1), y0: Math.min(on.y0, p.y0), y1: Math.max(on.y1, p.y1) }), (on.h = on.y1 - on.y0 + 1);
  }
  return out.filter((g) => g.h >= 8 && g.h <= H * 0.4 && g.x1 - g.x0 < 3 * g.h);
}

interface Shape { x0: number; x1: number; y0: number; y1: number; h: number; tone: number }

function shapes(mark: Uint8Array, gray: Uint8Array, sign: number): Shape[] {
  const out: Shape[] = [];
  const stack: number[] = [];
  for (let start = 0; start < mark.length; start++) {
    if (mark[start] !== 1) continue;
    let [x0, x1, y0, y1, n, tone] = [W, 0, H, 0, 0, sign > 0 ? 0 : 255];
    stack.push(start);
    mark[start] = 2;
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % W;
      const y = (p - x) / W;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      n++;
      // The full colour of a letter: thin strokes are paler at the edges than their own ink.
      tone = sign > 0 ? Math.max(tone, gray[p]) : Math.min(tone, gray[p]);
      for (const q of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, p - W, p + W]) {
        if (q >= 0 && q < mark.length && mark[q] === 1) {
          mark[q] = 2;
          stack.push(q);
        }
      }
    }
    const h = y1 - y0 + 1;
    const w = x1 - x0 + 1;
    if (h > H * 0.4 || w > H * 0.4 || n < 0.12 * w * h || n < 8) continue;
    out.push({ x0, x1, y0, y1, h, tone });
  }
  return out;
}

// Mean of the square around each pixel, from a running total.
function blurred(gray: Uint8Array, r: number): Float32Array {
  const total = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      row += gray[y * W + x];
      total[(y + 1) * (W + 1) + x + 1] = total[y * (W + 1) + x + 1] + row;
    }
  }
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const [a, b] = [Math.max(0, y - r), Math.min(H, y + r + 1)];
    for (let x = 0; x < W; x++) {
      const [c, d] = [Math.max(0, x - r), Math.min(W, x + r + 1)];
      out[y * W + x] = (total[b * (W + 1) + d] - total[a * (W + 1) + d] - total[b * (W + 1) + c] + total[a * (W + 1) + c]) / ((b - a) * (d - c));
    }
  }
  return out;
}

interface Look { colour: Float32Array; detail: Float32Array }

// Past this share of the best place's score, another place far from it is a rival. Measured on 15 shots, 2026-12-13: with
// one clear subject the rival reached 0.65 at most, with two (a boat and a ship, a boat and a lighthouse) 0.84 and more.
const RIVAL = 0.7;

// Mean colour and sharpness of each small square of the picture.
function squint(rgb: Uint8Array, gray: Uint8Array): Look {
  const colour = new Float32Array(COLS * ROWS * 3);
  const detail = new Float32Array(COLS * ROWS);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const c = Math.floor(y / CELL) * COLS + Math.floor(x / CELL);
      for (let k = 0; k < 3; k++) colour[c * 3 + k] += rgb[p * 3 + k] / (CELL * CELL);
      if (x && y) detail[c] += (Math.abs(gray[p] - gray[p - 1]) + Math.abs(gray[p] - gray[p - W])) / (CELL * CELL);
    }
  return { colour, detail };
}

const scaled = (v: Float32Array): Float32Array => {
  const top = [...v].sort((a, b) => b - a)[Math.floor(v.length * 0.02)] || 1;
  return v.map((x) => Math.min(1, x / top));
};

// How far each square stands out from what is around it, as something the size of a hand, a lamp or a head would: the
// mean colour of a small patch against its neighbours on the left, right, above and below. Three of the four have to
// differ: a thing has sides all round, while the edge of the sky or of a wall has one or two.
function standsOut(colour: Float32Array): Float32Array {
  const total = [0, 1, 2].map((k) => {
    const t = new Float64Array((COLS + 1) * (ROWS + 1));
    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) t[(y + 1) * (COLS + 1) + x + 1] = colour[(y * COLS + x) * 3 + k] + t[y * (COLS + 1) + x + 1] + t[(y + 1) * (COLS + 1) + x] - t[y * (COLS + 1) + x];
    return t;
  });
  const out = new Float32Array(COLS * ROWS);
  for (const r of [1, 3, 5]) {
    for (let y = 0; y < ROWS; y++)
      for (let x = 0; x < COLS; x++) {
        const patch = (cx: number, cy: number): number[] | undefined => {
          const [l, rr, u, d] = [Math.max(0, cx - r), Math.min(COLS, cx + r + 1), Math.max(0, cy - r), Math.min(ROWS, cy + r + 1)];
          if (rr - l <= r || d - u <= r) return undefined;
          return total.map((t) => (t[d * (COLS + 1) + rr] - t[u * (COLS + 1) + rr] - t[d * (COLS + 1) + l] + t[u * (COLS + 1) + l]) / ((rr - l) * (d - u)));
        };
        const here = patch(x, y);
        if (!here) continue;
        const away = 2 * r + 2;
        const gaps = [patch(x - away, y), patch(x + away, y), patch(x, y - away), patch(x, y + away)].map((p) => (p ? Math.hypot(...p.map((v, k) => v - here[k])) : 0)).sort((p, q) => p - q);
        out[y * COLS + x] += gaps[1];
      }
  }
  return out;
}

// How much each column of the picture deserves to be seen.
function columns(now: Look, before: Look | undefined): Float32Array {
  const cells = COLS * ROWS;
  const odd = standsOut(now.colour);
  const moved = new Float32Array(cells);
  if (before) for (let c = 0; c < cells; c++) moved[c] = Math.hypot(...[0, 1, 2].map((k) => now.colour[c * 3 + k] - before.colour[c * 3 + k]));
  // A moving camera changes everything a little; only what moves more than the rest counts.
  const usual = [...moved].sort((a, b) => a - b)[Math.floor(cells * 0.6)];
  for (let c = 0; c < cells; c++) moved[c] = Math.max(0, moved[c] - usual - 4);
  const [a, b] = [scaled(odd), scaled(now.detail)];
  const strongest = Math.max(...moved);
  const m = strongest > 6 ? scaled(moved) : moved.fill(0);
  const out = new Float32Array(COLS);
  for (let c = 0; c < cells; c++) {
    const x = c % COLS;
    const y = (c - x) / COLS / ROWS;
    const v = a[c] + 0.5 * a[c] * b[c] + 0.5 * m[c];
    // A high power: a small thing that stands out a lot counts for more than a wide stretch that does a little.
    out[x] += v ** 6 * (1 - 0.5 * Math.abs(2 * y - 1));
  }
  return out;
}

// What a slice centred on each of the steps would show, its middle counting more than its edges.
function worth(cols: Float32Array, slice: number): Float32Array {
  const out = new Float32Array(STEPS);
  for (let s = 0; s < STEPS; s++) {
    const mid = slice / 2 + (s / (STEPS - 1)) * (1 - slice);
    for (let x = 0; x < COLS; x++) {
      const d = ((x + 0.5) / COLS - mid) / (slice / 2);
      if (Math.abs(d) < 1) out[s] += cols[x] * (0.35 + 0.65 * Math.cos((d * Math.PI) / 2));
    }
    // With nothing to choose between two places, the middle of the picture.
    out[s] *= 1 - 0.25 * Math.abs(2 * mid - 1);
  }
  const top = Math.max(...out) || 1;
  return out.map((v) => v / top);
}

const total = (all: Float32Array[]): Float32Array => all.reduce((n, w) => n.map((v, s) => v + w[s]), new Float32Array(STEPS));

function rivalled(sum: Float32Array, slice: number): boolean {
  const top = sum.indexOf(Math.max(...sum));
  const far = Math.ceil((0.8 * slice * (STEPS - 1)) / (1 - slice));
  return sum.some((v, s) => Math.abs(s - top) >= far && v > RIVAL * sum[top]);
}

// The way through a shot: one place for all of it when that shows nearly as much, else a slow glide.
function route(all: Float32Array[], times: number[], slice: number): { at: number; x: number }[] {
  const at = (s: number) => Number((slice / 2 + (s / (STEPS - 1)) * (1 - slice)).toFixed(3));
  const sum = total(all);
  const still = sum.indexOf(Math.max(...sum));
  // Best way through, each step sideways costing something.
  let best = [...all[0]];
  const came: number[][] = [];
  for (const w of all.slice(1)) {
    const from: number[] = [];
    best = [...w].map((v, s) => {
      let top = -Infinity;
      for (let q = Math.max(0, s - 3); q <= Math.min(STEPS - 1, s + 3); q++) {
        const score = best[q] - 0.06 * Math.abs(s - q);
        if (score > top) [top, from[s]] = [score, q];
      }
      return top + v;
    });
    came.push(from);
  }
  const way = [best.indexOf(Math.max(...best))];
  for (const from of came.reverse()) way.unshift(from[way[0]]);
  const seen = way.reduce((n, s, i) => n + all[i][s], 0);
  if (sum[still] >= 0.9 * seen || Math.max(...way) - Math.min(...way) < 4) return [{ at: times[0], x: at(still) }];
  // Only the corners of the way, so the slice glides instead of twitching.
  const keep = new Set([0, way.length - 1]);
  const bend = (a: number, b: number): void => {
    let [far, off] = [-1, 2.5];
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(way[i] - (way[a] + ((way[b] - way[a]) * (i - a)) / (b - a)));
      if (d > off) [far, off] = [i, d];
    }
    if (far < 0) return;
    keep.add(far);
    bend(a, far);
    bend(far, b);
  };
  bend(0, way.length - 1);
  return [...keep].sort((a, b) => a - b).map((i) => ({ at: times[i], x: at(way[i]) }));
}

// Real cuts scored 0.33 to 0.64 on the films measured, a moving camera 0.06 at most.
async function cuts(video: string): Promise<number[]> {
  const { stdout } = await run(FFMPEG, ["-v", "error", "-i", video, "-an", "-vf", "scale=320:-2,select='gt(scene,0.15)',metadata=print:file=-", "-f", "null", "-"], { maxBuffer: 64 * 1024 * 1024 });
  return [...String(stdout).matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1]));
}

export async function readShots(video: string, info: Media): Promise<Shot[]> {
  const slice = (info.height * 9) / 16 / info.width;
  const found = (await cuts(video)).filter((t) => t > 0.2 && t < info.picture - 0.2);
  const starts = [0, ...found.filter((t, i) => !i || t - found[i - 1] > 0.3)];
  const shots = starts.map((from, i) => ({ from, to: starts[i + 1] ?? info.picture, times: [] as number[], all: [] as Float32Array[], words: false, seen: [] as { left: number; right: number }[] }));
  let before: Look | undefined;
  let n = 0;
  let shot = 0;
  await frames(video, (rgb) => {
    const t = n++ / FPS;
    while (shot < shots.length - 1 && t >= shots[shot].to) {
      shot++;
      before = undefined;
    }
    const s = shots[shot];
    const gray = new Uint8Array(W * H);
    for (let i = 0; i < gray.length; i++) gray[i] = (rgb[i * 3] * 77 + rgb[i * 3 + 1] * 150 + rgb[i * 3 + 2] * 29) >> 8;
    const look = squint(rgb, gray);
    s.times.push(t);
    s.all.push(worth(columns(look, before), slice));
    before = look;
    if (n % 2) {
      const wide = wordSpans(gray).filter((w) => w.right - w.left > slice * 0.9);
      // Twice in the same place, half a second apart: a title stays where it is.
      if (wide.some((w) => s.seen.some((o) => Math.abs(o.left - w.left) < 0.02 && Math.abs(o.right - w.right) < 0.02))) s.words = true;
      s.seen = wide;
    }
  });
  return shots.map(({ from, to, times, all, words }) => ({
    from,
    to,
    words,
    unsure: !words && all.length > 0 && rivalled(total(all), slice),
    path: all.length ? route(all, times, slice).map((p, i) => (i ? p : { ...p, at: from })) : [{ at: from, x: 0.5 }],
  }));
}

function frames(video: string, each: (rgb: Uint8Array) => void): Promise<void> {
  return new Promise((ok, fail) => {
    const ff = spawn(FFMPEG, ["-v", "error", "-i", video, "-an", "-vf", `fps=${FPS}:round=down,scale=${W}:${H}:flags=area`, "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const size = W * H * 3;
    const frame = Buffer.alloc(size);
    let have = 0;
    let said = "";
    ff.stdout.on("data", (data: Buffer) => {
      for (let at = 0; at < data.length; ) {
        const took = data.copy(frame, have, at);
        at += took;
        have += took;
        if (have < size) continue;
        have = 0;
        each(frame);
      }
    });
    ff.stderr.on("data", (d: Buffer) => (said += d));
    ff.on("error", fail);
    ff.on("close", (code) => (code ? fail(new Error(said.slice(-400) || `ffmpeg ended with ${code}`)) : ok()));
  });
}
