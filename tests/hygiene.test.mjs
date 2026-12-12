import "./isolate.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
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
