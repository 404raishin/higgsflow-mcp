import "./isolate.mjs";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { scratch, startClient } from "./helpers.mjs";
import { contactSheet } from "../dist/inspect.js";

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

test("the local API: safe headers, constant answers to wrong tokens, no internal methods, links judged by where they lead", async (t) => {
  const home = scratch(t);
  const outside = scratch(t);
  const port = await freePort();
  await startClient(t, { home, port });
  const token = readFileSync(join(home, "token"), "utf8").trim();
  const base = `http://127.0.0.1:${port}`;

  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  await page.text();

  // Wrong tokens of any length are refused, and none crash the server.
  for (const wrong of ["", "x", `${token}x`, token.slice(0, -1) + (token.at(-1) === "a" ? "b" : "a")]) {
    const r = await fetch(`${base}/api/status`, { method: "POST", headers: { "x-flow-token": wrong }, body: "{}" });
    assert.equal(r.status, 401, `token ${JSON.stringify(wrong)}`);
    await r.text();
  }

  // Internal methods of the core are not tools, so HTTP cannot reach them.
  for (const internal of ["keepJobs", "enqueue", "valueOf", "constructor"]) {
    const r = await fetch(`${base}/api/${internal}`, { method: "POST", headers: { "x-flow-token": token }, body: "{}" });
    assert.notEqual(r.status, 200, internal);
    await r.text();
  }
  // A real tool still answers.
  const voices = await fetch(`${base}/api/voices`, { method: "POST", headers: { "x-flow-token": token }, body: "{}" });
  assert.equal(voices.status, 200);
  await voices.text();

  // A link inside the films folder that leads outside it is neither served nor sent to the bin.
  const secret = join(outside, "private.txt");
  writeFileSync(secret, "not for the panel");
  const film = join(home, "Film");
  mkdirSync(film, { recursive: true });
  const link = join(film, "clip.mp4");
  symlinkSync(secret, link);
  const media = await fetch(`${base}/media?token=${token}&path=${encodeURIComponent(link)}`);
  assert.equal(media.status, 404);
  await media.text();
  const real = join(film, "real.mp4");
  writeFileSync(real, "0123");
  const ok = await fetch(`${base}/media?token=${token}&path=${encodeURIComponent(real)}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await ok.text(), "0123");

  const dirLink = join(film, "elsewhere");
  symlinkSync(outside, dirLink, "dir");
  const bin = await fetch(`${base}/api/discard`, { method: "POST", headers: { "x-flow-token": token }, body: JSON.stringify({ path: join(dirLink, "private.txt") }) });
  assert.notEqual(bin.status, 200);
  assert.match(await bin.text(), /films folder/);
  assert.equal(readFileSync(secret, "utf8"), "not for the panel");
});

test("a contact sheet is only ever written to a file on this computer", async () => {
  for (const output of ["http://127.0.0.1:9/a-sheet.jpg", "tcp://127.0.0.1:9/a-sheet.jpg", "relative-sheet.jpg"]) {
    await assert.rejects(contactSheet({ video: process.execPath, output }), /absolute path to a file on this computer/);
  }
});
