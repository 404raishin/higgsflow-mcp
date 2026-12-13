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
});

test("a path of many shots is still understood by ffmpeg", async () => {
  const path = Array.from({ length: 300 }, (_, i) => ({ at: i / 100, x: i % 2, cut: true }));
  const { output } = await vertical({ video: wide, layout: "follow", path }, work);
  assert.equal(await colour(output, 1, 0.5, 0.5), "red");
});

// Two shots with a lit ball, left and then right, two with a ball on each side, and an end card.
const { renderEndCard } = await import("../dist/captions.js");
const story = join(work, "story.mp4");
const card = await renderEndCard("The Ember Lantern", 1280, 720, undefined, join(work, "card.png"));
const ball = (x) => `drawbox=x=${x}-70:y=300:w=140:h=140:color=orange:t=fill`;
await run(FFMPEG, [
  "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x203040:s=1280x720:d=2:r=24", "-f", "lavfi", "-i", "color=c=0x706050:s=1280x720:d=2:r=24", "-f", "lavfi", "-i", "color=c=0x204828:s=1280x720:d=2:r=24",
  "-loop", "1", "-t", "2", "-r", "24", "-i", card ?? join(work, "card.png"),
  "-filter_complex", `[0]${ball(300)}[a];[1]${ball(1000)}[b];[2]${ball(250)},${ball(1030)}[c];[3]format=yuv420p,setsar=1[d];[a][b][c][d]concat=n=4,format=yuv420p[v]`, "-map", "[v]", "-c:v", "libx264", story,
]);

test("without a path the slice finds the subject of each shot, and shows the whole picture where there is no telling", async () => {
  const { output, path, whole, note } = await vertical({ video: story, layout: "follow" }, work);
  const at = (t) => path.findLast((p) => p.at <= t).x;
  assert.ok(Math.abs(at(1) - 300 / 1280) < 0.08, `first shot at ${at(1)}`);
  assert.ok(Math.abs(at(3) - 1000 / 1280) < 0.08, `second shot at ${at(3)}`);
  assert.equal(path.find((p) => Math.abs(p.at - 2) < 0.05).cut, true);
  assert.deepEqual(whole.map((s) => [Math.round(s.from), /stands out/.test(s.why), /words/.test(s.why)]), [[4, true, false], [6, false, true]]);
  assert.ok(whole[1].to > 8);
  assert.match(note, /contact sheet/);
  // The very first frame of the new shot already has its own slice, with no flash of the old one.
  for (const t of [1, 2.001, 3]) assert.notEqual(await colour(output, t, 0.5, 0.515), "0,0,0");
  // What came back can be sent again as it is.
  const again = await vertical({ video: story, layout: "follow", path, whole }, work);
  assert.deepEqual([again.path, again.whole], [undefined, whole]);
});

test("a fixed slice keeps an end card whole, unless told not to", async () => {
  const card = await vertical({ video: story, layout: "center" }, work);
  assert.deepEqual(card.whole.map((s) => Math.round(s.from)), [6]);
  assert.equal((await vertical({ video: story, layout: "center", whole: [] }, work)).whole, undefined);
  const { wordSpans } = await import("../dist/reframe.js");
  for (const words of ["\u7ea2\u72d0\u72f8\u56de\u5bb6\u4e86", "THE LAST BOAT HOME"]) {
    const png = join(work, "words.png");
    await renderEndCard(words, 1280, 720, undefined, png);
    const raw = join(work, "words.gray");
    await run(FFMPEG, ["-v", "error", "-y", "-i", png, "-frames:v", "1", "-vf", "scale=640:360:flags=area,format=gray", "-f", "rawvideo", raw]);
    assert.ok(wordSpans(readFileSync(raw)).some((s) => s.right - s.left > 0.28), words);
  }
});
