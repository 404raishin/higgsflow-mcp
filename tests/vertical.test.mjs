import "./isolate.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { FFMPEG, probe, run } from "../dist/media.js";
import { previewVertical, vertical } from "../dist/vertical.js";

const work = mkdtempSync(join(tmpdir(), "flow-vertical-test-"));
after(() => rmSync(work, { recursive: true, force: true }));

// Red on the left, green in the middle, blue on the right: the colour says which part of the picture was kept.
const wide = join(work, "film.mp4");
await run(FFMPEG, [
  "-v", "error", "-y", ...["red", "lime", "blue"].flatMap((c) => ["-f", "lavfi", "-i", `color=c=${c}:s=426x720:d=3:r=24`]),
  "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-filter_complex", "[0][1][2]hstack=3[v]", "-map", "[v]", "-map", "3:a",
  "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", wide,
]);

// The colour at a place in the frame (fractions of its size) at a given second.
async function colour(file, at, x, y) {
  const raw = join(work, "dot.rgb");
  await run(FFMPEG, ["-v", "error", "-y", ...(at ? ["-ss", String(at)] : []), "-i", file, "-frames:v", "1", "-vf", `crop=8:8:iw*${x}-4:ih*${y}-4,scale=1:1`, "-f", "rawvideo", "-pix_fmt", "rgb24", raw]);
  const [r, g, b] = readFileSync(raw);
  return r > 120 && g < 90 && b < 90 ? "red" : g > 120 && r < 90 && b < 90 ? "green" : b > 120 && r < 90 && g < 90 ? "blue" : `${r},${g},${b}`;
}

test("the blurred layout keeps the whole picture, its sound and its length", async () => {
  const { output, note, caption_position } = await vertical({ video: wide }, work);
  const { width, height, audio, duration } = await probe(output);
  assert.deepEqual([width, height, audio], [1080, 1920, "aac"]);
  assert.ok(Math.abs(duration - 3) < 0.15, `it runs ${duration}s`);
  assert.deepEqual([await colour(output, 1, 0.1, 0.5), await colour(output, 1, 0.5, 0.5), await colour(output, 1, 0.9, 0.5)], ["red", "green", "blue"]);
  // The band the captions go in is filled, not black, and lies below the picture itself.
  assert.notEqual(await colour(output, 1, 0.5, 0.95), "0,0,0");
  assert.ok(caption_position > 100 * (0.5 + (1080 * 9) / 16 / 1920 / 2));
  assert.equal(note, undefined);
});

test("one slice keeps the part asked for, and says when it had to be enlarged", async () => {
  for (const [x, want] of [[0, "red"], [0.5, "green"], [1, "blue"]]) {
    const { output, note } = await vertical({ video: wide, layout: "center", x }, work);
    assert.equal(await colour(output, 1, 0.5, 0.1), want);
    assert.match(note, /only 405 pixels wide/);
  }
});

test("the moving slice stands, glides and jumps where it is told", async () => {
  const path = [{ at: 0.5, x: 0 }, { at: 1.5, x: 1 }, { at: 2, x: 0, cut: true }];
  const { output } = await vertical({ video: wide, layout: "follow", path }, work);
  const seen = [];
  for (const at of [0.2, 1, 1.7, 2.2]) seen.push(await colour(output, at, 0.5, 0.5));
  assert.deepEqual(seen, ["red", "green", "blue", "red"]);
  const { image } = await previewVertical({ video: wide, layout: "follow", path, at: 1.7 });
  assert.equal(await colour(image, 0, 0.5, 0.5), "blue");
});

test("an earlier version is never replaced, and a film that is already tall is refused", async () => {
  const one = await vertical({ video: wide }, join(work, "kept"));
  const two = await vertical({ video: wide }, join(work, "kept"));
  assert.deepEqual([basename(one.output), basename(two.output)], ["film-vertical.mp4", "film-vertical-2.mp4"]);
  await assert.rejects(() => vertical({ video: one.output }, work), /not a wide film/);
  await assert.rejects(() => vertical({ video: wide, layout: "follow" }, work), /needs `path`/);
});
