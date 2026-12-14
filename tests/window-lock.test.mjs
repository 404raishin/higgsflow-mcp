import assert from "node:assert/strict";
import { test } from "node:test";
import { scratch, sleep } from "./helpers.mjs";

const P1 = "https://flow.google.com/project/11111111-1111-4111-8111-111111111111";
const P2 = "https://flow.google.com/project/22222222-2222-4222-8222-222222222222";

process.env.HIGGSFLOW_MCP_HOME = scratch();
process.env.HIGGSFLOW_MCP_OUTPUT = process.env.HIGGSFLOW_MCP_HOME;
process.env.HIGGSFLOW_MCP_PAUSE_MIN_S = "0";
process.env.HIGGSFLOW_MCP_PAUSE_MAX_S = "0";

const { LocalCore } = await import("../dist/core.js");

test("direct tools and queued jobs share the Flow window one at a time, first come first served", async () => {
  const events = [];
  let active = 0;
  let maxActive = 0;
  let finishJob;
  const jobStarted = new Promise((r) => (finishJob = r));
  let releaseJob;
  const holdJob = new Promise((r) => (releaseJob = r));

  const enter = (name) => {
    active++;
    maxActive = Math.max(maxActive, active);
    events.push(`start:${name}`);
  };
  const leave = (name) => {
    events.push(`end:${name}`);
    active--;
  };

  const detailedSeen = [];
  const core = new LocalCore({
    openProject: () => P1,
    getFlowState: async (detailed) => {
      detailedSeen.push(detailed);
      return { url: P1, signedIn: true, inProject: true };
    },
    runJob: async () => {
      enter("job");
      finishJob();
      await holdJob;
      leave("job");
      return ["scene-01.jpeg"];
    },
    listAssets: async () => {
      enter("assets");
      await sleep(30);
      leave("assets");
      return [{ name: "Old", kind: "video" }];
    },
    trashAsset: async (name) => {
      enter("trash");
      await sleep(20);
      leave("trash");
      return { trashed: name };
    },
    listCharacters: async () => {
      enter("characters");
      await sleep(10);
      leave("characters");
      return ["Pip"];
    },
  });

  await core.generate({ project: "Lock", scenes: [{ prompt: "one", type: "image", max_credits: 0, retries: 1 }] });
  await jobStarted;

  // Queue three direct tools while the job holds the window: they wait instead of throwing BUSY.
  const pAssets = core.assets({});
  const pTrash = core.trash({ name: "Old" });
  const pChars = core.characters();

  // status() and wait() never wait for the lock; status skips detailed while held.
  const stDuring = await core.status({ detailed: true });
  assert.equal(stDuring.flow.inProject, true);
  assert.deepEqual(detailedSeen, [false]);

  // continue_shot's listAssets check also takes the lock (after characters).
  const pContinue = core.continue_shot({ project: "Lock", from_asset: "Other", prompt: "go", aspect_ratio: "16:9", mode: "exact", acknowledge_cost: true });

  releaseJob();
  await Promise.all([pAssets, pTrash, pChars, pContinue]);
  // Let the queued continue_shot job finish too.
  await core.wait({ timeout_seconds: 5 });

  assert.equal(maxActive, 1, "two callers never drove the Flow window at once");
  assert.deepEqual(events.slice(0, 10), [
    "start:job", "end:job",
    "start:assets", "end:assets",
    "start:trash", "end:trash",
    "start:characters", "end:characters",
    "start:assets", "end:assets",
  ]);

  // Once idle, status({ detailed: true }) runs the detailed reading and still serializes with direct tools.
  let releaseStatus;
  const statusHold = new Promise((r) => (releaseStatus = r));
  let statusIn;
  const statusStarted = new Promise((r) => (statusIn = r));
  let overlap = 0;
  let maxOverlap = 0;
  const core2 = new LocalCore({
    getFlowState: async (detailed) => {
      if (!detailed) return { url: P1, signedIn: true, inProject: true };
      overlap++;
      maxOverlap = Math.max(maxOverlap, overlap);
      statusIn();
      await statusHold;
      overlap--;
      return { url: P1, signedIn: true, inProject: true };
    },
    listAssets: async () => {
      overlap++;
      maxOverlap = Math.max(maxOverlap, overlap);
      await sleep(20);
      overlap--;
      return [];
    },
  });
  const pStatus = core2.status({ detailed: true });
  await statusStarted;
  const pNext = core2.assets({});
  // A second status while detailed status holds the window skips detailed without waiting.
  const fastStatus = await core2.status({ detailed: true });
  assert.equal(fastStatus.flow.inProject, true);
  releaseStatus();
  await Promise.all([pStatus, pNext]);
  assert.equal(maxOverlap, 1, "detailed status never overlaps with a direct tool");
});

test("waiting jobs keep their project when flow_new_project opens another one", async () => {
  let current = P1;
  let releaseFirst;
  const firstHold = new Promise((r) => (releaseFirst = r));
  const seenProjects = [];
  let firstStarted;
  const started = new Promise((r) => (firstStarted = r));

  const core = new LocalCore({
    openProject: () => current,
    getFlowState: async () => ({ url: current ?? "https://flow.google.com/", signedIn: true, inProject: Boolean(current) }),
    runJob: async (job) => {
      seenProjects.push({ stem: job.params.file_stem, project: job.project });
      if (job.params.file_stem === "scene-01") {
        firstStarted();
        await firstHold;
      }
      return [`${job.params.file_stem}.jpeg`];
    },
    createProject: async (title) => {
      current = P2;
      return { id: "22222222-2222-4222-8222-222222222222", url: P2, title: title ?? "New" };
    },
  });

  // Two scenes queued while P1 is open.
  await core.generate({
    project: "Proj",
    scenes: [
      { prompt: "first", type: "image", max_credits: 0, retries: 1 },
      { prompt: "second", type: "image", max_credits: 0, retries: 1 },
    ],
  });
  await started;

  // Simulate an unpinned waiting job added while openProject was not yet known.
  current = undefined;
  await core.generate({ project: "Proj", scenes: [{ prompt: "third", type: "image", max_credits: 0, retries: 1 }] });
  current = P1;

  // Opening a new project waits for scene-01, pins waiting jobs to P1, then switches to P2.
  const newProj = core.new_project({ title: "Second film" });
  releaseFirst();
  await newProj;

  // A job queued after new_project gets P2.
  await core.generate({ project: "Proj", scenes: [{ prompt: "fourth", type: "image", max_credits: 0, retries: 1 }] });
  await core.wait({ timeout_seconds: 5 });

  assert.deepEqual(seenProjects, [
    { stem: "scene-01", project: P1 },
    { stem: "scene-02", project: P1 },
    { stem: "scene-03", project: P1 },
    { stem: "scene-04", project: P2 },
  ]);
});
