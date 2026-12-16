// Getting a real product photo ready to be a reference. Measured 2026-12-13 with one prompt and one product: whole desk
// photos (the product a third of the width, its label sideways in one) gave a label with a wrong colour and a hole that
// does not exist; the same photos cut to the product and turned upright gave the label right in colour and letter case.
import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { freeName, safeName } from "./files.js";
import { FFMPEG, inParallel, probe, run } from "./media.js";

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

export interface FrameOptions {
  images: string[];
  size?: number;
  fill?: number;
}

const LOOK = 400;
const WHITE = 244;
const PRODUCT = 232;
// Between neighbouring pixels of the small copy. Backdrops and soft shadows change by 1 to 5, product edges by 15 and more.
const EDGE = 14;
const FULLEST = 0.92;

// Where the product is, in pixels of the full picture. On white: everything darker than its soft shadow. On any other plain
// backdrop: everything with a hard edge, because a backdrop gradient and a soft shadow have none.
async function productBox(image: string, width: number, height: number) {
  const w = LOOK;
  const h = Math.max(1, Math.round((height / width) * w));
  const { stdout } = await run(FFMPEG, ["-v", "error", "-i", image, "-vf", `scale=${w}:${h}:flags=area`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { encoding: "buffer", maxBuffer: 1 << 26 });
  const value = (x: number, y: number, c: number) => stdout[(y * w + x) * 3 + c];
  const darkest = (x: number, y: number) => Math.min(value(x, y, 0), value(x, y, 1), value(x, y, 2));
  const step = (x: number, y: number, x2: number, y2: number) => Math.max(...[0, 1, 2].map((c) => Math.abs(value(x, y, c) - value(x2, y2, c))));
  const white = Math.min(darkest(1, 1), darkest(w - 2, 1), darkest(1, h - 2), darkest(w - 2, h - 2)) >= WHITE;
  const product = (x: number, y: number) => (white ? darkest(x, y) < PRODUCT : x > 0 && y > 0 && Math.max(step(x, y, x - 1, y), step(x, y, x, y - 1)) > EDGE);
  const columns = new Array<number>(w).fill(0);
  const rows = new Array<number>(h).fill(0);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (product(x, y)) (columns[x]++, rows[y]++);
  const ends = (n: number[]) => [n.findIndex((c) => c > 1), n.reduce((last, c, i) => (c > 1 ? i + 1 : last), 0)];
  const [left, right] = ends(columns);
  const [top, bottom] = ends(rows);
  if (left < 0 || top < 0) throw new Error(`${basename(image)} looks empty: no product found on its background.`);
  const scale = width / w;
  return { white, left: left * scale, top: top * scale, width: (right - left) * scale, height: (bottom - top) * scale };
}

/**
 * Puts each product in the middle of the same square at the same size. Only scales, moves and cuts; draws nothing.
 * White margins can be added. A grey or coloured backdrop has its own light and shadow, so there the square is cut out of
 * the picture, and the whole set gets the tightest margin any one of them needs.
 */
export async function framePhotos({ images, size = 2000, fill = 0.82 }: FrameOptions) {
  // Each picture is measured on its own, so they are measured side by side.
  const pictures = await inParallel(images, async (image) => {
    const { width, height } = await probe(image);
    const box = await productBox(image, width, height);
    const [middleX, middleY, long] = [box.left + box.width / 2, box.top + box.height / 2, Math.max(box.width, box.height)];
    const room = 2 * Math.min(middleX, width - middleX, middleY, height - middleY);
    return { image, width, height, white: box.white, middleX, middleY, long, needs: box.white ? 0 : long / room };
  });
  const crowded = pictures.filter((p) => p.needs > Math.max(fill, FULLEST)).map((p) => basename(p.image));
  if (crowded.length) throw new Error(`Too little background round the product in ${crowded.join(", ")}, or a background that is not plain. Draw it again with the whole product centred and more empty space round it.`);
  const share = Math.max(fill, ...pictures.map((p) => p.needs));
  // Names are chosen one after another, so two pictures called alike still get names of their own; then the pictures
  // are drawn side by side.
  const claimed = new Set<string>();
  const claim = (wanted: string) => {
    // freeName's own order: a.jpg, a-2.jpg, a-3.jpg ... skipping names on disk and names given out in this call.
    let file = wanted;
    for (let i = 2; existsSync(file) || claimed.has(file); i++) file = wanted.replace(/\.jpg$/, `-${i}.jpg`);
    claimed.add(file);
    return file;
  };
  const jobs = pictures.map((p) => {
    const dir = join(dirname(p.image), "framed");
    return { ...p, dir, file: claim(join(dir, `${safeName(basename(p.image, extname(p.image)))}.jpg`)) };
  });
  const files = await inParallel(jobs, async ({ image, width, height, white, middleX, middleY, long, dir, file }) => {
    const scale = (size * share) / long;
    const [w, h] = [Math.round(width * scale), Math.round(height * scale)];
    const x = Math.round(size / 2 - middleX * scale);
    const y = Math.round(size / 2 - middleY * scale);
    mkdirSync(dir, { recursive: true });
    // The near-white of the picture is lifted to full white, or its edge shows against the added margin.
    const lift = `min(255,val*255/${WHITE})`;
    const filter = white
      ? `[1]format=rgb24,scale=${w}:${h}:flags=lanczos,lutrgb=r='${lift}':g='${lift}':b='${lift}'[p];[0][p]overlay=${x}:${y}:format=gbrp`
      : `[1]format=rgb24,scale=${Math.max(w, size)}:${Math.max(h, size)}:flags=lanczos,crop=${size}:${size}:${Math.max(0, -x)}:${Math.max(0, -y)}`;
    await run(FFMPEG, ["-v", "error", "-f", "lavfi", "-i", `color=white:s=${size}x${size},format=rgb24`, "-i", image, "-filter_complex", filter, "-frames:v", "1", "-q:v", "1", "-pix_fmt", "yuvj444p", file]);
    return { file, ...(scale > 1.15 ? { warning: `Enlarged ${scale.toFixed(1)} times, so it may look soft. Draw it at 2k.` } : {}) };
  });
  return {
    files,
    size,
    fill: Number(share.toFixed(2)),
    ...(share > fill ? { note: `The product fills ${Math.round(share * 100)}% instead of ${Math.round(fill * 100)}%: one picture has no more background to give.` } : {}),
    next: "Look at them side by side: same size, same margin, nothing cut off, no visible edge round the old picture.",
  };
}
