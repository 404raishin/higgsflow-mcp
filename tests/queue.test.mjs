import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch, sleep } from "./helpers.mjs";

process.env.FLOW_MCP_PAUSE_MIN_S = "0";
process.env.FLOW_MCP_PAUSE_MAX_S = "0";
const { JobQueue } = await import("../dist/queue.js");

const now = new Date().toISOString();
const sent = { before: ["tile"], count: 1 };
const saved = (id, status, more = {}) => ({
  id, status, files: [], attempts: 1, createdAt: now,
  params: { prompt: "x", type: "video", max_credits: 5, output_dir: "out", file_stem: "scene-01" }, ...more,
});

// Starts a queue on a job list that another program left behind `age` ms ago, and tells what it ran.
async function open(t, age, jobs) {
  const file = join(scratch(t), "jobs.json");
  writeFileSync(file, typeof jobs === "string" ? jobs : JSON.stringify({ saved: Date.now() - age, jobs }));
  const ran = [];
  const queue = new JobQueue(async (job) => {
    ran.push({ id: job.id, sent: Boolean(job.sent) });
    return ["clip.mp4"];
  });
  queue.keepIn(file);
  await sleep(200);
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
  await sleep(200);
  assert.deepEqual(ran, [{ id: "cut", sent: true }]);
});

test("a finished job survives a restart", async (t) => {
  const first = await open(t, 0, []);
  const { id } = first.queue.add(saved("", "").params);
  await sleep(200);
  const second = new JobQueue(async () => []);
  second.keepIn(first.file);
  assert.deepEqual(second.get(id).files, ["clip.mp4"]);
});

test("a damaged job list does not stop the program", async (t) => {
  const { queue } = await open(t, 0, "{broken");
  assert.deepEqual(queue.list(), []);
});
