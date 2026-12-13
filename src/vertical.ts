import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";

import { CACHE_DIR } from "./captions.js";
import { freeName, putInPlace, safeName } from "./files.js";
import { FFMPEG, type Media, probe, run } from "./media.js";
import { readShots, type Shot } from "./reframe.js";

// A wide film as a 9:16 one for Reels, Shorts and TikTok, made on this computer.
export interface VerticalOptions {
  video: string;
  /** blur: the whole picture over a blurred copy. center: one fixed slice. follow: a slice that moves along `path`. */
  layout?: "blur" | "center" | "follow";
  /** center only: where the middle of the slice sits, 0 = left edge, 1 = right edge. */
  x?: number;
  /** follow only: where the subject is, and when. The slice glides between the points; `cut` jumps there instead.
   *  Left out, it is worked out from the picture. */
  path?: { at: number; x: number; cut?: boolean }[];
  /** center and follow: stretches that show the whole picture as blur does. Left out, those with words wider than the slice. */
  whole?: { from: number; to: number; why?: string }[];
}

const W = 1080;
const H = 1920;

// Where the slice sits at time t, as an ffmpeg expression in fractions of the picture's width. Between two points it
// eases in and out (u*u*(3-2u)); before the first and after the last it stands still.
export function followExpression(path: { at: number; x: number; cut?: boolean }[]): string {
  const p = [...path].sort((a, b) => a.at - b.at);
  const n = (v: number) => Number(v.toFixed(4)).toString();
  // What holds before each point's time, and after the last one.
  const parts = p.map((b, i) => {
    const a = p[i - 1];
    if (!a || b.cut || a.x === b.x || b.at <= a.at) return n((a ?? b).x);
    const u = `((t-${n(a.at)})/${n(b.at - a.at)})`;
    return `(${n(a.x)}+(${n(b.x - a.x)})*${u}*${u}*(3-2*${u}))`;
  });
  parts.push(n(p[p.length - 1].x));
  // Halved again and again instead of one "if" inside the other: ffmpeg gives up on 100 levels, and a film has that many shots.
  const pick = (from: number, to: number): string => {
    if (from === to) return parts[from];
    const mid = Math.floor((from + to) / 2);
    return `if(lt(t,${n(p[mid].at)}),${pick(from, mid)},${pick(mid + 1, to)})`;
  };
  return pick(0, parts.length - 1);
}

function check(o: VerticalOptions, info: Media): void {
  if (info.height >= info.width) throw new Error(`"${basename(o.video)}" is ${info.width}x${info.height}, which is not a wide film. There is nothing to turn.`);
}

// What the film looks like does not change between two previews of it.
const shotsOf = new Map<string, Promise<Shot[]>>();
function shots(video: string, info: Media): Promise<Shot[]> {
  const { mtimeMs, size } = statSync(video);
  const key = `${video}|${mtimeMs}|${size}`;
  if (!shotsOf.has(key)) {
    const reading = readShots(video, info);
    reading.catch(() => shotsOf.delete(key));
    shotsOf.set(key, reading);
  }
  return shotsOf.get(key)!;
}

// Fills in what was left open: the path of a moving slice, and which stretches have to be shown whole.
async function settled(o: VerticalOptions, info: Media): Promise<VerticalOptions> {
  if ((o.layout ?? "blur") === "blur") return { ...o, whole: [] };
  const guess = o.layout === "follow" && !o.path?.length;
  if (o.whole && !guess) return o;
  const seen = await shots(o.video, info);
  // Rounded down, so that a new shot's first frame is never shown with the last shot's slice.
  const t = (s: number) => Math.floor(s * 1000) / 1000;
  const whole: NonNullable<VerticalOptions["whole"]> = [];
  for (const s of seen) {
    const why = s.words ? "words run across the picture" : guess && s.unsure ? "more than one thing stands out, so a slice might miss the one that matters" : undefined;
    if (!why) continue;
    const last = whole.at(-1);
    if (last?.why === why && last.to === t(s.from)) last.to = t(s.to);
    else whole.push({ from: t(s.from), to: t(s.to), why });
  }
  // The last shot runs to the very end, whatever the rounding did.
  if (whole.length && whole.at(-1)!.to === t(seen.at(-1)!.to)) whole.at(-1)!.to = Math.ceil(info.duration * 10 + 1) / 10;
  return { ...o, ...(guess ? { path: seen.flatMap((s) => s.path.map((p, i) => ({ at: t(p.at), x: p.x, ...(i || !p.at ? {} : { cut: true }) }))) } : {}), whole: o.whole ?? whole };
}

function filters(o: VerticalOptions, info: Media, fixedAt?: number): string {
  const { whole = [], ...rest } = o;
  if (whole.length) {
    const [all, slice] = [filters({ ...rest, layout: "blur" }, info), filters(rest, info, fixedAt)];
    if (fixedAt !== undefined) return whole.some((s) => fixedAt >= s.from && fixedAt < s.to) ? all : slice;
    const when = whole.map((s) => `gte(t,${s.from})*lt(t,${s.to})`).join("+");
    return `[0:v]split[one][two];${all.replace("[0:v]", "[one]").replace("[v]", "[all]")};${slice.replace("[0:v]", "[two]").replace("[v]", "[slice]")};[slice][all]overlay=enable='${when}',format=yuv420p[v]`;
  }
  if ((o.layout ?? "blur") === "blur")
    // The copy behind is blurred while small, which is quicker and looks the same.
    return (
      `[0:v]split[a][b];[a]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,gblur=sigma=12,eq=brightness=-0.12,scale=${W}:${H}:flags=bicubic[back];` +
      `[b]scale=${W}:-2:flags=lanczos[front];[back][front]overlay=0:(H-h)/2,setsar=1,format=yuv420p[v]`
    );
  // Enlarged first and cut out after, so the slice moves by one pixel of the result and a slow glide does not shake.
  const wide = Math.max(W, Math.round((info.width * H) / info.height / 2) * 2);
  const at = o.layout === "follow" ? followExpression(o.path!) : String(o.x ?? 0.5);
  const where = fixedAt === undefined ? at : at.replace(/\bt\b/g, fixedAt.toFixed(3));
  return `[0:v]scale=${wide}:${H}:flags=lanczos,crop=${W}:${H}:x='clip((${where})*iw-ow/2,0,iw-ow)':y=0,setsar=1,format=yuv420p[v]`;
}

const failed = (err: unknown) => new Error(`The vertical version could not be made: ${String((err as { stderr?: string }).stderr || (err as Error).message).slice(-500)}`);

export interface VerticalResult {
  output: string;
  layout: string;
  duration: number;
  /** A height for flow_captions that suits the layout: in the blurred band, or low in a full picture. */
  caption_position: number;
  /** follow without a path: the one worked out from the picture. Correct it and send it back to have it your way. */
  path?: VerticalOptions["path"];
  /** Stretches that show the whole picture, and why. */
  whole?: VerticalOptions["whole"];
  note?: string;
}

export async function vertical(asked: VerticalOptions, dir: string): Promise<VerticalResult> {
  const info = await probe(asked.video);
  check(asked, info);
  const o = await settled(asked, info).catch((err) => { throw failed(err); });
  const layout = o.layout ?? "blur";
  const work = mkdtempSync(join(tmpdir(), "flow-vertical-"));
  try {
    const made = join(work, "vertical.mp4");
    const sound = info.audio ? ["-map", "0:a:0", ...(info.audio === "aac" ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "192k"])] : [];
    await run(FFMPEG, ["-v", "error", "-y", "-i", o.video, "-filter_complex", filters(o, info), "-map", "[v]", ...sound, "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-movflags", "+faststart", made], {
      maxBuffer: 64 * 1024 * 1024,
    }).catch((err) => { throw failed(err); });
    mkdirSync(dir, { recursive: true });
    const output = putInPlace(made, freeName(join(dir, `${safeName(basename(o.video, extname(o.video)))}-vertical.mp4`)));
    const slice = Math.round((info.height * W) / H);
    const guessed = layout === "follow" && !asked.path?.length;
    const note = [
      guessed && "The path was worked out from what stands out in the picture, not from what the story is about. Look at a contact sheet of the result; where it frames the wrong thing, correct `path` and `whole` below and make it again.",
      layout !== "blur" && info.height < 1080 && `The slice is only ${slice} pixels wide and was enlarged to ${W}, so it looks soft. A 1080p version of the film, or the blur layout, is sharper.`,
    ].filter(Boolean).join(" ");
    return {
      output,
      layout,
      duration: info.duration,
      caption_position: layout === "blur" ? 76 : 72,
      ...(guessed ? { path: o.path } : {}),
      ...(o.whole?.length ? { whole: o.whole } : {}),
      ...(note ? { note } : {}),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// One frame of the result, so the layout can be judged before the whole film is made.
export async function previewVertical(asked: VerticalOptions & { at?: number }): Promise<{ image: string; at: number }> {
  const info = await probe(asked.video);
  check(asked, info);
  const o = { ...(await settled(asked, info).catch((err) => { throw failed(err); })), at: asked.at };
  const at = Math.min(o.at ?? info.picture / 3, Math.max(0, info.picture - 0.1));
  mkdirSync(CACHE_DIR, { recursive: true });
  const image = join(CACHE_DIR, `vertical-${createHash("sha1").update(o.video).digest("hex").slice(0, 12)}.jpg`);
  await run(FFMPEG, ["-v", "error", "-y", "-ss", at.toFixed(3), "-i", o.video, "-filter_complex", filters(o, info, at), "-map", "[v]", "-frames:v", "1", "-q:v", "3", image]).catch((err) => { throw failed(err); });
  if (!existsSync(image)) throw new Error("No frame could be read from this video.");
  return { image, at };
}
