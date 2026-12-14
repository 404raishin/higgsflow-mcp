// The driver in Flow's other views: a clip's own page (edit, extend), characters, and collections.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { close, flow, folder, look, onDisk, page, project, run } from "./stand-in.mjs";

const { lastProject, rememberProject } = await import("../dist/chrome.js");
after(close);
const text = (file) => readFileSync(file, "utf8").match(/original: .*/s)?.[0];
const asked = (log, start) => log.filter((l) => l.startsWith(start));
const cast = join(folder, "..", "_cast");

test("an edit is made once, saved as a new file, and its real cost is read from the balance", async () => {
  await project({ tiles: [{ title: "Newer clip" }, { title: "Shot one", prompt: "a quiet harbour" }] });
  const { job, error, saved } = await run({ edit_asset: "Shot one", prompt: "make it snow", file_stem: "edit-01" });
  assert.equal(error, undefined);
  assert.deepEqual(saved, { "edit-01.mp4": "original: make it snow" });
  assert.equal(job.credits, 20);
  assert.equal(job.sent, undefined);
  assert.deepEqual(asked((await look()).log, "edit of"), ["edit of Shot one: make it snow"]);
  assert.match(job.note, /"Shot one" is now called Film-edit-01 in Flow/);
  assert.deepEqual((await look()).tiles.map((t) => t.title), ["Newer clip", "Film-edit-01"]);
  // A job that was waiting under the old title works on the same clip, not on one that merely starts like it.
  const next = await run({ extend_asset: "shot one", prompt: "a boat sails in", duration: 3, file_stem: "extend-09" });
  assert.equal(next.error, undefined);
  assert.deepEqual((await look()).tiles.map((t) => t.title), ["Newer clip", "Film-extend-09"]);
  assert.equal(flow.currentTitle("Shot one"), "Film-extend-09");
});

test("an edit that Flow puts in a new tile is found too, and a failed one never hands over the clip as it was", async () => {
  await project({ tiles: [{ title: "Newer clip" }, { title: "Shot one", prompt: "a quiet harbour" }], plan: { snow: { newTile: true }, fog: { fail: { times: 1, reason: "Failed to generate this video" } } } });
  const made = await run({ edit_asset: "Shot one", prompt: "make it snow", file_stem: "edit-02" });
  assert.equal(made.error, undefined);
  assert.deepEqual(made.saved, { "edit-02.mp4": "original: make it snow" });
  assert.deepEqual((await look()).tiles.map((t) => t.title), ["Film-edit-02", "Newer clip", "Shot one"]);
  const failed = await run({ edit_asset: "Shot one", prompt: "add fog", file_stem: "edit-03" });
  assert.match(failed.error, /no edited clip: Failed to generate this video/);
});

test("an edit above max_credits, or above what is left, is refused before anything is asked of Flow", async () => {
  await project({ tiles: [{ title: "Long shot", seconds: 10 }] });
  const dear = await run({ edit_asset: "Long shot", prompt: "make it snow", file_stem: "edit-02" });
  assert.match(dear.error, /about 50 credits.*above max_credits=25\. Nothing was generated/);
  assert.equal(dear.job.quoted_credits, 50);
  assert.equal(dear.job.credits, 0);
  await project({ tiles: [{ title: "Long shot", seconds: 10 }], credits: 12 });
  const poor = await run({ edit_asset: "Long shot", prompt: "make it snow", file_stem: "edit-02", max_credits: 100 });
  assert.match(poor.error, /only 12 are left\. Nothing was generated/);
  assert.deepEqual(asked((await look()).log, "edit of"), []);
});

test("a continuation is held to its cap and to the balance before a frame is even saved", async () => {
  await project({ tiles: [{ title: "Shot one" }] });
  const dear = await run({ continue_from: "Shot one", prompt: "she waves", file_stem: "shot-03", max_credits: 20 });
  assert.match(dear.error, /about 30 credits.*above max_credits=20/);
  await project({ tiles: [{ title: "Shot one" }], credits: 10 });
  const poor = await run({ continue_from: "Shot one", prompt: "she waves", file_stem: "shot-03", max_credits: 30 });
  assert.match(poor.error, /only 10 are left/);
  const { tiles, log } = await look();
  assert.equal(tiles.length, 1);
  assert.deepEqual(asked(log, "agent asked"), []);
});

test("an extension asks for the seconds wanted, pays the quote, and saves the longer clip", async () => {
  await project({ tiles: [{ title: "Shot one", prompt: "a quiet harbour" }] });
  const { job, error, saved } = await run({ extend_asset: "Shot one", prompt: "a boat sails in", duration: 5, file_stem: "extend-01" });
  assert.equal(error, undefined);
  assert.deepEqual(saved, { "extend-01.mp4": "original: a quiet harbour + a boat sails in" });
  assert.equal(job.credits, 15);
  const { tiles, log } = await look();
  assert.equal(tiles[0].seconds, 9);
  assert.deepEqual(asked(log, "extend"), ["extend Shot one by 5: a boat sails in"]);
});

test("an extension above max_credits is never started, and one that added nothing is not called a success", async () => {
  await project({ tiles: [{ title: "Shot one" }], plan: { whale: { refused: true } } });
  const dear = await run({ extend_asset: "Shot one", prompt: "a boat sails in", duration: 10, file_stem: "extend-02" });
  assert.match(dear.error, /quotes 30 credits.*above max_credits=25/);
  assert.deepEqual(asked((await look()).log, "extend"), []);
  const refused = await run({ extend_asset: "Shot one", prompt: "a whale jumps", duration: 3, file_stem: "extend-02" });
  assert.match(refused.error, /did not get longer/);
  assert.deepEqual(onDisk().filter((f) => f.startsWith("extend-02")), []);
});

test("a character is made from a picture on disk, with its voice, and listed afterwards", async () => {
  await project({ tiles: [{ title: "Shot one" }] });
  const picture = join(process.env.HIGGSFLOW_MCP_HOME, "pip.jpg");
  writeFileSync(picture, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
  const made = await flow.createCharacter({ name: "Pip", image: picture, voice: "Aoede", personality: "cheerful" });
  assert.equal(made.name, "Pip");
  const [pip] = (await look()).cast;
  assert.deepEqual([pip.name, pip.voice, pip.personality, pip.from], ["Pip", "Aoede", "cheerful", "pip.jpg"]);
  assert.deepEqual(await flow.listCharacters(), ["Pip"]);
});

test("a described character is drawn first, and the drawing is kept as its portrait", async () => {
  await project({ tiles: [{ title: "Shot one" }] });
  const made = await flow.createCharacter({ name: "Momo", describe: "a small round owl with a scarf" });
  assert.equal(basename(made.portrait), "Momo.jpg");
  assert.equal(text(made.portrait), "original: a small round owl with a scarf");
  assert.equal(flow.characterLook("momo"), "a small round owl with a scarf");
});

const pip = { id: "22222222-2222-4222-8222-222222222222", name: "Pip", look: "a fox", drawn: 0 };

test("a changed character is redrawn once and its new portrait replaces the name, keeping the old file", async () => {
  await project({ cast: [{ ...pip }] });
  // Kept by an older version, which saved .jpeg: it must not stay first in line under the character's name.
  mkdirSync(cast, { recursive: true });
  writeFileSync(join(cast, "pip.jpeg"), "older");
  const first = await flow.editCharacter("pip");
  assert.equal(text(first.portrait), "original: a fox");
  const { portrait, note } = await flow.editCharacter("Pip", "give him a red coat");
  assert.equal(note, undefined);
  assert.match(text(portrait), /give him a red coat\. Exactly one Pip/);
  assert.equal(asked((await look()).log, "redraw").length, 1);
  assert.equal(readdirSync(cast).filter((f) => /^pip/i.test(f)).length, 3);
  assert.deepEqual(readdirSync(cast).filter((f) => /^pip\./i.test(f)).map((f) => f.toLowerCase()), ["pip.jpg"]);
});

test("a character whose model ran out is redrawn on Nano Banana 2.1, and a chosen model is the one used", async () => {
  await project({ cast: [{ ...pip }], left: { "🍌 Nano Banana 3": 0 } });
  await flow.editCharacter("Pip", "give him a red coat", undefined, "Nano Banana 2.1");
  const fell = await flow.editCharacter("Pip", "give him a blue hat", undefined, "Nano Banana 3");
  assert.match(fell.note, /Fell back from Nano Banana 3/);
  const { log } = await look();
  assert.deepEqual(asked(log, "a stranger"), []);
  assert.deepEqual(asked(log, "drawn from").map((l) => l.slice(0, 30)), ["drawn from a fox", "drawn from give him a red coat"]);
  assert.deepEqual(asked(log, "redraw").slice(1).map((l) => l.slice(0, 33)), ["redraw on 🍌 Nano Banana 3: give h", "redraw on 🍌 Nano Banana 2.1: give"].map((l) => l.slice(0, 33)));
  await project({ cast: [{ ...pip }] });
  await flow.editCharacter("Pip", "give him a green scarf", undefined, "Nano Banana 2.1");
  assert.match(asked((await look()).log, "redraw")[0], /Nano Banana 2\.1/);
});

test("a batch comes down as one collection ZIP, asked for again when a picture is missing from it", async () => {
  const scenes = ["a tin robot on a shelf", "a red umbrella in rain", "a jar of blue marbles"];
  await project({ tiles: [{ title: "Old picture", kind: "image" }], zipShort: 1 });
  const batch = await run({ type: "image", agent_scenes: scenes, max_credits: 0, prompt: "batch", file_stem: "scene-01" });
  assert.equal(batch.error, undefined);
  assert.deepEqual(batch.saved, Object.fromEntries(scenes.map((s, i) => [`scene-0${i + 1}.jpg`, `original: ${s}`])));
  const { log, collections, tiles } = await look();
  assert.equal(asked(log, "zip of 3").length, 2);
  assert.equal(asked(log, "made").length, 3);
  assert.equal(tiles.find((t) => t.title === "Old picture").in, undefined);

  // What is inside can be listed, with the scene each picture was saved as; a collection is never made by asking for one.
  const inside = await flow.listCollection(collections[0].name.toUpperCase());
  assert.deepEqual(inside.map((i) => [i.kind, i.scene]).sort(), [["image", "scene-01"], ["image", "scene-02"], ["image", "scene-03"]]);
  assert.ok(inside.every((i) => i.id && i.name && i.collection === collections[0].name));
  assert.equal((await flow.listCollection("all")).length, 3);
  await assert.rejects(() => flow.listCollection("Nothing"), /has no collection "Nothing"\. It has: /);
  assert.equal((await look()).collections.length, 1);

  // Fetched again later into another folder, it still has the scenes' names.
  const other = join(folder, "..", "Elsewhere");
  const { files, note } = await flow.downloadCollection(collections[0].name, other);
  assert.equal(note, undefined);
  assert.deepEqual(files.map((f) => basename(f)).sort(), ["scene-01.jpg", "scene-02.jpg", "scene-03.jpg"]);
  assert.equal(existsSync(join(other, "scene-02.jpg")), true);
});

test("the balance is read with no project open, from a tab of its own", async () => {
  await project({ credits: 812 });
  await page.goto("https://flow.google.com/");
  const tabs = page.context().pages().length;
  const state = await flow.getFlowState(true);
  assert.deepEqual([state.inProject, state.credits_remaining, state.plan], [false, 812, "PRO"]);
  assert.equal(page.url(), "https://flow.google.com/");
  assert.equal(page.context().pages().length, tabs);
  // Work still goes to the project used last, not to the one the balance was read in.
  assert.match(state.note, /11111111-1111/);
  assert.doesNotMatch((await flow.getFlowState()).note, /22222222/);
});

test("a project deleted in Flow is forgotten, one that only failed to load is not", async () => {
  await project({});
  const gone = "https://flow.google.com/project/33333333-3333-4333-8333-333333333333";
  let answer = "<p>no answer</p><script>history.replaceState(0, '', '/')</script>";
  await page.route(`${gone}*`, (route) => route.fulfill({ contentType: "text/html", body: answer }));
  rememberProject(gone);
  await page.goto("https://flow.google.com/");
  await assert.rejects(flow.listCharacters(), /would not open the project/);
  assert.equal(lastProject(), gone);
  answer = "<script>location.replace('/404?reason=project')</script>";
  await assert.rejects(flow.listCharacters(), /It may have been deleted/);
  assert.equal(lastProject(), undefined);
  assert.match((await flow.getFlowState()).hint, /no project is open/);
  await page.unroute(`${gone}*`);
});
