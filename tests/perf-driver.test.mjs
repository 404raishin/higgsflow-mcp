// The driver's waits that only read the page: they end as soon as what they wait for is there, and never later than they
// used to. Runs without Chrome: a small stand-in answers for the page.
import "./isolate.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scratch, sleep } from "./helpers.mjs";

const { scrollToTop, waitForNewMedia, LOOK_MS, TITLE_SETTLE_MS } = await import("../dist/flow/grid.js");
const { settled, useOwnDownloadDir, downloadsNow, waitForDownloadedFile } = await import("../dist/flow/downloads.js");

// A page whose timer really waits, and which writes down every wait it was asked for.
function fakePage({ evaluate = async () => undefined, timer = (ms) => sleep(ms) } = {}) {
  const waits = [];
  return {
    waits,
    evaluate,
    waitForTimeout: (ms) => (waits.push(ms), timer(ms)),
  };
}

test("scrolling to the top waits for the grid only when it moved", async () => {
  const still = fakePage({ evaluate: async () => false });
  await scrollToTop(still);
  assert.deepEqual(still.waits, []);
  const moved = fakePage({ evaluate: async () => true });
  await scrollToTop(moved);
  assert.deepEqual(moved.waits, [400]);
});

test("a tile that keeps its place is taken after three looks, one that never shows waits the old 2.5 s", async () => {
  const page = fakePage();
  const steady = { evaluateAll: async () => "12:10,20,200,120" };
  let t = Date.now();
  await settled(page, steady, 2500);
  const quick = Date.now() - t;
  assert.ok(quick >= 700 && quick < 1500, `took ${quick} ms`);

  const missing = { evaluateAll: async () => "" };
  t = Date.now();
  await settled(page, missing, 2500);
  const full = Date.now() - t;
  assert.ok(full >= 2400 && full < 3200, `took ${full} ms`);

  let n = 0;
  const moving = { evaluateAll: async () => `12:${n++},20,200,120` };
  t = Date.now();
  await settled(page, moving, 1000);
  assert.ok(Date.now() - t >= 950, "a tile that keeps moving is waited for until the ceiling");
});

test("a finished download is picked up when Chrome reports it, not at the next look", async () => {
  const cdp = Object.assign(new EventEmitter(), { send: async () => ({}) });
  // A slow page timer: only the download event can end the wait early.
  const page = { ...fakePage({ timer: (ms) => sleep(ms * 20) }), context: () => ({ newCDPSession: async () => cdp }) };
  await useOwnDownloadDir(page);
  const before = downloadsNow();
  const file = join(scratch(), "abc");
  writeFileSync(file, "x");
  const t = Date.now();
  const waiting = waitForDownloadedFile(page, before, 10_000);
  await sleep(100);
  cdp.emit("Browser.downloadWillBegin", { guid: "g1", suggestedFilename: "clip.mp4" });
  cdp.emit("Browser.downloadProgress", { guid: "g1", state: "completed", filePath: file });
  assert.equal(await waiting, file);
  assert.ok(Date.now() - t < 1500, `took ${Date.now() - t} ms (a page look here takes 5 s)`);
});

// The grid as topTiles reads it: newest first.
const tile = (at, id, label, kind = "image", extra = {}) => ({ at, top: at * 100, left: 0, id, label, kind, busy: false, ...extra });

test("a new picture is seen within about a second of appearing", async () => {
  const old = [tile(0, "11111111-1111-4111-8111-111111111111", "Old")];
  const fresh = [tile(0, "22222222-2222-4222-8222-222222222222", "New"), tile(1, old[0].id, "Old")];
  const shownAt = Date.now() + 2300;
  const page = fakePage({ evaluate: async (fn) => (String(fn).includes("scrollTop") ? false : Date.now() >= shownAt ? fresh : old) });
  const ids = await waitForNewMedia(page, [old[0].id], 1, 20_000, "image");
  assert.deepEqual(ids, [fresh[0].id]);
  const late = Date.now() - shownAt;
  assert.ok(late < LOOK_MS + 400, `seen ${late} ms after it appeared`);
  assert.ok(page.waits.every((ms) => ms === LOOK_MS), "only reading, so every wait is one look");
});

test("a finished video known by its title is taken only once the title has held for two seconds", async () => {
  const old = [tile(0, "title:Old clip", "Old clip", "video")];
  const shownAt = Date.now() + 500;
  const renamedAt = shownAt + 1500;
  const page = fakePage({
    evaluate: async (fn) => {
      if (String(fn).includes("scrollTop")) return false;
      const now = Date.now();
      if (now < shownAt) return old;
      const title = now < renamedAt ? "Prompt words" : "Fox in snow";
      return [tile(0, `title:${title}`, title, "video"), tile(1, old[0].id, "Old clip", "video")];
    },
  });
  const ids = await waitForNewMedia(page, [old[0].id], 1, 20_000, "video");
  assert.deepEqual(ids, ["title:Fox in snow"]);
  assert.ok(Date.now() - renamedAt >= TITLE_SETTLE_MS, "the final title stood for the whole settling time");
});
