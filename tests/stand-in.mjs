// Runs the Flow driver (dist/flow.js) on tests/flow-page.html in a headless Chrome of its own. Nothing can reach Google:
// the browser resolves no host at all, and the page is handed to it for every address on flow.google.com.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { scratch, sleep } from "./helpers.mjs";

const home = scratch();
const port = await new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
Object.assign(process.env, {
  HIGGSFLOW_MCP_HOME: home, HIGGSFLOW_MCP_OUTPUT: join(home, "out"), HIGGSFLOW_MCP_CDP_PORT: String(port), HIGGSFLOW_MCP_WINDOW: "show",
  HIGGSFLOW_MCP_PAUSE_MIN_S: "0", HIGGSFLOW_MCP_PAUSE_MAX_S: "0",
});
const dist = process.env.HIGGSFLOW_MCP_TEST_DIST ?? pathToFileURL(join(import.meta.dirname, "../dist/")).href;
const { chromeExecutable } = await import(`${dist}chrome.js`);

const chrome = spawn(chromeExecutable(), ["--headless=new", `--user-data-dir=${join(home, "chrome")}`, `--remote-debugging-port=${port}`, "--no-first-run", "--no-default-browser-check", "--host-resolver-rules=MAP * ~NOTFOUND", "--window-size=1300,900", "about:blank"], { stdio: "ignore" });
process.on("exit", () => chrome.kill());
const address = `http://127.0.0.1:${port}`;
for (let i = 0; i < 100 && !(await fetch(`${address}/json/version`).then((r) => r.ok, () => false)); i++) await sleep(200);

const browser = await chromium.connectOverCDP(address);
const context = browser.contexts()[0];
const html = readFileSync(join(import.meta.dirname, "flow-page.html"), "utf8");
await context.route("**/*", (route) => (new URL(route.request().url()).hostname === "flow.google.com" ? route.fulfill({ contentType: "text/html", body: html }) : route.abort()));
const PROJECT = "https://flow.google.com/project/11111111-1111-4111-8111-111111111111";
export const page = context.pages()[0];
await page.goto(PROJECT);

export const flow = await import(`${dist}flow.js`);
export const folder = join(home, "out", "Film");

// tiles, newest first: { title, kind, state: "failed", reason, prompt }; plan: see flow-page.html
export async function project(now) {
  await page.goto(PROJECT);
  await page.evaluate((now) => window.fake.set(now), now);
}
export const look = () => page.evaluate(() => window.fake.state);

let made = 0;
export async function run(params, job = {}) {
  const it = {
    id: `job${++made}`, status: "running", files: [], attempts: 1, createdAt: new Date().toISOString(), ...job,
    params: { type: "video", max_credits: 25, output_dir: folder, file_stem: "scene-01", retries: 1, prompt: "x", ...params },
  };
  const error = await flow.runJob(it).then((files) => void (it.files = files), (err) => err.message);
  // What each saved file holds, by its name: "original: <the prompt it was made from>".
  const saved = Object.fromEntries(it.files.map((f) => [basename(f), readFileSync(f, "utf8").match(/(original|upscaled): .*/s)?.[0]]));
  return { job: it, error, saved };
}
export const onDisk = () => (existsSync(folder) ? readdirSync(folder).sort() : []);
export const close = () => { chrome.kill(); };
