import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename } from "node:path";
import { promisify } from "node:util";

import { FFMPEG_HINT } from "./platform.js";
import { setting } from "./names.js";

export const run = promisify(execFile);
export const FFMPEG = setting("FFMPEG") ?? "ffmpeg";
export const FFPROBE = setting("FFPROBE") ?? "ffprobe";

export interface Media {
  // As it is shown: phone videos are often stored sideways with a rotation flag, which ffmpeg applies.
  width: number;
  height: number;
  fps: number;
  /** Seconds of the whole file. */
  duration: number;
  /** Seconds of picture. AI clips carry 0.03-0.05 s more sound than picture, and the join freezes if that counts. */
  picture: number;
  /** The sound's codec; undefined for a silent file. */
  audio?: string;
}

interface Stream {
  codec_type: string;
  codec_name?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  duration?: string;
  side_data_list?: { rotation?: number }[];
  tags?: { rotate?: string };
}

// Several ffmpeg runs at once, at most one per core: frame grabs and short cuts are mostly start-up and seeking, so they
// go faster side by side, while a full encode already uses every core by itself and is left to run alone.
export const PARALLEL = Math.max(1, availableParallelism());

/**
 * fn over every item, at most `limit` at a time; results in the items' order. After a failure nothing new starts, the
 * runs already going are waited for (so a caller can clear its work folder safely), and the first failure is thrown.
 */
export async function inParallel<T, R>(items: readonly T[], fn: (item: T, index: number) => Promise<R>, limit = PARALLEL): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let failure: { err: unknown } | undefined;
  const worker = async () => {
    while (!failure && next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i], i);
      } catch (err) {
        failure ??= { err };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure) throw failure.err;
  return out;
}

// One pipeline probes the same file several times (a caption preview reads the video twice, a film its voice track
// three times). The answer is kept for as long as the file is the same: same size, same time of last change.
const probed = new Map<string, { key: string; data: ProbeData }>();
type ProbeData = { streams: Stream[]; format: { duration?: string } };

async function probeData(file: string): Promise<ProbeData> {
  let key: string | undefined;
  try {
    const st = statSync(file);
    key = `${st.size}:${st.mtimeMs}:${st.ino}`;
  } catch {}
  const kept = key ? probed.get(file) : undefined;
  if (kept && kept.key === key) return kept.data;
  const { stdout } = await run(FFPROBE, [
    "-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,r_frame_rate,duration:stream_side_data=rotation:stream_tags=rotate:format=duration", "-of", "json", file,
  ]).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") throw new Error(`ffmpeg is not installed. Install it with: ${FFMPEG_HINT}`);
    throw new Error(`"${basename(file)}" can't be played. It may be an unfinished download or a ZIP of several clips. Remove it, or pick another file.`);
  });
  const data = JSON.parse(stdout) as ProbeData;
  if (key) {
    if (probed.size >= 500) probed.delete(probed.keys().next().value!);
    probed.set(file, { key, data });
  }
  return data;
}

export async function probe(file: string, needPicture = true): Promise<Media> {
  if (!existsSync(file)) throw new Error(`File not found: ${file}`);
  const data = await probeData(file);
  const duration = Number(data.format.duration ?? 0);
  const audio = data.streams.find((s) => s.codec_type === "audio")?.codec_name;
  const v = data.streams.find((s) => s.codec_type === "video");
  if (!v?.width || !v.height) {
    if (needPicture) throw new Error(`"${basename(file)}" has no picture.`);
    return { width: 0, height: 0, fps: 0, duration, picture: 0, audio };
  }
  const turned = Math.abs(Number(v.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? v.tags?.rotate ?? 0)) % 180 === 90;
  const [n, d] = (v.r_frame_rate ?? "0/1").split("/").map(Number);
  return { width: turned ? v.height : v.width, height: turned ? v.width : v.height, fps: n / (d || 1), duration, picture: Number(v.duration) || duration, audio };
}
