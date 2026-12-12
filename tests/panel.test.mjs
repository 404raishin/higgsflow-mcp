import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { scratch } from "./helpers.mjs";

const home = scratch();
const port = await new Promise((resolve) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

process.env.FLOW_MCP_HOME = home;
process.env.FLOW_MCP_OUTPUT = home;
process.env.FLOW_MCP_PORT = String(port);
process.env.FLOW_MCP_PAUSE_MIN_S = "0";
process.env.FLOW_MCP_PAUSE_MAX_S = "0";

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
  const core = new LocalCore({
    getFlowState: async () => ({ url: "https://flow.google.com/project/11111111-1111-4111-8111-111111111111", signedIn: true, inProject: true }),
    listCharacters: async () => ["小明"],
    runJob: async (job) => {
      generated.push(job.params);
      return ["scene-01.jpeg"];
    },
  });
  const role = await startServer(core);
  assert.equal(role, "owner");

  const browser = await chromium.launch({ executablePath: chromeExecutable(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.on("dialog", (d) => d.accept());
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });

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
  assert.equal(await page.locator("#imgUse").isHidden(), true);
  recordImageUsage("Nano Banana 2.1", 4);
  markNb3Exhausted();
  await page.evaluate(() => poll());
  await page.waitForFunction(() => /done/.test(document.querySelector("#jobs .badge")?.textContent ?? ""));
  assert.match(await page.locator("#imgUse").textContent(), /4 on Nano Banana 2\.1.*Nano Banana 3 has reached its daily limit/);
  await page.click("#tidy");
  await page.waitForFunction(() => !document.querySelector("#jobs .job"));
  assert.equal(await page.locator("#tidy").isHidden(), true);
  assert.equal(existsSync(join(home, "红狐狸", "scene-01.jpeg")), true);
});
