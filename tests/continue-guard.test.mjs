import assert from "node:assert/strict";
import { test } from "node:test";
import { scratch } from "./helpers.mjs";

process.env.HIGGSFLOW_MCP_HOME = scratch();
process.env.HIGGSFLOW_MCP_OUTPUT = process.env.HIGGSFLOW_MCP_HOME;
process.env.HIGGSFLOW_MCP_PAUSE_MIN_S = "0";
process.env.HIGGSFLOW_MCP_PAUSE_MAX_S = "0";

const { LocalCore } = await import("../dist/core.js");
const base = { project: "Film", prompt: "she waves", aspect_ratio: "16:9", mode: "exact", acknowledge_cost: true };

test("ignores older clips sharing words and tool-named clips newer than the source", async () => {
  const core = new LocalCore({
    listAssets: async () => [
      { name: "Film-scene-02", kind: "video" },
      { name: "Film-scene-01", kind: "video" },
      { name: "Red fox jumping", kind: "video" },
      { name: "Red fox running", kind: "video" },
    ],
    runJob: async () => ["shot-01.mp4"],
  });
  // Tool-named Film-scene-02 above Film-scene-01 must NOT block continuing Film-scene-01.
  const ok1 = await core.continue_shot({ ...base, from_asset: "Film-scene-01" });
  assert.equal(ok1.jobs.length, 1);

  // Older clip "Red fox running" below "Red fox jumping" sharing "fox" must NOT block.
  const ok2 = await core.continue_shot({ ...base, from_asset: "Red fox jumping" });
  assert.equal(ok2.jobs.length, 1);
  await core.wait({ timeout_seconds: 5 });
});

test("blocks when Flow holds a newer Flow-titled video above the source, unless force is true", async () => {
  const core = new LocalCore({
    listAssets: async () => [
      { name: "Woman waving at desk", kind: "video" },
      { name: "Film-scene-01", kind: "video" },
    ],
    runJob: async () => ["shot-01.mp4"],
  });
  await assert.rejects(
    () => core.continue_shot({ ...base, from_asset: "Film-scene-01" }),
    /Woman waving at desk/,
  );
  const forced = await core.continue_shot({ ...base, from_asset: "Film-scene-01", force: true });
  assert.equal(forced.jobs.length, 1);
  await core.wait({ timeout_seconds: 5 });
});

test("blocks when the job list already has a continuation of the same source, unless force is true", async () => {
  const core = new LocalCore({
    listAssets: async () => [{ name: "Shot one", kind: "video" }],
    runJob: async () => ["shot-01.mp4"],
  });
  const first = await core.continue_shot({ ...base, from_asset: "Shot one" });
  await core.wait({ timeout_seconds: 5 });

  await assert.rejects(
    () => core.continue_shot({ ...base, from_asset: "Shot one" }),
    new RegExp(first.jobs[0].id),
  );
  const forced = await core.continue_shot({ ...base, from_asset: "Shot one", force: true });
  assert.equal(forced.jobs.length, 1);
  await core.wait({ timeout_seconds: 5 });
});

test("silence is asked for in an extension and a continuation too, only when wanted", async () => {
  const core = new LocalCore({ listAssets: async () => [{ name: "Quiet", kind: "video" }], runJob: async () => ["x.mp4"] });
  const asked = async (job) => core.queue.get((await job).jobs[0].id).params.prompt;
  const extension = { project: "Film", asset: "Quiet", prompt: "the rain stops", seconds: 4, max_credits: 25 };
  assert.match(await asked(core.extend({ ...extension, silent: true })), /the rain stops\..* Silent video: no audio/);
  assert.doesNotMatch(await asked(core.extend(extension)), /Silent video/);
  assert.match(await asked(core.continue_shot({ ...base, from_asset: "Quiet", silent: true })), /^she waves\. Silent video: no audio/);
  assert.equal(await asked(core.continue_shot({ ...base, from_asset: "Quiet", force: true })), "she waves");
});
