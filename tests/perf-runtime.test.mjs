import "./isolate.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { inParallel, probe } from "../dist/media.js";
import { framePhotos } from "../dist/photo.js";
import { clip, scratch, sleep, startClient } from "./helpers.mjs";

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

test("inParallel keeps order, never runs more than its limit, and waits for running work before it throws", async () => {
  let running = 0;
  let most = 0;
  const out = await inParallel([5, 1, 4, 2, 3], async (n, i) => {
    running++;
    most = Math.max(most, running);
    await sleep(n * 5);
    running--;
    return `${i}:${n}`;
  }, 2);
  assert.deepEqual(out, ["0:5", "1:1", "2:4", "3:2", "4:3"]);
  assert.equal(most, 2);

  const finished = [];
  const started = [];
  await assert.rejects(
    inParallel([0, 1, 2, 3, 4, 5], async (n) => {
      started.push(n);
      if (n === 1) throw new Error("line 2 broke");
      await sleep(30);
      finished.push(n);
    }, 3),
    /line 2 broke/,
  );
  // The two already going when line 2 broke were finished; nothing new was started after it.
  assert.deepEqual(finished.sort(), [0, 2]);
  assert.ok(!started.includes(5));
  assert.deepEqual(await inParallel([], async () => 1), []);
});

test("a probe is answered again once the file has changed", async (t) => {
  const dir = scratch(t);
  const file = join(dir, "take.mp4");
  clip(file, { seconds: 1, size: "320x180" });
  const first = await probe(file);
  assert.equal(first.width, 320);
  assert.deepEqual(await probe(file), first);
  // Made again under the same name: another size, another answer.
  clip(file, { seconds: 2, size: "640x360", sound: false });
  const second = await probe(file);
  assert.equal(second.width, 640);
  assert.equal(second.audio, undefined);
  assert.ok(second.duration > 1.5);
  // Same size, newer time: asked again too.
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.equal((await probe(file)).width, 640);
  await assert.rejects(probe(join(dir, "gone.mp4")), /File not found/);
});

test("framed photos with the same name side by side each keep a file of their own", async (t) => {
  const dir = scratch(t);
  const make = (name, x) =>
    new Promise((ok, fail) => {
      const ff = spawn("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=white:s=800x800,drawbox=x=${x}:y=250:w=300:h=300:color=red@1:t=fill`, "-frames:v", "1", join(dir, name)]);
      ff.on("close", (code) => (code ? fail(new Error(`ffmpeg ${code}`)) : ok(join(dir, name))));
    });
  const images = await Promise.all([make("bottle.png", 200), make("bottle.jpg", 260), make("cup.png", 240)]);
  mkdirSync(join(dir, "framed"), { recursive: true });
  writeFileSync(join(dir, "framed", "cup.jpg"), "an earlier one");
  const { files } = await framePhotos({ images, size: 400 });
  assert.deepEqual(files.map((f) => f.file), [join(dir, "framed", "bottle.jpg"), join(dir, "framed", "bottle-2.jpg"), join(dir, "framed", "cup-2.jpg")]);
  for (const f of files) assert.ok(existsSync(f.file));
  assert.equal(readFileSync(join(dir, "framed", "cup.jpg"), "utf8"), "an earlier one");
});

test("media answers 304 while a file is unchanged, and the whole new file once it has changed", async (t) => {
  const home = scratch(t);
  const port = await freePort();
  await startClient(t, { home, port });
  const token = readFileSync(join(home, "token"), "utf8").trim();
  const dir = join(home, "Proj");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "still.png");
  writeFileSync(file, Buffer.from("0123456789"));
  const get = (headers = {}) => fetch(`http://127.0.0.1:${port}/media?token=${token}&path=${encodeURIComponent(file)}`, { headers });

  const first = await get();
  assert.equal(first.status, 200);
  assert.equal(await first.text(), "0123456789");
  const tag = first.headers.get("etag");
  assert.ok(tag);
  assert.match(first.headers.get("cache-control"), /no-cache/);

  const again = await get({ "if-none-match": tag });
  assert.equal(again.status, 304);
  assert.equal(await again.text(), "");
  assert.equal((await get({ "if-modified-since": first.headers.get("last-modified") })).status, 304);

  const part = await get({ range: "bytes=2-4", "if-range": tag });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), "234");

  writeFileSync(file, Buffer.from("abcdefghijklmnop"));
  const changed = await get({ "if-none-match": tag });
  assert.equal(changed.status, 200);
  assert.equal(await changed.text(), "abcdefghijklmnop");
  assert.notEqual(changed.headers.get("etag"), tag);
  // A range asked against the old file gets the whole new one, never a mix of the two.
  const stale = await get({ range: "bytes=2-4", "if-range": tag });
  assert.equal(stale.status, 200);
  assert.equal(await stale.text(), "abcdefghijklmnop");
});

test("an upload is written to disk as it arrives and can be read back", async (t) => {
  const home = scratch(t);
  const port = await freePort();
  await startClient(t, { home, port });
  const token = readFileSync(join(home, "token"), "utf8").trim();
  const body = Buffer.alloc(3 * 1024 * 1024 + 7, 1);
  body.write("start", 0);
  const res = await fetch(`http://127.0.0.1:${port}/api/upload?name=${encodeURIComponent("my clip.mp4")}`, { method: "POST", headers: { "x-flow-token": token }, body });
  assert.equal(res.status, 200);
  const { path } = await res.json();
  assert.match(path, /my_clip\.mp4$/);
  assert.ok(readFileSync(path).equals(body));
  const back = await fetch(`http://127.0.0.1:${port}/media?token=${token}&path=${encodeURIComponent(path)}`, { headers: { range: "bytes=0-4" } });
  assert.equal(await back.text(), "start");
});
