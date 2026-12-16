import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { freePort, scratch, sleep, startClient } from "./helpers.mjs";

const PORT = await freePort();
const health = () => fetch(`http://127.0.0.1:${PORT}/api/health`).then((r) => r.ok, () => false);

test("when the owner closes, another app takes its place and keeps the jobs", async (t) => {
  const home = scratch(t);
  const now = new Date().toISOString();
  const params = { prompt: "x", type: "image", output_dir: home, file_stem: "scene-01", max_credits: 0 };
  writeFileSync(join(home, "jobs.json"), JSON.stringify({ saved: Date.now(), jobs: [{ id: "old1", status: "done", params, files: ["x.jpg"], attempts: 1, createdAt: now, finishedAt: now }] }));
  const owner = await startClient(t, { home, port: PORT });
  const second = await startClient(t, { home, port: PORT });
  const third = await startClient(t, { home, port: PORT });
  const ask = (client) => client.call("flow_wait", { job_ids: ["old1"], timeout_seconds: 5 });
  assert.match((await ask(second)).text, /old1/);
  const token = readFileSync(join(home, "token"), "utf8");

  await owner.stop();
  const answers = await Promise.all([ask(second), ask(third)]);
  for (const { text } of answers) assert.match(text, /old1/);
  assert.equal(readFileSync(join(home, "token"), "utf8"), token, "an open Studio page keeps working");

  // Nobody asks anything now: whoever is left must still take over, or queued clips would never be made.
  await second.stop();
  // The others look every 10 s. Waiting for the answer instead of a fixed 12 s nap is quicker and never fails on a slow machine.
  const deadline = Date.now() + 30_000;
  while (!(await health()) && Date.now() < deadline) await sleep(250);
  assert.equal(await health(), true);
  assert.match((await ask(third)).text, /old1/);
});

test("a call cut off on its way is sent once and reported, never repeated", async (t) => {
  let hits = 0;
  const owner = createServer((req, res) => {
    if (req.url === "/api/health") return res.end('{"name":"higgsflow-mcp"}');
    hits++;
    req.socket.destroy();
  });
  await new Promise((r) => owner.listen(PORT, "127.0.0.1", r));
  t.after(() => owner.close());
  const home = scratch(t);
  writeFileSync(join(home, "token"), "t");
  const client = await startClient(t, { home, port: PORT });
  const answer = await client.call("flow_generate", { project: "T", scenes: [{ prompt: "a", type: "image" }] });
  assert.equal(hits, 1);
  assert.equal(answer.error, true);
});

test("an owner from before an update refuses a new option, and the answer says to restart it", async (t) => {
  const owner = createServer((req, res) => {
    if (req.url === "/api/health") return res.end('{"name":"higgsflow-mcp"}');
    res.writeHead(400).end(JSON.stringify({ error: 'scenes.0: Unrecognized key: "image_resolution"' }));
  });
  await new Promise((r) => owner.listen(0, "127.0.0.1", r));
  t.after(() => owner.close());
  const home = scratch(t);
  writeFileSync(join(home, "token"), "t");
  const client = await startClient(t, { home, port: owner.address().port });
  const answer = await client.call("flow_generate", { project: "T", scenes: [{ prompt: "a", type: "image", image_resolution: "1k" }] });
  assert.equal(answer.error, true);
  assert.match(answer.text, /image_resolution.*older version.*Restart that app/s);
});

test("a port that accepts connections but never answers gives a clear health error and never takes over", async (t) => {
  let healthy = true;
  const silent = createServer((req, res) => {
    if (healthy && req.url === "/api/health") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end('{"name":"higgsflow-mcp"}');
    }
    // Accept the socket and never answer.
  });
  await new Promise((r) => silent.listen(0, "127.0.0.1", r));
  t.after(() => silent.close());
  const port = silent.address().port;

  const home = scratch(t);
  writeFileSync(join(home, "token"), "t");
  const client = await startClient(t, { home, port, env: { HIGGSFLOW_MCP_HEALTH_TIMEOUT_MS: "500" } });
  healthy = false;
  const answer = await client.call("flow_generate", { project: "T", scenes: [{ prompt: "a", type: "image" }] });
  assert.equal(answer.error, true);
  assert.match(answer.text, /did not answer \/api\/health/i);
  assert.match(answer.text, /HIGGSFLOW_MCP_PORT/);
});
