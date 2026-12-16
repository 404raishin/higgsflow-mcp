import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { samePath } from "./files.js";
import { FFMPEG, probe, run } from "./media.js";

const FFMPEG_HINT = process.platform === "win32" ? "winget install Gyan.FFmpeg" : "brew install ffmpeg";

export interface ContactSheetOptions {
  video: string;
  start_seconds?: number;
  seconds?: number;
  fps?: number;
  columns?: number;
  rows?: number;
  tile_width?: number;
  output?: string;
}

const SHEET = /-sheet(-\d+s)?\.jpe?g$/i;
export const isContactSheet = (file: string) => SHEET.test(file);

// ffmpeg writes over whatever `output` names, and what Flow made cost credits: only an earlier sheet may be replaced.
function sheetPath(output: string, video: string): string {
  // A plain file on this computer only: ffmpeg would otherwise take "http://..." (or any other protocol) as a place to send the frames.
  if (!isAbsolute(output) || /^[a-z][\w+.-]+:\/\//i.test(output)) throw new Error(`output must be an absolute path to a file on this computer: ${output}`);
  if (!/\.jpe?g$/i.test(output)) throw new Error(`output must end in .jpg, because a contact sheet is a JPEG: ${output}`);
  if (samePath(output, video) || (existsSync(output) && !isContactSheet(output))) throw new Error(`${output} already exists and is not a contact sheet, so it was left alone. Give output another name.`);
  return output;
}

// Generates a contact-sheet JPEG grid from a local video clip so the director can inspect motion frame by frame
// without crafting OS-specific ffmpeg commands. Zero credits, purely local.
export async function contactSheet(o: ContactSheetOptions): Promise<{
  sheet: string;
  video: string;
  start_seconds: number;
  duration: number;
  fps: number;
  grid: string;
}> {
  if (!existsSync(o.video)) throw new Error(`File not found: ${o.video}`);
  const given = o.output ? sheetPath(o.output, o.video) : undefined;
  const info = await probe(o.video);
  const start = Math.max(0, Math.min(o.start_seconds ?? 0, Math.max(0, info.picture - 0.1)));
  const cols = Math.max(1, Math.min(10, o.columns ?? 6));
  const rows = Math.max(1, Math.min(10, o.rows ?? 4));
  const fps = Math.max(0.1, Math.min(24, o.fps ?? 8));
  const tileW = Math.max(120, Math.min(640, o.tile_width ?? 320));
  const maxSpan = (cols * rows) / fps;
  const span = Math.min(o.seconds ?? maxSpan, Math.max(0.2, info.picture - start));

  const stem = basename(o.video, extname(o.video));
  const tag = start > 0 ? `-${Math.round(start)}s` : "";
  const out = given ?? join(dirname(o.video), `${stem}-sheet${tag}.jpg`);
  mkdirSync(dirname(out), { recursive: true });

  const vf = `fps=${fps},scale=${tileW}:-1:flags=lanczos,tile=${cols}x${rows}`;
  const args = [
    "-v",
    "error",
    "-y",
    "-ss",
    start.toFixed(3),
    "-t",
    span.toFixed(3),
    "-i",
    o.video,
    "-vf",
    vf,
    "-frames:v",
    "1",
    "-q:v",
    "3",
    // "file:" keeps ffmpeg from reading the name as a network address or another protocol.
    `file:${out}`,
  ];
  try {
    await run(FFMPEG, args, { maxBuffer: 16 * 1024 * 1024 });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string };
    throw new Error(
      e.code === "ENOENT" ? `ffmpeg is not installed (${FFMPEG_HINT}).` : `Could not create contact sheet: ${(e.stderr ?? String(e)).slice(-400)}`,
    );
  }
  return {
    sheet: out,
    video: o.video,
    start_seconds: Number(start.toFixed(2)),
    duration: Number(info.picture.toFixed(2)),
    fps,
    grid: `${cols}x${rows}`,
  };
}
