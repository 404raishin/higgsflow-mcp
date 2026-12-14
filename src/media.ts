import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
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

export async function probe(file: string, needPicture = true): Promise<Media> {
  if (!existsSync(file)) throw new Error(`File not found: ${file}`);
  const { stdout } = await run(FFPROBE, [
    "-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,r_frame_rate,duration:stream_side_data=rotation:stream_tags=rotate:format=duration", "-of", "json", file,
  ]).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") throw new Error(`ffmpeg is not installed. Install it with: ${FFMPEG_HINT}`);
    throw new Error(`"${basename(file)}" can't be played. It may be an unfinished download or a ZIP of several clips. Remove it, or pick another file.`);
  });
  const data = JSON.parse(stdout) as { streams: Stream[]; format: { duration?: string } };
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
