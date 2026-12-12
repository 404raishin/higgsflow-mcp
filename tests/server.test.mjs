import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { scratch, startClient } from "./helpers.mjs";

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

test("media endpoint answers 416 for bad ranges or empty files, 404 for directories, and stays up", async (t) => {
  const home = scratch(t);
  const port = await freePort();
  await startClient(t, { home, port });
  const token = readFileSync(join(home, "token"), "utf8").trim();

  const dir = join(home, "Proj");
  mkdirSync(dir, { recursive: true });
  const sample = join(dir, "clip.mp4");
  const empty = join(dir, "empty.mp4");
  writeFileSync(sample, Buffer.from("0123456789"));
  writeFileSync(empty, Buffer.alloc(0));

  const get = (path, headers = {}) =>
    fetch(`http://127.0.0.1:${port}/media?token=${token}&path=${encodeURIComponent(path)}`, { headers });

  // Past end of file -> 416
  const past = await get(sample, { range: "bytes=999-1000" });
  assert.equal(past.status, 416);
  assert.equal(past.headers.get("content-range"), "bytes */10");

  // Reversed range -> 416
  const rev = await get(sample, { range: "bytes=8-3" });
  assert.equal(rev.status, 416);

  // Range on empty file -> 416; plain GET on empty file -> 200 with 0 bytes
  const emptyRange = await get(empty, { range: "bytes=0-0" });
  assert.equal(emptyRange.status, 416);
  const emptyFull = await get(empty);
  assert.equal(emptyFull.status, 200);
  assert.equal((await emptyFull.arrayBuffer()).byteLength, 0);

  // Directory (not a file) -> 404
  const isDir = await get(dir);
  assert.equal(isDir.status, 404);

  // Valid range still works (process stayed up)
  const ok = await get(sample, { range: "bytes=2-5" });
  assert.equal(ok.status, 206);
  assert.equal(await ok.text(), "2345");
});

test("an HTML server on the port does not crash start-up and yields role none", async (t) => {
  const htmlServer = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><body>not flow-mcp</body></html>");
  });
  await new Promise((r) => htmlServer.listen(0, "127.0.0.1", r));
  t.after(() => htmlServer.close());
  const port = htmlServer.address().port;

  const client = await startClient(t, { home: scratch(t), port });
  const st = await client.call("flow_status", {});
  assert.equal(st.error, true);
  assert.match(st.text, /FLOW_MCP_PORT/);
  const voices = await client.call("flow_voices", {});
  assert.equal(voices.error, false);
});

test("strict schemas refuse unknown options in both HTTP API and MCP tools (including nested scenes)", async (t) => {
  const home = scratch(t);
  const port = await freePort();
  const client = await startClient(t, { home, port });
  const token = readFileSync(join(home, "token"), "utf8").trim();

  // HTTP API: top-level unknown key
  const httpTop = await fetch(`http://127.0.0.1:${port}/api/generate`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-flow-token": token },
    body: JSON.stringify({ project: "P", extra: 1, scenes: [{ prompt: "a", type: "image" }] }),
  });
  assert.equal(httpTop.status, 400);
  assert.match((await httpTop.json()).error, /unrecognized|extra/i);

  // HTTP API: nested scene unknown key
  const httpNested = await fetch(`http://127.0.0.1:${port}/api/generate`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-flow-token": token },
    body: JSON.stringify({ project: "P", scenes: [{ prompt: "a", type: "image", bogus_option: true }] }),
  });
  assert.equal(httpNested.status, 400);
  assert.match((await httpNested.json()).error, /unrecognized|bogus_option/i);

  // MCP tool: nested scene unknown key
  const mcpNested = await client.call("flow_generate", {
    project: "P",
    scenes: [{ prompt: "a", type: "image", bogus_option: true }],
  });
  assert.equal(mcpNested.error, true);
  assert.match(mcpNested.text, /unrecognized|bogus_option/i);

  // MCP tool: top-level unknown key on zero-arg tool
  const mcpExtra = await client.call("flow_voices", { unexpected: 1 });
  assert.equal(mcpExtra.error, true);

  // Valid calls still succeed
  const okVoices = await client.call("flow_voices", {});
  assert.equal(okVoices.error, false);
  const okGen = await client.call("flow_generate", { project: "P", scenes: [{ prompt: "a", type: "image" }] });
  assert.equal(okGen.error, false);
});
