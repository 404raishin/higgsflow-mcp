// Getting a real product photo ready to be a reference. Measured 2026-12-13 with one prompt and one product: whole desk
// photos (the product a third of the width, its label sideways in one) gave a label with a wrong colour and a hole that
// does not exist; the same photos cut to the product and turned upright gave the label right in colour and letter case.
import { existsSync, mkdirSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { freeName, safeName } from "./files.js";
import { FFMPEG, probe, run } from "./media.js";

export interface CropOptions {
  image: string;
  turn?: 0 | 90 | 180 | 270;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
}

const TURNS = { 0: "", 90: "transpose=1,", 180: "hflip,vflip,", 270: "transpose=2," };
const SMALL = 600;
// A phone photo can be 16320 pixels wide. Nothing Flow draws is wider than 2720.
const LARGE = 2720;

export async function cropPhoto(o: CropOptions, dir: string) {
  const { left = 0, top = 0, turn = 0 } = o;
  const { width = 1 - left, height = 1 - top } = o;
  if (left + width > 1.001 || top + height > 1.001) throw new Error("The box leaves the picture: left + width and top + height can be 1 at most. All four are fractions of the turned picture.");
  await probe(o.image);
  mkdirSync(dir, { recursive: true });
  const wanted = join(dir, `${safeName(basename(o.image, extname(o.image)))}-crop.jpg`);
  const photo = existsSync(wanted) ? freeName(wanted) : wanted;
  const box = `crop=iw*${width.toFixed(4)}:ih*${height.toFixed(4)}:iw*${left.toFixed(4)}:ih*${top.toFixed(4)}`;
  await run(FFMPEG, ["-v", "error", "-i", o.image, "-vf", `${TURNS[turn]}${box},scale=w='min(iw,${LARGE})':h='min(ih,${LARGE})':force_original_aspect_ratio=decrease:flags=lanczos,setsar=1`, "-frames:v", "1", "-q:v", "2", photo]);
  const size = await probe(photo);
  return {
    photo,
    width: size.width,
    height: size.height,
    ...(Math.min(size.width, size.height) < SMALL ? { warning: `Only ${size.width}x${size.height} is left, so small print may not be readable. A closer photo would be better.` } : {}),
    next: "Look at it: the whole product, its label upright and readable, little else. Then give this path in reference_images.",
  };
}
