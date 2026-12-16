import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { freePort, scratch, startClient, until } from "./helpers.mjs";

process.env.HIGGSFLOW_MCP_PAUSE_MIN_S = "0";
process.env.HIGGSFLOW_MCP_PAUSE_MAX_S = "0";
const { JobQueue } = await import("../dist/queue.js");

const now = new Date().toISOString();
const sent = { before: ["tile"], count: 1 };
const saved = (id, status, more = {}) => ({
  id, status, files: [], attempts: 1, createdAt: now,
  params: { prompt: "x", type: "video", max_credits: 5, output_dir: "out", file_stem: "scene-01" }, ...more,
});

const idle = (queue) => () => !queue.list().some((j) => j.status === "queued" || j.status === "running");

// Starts a queue on a job list that another program left behind `age` ms ago, and tells what it ran.
async function open(t, age, jobs, port) {
  const file = join(scratch(t), "jobs.json");
  writeFileSync(file, typeof jobs === "string" ? jobs : JSON.stringify({ saved: Date.now() - age, ...(port ? { port } : {}), jobs }));
  const ran = [];
  const queue = new JobQueue(async (job) => {
    ran.push({ id: job.id, sent: Boolean(job.sent) });
    return ["clip.mp4"];
  });
  await queue.keepIn(file, port);
  await until(idle(queue), { what: "the queue to finish" });
  return { queue, ran, file };
}

test("jobs left minutes ago go on, the interrupted one first and still marked as sent", async (t) => {
  const { queue, ran } = await open(t, 60_000, [saved("done", "done", { finishedAt: now }), saved("cut", "running", { sent }), saved("next", "queued")]);
  assert.deepEqual(ran, [{ id: "cut", sent: true }, { id: "next", sent: false }]);
  assert.equal(queue.get("done").status, "done");
});

test("jobs left hours ago wait for the user, and a retry keeps the sent mark", async (t) => {
  const { queue, ran } = await open(t, 3 * 3600_000, [saved("cut", "running", { sent }), saved("next", "queued")]);
  assert.deepEqual(ran, []);
  assert.equal(queue.get("next").status, "failed");
  queue.retry("cut");
  await until(idle(queue), { what: "the retry" });
  assert.deepEqual(ran, [{ id: "cut", sent: true }]);
});

test("a clip refused over its price is retried with a higher cap, an image's cap never moves", async (t) => {
  const { queue } = await open(t, 0, [saved("clip", "failed", { finishedAt: now }), saved("still", "failed", { finishedAt: now })]);
  queue.get("clip").params = { ...queue.get("clip").params, type: "video", max_credits: 1 };
  queue.get("still").params = { ...queue.get("still").params, type: "image", max_credits: 0 };
  assert.equal(queue.retry("clip", 12).params.max_credits, 12);
  assert.equal(queue.retry("still", 12).params.max_credits, 0);
});

test("a finished job survives a restart", async (t) => {
  const first = await open(t, 0, []);
  const { id } = first.queue.add(saved("", "").params);
  await until(() => first.queue.get(id).status === "done", { what: "the job" });
  const second = new JobQueue(async () => []);
  await second.keepIn(first.file);
  assert.deepEqual(second.get(id).files, ["clip.mp4"]);
});

test("tidying drops finished jobs only, and never one that is still needed", async (t) => {
  const { queue, file } = await open(t, 0, [
    saved("done", "done", { finishedAt: now }),
    saved("cancelled", "cancelled", { finishedAt: now }),
    saved("failed", "failed", { finishedAt: now }),
    saved("partly", "done", { finishedAt: now, failed_scenes: [3] }),
    saved("paid", "failed", { finishedAt: now, sent }),
    saved("long ago", "failed", { finishedAt: new Date(Date.now() - 2 * 86400_000).toISOString(), sent }),
  ]);
  assert.deepEqual(queue.clear(false), { cleared: 2, kept: 4 });
  assert.deepEqual(queue.list().map((j) => j.id), ["failed", "partly", "paid", "long ago"]);
  assert.deepEqual(queue.clear(true), { cleared: 3, kept: 1 });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).jobs.map((j) => j.id), ["paid"]);
});

test("tidying keeps the finished shot that a waiting one starts from", async () => {
  let release;
  const held = new Promise((r) => (release = r));
  const queue = new JobQueue(async (job) => (job.params.prompt === "hold" && (await held), ["clip.mp4"]));
  const params = saved("", "").params;
  const first = queue.add(params);
  const spare = queue.add(params);
  await until(idle(queue), { what: "the first two jobs" });
  const running = queue.add({ ...params, prompt: "hold" });
  const next = queue.add({ ...params, chain_from: first.id });
  await until(() => running.status === "running", { what: "the held job to start" });
  assert.deepEqual(queue.clear(true), { cleared: 1, kept: 3 });
  assert.equal(queue.get(spare.id), undefined);
  assert.deepEqual(queue.list().map((j) => j.id), [first.id, running.id, next.id]);
  release();
});

test("a damaged job list is moved to .bad instead of overwritten", async (t) => {
  const { queue, file } = await open(t, 0, "{broken");
  assert.deepEqual(queue.list(), []);
  assert.equal(existsSync(`${file}.bad`), true);
  assert.equal(readFileSync(`${file}.bad`, "utf8"), "{broken");
});

test("trimming to 200 jobs never drops open or sent jobs", async (t) => {
  const old = [
    saved("keep-sent", "failed", { sent, finishedAt: now }),
    saved("keep-open", "running", { sent }),
    ...Array.from({ length: 210 }, (_, i) => saved(`done-${i}`, "done", { finishedAt: now })),
  ];
  const file = join(scratch(t), "jobs.json");
  writeFileSync(file, JSON.stringify({ saved: Date.now() - 3 * 3600_000, jobs: old }));
  const queue = new JobQueue(async () => []);
  await queue.keepIn(file);
  const disk = JSON.parse(readFileSync(file, "utf8")).jobs;
  assert.equal(disk.length, 200);
  assert.ok(disk.some((j) => j.id === "keep-sent"), "oldest sent job must be kept");
  assert.ok(disk.some((j) => j.id === "keep-open"), "oldest open/sent job must be kept");
});

test("refuses to take over a job list whose owner still answers on another port", async (t) => {
  const other = createServer((req, res) => {
    if (req.url === "/api/health") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end('{"name":"higgsflow-mcp"}');
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => other.listen(0, "127.0.0.1", r));
  t.after(() => other.close());
  const ownerPort = other.address().port;
  const file = join(scratch(t), "jobs.json");
  const raw = JSON.stringify({ saved: Date.now(), port: ownerPort, jobs: [saved("live1", "running", { sent })] });
  writeFileSync(file, raw);

  const intruder = new JobQueue(async () => []);
  await assert.rejects(() => intruder.keepIn(file, ownerPort + 1), new RegExp(String(ownerPort)));
  assert.equal(readFileSync(file, "utf8"), raw, "live owner's jobs.json must remain untouched");

  // Once the owner stops, taking over succeeds and records the new port.
  await new Promise((r) => other.close(r));
  await intruder.keepIn(file, ownerPort + 1);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).port, ownerPort + 1);
});

test("cross-port owner refusal via startClient leaves TOKEN_FILE untouched and closes its port", async (t) => {
  const other = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"name":"higgsflow-mcp"}');
  });
  await new Promise((r) => other.listen(0, "127.0.0.1", r));
  t.after(() => other.close());
  const ownerPort = other.address().port;

  const home = scratch(t);
  writeFileSync(join(home, "token"), "original-owner-token");
  writeFileSync(join(home, "jobs.json"), JSON.stringify({ saved: Date.now(), port: ownerPort, jobs: [] }));

  const roguePort = ownerPort + 1;
  const rogue = await startClient(t, { home, port: roguePort });
  const st = await rogue.call("flow_status", {});
  assert.equal(st.error, true);
  assert.match(st.text, new RegExp(String(ownerPort)));
  assert.equal(readFileSync(join(home, "token"), "utf8"), "original-owner-token", "must not overwrite live owner's token");
  const rogueAlive = await fetch(`http://127.0.0.1:${roguePort}/api/health`).then(() => true, () => false);
  assert.equal(rogueAlive, false, "must close rogue HTTP server when keepJobs rejects");
});

test("dead agent re-queue branch is gone: errors always stop as failed", async (t) => {
  let runs = 0;
  const queue = new JobQueue(async () => {
    runs++;
    throw new Error("agent finished without creating anything");
  });
  const job = queue.add({ ...saved("", "").params, retries: 3 });
  await until(idle(queue), { what: "the job to stop" });
  assert.equal(runs, 1);
  assert.equal(job.status, "failed");
});

test("with role none, Flow tools refuse and tell the user to set HIGGSFLOW_MCP_PORT", async (t) => {
  const foreign = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"name":"other-app"}');
  });
  await new Promise((r) => foreign.listen(0, "127.0.0.1", r));
  t.after(() => foreign.close());
  const port = foreign.address().port;

  const client = await startClient(t, { home: scratch(t), port });
  const st = await client.call("flow_status", {});
  assert.equal(st.error, true);
  assert.match(st.text, /HIGGSFLOW_MCP_PORT/);
  const gen = await client.call("flow_generate", { project: "T", scenes: [{ prompt: "a", type: "image" }] });
  assert.equal(gen.error, true);
  assert.match(gen.text, /HIGGSFLOW_MCP_PORT/);
  const voices = await client.call("flow_voices", {});
  assert.equal(voices.error, false, "local-only tools still work");
});

test("flow_wait reports unknown job ids with advice and keeps resumed restored jobs in the default list", async (t) => {
  const home = scratch(t);
  const client = await startClient(t, { home, port: await freePort() });
  const unknown = await client.call("flow_wait", { job_ids: ["ghost999"], timeout_seconds: 5 });
  assert.equal(unknown.error, false);
  const body = JSON.parse(unknown.text);
  assert.equal(body.finished, false);
  assert.equal(body.jobs.length, 1);
  assert.equal(body.jobs[0].id, "ghost999");
  assert.equal(body.jobs[0].status, "unknown");
  assert.match(body.jobs[0].note, /flow_status.*flow_assets/i);

  // Restored job that resumes and runs clears `restored`, so it does not vanish from default flow_wait once done.
  const { queue } = await open(t, 60_000, [saved("old-done", "done", { finishedAt: now }), saved("resumed-one", "queued")]);
  assert.equal(queue.get("resumed-one").status, "done");
  assert.equal(queue.get("resumed-one").restored, undefined);
  assert.equal(queue.get("old-done").restored, true);
});
