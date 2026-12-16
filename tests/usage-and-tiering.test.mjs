import "./isolate.mjs";
import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { scratch } from "./helpers.mjs";
import {
  canonicalImageModel,
  getImageUsage,
  isDailyLimitError,
  isNb3Exhausted,
  markNb3Exhausted,
  NB21_LABEL,
  normalizeModelName,
  recordImageUsage,
  recordUpscale,
  resetUsageMemoryForTest,
  resolveImageModel,
  shouldFallBack,
} from "../dist/usage.js";
import { LocalCore } from "../dist/core.js";

test("normalizeModelName strips emoji and whitespace consistently", () => {
  assert.equal(normalizeModelName("🍌 Nano Banana 2.1"), "nano banana 2.1");
  assert.equal(normalizeModelName("  Nano   Banana  2.1 "), "nano banana 2.1");
  assert.equal(normalizeModelName("🍌 Nano Banana 3"), "nano banana 3");
  assert.equal(canonicalImageModel("🍌 Nano Banana 2.1"), "Nano Banana 2.1");
  assert.equal(canonicalImageModel(undefined), "Nano Banana 3");
});

test("isDailyLimitError detects Flow quota limit messages", () => {
  assert.equal(isDailyLimitError("0 images left on 🍌 Nano Banana 3"), true);
  assert.equal(isDailyLimitError("You've reached your usage limit for today"), true);
  assert.equal(isDailyLimitError("Network timeout"), false);
});

test("only Nano Banana 3 steps down when a daily limit is met, never another model the user named", () => {
  const spent = "0 images left in its 24-hour window";
  for (const model of [undefined, "latest", "🍌 Nano Banana 3"]) assert.equal(shouldFallBack(model, spent), true);
  for (const model of ["Nano Banana Pro", "Nano Banana 2 Lite", "Nano Banana 2.1"]) assert.equal(shouldFallBack(model, spent), false);
  assert.equal(shouldFallBack(undefined, "150 images left"), false);
});

test("resolveImageModel routes draft/batch/exploration to NB2.1 and hero/product/character to NB3, and respects NB3 exhaustion", () => {
  resetUsageMemoryForTest();
  // Explicit draft
  assert.equal(resolveImageModel({ quality: "draft" }).model, NB21_LABEL);
  // Explicit hero
  assert.equal(resolveImageModel({ quality: "hero" }).model, undefined);
  // Agent batch defaults to 2.1 unless hero
  assert.equal(resolveImageModel({ isAgentBatch: true }).model, NB21_LABEL);
  assert.equal(resolveImageModel({ isAgentBatch: true, quality: "hero" }).model, undefined);
  // Product start frame defaults to NB3; angle/light exploration defaults to 2.1
  assert.equal(resolveImageModel({ techniques: ["img-product-start-frame"] }).model, undefined);
  assert.equal(resolveImageModel({ techniques: ["img-product-retouch"] }).model, undefined);
  assert.equal(resolveImageModel({ techniques: ["img-product-studio"] }).model, undefined);
  assert.equal(resolveImageModel({ techniques: ["angle-low", "light-rembrandt"] }).model, NB21_LABEL);
  // Character portrait defaults to NB3
  assert.equal(resolveImageModel({ isCharacter: true }).model, undefined);
  // Explicit model always wins
  assert.equal(resolveImageModel({ model: "Nano Banana Pro", quality: "draft" }).model, "Nano Banana Pro");

  // Once NB3 is marked exhausted, default calls route straight to 2.1
  markNb3Exhausted();
  assert.equal(isNb3Exhausted(), true);
  assert.equal(resolveImageModel({ quality: "hero" }).model, NB21_LABEL);
  assert.equal(resolveImageModel({ isCharacter: true }).model, NB21_LABEL);

  recordImageUsage("Nano Banana 2.1", 3);
  const usage = getImageUsage();
  assert.ok((usage.models["Nano Banana 2.1"] ?? 0) >= 3);
  assert.equal(usage.nb3_exhausted, true);

  // The allowance comes back during the day: an image drawn by 3 ends the detour, and so does an hour without a refusal.
  recordImageUsage("Nano Banana 3", 1);
  assert.equal(isNb3Exhausted(), false);
  assert.equal(resolveImageModel({ quality: "hero" }).model, undefined);
  markNb3Exhausted();
  const now = Date.now;
  try {
    Date.now = () => now() + 61 * 60_000;
    assert.equal(isNb3Exhausted(), false);
  } finally {
    Date.now = now;
  }
});

test("images are counted over the last 24 hours, across midnight and a restart", () => {
  const now = Date.now;
  const start = now();
  const at = (hours) => { Date.now = () => start + hours * 60 * 60_000; };
  try {
    at(100); // everything other tests recorded has run out
    assert.deepEqual(getImageUsage().models, {});
    recordImageUsage("Nano Banana 3", 3);
    recordUpscale("image", 2);
    at(110);
    recordUpscale("image");
    recordUpscale("video");
    recordImageUsage("Nano Banana 2.1", 10);
    recordImageUsage("Nano Banana 3", 4);
    resetUsageMemoryForTest(); // a restart reads it back from disk
    assert.deepEqual(getImageUsage().models, { "Nano Banana 3": 7, "Nano Banana 2.1": 10 });
    assert.deepEqual(getImageUsage().upscales, { image: 3, video: 1 });
    at(125);
    assert.deepEqual(getImageUsage().models, { "Nano Banana 3": 4, "Nano Banana 2.1": 10 });
    assert.deepEqual(getImageUsage().upscales, { image: 1, video: 1 });
  } finally {
    Date.now = now;
    resetUsageMemoryForTest();
  }
});

test("flow_download names single images image-NN instead of clip-NN", async (t) => {
  const dir = scratch(t);
  const core = new LocalCore({
    downloadAsset: async (_name, stem) => {
      const p = `${stem}.jpeg`;
      writeFileSync(p, "fake-jpeg");
      return [p];
    },
  });
  const res = await core.download({ project: basename(dir), assets: ["HeroFrame"], quality: "original" });
  assert.equal(res.files.length, 1);
  assert.match(basename(res.files[0]), /^image-01\.jpeg$/);
  assert.ok(existsSync(res.files[0]));
});

test("a usage.json with bad entries is read without failing every image job", () => {
  const file = join(process.env.HIGGSFLOW_MCP_HOME, "usage.json");
  try {
    for (const bad of ['{"log": {}}', '{"log": [null, {"at": "soon", "model": "x", "images": 1}, {"at": 1, "model": 2, "images": 1}]}', "{"]) {
      writeFileSync(file, bad);
      resetUsageMemoryForTest();
      assert.doesNotThrow(() => resolveImageModel({ isAgentBatch: true }), bad);
      assert.deepEqual(getImageUsage().models, {}, bad);
    }
    const now = Date.now();
    writeFileSync(file, JSON.stringify({ log: [{ at: now, model: "Nano Banana 3", images: 2 }, { at: now, model: "Nano Banana 3", images: "9" }] }));
    resetUsageMemoryForTest();
    assert.deepEqual(getImageUsage().models, { "Nano Banana 3": 2 });
    recordImageUsage("Nano Banana 2.1", 1);
    assert.deepEqual(readdirSync(process.env.HIGGSFLOW_MCP_HOME).filter((f) => f.startsWith("usage.json.")), [], "no half-written file is left beside it");
  } finally {
    resetUsageMemoryForTest();
  }
});

test("a clock set back does not keep Nano Banana 3 marked as used up for longer than an hour", () => {
  const now = Date.now;
  const start = now();
  try {
    resetUsageMemoryForTest();
    Date.now = () => start + 30 * 60 * 60_000; // refused while the clock ran 30 hours ahead
    markNb3Exhausted();
    Date.now = () => start; // then the clock is put right
    assert.equal(isNb3Exhausted(), false);
    assert.equal(resolveImageModel({ quality: "hero" }).model, undefined);
    Date.now = () => start + 30 * 60 * 60_000 - 10 * 60_000; // ten minutes before the stamp still counts
    assert.equal(isNb3Exhausted(), true);
  } finally {
    Date.now = now;
    resetUsageMemoryForTest();
  }
});
