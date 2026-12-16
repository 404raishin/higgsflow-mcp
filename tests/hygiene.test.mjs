import "./isolate.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { scratch } from "./helpers.mjs";
import { cleanError, stripAnsi } from "../dist/errors.js";
import { LocalCore } from "../dist/core.js";

test("stripAnsi and cleanError remove ANSI sequences and compact Playwright Call log timeouts", () => {
  const raw =
    "\x1b[2mlocator.click: Timeout 30000ms exceeded.\x1b[22m\nCall log:\n  - \x1b[2mwaiting for locator('flow-project-page flow-prompt-box .ProseMirror').first()\x1b[22m\n";
  assert.equal(stripAnsi("\x1b[31mred\x1b[0m"), "red");
  const cleaned = cleanError(new Error(raw));
  assert.ok(!cleaned.includes("\x1b["), "no ANSI escape codes remain");
  assert.ok(!cleaned.includes("Call log:"), "verbose Call log stripped");
  assert.match(cleaned, /Timed out waiting for Flow UI/);
  assert.match(cleaned, /\.ProseMirror/);
});

test("pre-submit failure does not trigger pacing cooldown and retry scopes to current project", async () => {
  let currentProject = "https://labs.google/fx/tools/flow/project/proj-A";
  let runCount = 0;
  const core = new LocalCore({
    openProject: () => currentProject,
    runJob: async (job) => {
      runCount++;
      if (runCount === 1) {
        job.quoted_credits = 4;
        job.credits = 0;
        throw new Error("Flow quotes 4 credits, above max_credits=1. Nothing was generated.");
      }
      job.submitted = true;
      return ["out.mp4"];
    },
  });

  const first = await core.generate({
    project: "ProjA",
    scenes: [{ prompt: "test 1", type: "video", max_credits: 1, retries: 0 }],
  });
  const waited1 = await core.wait({ job_ids: [first.jobs[0].id], timeout_seconds: 10 });
  assert.equal(waited1.jobs[0].status, "failed");
  assert.equal(waited1.jobs[0].credits, 0);
  assert.equal(waited1.jobs[0].quoted_credits, 4);
  assert.equal(waited1.pacing, null);

  // Switch to a different Flow project: default retry() must NOT pick up proj-A's failed job.
  currentProject = "https://labs.google/fx/tools/flow/project/proj-B";
  await assert.rejects(() => core.retry({}), /Nothing to retry/);

  // Immediately queueing another job in proj-B should NOT wait in pacing because proj-A failed pre-submit.
  const t0 = Date.now();
  const second = await core.generate({
    project: "ProjB",
    scenes: [{ prompt: "test 2", type: "video", max_credits: 10, retries: 0 }],
  });
  const waited2 = await core.wait({ job_ids: [second.jobs[0].id], timeout_seconds: 10 });
  assert.equal(waited2.jobs[0].status, "done");
  assert.ok(Date.now() - t0 < 5000, "no pacing delay after pre-submit failure");
});

test("a take already under its name is kept, not compared with itself and deleted", async (t) => {
  const { keepTake } = await import("../dist/files.js");
  const dir = scratch(t);
  const file = join(dir, "scene-01.jpg");
  writeFileSync(file, "made by Flow");
  assert.equal(keepTake(file, file), file);
  assert.equal(readFileSync(file, "utf8"), "made by Flow");
  assert.equal(keepTake(join(dir, ".", "scene-01.jpg"), file), file);
  assert.equal(existsSync(file), true);
  // Another file with the same bytes is still folded into the one that is there.
  const again = join(dir, "download.jpg");
  writeFileSync(again, "made by Flow");
  assert.equal(keepTake(again, file), file);
  assert.equal(existsSync(again), false);
});

test("inside the films folder means below it, including names that start with two dots", async () => {
  const { isInside } = await import("../dist/files.js");
  const root = join(tmpdir(), "films");
  assert.equal(isInside(root, join(root, "..draft.mp4")), true);
  assert.equal(isInside(root, join(root, "Film", "scene-01.mp4")), true);
  assert.equal(isInside(root, root), false);
  assert.equal(isInside(root, join(root, "..")), false);
  assert.equal(isInside(root, join(root, "..", "other", "x.mp4")), false);
  assert.equal(isInside(root, join(tmpdir(), "films-old", "x.mp4")), false);
});

test("a PowerShell string keeps typographic quotes inside it", async () => {
  const { psQuote } = await import("../dist/platform.js");
  assert.equal(psQuote("plain"), "'plain'");
  assert.equal(psQuote("it's"), "'it''s'");
  // PowerShell ends a single-quoted string at ’ ‘ ‚ ‛ too, so each is doubled.
  assert.equal(psQuote("Maya’s film"), "'Maya’’s film'");
  assert.equal(psQuote("‘a‚‛"), "'‘‘a‚‚‛‛'");
});

test("a file or folder moves to another drive by copying, and nothing is lost", async (t) => {
  const { move } = await import("../dist/files.js");
  const other = "/dev/shm";
  const here = scratch(t);
  if (!existsSync(other) || statSync(other).dev === statSync(here).dev) return t.skip("no second file system to move across");
  const there = mkdtempSync(join(other, "higgsflow-mcp-test-"));
  t.after(() => rmSync(there, { recursive: true, force: true }));
  const folder = join(here, "Film");
  mkdirSync(join(folder, "takes"), { recursive: true });
  writeFileSync(join(folder, "takes", "scene-01.mp4"), "clip");
  move(folder, join(there, "Film"));
  assert.equal(existsSync(folder), false);
  assert.equal(readFileSync(join(there, "Film", "takes", "scene-01.mp4"), "utf8"), "clip");
  writeFileSync(join(here, "one.mp4"), "one");
  move(join(here, "one.mp4"), join(there, "one.mp4"));
  assert.equal(readFileSync(join(there, "one.mp4"), "utf8"), "one");
  assert.deepEqual(readdirSync(there).sort(), ["Film", "one.mp4"], "nothing half-copied is left beside them");
});

test("cancel says when a job had already started, and retry only re-queues failed or cancelled jobs", async () => {
  let release;
  const hold = new Promise((r) => (release = r));
  let runs = 0;
  const core = new LocalCore({
    openProject: () => "https://labs.google/fx/tools/flow/project/proj-C",
    runJob: async (job) => {
      runs++;
      if (job.params.prompt.startsWith("hold")) await hold;
      return ["x.jpg"];
    },
  });
  const { jobs } = await core.generate({ project: "Cancel", scenes: [{ prompt: "hold", type: "image" }, { prompt: "next", type: "image" }] });
  while (core.queue.get(jobs[0].id).status !== "running") await new Promise((r) => setTimeout(r, 5));
  const running = await core.cancel({ job_id: jobs[0].id });
  assert.equal(running.status, "running");
  assert.match(running.note, /not cancelled/);
  const cancelled = await core.cancel({ job_id: jobs[1].id });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.note, undefined);
  await assert.rejects(() => core.retry({ job_ids: [jobs[0].id] }), new RegExp(`${jobs[0].id} \\(running\\)`));
  release();
  await core.wait({ job_ids: [jobs[0].id], timeout_seconds: 5 });
  assert.match((await core.cancel({ job_id: jobs[0].id })).note, /Already done/);
  await assert.rejects(() => core.retry({ job_ids: [jobs[0].id] }), /Nothing to retry/);
  const again = await core.retry({ job_ids: [jobs[1].id, jobs[1].id] });
  assert.equal(again.jobs.length, 1, "named twice, queued once");
  assert.equal(again.jobs[0].status, "queued");
  // It now waits out the pacing between generations; take it off again so nothing runs after the test.
  await core.cancel({ job_id: jobs[1].id });
  assert.equal(runs, 1);
});

test("a batch whose failed scene numbers it never had is not retried as scene-undefined", async () => {
  const core = new LocalCore({ openProject: () => undefined, runJob: async () => ["scene-01.jpg"] });
  const { jobs } = await core.agent({ project: "Batch", scenes: ["a", "b"] });
  await core.wait({ job_ids: [jobs[0].id], timeout_seconds: 5 });
  core.queue.get(jobs[0].id).failed_scenes = [40];
  await assert.rejects(() => core.retry({ job_ids: [jobs[0].id] }), /Nothing to retry/);
  assert.ok(core.queue.list().every((j) => !/undefined/.test(j.params.file_stem)));
});

test("flow_wait answers as soon as the jobs are done, not on a 3 s beat", async () => {
  const core = new LocalCore({ openProject: () => undefined, runJob: async () => ["x.jpg"] });
  const { jobs } = await core.generate({ project: "Quick", scenes: [{ prompt: "a", type: "image" }] });
  const t0 = Date.now();
  const out = await core.wait({ job_ids: [jobs[0].id], timeout_seconds: 10 });
  assert.equal(out.finished, true);
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
  // And it never sleeps past its own limit.
  const stuck = new LocalCore({ openProject: () => undefined, runJob: () => new Promise(() => {}) });
  const held = await stuck.generate({ project: "Stuck", scenes: [{ prompt: "a", type: "image" }] });
  const t1 = Date.now();
  assert.equal((await stuck.wait({ job_ids: [held.jobs[0].id], timeout_seconds: 1 })).finished, false);
  assert.ok(Date.now() - t1 < 1500, `took ${Date.now() - t1} ms`);
});

test("past work is listed even when one file has vanished or one folder cannot be read", async () => {
  const root = process.env.HIGGSFLOW_MCP_OUTPUT;
  const film = join(root, "Listed");
  mkdirSync(film, { recursive: true });
  writeFileSync(join(film, "scene-01.mp4"), "clip");
  symlinkSync(join(film, "gone.mp4"), join(film, "scene-02.mp4"));
  const out = await new LocalCore().outputs();
  const listed = out.projects.find((p) => p.name === "Listed");
  assert.deepEqual(listed.files.map((f) => f.name), ["scene-01.mp4"]);
});

test("names Windows cannot save (devices, a trailing dot) are changed there, and only there", async () => {
  const { safeName } = await import("../dist/files.js");
  for (const [name, win] of [["con", "_con"], ["NUL.txt", "_NUL.txt"], ["Com1", "_Com1"], ["lpt9.mp4", "_lpt9.mp4"], ["Film.", "Film"], ["...", "_"], ["console", "console"], ["Concert", "Concert"]]) {
    assert.equal(safeName(name, true), win, name);
  }
  assert.equal(safeName("con", false), "con");
  assert.equal(safeName("Film.", false), "Film.");
  assert.equal(safeName("咖啡 店", false), "咖啡_店");
});
