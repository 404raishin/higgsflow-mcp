import "./isolate.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LocalCore } from "../dist/core.js";
import { cinemaPhrase, resolveTechniques, TECHNIQUES } from "../dist/techniques.js";

test("resolveTechniques stacks orthogonal presets and rejects same-category conflicts", () => {
  const stacked = resolveTechniques({
    technique: "recipe-push-in",
    angle: "low",
    light: "rembrandt",
    look: "clean-commercial",
  });
  assert.deepEqual(stacked.ids, ["recipe-push-in", "angle-low", "light-rembrandt", "look-clean-commercial"]);
  assert.match(stacked.phrase, /push toward the product/i);
  assert.match(stacked.phrase, /Low camera angle/i);
  assert.match(stacked.phrase, /Rembrandt/i);
  assert.match(stacked.phrase, /commercial look/i);

  // Two motion presets must be rejected
  assert.throws(
    () => resolveTechniques({ techniques: ["dolly-in", "orbit-left"] }),
    /Conflicting techniques/,
  );
  // Two lighting presets must be rejected
  assert.throws(
    () => resolveTechniques({ techniques: ["light-golden", "light-moon"] }),
    /Conflicting techniques/,
  );
  // Unknown preset must be rejected
  assert.throws(
    () => resolveTechniques({ technique: "not-a-real-preset" }),
    /Unknown technique/,
  );
});

test("new portable camera moves and look presets exist in TECHNIQUES", () => {
  for (const id of ["dolly-in", "dolly-out", "crane-down", "orbit-left", "orbit-right", "dutch-push", "rack-focus", "snorricam", "look-film-35mm", "look-noir"]) {
    assert.ok(TECHNIQUES.some((t) => t.id === id), `missing preset ${id}`);
  }
});

test("cinemaPhrase builds Cinema Studio optical phrasing and generate() integrates stacked presets + cinema + silent", async () => {
  const phrase = cinemaPhrase({
    camera: "Grand Format 70mm Film",
    lens: "Classic Anamorphic",
    focal_length: 35,
    aperture: "f/1.4",
  });
  assert.match(phrase, /grand format 70mm film camera/);
  assert.match(phrase, /classic anamorphic lens at 35mm \(natural cinematic perspective\)/);
  assert.match(phrase, /aperture f\/1\.4, shallow depth of field, creamy bokeh/);

  let capturedPrompt = "";
  const core = new LocalCore({
    runJob: async (job) => {
      capturedPrompt = job.params.prompt;
      return ["scene-01.mp4"];
    },
  });
  const res = await core.generate({
    project: "CinemaTest",
    scenes: [
      {
        prompt: "A matte ceramic espresso cup on travertine stone",
        type: "video",
        technique: "recipe-push-in",
        angle: "low",
        light: "golden",
        look: "film-35mm",
        cinema: { camera: "Full-Frame Cine Digital", lens: "Vintage Prime", focal_length: 50, aperture: "f/1.4" },
        silent: true,
        max_credits: 15,
        retries: 0,
      },
    ],
  });
  await core.wait({ job_ids: [res.jobs[0].id], timeout_seconds: 10 });
  assert.match(capturedPrompt, /Silent video: no audio/);
  assert.match(capturedPrompt, /full-frame digital cinema camera/);
  assert.match(capturedPrompt, /vintage prime lens at 50mm/);
  assert.match(capturedPrompt, /Low camera angle/);
  assert.match(capturedPrompt, /Golden-hour/i);
  assert.match(capturedPrompt, /35mm motion picture film look/);
});
