import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { FFMPEG, run } from "../dist/media.js";
import { scratch } from "./helpers.mjs";

const home = scratch();
const port = await new Promise((resolve) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

process.env.HIGGSFLOW_MCP_HOME = home;
process.env.HIGGSFLOW_MCP_OUTPUT = home;
process.env.HIGGSFLOW_MCP_PORT = String(port);
process.env.HIGGSFLOW_MCP_PAUSE_MIN_S = "0";
process.env.HIGGSFLOW_MCP_PAUSE_MAX_S = "0";

const { chromeExecutable } = await import("../dist/chrome.js");
const { LocalCore, VOICES } = await import("../dist/core.js");
const { startServer } = await import("../dist/server.js");
const { markNb3Exhausted, recordImageUsage } = await import("../dist/usage.js");

test("Studio panel: #s_max persists, broken chain/match stops, Cast offers 15 Flow voices, Unicode portraits and folders work", async (t) => {
  // Put a non-ASCII character portrait and project file on disk.
  mkdirSync(join(home, "_cast"), { recursive: true });
  writeFileSync(join(home, "_cast", "小明.jpeg"), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
  mkdirSync(join(home, "红狐狸"), { recursive: true });
  writeFileSync(join(home, "红狐狸", "scene-01.jpeg"), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));

  const generated = [];
  let castRead;
  const castReading = new Promise((resolve) => (castRead = resolve));
  const core = new LocalCore({
    getFlowState: async (detailed) => ({ ...(detailed ? { credits_remaining: 512 } : {}), url: "https://flow.google.com/project/11111111-1111-4111-8111-111111111111", signedIn: true, inProject: true }),
    listCharacters: async () => (await castReading, ["小明"]),
    runJob: async (job) => {
      generated.push(job.params);
      if (job.params.prompt.includes("a dear clip") && job.params.max_credits < 40) {
        job.quoted_credits = 40;
        throw new Error("Flow quotes 40 credits, above max_credits");
      }
      return ["scene-01.jpeg"];
    },
  });
  const role = await startServer(core);
  assert.equal(role, "owner");

  const browser = await chromium.launch({ executablePath: chromeExecutable(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.on("dialog", (d) => d.accept());
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });

  // 0. While Flow is still being read the cast is "being looked for", not "none yet", and the credits come in later.
  await page.waitForFunction(() => /Looking in Flow/.test(document.querySelector("#castList").textContent));
  castRead();
  await page.waitForFunction(() => /512 credits/.test(document.querySelector("#status").textContent));

  // 1. Cast voice menu has Flow's 15 voices (plus "No voice").
  await page.waitForFunction(() => document.querySelectorAll("#castVoice option").length > 1);
  const voiceNames = await page.locator("#castVoice option").evaluateAll((opts) => opts.map((o) => o.value).filter(Boolean));
  assert.deepEqual(voiceNames, VOICES.map((v) => v.name));
  assert.equal(voiceNames.length, 15);

  // 2. Non-ASCII character portrait resolved by server, not regex in page.
  await page.waitForFunction(() => document.querySelectorAll(".cast-card img").length === 1);
  const portraitSrc = await page.locator(".cast-card img").getAttribute("src");
  assert.match(decodeURIComponent(portraitSrc), /_cast[\\/]小明\.jpeg$/);

  // 3. #s_max saves into S.shots.max and survives reload.
  await page.click('button[data-tab="shots"]');
  await page.fill("#s_max", "42");
  await page.reload({ waitUntil: "networkidle" });
  await page.click('button[data-tab="shots"]');
  assert.equal(await page.inputValue("#s_max"), "42");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("flow-studio-v2")).shots.max), 42);

  // 4. Chained shot after an empty shot stops with a message and does not submit.
  await page.click('button[data-add="shots"]');
  await page.locator('[data-group="shots"][data-i="1"] textarea[data-k="prompt"]').fill("second shot");
  await page.locator('[data-group="shots"][data-i="1"] input[data-k="chain"]').check();
  await page.click("#roll");
  const shotToast = await page.locator(".toast.bad").last().textContent();
  assert.match(shotToast, /Shot 2 continues from shot 1.*no prompt/i);
  assert.equal(generated.length, 0);

  // Same for "match previous" on Frames tab.
  await page.click('button[data-tab="frames"]');
  await page.click('button[data-add="frames"]');
  await page.locator('[data-group="frames"][data-i="1"] textarea[data-k="prompt"]').fill("second frame");
  await page.locator('[data-group="frames"][data-i="1"] input[data-k="match"]').check();
  await page.click("#roll");
  const frameToast = await page.locator(".toast.bad").last().textContent();
  assert.match(frameToast, /Frame 2 matches frame 1.*no prompt/i);
  assert.equal(generated.length, 0);

  // 5. Non-ASCII project folder name returned by server selects cleanly in gallery.
  await page.fill("#f_project", "红狐狸");
  await page.locator('[data-group="frames"][data-i="0"] textarea[data-k="prompt"]').fill("first frame");
  await page.locator('[data-group="frames"][data-i="1"] input[data-k="match"]').uncheck();
  await page.click("#roll");
  await page.waitForFunction(() => document.querySelector("#galProject")?.value === "红狐狸");
  assert.equal(await page.inputValue("#galProject"), "红狐狸");

  // 6. Today's images are shown, and "Tidy list" takes finished jobs off the Monitor without touching the files.
  assert.match(await page.locator("#imgUse").textContent(), /Nano Banana 30Nano Banana 2\.102K image upscales01080p video upscales0$/);
  recordImageUsage("Nano Banana 2.1", 4);
  markNb3Exhausted();
  await page.evaluate(() => poll());
  await page.waitForFunction(() => /done/.test(document.querySelector("#jobs .badge")?.textContent ?? ""));
  assert.match(await page.locator("#imgUse").textContent(), /Nano Banana 2\.14.*Nano Banana 3 has reached its limit/);
  await page.click("#tidy");
  await page.waitForFunction(() => !document.querySelector("#jobs .job"));
  assert.equal(await page.locator("#tidy").isHidden(), true);
  assert.equal(existsSync(join(home, "红狐狸", "scene-01.jpeg")), true);

  // 6b. A clip refused over its price says what a retry may cost, and the click raises the cap to that.
  await core.generate({ project: "dear", scenes: [{ type: "video", prompt: "a dear clip", max_credits: 25 }] });
  await page.evaluate(() => poll());
  const dear = page.locator("#jobs [data-retry]", { hasText: "Retry for up to 40 credits" });
  await dear.waitFor();
  await dear.click();
  await page.waitForFunction(() => /done/.test(document.querySelector("#jobs .badge")?.textContent ?? ""));
  assert.equal(generated.at(-1).max_credits, 40);

  // 6c. "Clear failed" takes a failed job off the list, and a picture deleted on this computer says so.
  await page.waitForFunction(() => document.querySelector("#tidyFailed").hidden);
  await core.generate({ project: "dear", scenes: [{ type: "video", prompt: "a dear clip again", max_credits: 25 }] });
  await page.evaluate(() => poll());
  await page.waitForFunction(() => /failed/.test(document.querySelector("#jobs .badge")?.textContent ?? ""));
  await page.click("#tidyFailed");
  await page.waitForFunction(() => !document.querySelector("#jobs .job"));
  await page.evaluate(() => { document.querySelector("#jobs").innerHTML = `<img class="out" src="${media("gone.jpeg")}">`; });
  await page.locator("#jobs", { hasText: "This file is no longer on this computer." }).waitFor();

  // 7. A wide film becomes a tall one, with a preview first, and goes on to Captions at a height that suits it.
  const film = join(home, "红狐狸", "film.mp4");
  await run(FFMPEG, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=640x360:d=1:r=24", "-c:v", "libx264", "-pix_fmt", "yuv420p", film]);
  await page.click('button[data-tab="vertical"]');
  assert.equal(await page.locator("#v_go").isDisabled(), true);
  await page.click("#v_film");
  await page.click("#pickList button[data-film]");
  const shown = () => page.evaluate(() => { const i = document.querySelector("#v_preview"); return !i.hidden && i.complete && i.naturalHeight > i.naturalWidth && i.src; });
  await page.waitForFunction(() => { const i = document.querySelector("#v_preview"); return !i.hidden && i.naturalHeight > i.naturalWidth; });
  const first = await shown();
  await page.click('[data-seg="v_layout"] button[data-v="center"]');
  await page.waitForFunction((was) => { const i = document.querySelector("#v_preview"); return i.src !== was && i.complete; }, first);
  assert.equal(await page.locator("#v_xWrap").isVisible(), true);
  if (process.env.HIGGSFLOW_MCP_SHOTS) await page.screenshot({ path: join(process.env.HIGGSFLOW_MCP_SHOTS, "vertical.png"), fullPage: true });
  await page.click("#v_go");
  await page.waitForSelector("#v_out video");
  assert.equal(existsSync(join(home, "红狐狸", "film-vertical.mp4")), true);
  await page.click("#v_out [data-capthis]");
  assert.equal(await page.evaluate(() => S.captions.position), 72);
  assert.match(await page.locator("#cap_video").textContent(), /film-vertical\.mp4/);
  // Picture size and thinking level go along with a frame, and only when chosen.
  await page.click('button[data-tab="frames"]');
  await page.evaluate(() => { S.frames.scenes = [{ ...blank(), prompt: "a tin robot" }]; renderAll(); });
  for (const choice of [undefined, ["1k", "high"]]) {
    if (choice) { await page.click(`[data-seg="f_detail"] button[data-v="${choice[0]}"]`); await page.click(`[data-seg="f_thinking"] button[data-v="${choice[1]}"]`); }
    const before = generated.length;
    await page.click("#roll");
    while (generated.length === before) await page.waitForTimeout(100);
    assert.deepEqual([generated.at(-1).image_resolution, generated.at(-1).thinking], choice ?? [undefined, undefined]);
  }
  if (process.env.HIGGSFLOW_MCP_SHOTS) await page.screenshot({ path: join(process.env.HIGGSFLOW_MCP_SHOTS, "frames.png"), fullPage: true });
  // The film picker shows a still of each film, and so does the list of chosen clips.
  await page.click('button[data-tab="cut"]');
  await page.click("#c_addfilm");
  await page.waitForFunction(() => [...document.querySelectorAll("#pickList video")].some((v) => v.readyState >= 2 && v.videoWidth > 0));
  await page.locator("#pickList button.film").first().click();
  await page.waitForFunction(() => document.querySelector("#c_clips video")?.readyState >= 2);
  // 8. On a phone no tab is wider than the screen, with clips and a narration in Cut too.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.evaluate(() => {
    S.cut.clips = [{ path: "C:/films/A/scene-01.mp4", name: "A film with quite a long name / scene-01.mp4" }];
    S.cut.voiceover = { path: "C:/films/A/narration-01.m4a", name: "narration-01.m4a" };
    renderAll();
  });
  for (const tab of await page.locator("button[data-tab]").evaluateAll((all) => all.map((b) => b.dataset.tab))) {
    await page.click(`button[data-tab="${tab}"]`);
    const over = await page.evaluate(() => Math.round(document.querySelector("main").getBoundingClientRect().right) - document.documentElement.clientWidth);
    assert.ok(over <= 0, `the ${tab} tab is ${over} px wider than the phone`);
  }
  if (process.env.HIGGSFLOW_MCP_SHOTS) {
    await page.click('button[data-tab="cast"]');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(process.env.HIGGSFLOW_MCP_SHOTS, "phone.png") });
  }
});
