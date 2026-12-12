import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";

import { CACHE_DIR } from "./captions.js";
import { freeName, putInPlace, safeName } from "./files.js";
import { FFMPEG, type Media, probe, run } from "./media.js";

// A wide film as a 9:16 one for Reels, Shorts and TikTok, made on this computer.
export interface VerticalOptions {
  video: string;
  /** blur: the whole picture over a blurred copy. center: one fixed slice. follow: a slice that moves along `path`. */
  layout?: "blur" | "center" | "follow";
  /** center only: where the middle of the slice sits, 0 = left edge, 1 = right edge. */
  x?: number;
  /** follow only: where the subject is, and when. The slice glides between the points; `cut` jumps there instead. */
  path?: { at: number; x: number; cut?: boolean }[];
}

const W = 1080;
const H = 1920;

// Where the slice sits at time t, as an ffmpeg expression in fractions of the picture's width. Between two points it
// eases in and out (u*u*(3-2u)); before the first and after the last it stands still.
export function followExpression(path: { at: number; x: number; cut?: boolean }[]): string {
  const p = [...path].sort((a, b) => a.at - b.at);
  const n = (v: number) => Number(v.toFixed(4)).toString();
  let out = n(p[p.length - 1].x);
  for (let i = p.length - 2; i >= 0; i--) {
    const [a, b] = [p[i], p[i + 1]];
    const u = `((t-${n(a.at)})/${n(b.at - a.at)})`;
    const still = b.cut || a.x === b.x || b.at <= a.at;
    out = `if(lt(t,${n(b.at)}),${still ? n(a.x) : `(${n(a.x)}+(${n(b.x - a.x)})*${u}*${u}*(3-2*${u}))`},${out})`;
  }
  return p.length > 1 ? `if(lt(t,${n(p[0].at)}),${n(p[0].x)},${out})` : out;
}

function check(o: VerticalOptions, info: Media): void {
  if (info.height >= info.width) throw new Error(`"${basename(o.video)}" is ${info.width}x${info.height}, which is not a wide film. There is nothing to turn.`);
  if (o.layout === "follow" && !o.path?.length) throw new Error("The follow layout needs `path`: where the subject is, and when. Look at a contact sheet of the film first.");
}

function filters(o: VerticalOptions, info: Media, fixedAt?: number): string {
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
  note?: string;
}

export async function vertical(o: VerticalOptions, dir: string): Promise<VerticalResult> {
  const info = await probe(o.video);
  check(o, info);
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
    return {
      output,
      layout,
      duration: info.duration,
      caption_position: layout === "blur" ? 76 : 72,
      ...(layout !== "blur" && info.height < 1080 ? { note: `The slice is only ${slice} pixels wide and was enlarged to ${W}, so it looks soft. A 1080p version of the film, or the blur layout, is sharper.` } : {}),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// One frame of the result, so the layout can be judged before the whole film is made.
export async function previewVertical(o: VerticalOptions & { at?: number }): Promise<{ image: string; at: number }> {
  const info = await probe(o.video);
  check(o, info);
  const at = Math.min(o.at ?? info.picture / 3, Math.max(0, info.picture - 0.1));
  mkdirSync(CACHE_DIR, { recursive: true });
  const image = join(CACHE_DIR, `vertical-${createHash("sha1").update(o.video).digest("hex").slice(0, 12)}.jpg`);
  await run(FFMPEG, ["-v", "error", "-y", "-ss", at.toFixed(3), "-i", o.video, "-filter_complex", filters(o, info, at), "-map", "[v]", "-frames:v", "1", "-q:v", "3", image]).catch((err) => { throw failed(err); });
  if (!existsSync(image)) throw new Error("No frame could be read from this video.");
  return { image, at };
}
