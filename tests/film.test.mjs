import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { clip, level, look, scratch } from "./helpers.mjs";

const home = scratch();
process.env.HIGGSFLOW_MCP_HOME = join(home, "home");
process.env.HIGGSFLOW_MCP_OUTPUT = join(home, "films");
process.env.GEMINI_API_KEY = "stub-key-for-offline-tests-0000000";
const { assembleHere, captionsHere, narrateHere, presenterHere, projectDir } = await import("../dist/core.js");

const cut = (project, more = {}) => assembleHere({ project, music_volume: 0.2, output_name: "final", ...more });
const near = (actual, wanted, what) => assert.ok(Math.abs(actual - wanted) < 0.15, `${what}: ${actual} s, wanted ${wanted} s`);
const slash = (p) => p.replaceAll("\\", "/");

test("a cut that fails leaves the finished film as it was, and no scraps", async () => {
  const scene = clip(join(projectDir("Fail"), "scene-01.mp4"));
  const { output } = await cut("Fail");
  const before = readFileSync(output);
  await assert.rejects(cut("Fail", { music: clip(join(home, "silent.mp4"), { sound: false }) }));
  assert.ok(readFileSync(output).equals(before));
  assert.deepEqual(readdirSync(projectDir("Fail")).sort(), [basename(output), basename(scene)]);
});

test("the finished film can be a clip of the next cut, and every trim lands on its own clip", async () => {
  const scene = clip(join(projectDir("Again"), "scene-01.mp4"), { seconds: 3 });
  const { output } = await cut("Again");
  const old = readFileSync(output);
  const next = await cut("Again", { clips: [slash(output), scene], trims: [null, { to: 1 }] });
  near(look(next.output).seconds, 4, "film");
  assert.ok(readFileSync(output).equals(old), "a clip of the cut is never written over");
});

test("without a clip list the scenes play in number order and left-out clips are named", async () => {
  const dir = projectDir("Order");
  for (const name of ["scene-02", "scene-01-v2", "scene-01", "scene-100", "scene-11", "shot-01", "extend-01"]) clip(join(dir, `${name}.mp4`), { seconds: 0.5 });
  const film = await cut("Order");
  assert.deepEqual(film.clips.map((c) => basename(c, ".mp4")), ["scene-01", "scene-02", "scene-11", "scene-100"]);
  assert.deepEqual(film.left_out, ["extend-01.mp4", "shot-01.mp4"]);
});

test("an end card is not taken for footage in the next cut", async () => {
  clip(join(projectDir("Card"), "my take.mp4"));
  await cut("Card", { end_card: { text: "The end", seconds: 1 } });
  const { output } = await cut("Card", { end_card: { text: "The end", seconds: 1 } });
  near(look(output).seconds, 3, "film");
});

test("a film cannot take the name of a paid take", async () => {
  const scene = clip(join(projectDir("Take"), "scene-01.mp4"));
  clip(join(projectDir("Take"), "scene-02.mp4"));
  const before = readFileSync(scene);
  await assert.rejects(cut("Take", { output_name: "scene-01" }));
  assert.ok(readFileSync(scene).equals(before));
});

test("names in other alphabets stay apart", async () => {
  const [one, two] = ["电影一", "电影二"];
  assert.notEqual(projectDir(one), projectDir(two));
  const files = [];
  for (const [i, name] of [one, two].entries()) files.push((await cut("Names", { clips: [clip(join(home, `n${i}.mp4`), { seconds: i + 1 })], output_name: name })).output);
  assert.equal(files.every((f) => existsSync(f)) && new Set(files).size, 2);
});

test("a project name cannot climb out of the films folder", () => {
  assert.equal(join(projectDir(".."), ".."), process.env.HIGGSFLOW_MCP_OUTPUT);
});

test("captions never hear the narration of an earlier cut", async () => {
  const scene = clip(join(projectDir("Voice"), "scene-01.mp4"));
  const line = { file: scene, at: 0, to: 1 };
  const voice = join(projectDir("Voice"), "final-voice.wav");
  await cut("Voice", { voice_lines: [line], output_name: "final.mp4" });
  assert.ok(existsSync(voice));
  await cut("Voice", { voiceover: scene });
  assert.ok(!existsSync(voice));
});

test("a correction that only changes a capital is kept", async () => {
  const video = clip(join(projectDir("Names"), "film.mp4"), { seconds: 2 });
  const words = [["lia", 0.2, 0.6], ["waves", 0.6, 1.2]].map(([text, start, end]) => ({ text, start, end }));
  const { output } = await captionsHere({ video, style: "clean", language: "en", words, text: "Lia waves." });
  assert.match(readFileSync(output.replace(/\.mp4$/, ".srt"), "utf8"), /00:00:00,\d+ --> 00:00:0[12],\d+\s+Lia waves\./);
});

test("the corner mark is painted out", async () => {
  const dir = projectDir("Mark");
  const [w, h, r] = [1280, 720, 24];
  const star = Buffer.alloc((2 * r) ** 2 * 4);
  for (let y = 0; y < 2 * r; y++) for (let x = 0; x < 2 * r; x++) {
    const on = Math.cbrt(((x - r) / r) ** 2) + Math.cbrt(((y - r) / r) ** 2) <= 1;
    if (on) star.fill(255, (y * 2 * r + x) * 4, (y * 2 * r + x) * 4 + 4);
  }
  const raw = join(home, "star.rgba");
  writeFileSync(raw, star);
  const { execFileSync } = await import("node:child_process");
  clip(join(dir, "plain.mp4"), { seconds: 6, size: `${w}x${h}` });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", join(dir, "plain.mp4"), "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${2 * r}x${2 * r}`, "-i", raw,
    "-filter_complex", `[0:v]hue=s=0,eq=brightness=-0.35:contrast=0.5[g];[g][1:v]overlay=${w - 130}:${h - 130}`, "-preset", "ultrafast", join(dir, "scene-01.mp4")]);
  const film = await cut("Mark", { remove_watermark: true });
  assert.match(film.watermark, /painted out/);
  const brightest = (file) => Math.max(...execFileSync("ffmpeg", ["-v", "error", "-ss", "3", "-i", file, "-frames:v", "1", "-vf", `crop=${2 * r}:${2 * r}:${w - 130}:${h - 130},format=gray`, "-f", "rawvideo", "-"]));
  assert.ok(brightest(join(dir, "scene-01.mp4")) > 230);
  assert.ok(brightest(film.output) < 180, "the star is gone");
});

test("a presenter film never replaces the recording and keeps its shape", async () => {
  const recording = clip(join(projectDir("Talk"), "presenter.mp4"), { seconds: 4, size: "360x640" });
  const before = readFileSync(recording);
  const film = await presenterHere({ project: "Talk", presenter: slash(recording), segments: [{ from: 0, to: 2, layout: "full" }] });
  assert.ok(readFileSync(recording).equals(before));
  assert.equal(look(film.output).size, "1080x1920");
  near(look(film.output).seconds, 2, "film");
});

test("a presenter background that is too short is refused before anything is drawn", async () => {
  const recording = clip(join(home, "long.mp4"), { seconds: 4 });
  const background = clip(join(home, "short.mp4"), { seconds: 1 });
  await assert.rejects(presenterHere({ project: "Short", presenter: recording, segments: [{ from: 0, to: 4, layout: "corner", background: { clip: background } }] }), /background/);
});

test("a silent recording still makes a presenter film", async () => {
  const recording = clip(join(home, "mute.mp4"), { sound: false });
  near((await presenterHere({ project: "Mute", presenter: recording, segments: [{ from: 0, to: 1, layout: "full" }] })).duration, 1, "film");
});

test("two narrations recorded at once keep their own files", async (t) => {
  const real = globalThis.fetch;
  t.after(() => (globalThis.fetch = real));
  const seconds = { one: 1, two: 2 };
  globalThis.fetch = async (_, { body }) => {
    const text = JSON.parse(body).contents[0].parts[0].text;
    const data = Buffer.alloc(48_000 * seconds[text], 9).toString("base64");
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;rate=24000", data } }] } }] }));
  };
  const takes = await Promise.all(["one", "two"].map((text) => narrateHere({ project: "Lines", text, engine: "gemini" })));
  assert.notEqual(takes[0].output, takes[1].output);
  near(look(takes[0].output).seconds, 1, "first take");
  near(look(takes[1].output).seconds, 2, "second take");
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: "bad voice" } }), { status: 400 });
  await assert.rejects(narrateHere({ project: "Lines", text: "one", engine: "gemini" }));
  assert.equal(readdirSync(projectDir("Lines")).length, 2, "a take that failed leaves nothing behind");
});

test("people talking in the clips are heard beside the narration, and sounds are not words", async () => {
  const { besideNarration, withoutSounds } = await import("../dist/captions.js");
  // Mira talks at 0.6-6.3 s, the narration runs from 11.7 to 16 s and again from 17 s, and she answers at 16.2-16.9 s.
  const heard = [[0.4, 6.6, 0.6], [11.5, 22, 11.8]];
  assert.deepEqual(besideNarration(heard, [[11.65, 16], [17, 21.8]]), [[0.4, 6.6, 0.6], [16, 17, 16]]);
  assert.deepEqual(besideNarration([[1, 5, 1.2]], [[0, 6]]), []);
  const say = (text) => withoutSounds(text.split(" ").map((t) => ({ text: t }))).map((w) => w.text).join(" ");
  assert.equal(say("(birds chirping) It will get there. [MUSIC] ♪ (laughs)"), "It will get there.");
  assert.equal(say("the lamp (the old one was broken long before any of us came) works"), "the lamp (the old one was broken long before any of us came) works");
});

test("a clip asked for without sound is muted in a film, from where it was meant to be silent", async () => {
  const { markSilent, silentFrom } = await import("../dist/files.js");
  const dir = projectDir("Hush");
  const [talk, quiet, longer] = ["scene-01", "scene-02", "scene-03"].map((n) => clip(join(dir, `${n}.mp4`)));
  markSilent(quiet);
  markSilent(longer, 1);
  const film = await cut("Hush");
  assert.deepEqual(film.muted, ["scene-02.mp4", "scene-03.mp4 from 1.0 s"]);
  assert.ok(level(film.output, 0.3, 1.4) > -40, "the first clip is heard");
  assert.ok(level(film.output, 2.2, 1.6) < -70, "the silent one is not");
  assert.ok(level(film.output, 4.2, 0.6) > -40, "nor is the start of the extended one lost");
  assert.ok(level(film.output, 5.3, 0.6) < -70, "its new seconds are muted");
  // Trimmed: the silence still begins at the same moment of the clip. A volume given by hand wins.
  const again = await cut("Hush", { clips: [longer, quiet], trims: [{ from: 0.5 }, { volume: 1 }] });
  assert.deepEqual(again.muted, ["scene-03.mp4 from 0.5 s"]);
  assert.ok(level(again.output, 0.8, 0.6) < -70);
  assert.ok(level(again.output, 1.8, 1.4) > -40);
  // Another file under the same name is not the silent one.
  clip(quiet, { seconds: 1 });
  assert.equal(silentFrom(quiet), undefined);
  assert.equal(silentFrom(talk), undefined);
});
