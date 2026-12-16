// Nothing here may reach the real Flow window or the user's files: every test gets its own home, output and ports.
// npm test uses --test-force-exit because the Chrome that draws captions and end cards stays open for 90 s on purpose.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Waits until `ready()` is true, looking every 10 ms: quicker than a fixed nap, and it does not fail on a slow machine.
export async function until(ready, { timeout = 5000, what = "the condition" } = {}) {
  const deadline = Date.now() + timeout;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeout} ms waiting for ${what}.`);
    await sleep(10);
  }
}

// A port nothing listens on right now, so tests never share one (other test runs may be going on at the same time).
export const freePort = () =>
  new Promise((r) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => r(port));
    });
  });

export function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "higgsflow-mcp-test-"));
  const clean = () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  if (t) t.after(clean);
  else process.on("exit", clean);
  return dir;
}

// The real server over stdio, the way an AI app starts it. Node stands in for Chrome, so a queued job fails instead of
// opening a browser window.
export async function startClient(t, { home, port, env = {} }) {
  const child = spawn(process.execPath, [join(import.meta.dirname, "../dist/index.js")], {
    env: { ...process.env, HIGGSFLOW_MCP_PORT: String(port), HIGGSFLOW_MCP_HOME: home, HIGGSFLOW_MCP_OUTPUT: home, HIGGSFLOW_MCP_CDP_PORT: "9", HIGGSFLOW_MCP_CHROME: process.execPath, ...env },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const exited = new Promise((r) => child.once("exit", r));
  const stop = async () => {
    child.kill();
    await exited;
  };
  t.after(stop);
  let buffer = "";
  let next = 1;
  const waiting = new Map();
  child.stdout.on("data", (data) => {
    buffer += data;
    for (let i; (i = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(i + 1)) {
      const message = JSON.parse(buffer.slice(0, i));
      waiting.get(message.id)?.(message);
    }
  });
  const rpc = (method, params) =>
    new Promise((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "0" } });
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  return {
    pid: child.pid,
    stop,
    tools: async () => (await rpc("tools/list", {})).result.tools,
    call: async (name, args = {}) => {
      const { result } = await rpc("tools/call", { name, arguments: args });
      return { error: result.isError === true, text: result.content[0].text };
    },
  };
}

const tool = (name) => (args) => execFileSync(name, ["-v", "error", ...args], { encoding: "utf8" }).trim();
const ffmpeg = tool("ffmpeg");
const ffprobe = tool("ffprobe");

// A small test clip: moving bars with a tone.
export function clip(file, { seconds = 2, size = "320x180", sound = true, fps = 24 } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  ffmpeg(["-y", "-f", "lavfi", "-i", `testsrc2=s=${size}:r=${fps}:d=${seconds}`, ...(sound ? ["-f", "lavfi", "-i", `sine=d=${seconds}`, "-shortest"] : []),
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", file]);
  return file;
}

// The loudest moment of part of a file's sound, in dB; about -91 is nothing at all.
export function level(file, from, seconds) {
  const { stderr } = spawnSync("ffmpeg", ["-ss", String(from), "-t", String(seconds), "-i", file, "-vn", "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
  return Number(stderr.match(/max_volume: (-?[\d.]+) dB/)[1]);
}

export function look(file) {
  const { streams, format } = JSON.parse(ffprobe(["-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", file]));
  const video = streams.find((s) => s.codec_type === "video");
  return { size: `${video?.width}x${video?.height}`, seconds: Number(format.duration) };
}
