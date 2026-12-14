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
    res.end("<html><body>not higgsflow-mcp</body></html>");
  });
  await new Promise((r) => htmlServer.listen(0, "127.0.0.1", r));
  t.after(() => htmlServer.close());
  const port = htmlServer.address().port;

  const client = await startClient(t, { home: scratch(t), port });
  const st = await client.call("flow_status", {});
  assert.equal(st.error, true);
  assert.match(st.text, /HIGGSFLOW_MCP_PORT/);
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

test("MCP replies shorten job prompts, support status playbook:false, and compact uncategorised techniques while keeping full panel list", async (t) => {
  const home = scratch(t);
  const port = await freePort();
  const client = await startClient(t, { home, port });
  const token = readFileSync(join(home, "token"), "utf8").trim();

  // 1. 50 video scenes with long prompts -> shortened prompts in MCP reply.
  const longPrompt = "A bright yellow tram rolls slowly down a cobblestone hillside street at golden hour while commuters wave from the open windows";
  const scenes = Array.from({ length: 50 }, (_, i) => ({ prompt: `Shot ${i + 1}: ${longPrompt}`, type: "video", reference_images: ["asset:Pip"] }));
  const gen = await client.call("flow_generate", { project: "Big", scenes });
  assert.equal(gen.error, false);
  assert.ok(gen.text.length < 18_000, `expected compact 50-scene reply, got ${gen.text.length} chars`);
  const parsed = JSON.parse(gen.text);
  assert.equal(parsed.jobs.length, 50);
  assert.ok(!parsed.jobs[0].prompt.startsWith("NO SUBTITLES"));
  assert.ok(parsed.jobs[0].prompt.length <= 80);

  // 2. flow_techniques without category returns ids/categories/names only; with category returns full phrases; HTTP API keeps full list for panel.
  const techShort = await client.call("flow_techniques", {});
  assert.equal(techShort.error, false);
  const shortList = JSON.parse(techShort.text);
  assert.equal(shortList.length, 106);
  assert.equal(shortList[0].phrase, undefined);
  assert.ok(shortList[0].id && shortList[0].name && shortList[0].category);

  const techCat = await client.call("flow_techniques", { category: "camera" });
  const catList = JSON.parse(techCat.text);
  assert.ok(catList.length > 0 && typeof catList[0].phrase === "string");

  const panelTech = await fetch(`http://127.0.0.1:${port}/api/techniques`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-flow-token": token },
    body: "{}",
  }).then((r) => r.json());
  assert.equal(panelTech.length, 106);
  assert.equal(typeof panelTech[0].phrase, "string");

  // 3. flow_status playbook:false omits the ~10 KB playbook.
  const stubJobs = [
    { id: "f0", status: "failed", attempts: 2, files: [], prompt: "p" },
    ...Array.from({ length: 30 }, (_, i) => ({ id: `d${i}`, status: "done", attempts: 1, files: ["a.mp4"], prompt: "p" })),
    { id: "q0", status: "queued", attempts: 0, files: [], prompt: "p" },
  ];
  const stub = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/api/health") return res.end('{"name":"higgsflow-mcp"}');
    res.end(JSON.stringify({ flow: { url: "https://flow.google.com/", signedIn: true, inProject: false }, pacing: null, image_usage: { date: "d", limits: { a: "long text" } }, output_root: home, jobs: stubJobs }));
  });
  await new Promise((r) => stub.listen(0, "127.0.0.1", r));
  t.after(() => stub.close());
  const stubHome = scratch(t);
  writeFileSync(join(stubHome, "token"), "t");
  const c2 = await startClient(t, { home: stubHome, port: stub.address().port });
  const withBook = JSON.parse((await c2.call("flow_status", {})).text);
  assert.ok(withBook.playbook && typeof withBook.playbook === "object");
  const withoutBook = JSON.parse((await c2.call("flow_status", { playbook: false })).text);
  assert.equal(withoutBook.playbook, undefined);
  assert.match(JSON.parse((await c2.call("flow_status", {})).text).playbook, /playbook: true/);
  assert.equal(typeof JSON.parse((await c2.call("flow_status", { playbook: true })).text).playbook, "object");
  // 4. ...and lists what is open, what failed and the last few that finished; everything on request.
  assert.deepEqual(withoutBook.jobs.map((j) => j.id), ["f0", "d25", "d26", "d27", "d28", "d29", "q0"]);
  assert.deepEqual(withoutBook.jobs[0], { id: "f0", status: "failed", prompt: "p", attempts: 2 });
  assert.match(withoutBook.more_jobs, /^25 /);
  assert.deepEqual(withoutBook.image_usage, { date: "d" });
  const every = JSON.parse((await c2.call("flow_status", { playbook: false, all_jobs: true })).text);
  assert.equal(every.jobs.length, 32);
  assert.equal(every.more_jobs, undefined);
});
