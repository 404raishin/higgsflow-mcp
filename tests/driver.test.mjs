// What ends up on disk when Flow behaves as it has been seen to behave (tests/flow-page.html).
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { close, flow, look, onDisk, page, project, run } from "./stand-in.mjs";

after(close);
const POLICY = "This prompt might violate our policies about generating prominent people.";
const BUSY = "Sorry, this video failed to generate.";
const count = (log, line) => log.filter((l) => l === line).length;

test("a clip is made once, saved and renamed", async () => {
  await project({ tiles: [{ title: "Old clip" }] });
  const { error, saved } = await run({ prompt: "a red fox", file_stem: "scene-01" });
  assert.equal(error, undefined);
  assert.deepEqual(saved, { "scene-01.mp4": "original: a red fox" });
  assert.equal((await look()).tiles[0].title, "Film-scene-01");
});

test("a clip asked for without sound is noted as silent, any other is not", async () => {
  const { silentFrom } = await import("../dist/files.js");
  await project({ tiles: [] });
  const quiet = await run({ prompt: "a still lake", file_stem: "scene-91", silent: true });
  const loud = await run({ prompt: "a busy harbour", file_stem: "scene-92" });
  assert.equal(silentFrom(quiet.job.files[0]), 0);
  assert.equal(silentFrom(loud.job.files[0]), undefined);
});

test("an older refusal in the grid is not this scene's", async () => {
  await project({ tiles: [{ state: "failed", reason: POLICY, prompt: "other" }, { title: "Old clip" }] });
  const { error, saved } = await run({ prompt: "a quiet lake", file_stem: "scene-02" });
  assert.equal(error, undefined);
  assert.deepEqual(saved, { "scene-02.mp4": "original: a quiet lake" });
});

test("Retry is pressed on the new failure, never on an old one", async () => {
  await project({ tiles: [{ state: "failed", reason: BUSY, prompt: "other" }, { title: "Old clip" }], plan: { "grey cat": { fail: { times: 1, reason: BUSY } } } });
  const { error, saved } = await run({ prompt: "a grey cat", file_stem: "scene-03" });
  assert.equal(error, undefined);
  assert.deepEqual(saved, { "scene-03.mp4": "original: a grey cat" });
  const { log } = await look();
  assert.equal(count(log, "retry: a grey cat"), 1);
  assert.equal(count(log, "retry: other"), 0);
});

test("a refusal ends the scene in Flow's words and leaves it free to run again", async () => {
  await project({ tiles: [{ title: "Old clip" }], plan: { "famous": { fail: { times: 9, reason: POLICY } } } });
  const { job, error } = await run({ prompt: "a famous face", file_stem: "scene-04" });
  assert.match(error, /prominent people/);
  assert.equal(job.sent, undefined);
});

test("a new clip that gets the title of an old one is found", async () => {
  await project({ tiles: [{ title: "Woman climbing wall", prompt: "the old take" }], plan: { climbs: { title: "Woman climbing wall" } } });
  const { error, saved } = await run({ prompt: "a woman climbs", file_stem: "scene-05" });
  assert.equal(error, undefined);
  assert.deepEqual(saved, { "scene-05.mp4": "original: a woman climbs" });
});

test("scrolling down while a clip renders does not hand over an old clip", async () => {
  await project({ tiles: Array.from({ length: 14 }, (_, i) => ({ title: `Old ${i}` })), plan: { tram: { ms: 9000 } } });
  const running = run({ prompt: "a yellow tram", file_stem: "scene-06" });
  while (!(await look()).log.includes("made: a yellow tram")) await page.waitForTimeout(200);
  await page.evaluate(() => (document.querySelector(".page-container").scrollTop = 900));
  const { error, saved } = await running;
  assert.equal(error, undefined);
  assert.deepEqual(saved, { "scene-06.mp4": "original: a yellow tram" });
});

test("an earlier clip still rendering, or one started by hand, is not this scene's", async () => {
  await project({ tiles: [{ title: "Old clip" }] });
  await page.evaluate(() => { Object.assign(window.fake.state.plan, { earlier: { ms: 14000 }, hand: { ms: 1000 }, "blue boat": { ms: 16000 } }); window.fake.generate("an earlier one", "video"); });
  const running = run({ prompt: "a blue boat", file_stem: "scene-07" });
  while (!(await look()).log.includes("made: a blue boat")) await page.waitForTimeout(200);
  await page.evaluate(() => window.fake.generate("made by hand", "video"));
  const { error, saved } = await running;
  assert.equal(error, undefined);
  assert.deepEqual(saved, { "scene-07.mp4": "original: a blue boat" });
});

test("an old clip moved to the trash meanwhile changes nothing", async () => {
  await project({ tiles: [{ title: "Top" }, { title: "Second" }, { title: "Third" }], plan: { heron: { ms: 8000 } } });
  const running = run({ prompt: "a heron", file_stem: "scene-08" });
  while (!(await look()).log.includes("made: a heron")) await page.waitForTimeout(200);
  await page.evaluate(() => { const { state, draw } = window.fake; state.tiles.splice(state.tiles.findIndex((t) => t.title === "Top"), 1); draw(); });
  const { error, saved } = await running;
  assert.equal(error, undefined);
  assert.deepEqual(saved, { "scene-08.mp4": "original: a heron" });
});

test("a title with a percent sign is not a clip still rendering", async () => {
  await project({ tiles: [{ title: "Old clip" }], plan: { sale: { title: "Shop sign 50% off" } } });
  const { error, saved } = await run({ prompt: "a sale sign", file_stem: "scene-09" });
  assert.equal(error, undefined);
  assert.deepEqual(saved, { "scene-09.mp4": "original: a sale sign" });
});

test("a saved take is never replaced", async () => {
  await project({ tiles: [{ title: "Old clip" }] });
  await run({ prompt: "first take", file_stem: "scene-10" });
  const { saved } = await run({ prompt: "second take", file_stem: "scene-10" });
  assert.deepEqual(saved, { "scene-10-2.mp4": "original: second take" });
  assert.ok(onDisk().includes("scene-10.mp4"));
});

test("two images that share a title: the title is refused, the id trashes that one", async () => {
  const id = (n) => `${n}`.repeat(8) + "-1111-4111-8111-111111111111";
  await project({ tiles: [{ title: "Red fox", prompt: "first", kind: "image", id: id(3) }, { title: "Red fox", prompt: "second", kind: "image", id: id(4) }, { title: "Boat", prompt: "boat" }] });
  await assert.rejects(() => flow.trashAsset("Red fox"), /2 items are called "Red fox".*id/);
  assert.deepEqual(await flow.trashAsset(id(4)), { trashed: "Red fox" });
  assert.deepEqual((await look()).log, ["trashed: second"]);
  await assert.rejects(() => flow.trashAsset(id(4)), /Nothing in the open project/);
});

test("titles: the whole one wins, one longer one will do, several are refused", async () => {
  await project({ tiles: [{ title: "Kite at dawn", prompt: "longer" }, { title: "Kite", prompt: "exact" }, { title: "Boat one", prompt: "b1" }, { title: "Boat two", prompt: "b2" }] });
  const fetch = (name, stem) => flow.downloadAsset(name, `${process.env.HIGGSFLOW_MCP_OUTPUT}/${stem}`, "original");
  await fetch("Kite", "kite");
  assert.deepEqual((await look()).log, ["download original: exact"]);
  await fetch("Kite at", "dawn");
  assert.equal((await look()).log.at(-1), "download original: longer");
  await assert.rejects(fetch("Boat", "boat"), /"Boat one", "Boat two"/);
  assert.equal((await look()).log.length, 2);
});

test("an ambiguous reference stops before anything is made", async () => {
  await project({ tiles: [{ title: "Metal bottle", kind: "image" }, { title: "Metal bowl", kind: "image" }] });
  const { error } = await run({ prompt: "a picnic", file_stem: "scene-11", reference_images: ["asset:Metal"] });
  assert.match(error, /Metal bottle/i);
  assert.equal(count((await look()).log, "made: a picnic"), 0);
  const { saved } = await run({ prompt: "a picnic", file_stem: "scene-11", reference_images: ["asset:Metal bowl"] });
  assert.deepEqual(saved, { "scene-11.mp4": "original: a picnic" });
  assert.equal(count((await look()).log, "attached: Metal bowl"), 1);
});

test("a continuation asks Flow's agent once, and answers it when it really asks", async () => {
  await project({ tiles: [{ title: "Shot one" }] });
  const once = await run({ continue_from: "Shot one", prompt: "she waves", file_stem: "shot-01", max_credits: 30 });
  assert.equal(once.error, undefined);
  assert.match(once.job.note, /renamed in Flow to Film-shot-01/);
  assert.equal((await look()).tiles[0].title, "Film-shot-01");
  let { log, confirm } = await look();
  assert.equal(log.filter((l) => l.startsWith("agent asked")).length, 1);
  assert.equal(confirm, "Always");
  await project({ tiles: [{ title: "Shot one" }], question: "Would you like to use the first frame tool or the reference tool?" });
  const asked = await run({ continue_from: "Shot one", prompt: "she waves", file_stem: "shot-02", max_credits: 30 });
  assert.equal(asked.error, undefined);
  ({ log, confirm } = await look());
  assert.equal(log.filter((l) => l.startsWith("agent asked")).length, 2);
  assert.equal(confirm, "Always");
});

test("a batch is matched to its scenes in any alphabet, and one already there is not made again", async () => {
  const scenes = ["黄色电车穿过安静的街道", "红色风筝飞过海滩上空", "a green lamp on a wooden table"];
  await project({ tiles: [{ title: "Old picture", kind: "image" }] });
  const batch = { type: "image", agent_scenes: scenes, download_quality: "upscaled", max_credits: 0, prompt: "batch", file_stem: "scene-21" };
  const { error, saved } = await run(batch);
  assert.equal(error, undefined);
  assert.deepEqual(saved, { "scene-21.jpeg": `upscaled: ${scenes[0]}`, "scene-22.jpeg": `upscaled: ${scenes[1]}`, "scene-23.jpeg": `upscaled: ${scenes[2]}` });
  await project({ tiles: [{ title: "Old picture", kind: "image" }] });
  const again = await run({ ...batch, agent_scenes: [...scenes, "a paper boat on a river"] });
  assert.equal(again.error, undefined);
  assert.deepEqual((await look()).log.filter((l) => l.startsWith("made")), ["made: a paper boat on a river"]);
});

test("pictures that fit no scene are reported, not called nothing", async () => {
  await project({ tiles: [{ title: "Old picture", kind: "image" }], plan: { lantern: { stored: "something else entirely", title: "Odd one" } } });
  const { error } = await run({ type: "image", agent_scenes: ["a lantern in fog"], max_credits: 0, prompt: "batch", file_stem: "scene-31" });
  assert.match(error, /drew 1 image\(s\).*"Odd one"/);
});

test("a batch whose model runs out half-way finishes on Nano Banana 2.1, and every image is counted once", async () => {
  const { readFileSync } = await import("node:fs");
  const scenes = ["a copper kettle steaming", "a wooden rowing boat", "a striped beach towel", "a glass chess set"];
  await project({ tiles: [{ title: "Old picture", kind: "image" }], left: { "🍌 Nano Banana 3": 2 } });
  const started = Date.now();
  const { error, saved, job } = await run({ type: "image", agent_scenes: scenes, download_quality: "upscaled", max_credits: 0, prompt: "batch", file_stem: "scene-51" });
  assert.equal(error, undefined);
  assert.deepEqual(saved, Object.fromEntries(scenes.map((s, i) => [`scene-${51 + i}.jpeg`, `upscaled: ${s}`])));
  assert.equal((await look()).model, "🍌 Nano Banana 2.1");
  assert.match(job.note, /Fell back from Nano Banana 3/);
  const usage = JSON.parse(readFileSync(`${process.env.HIGGSFLOW_MCP_HOME}/usage.json`, "utf8"));
  assert.ok(Date.now() - usage.nb3_refused_at < 10 * 60_000, "the limit is remembered");
  // Earlier batches in this file count too, so only this one's are looked at: 2 from each model, each enlarged once.
  const counted = (model) => usage.log.filter((e) => e.at >= started && e.model === model).reduce((sum, e) => sum + e.images, 0);
  assert.deepEqual(["Nano Banana 3", "Nano Banana 2.1", "Image upscale"].map(counted), [2, 2, 4]);
});

const spent = { "🍌 Nano Banana 3": 0 };
const batchOf = (agent_scenes, first) => ({ type: "image", agent_scenes, download_quality: "upscaled", max_credits: 0, prompt: "batch", file_stem: `scene-${first}` });
const drawn = (scenes, first) => Object.fromEntries(scenes.map((s, i) => [`scene-${first + i}.jpeg`, `upscaled: ${s}`]));

test("a limit the agent mentions after a long introduction is still seen", async () => {
  const scenes = ["a clay teapot on a shelf", "a paper lantern at dusk"];
  await project({ tiles: [{ title: "Old picture", kind: "image" }], left: spent, intro: "Here is how I would approach these pictures. ".repeat(20) });
  const { error, saved, job } = await run(batchOf(scenes, 61));
  assert.equal(error, undefined);
  assert.deepEqual(saved, drawn(scenes, 61));
  assert.match(job.note, /Fell back from Nano Banana 3/);
});

test("a model choice that Flow undoes a moment later is made again before the agent is asked", async () => {
  const scenes = ["a wooden toy train", "a glass of lemonade"];
  await project({ tiles: [{ title: "Old picture", kind: "image" }], left: spent, offer: true, outputs: "x2", slowSave: 1 });
  const { error, saved, job } = await run({ ...batchOf(scenes, 65), model: "Nano Banana 2.1" });
  assert.equal(error, undefined);
  assert.doesNotMatch(job.note, /its own image settings/);
  assert.deepEqual(saved, drawn(scenes, 65));
  const { log, outputs } = await look();
  assert.equal(outputs, "x1");
  assert.equal(log.filter((l) => l.startsWith("agent asked")).length, 1);
  assert.equal(count(log, "switch button"), 0);
});

test("an agent that keeps to Nano Banana 3 although 2.1 was chosen is moved on with its own button", async () => {
  const scenes = ["a brass door bell", "a woollen scarf"];
  await project({ tiles: [{ title: "Old picture", kind: "image" }], left: spent, offer: true, slowSave: 99 });
  const { error, saved, job } = await run({ ...batchOf(scenes, 67), model: "Nano Banana 2.1" });
  assert.equal(error, undefined);
  assert.deepEqual(saved, drawn(scenes, 67));
  assert.equal(count((await look()).log, "switch button"), 1);
  assert.match(job.note, /Fell back from Nano Banana 3/);
  assert.match(job.note, /kept putting its own image settings back/);
});

test("after the agent's own Switch button, the next request is asked on Nano Banana 2.1 too", async () => {
  const scenes = ["a brass compass on a map", "a blue bicycle by a wall", "a bowl of ripe figs"];
  await project({ tiles: [{ title: "Old picture", kind: "image" }], left: spent, offer: true, plan: { figs: { drop: 1 } } });
  const { error, saved, job } = await run(batchOf(scenes, 71));
  assert.equal(error, undefined);
  assert.deepEqual(saved, drawn(scenes, 71));
  const { log, model } = await look();
  assert.equal(count(log, "switch button"), 1);
  assert.equal(model, "🍌 Nano Banana 2.1");
  assert.equal(job.note.match(/Fell back/g).length, 1);
});

test("scenes made one by one meet a limit once, stay on Nano Banana 2.1 and say so", async () => {
  const scenes = ["a red apple on linen", "a silver spoon in honey", "a green bottle in sand"];
  await project({ tiles: [{ title: "Old picture", kind: "image" }], left: { "🍌 Nano Banana 3": 1 }, plan: { spoon: { drop: 2 }, bottle: { drop: 2 } } });
  const { error, saved, job } = await run(batchOf(scenes, 81));
  assert.equal(error, undefined);
  assert.deepEqual(saved, drawn(scenes, 81));
  const { log, composer } = await look();
  assert.equal(composer, "🍌 Nano Banana 2.1");
  assert.equal(log.filter((l) => l.startsWith("limit: a green bottle")).length, 0);
  assert.equal(job.note.match(/Fell back/g).length, 1);
});

test("resolution and thinking level are set for an image, and a smaller one does not shrink the next", async () => {
  await project({ tiles: [] });
  const one = await run({ type: "image", max_credits: 0, prompt: "a tin robot", file_stem: "scene-94", image_resolution: "1k", thinking: "high" });
  assert.equal(one.error, undefined);
  let now = await look();
  assert.deepEqual([now.detail, now.thinking], ["1k", "High"]);
  await run({ type: "image", max_credits: 0, prompt: "a tin whistle", file_stem: "scene-95" });
  now = await look();
  assert.deepEqual([now.detail, now.thinking], ["2k", "High"]);
  // 2.1 has no 2k: the image is made all the same, and the job says what was left out.
  const small = await run({ type: "image", max_credits: 0, prompt: "a tin drum", file_stem: "scene-96", model: "Nano Banana 2.1", image_resolution: "2k" });
  assert.equal(small.error, undefined);
  assert.match(small.job.note, /Nano Banana 2\.1 has no 2k/);
});

test("a batch sets resolution and thinking level in the agent's own settings", async () => {
  const scenes = ["a glass marble", "a wooden spinning top"];
  await project({ tiles: [], agentDetail: "2k", agentThinking: "Medium", slowDetail: 1 }); // the first choice is undone a moment later
  const { error, saved, job } = await run({ ...batchOf(scenes, 97), image_resolution: "1k", thinking: "low" });
  assert.equal(error, undefined);
  assert.deepEqual(saved, drawn(scenes, 97));
  const { agentDetail, agentThinking } = await look();
  assert.deepEqual([agentDetail, agentThinking], ["1k", "Low"]);
  assert.doesNotMatch(job.note ?? "", /its own image settings/);
});

test("collections are listed as collections, never as pictures", async () => {
  await project({ tiles: [{ title: "Film-ab12cd34", kind: "collection" }, { title: "Old picture", kind: "image" }, { title: "Shot one" }] });
  const kinds = (await flow.listAssets()).map((a) => [a.name, a.kind]);
  assert.deepEqual(kinds, [["Old picture", "image"], ["Shot one", "video"], ["Film-ab12cd34", "collection"]]);
});

test("the agent asks before spending again after a program closed in the middle", async () => {
  await project({ tiles: [{ title: "Shot one" }], confirm: "Never" });
  const { writeFileSync } = await import("node:fs");
  writeFileSync(`${process.env.HIGGSFLOW_MCP_HOME}/agent-unattended`, "");
  await run({ prompt: "a red fox", file_stem: "scene-41" });
  assert.equal((await look()).confirm, "Always");
});
