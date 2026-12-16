// The MCP surface an AI app sees: tool list, annotations, schemas, error replies and shutdown. Offline, no Chrome.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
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

// Existing callers and skills/higgsflow-mcp/SKILL.md use these names: none may disappear or be renamed.
const TOOLS = [
  "flow_status", "flow_generate", "flow_wait", "flow_cancel", "flow_retry", "flow_clear_jobs", "flow_assets", "flow_download",
  "flow_agent_images", "flow_edit", "flow_extend", "flow_continue", "flow_trash", "flow_character", "flow_character_edit",
  "flow_new_project", "flow_characters", "flow_techniques", "flow_narrate", "flow_voices", "flow_assemble", "flow_transcribe",
  "flow_captions", "flow_vertical", "flow_presenter", "flow_to_remotion", "flow_contact_sheet", "flow_crop_photo", "flow_frame_photos",
];

// Every string and array an app may send has an upper bound, and no object takes keys it does not know.
function unbounded(schema, path, out = []) {
  if (!schema || typeof schema !== "object") return out;
  if (schema.type === "string" && schema.maxLength === undefined && !schema.enum && !schema.pattern && schema.const === undefined) out.push(`${path}: string without maxLength`);
  if (schema.type === "array" && schema.maxItems === undefined) out.push(`${path}: array without maxItems`);
  if (schema.type === "object" && schema.additionalProperties !== false) out.push(`${path}: object takes unknown keys`);
  for (const [key, value] of Object.entries(schema.properties ?? {})) unbounded(value, `${path}.${key}`, out);
  if (schema.items) unbounded(schema.items, `${path}[]`, out);
  for (const key of ["anyOf", "oneOf", "allOf"]) (schema[key] ?? []).forEach((s, i) => unbounded(s, `${path}|${i}`, out));
  return out;
}

test("tools/list names every tool with a title, a description, annotations and a strict, bounded schema", async (t) => {
  const client = await startClient(t, { home: scratch(t), port: await freePort() });
  const tools = await client.tools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [...TOOLS].sort());
  for (const tool of tools) {
    assert.ok(tool.title, `${tool.name} has a title`);
    assert.ok(tool.description?.length > 40, `${tool.name} has a description`);
    const a = tool.annotations ?? {};
    assert.equal(typeof a.readOnlyHint, "boolean", `${tool.name} readOnlyHint`);
    assert.equal(typeof a.openWorldHint, "boolean", `${tool.name} openWorldHint`);
    if (!a.readOnlyHint) {
      assert.equal(typeof a.destructiveHint, "boolean", `${tool.name} destructiveHint`);
      assert.equal(typeof a.idempotentHint, "boolean", `${tool.name} idempotentHint`);
    }
    assert.equal(tool.inputSchema.type, "object");
    assert.deepEqual(unbounded(tool.inputSchema, tool.name), []);
  }
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  // What spends credits must say so, and must not look harmless to an app that auto-approves read-only tools.
  for (const name of ["flow_generate", "flow_edit", "flow_extend", "flow_continue", "flow_retry"]) {
    assert.match(byName[name].description, /credits/i, `${name} mentions credits`);
    assert.equal(byName[name].annotations.readOnlyHint, false);
  }
  assert.equal(byName.flow_trash.annotations.destructiveHint, true);
});

test("a bad argument comes back as an isError result, and the server stays up", async (t) => {
  const client = await startClient(t, { home: scratch(t), port: await freePort() });
  const missing = await client.call("flow_cancel", {});
  assert.equal(missing.error, true);
  assert.match(missing.text, /job_id/);
  const wrongType = await client.call("flow_wait", { timeout_seconds: "soon" });
  assert.equal(wrongType.error, true);
  const unknownKey = await client.call("flow_generate", { project: "P", scenes: [{ prompt: "a cat", bogus_option: 1 }] });
  assert.equal(unknownKey.error, true);
  assert.match(unknownKey.text, /bogus_option/);
  const tooLong = await client.call("flow_generate", { project: "P", scenes: [{ prompt: "x".repeat(20_001) }] });
  assert.equal(tooLong.error, true);
  const badColour = await client.call("flow_presenter", {
    project: "P",
    presenter: "/nowhere/talk.mp4",
    segments: [{ from: 0, to: 1, layout: "corner" }],
    corner: { ring_color: "white,drawtext=text=x" },
  });
  assert.equal(badColour.error, true);
  assert.match(badColour.text, /ring_color/);

  // A tool that fails while running answers with a short JSON error: no stack frames, no install path.
  const failed = await client.call("flow_contact_sheet", { video: "/nowhere/clip.mp4" });
  assert.equal(failed.error, true);
  const { error } = JSON.parse(failed.text);
  assert.ok(error.length > 0 && error.length <= 1500);
  assert.doesNotMatch(error, /^\s+at /m);
  assert.ok(!error.includes(join(import.meta.dirname, "..", "dist")), "no install path in the error");

  assert.equal((await client.tools()).length, TOOLS.length, "still answering after the errors");
  const ok = await client.call("flow_techniques", {});
  assert.equal(ok.error, false);
  assert.ok(!ok.text.includes("\n  "), "replies are compact JSON");
});

// A bare client: the initialize reply, and the process itself for the shutdown checks.
async function spawnServer(t, port) {
  const home = scratch(t);
  const child = spawn(process.execPath, [join(import.meta.dirname, "../dist/index.js")], {
    env: { ...process.env, HIGGSFLOW_MCP_PORT: String(port), HIGGSFLOW_MCP_HOME: home, HIGGSFLOW_MCP_OUTPUT: home, HIGGSFLOW_MCP_CDP_PORT: "9", HIGGSFLOW_MCP_CHROME: process.execPath },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const exited = new Promise((r) => child.once("exit", (code, signal) => r({ code, signal })));
  t.after(() => child.kill("SIGKILL"));
  const first = new Promise((r) => child.stdout.once("data", (d) => r(JSON.parse(String(d).split("\n")[0]))));
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } })}\n`);
  const init = await first;
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const within = (ms) => Promise.race([exited, new Promise((r) => setTimeout(() => r("still running"), ms))]);
  return { child, home, init, within };
}

test("initialize reports the package version and short instructions", async (t) => {
  const { init } = await spawnServer(t, await freePort());
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "../package.json"), "utf8"));
  assert.equal(init.result.serverInfo.name, "higgsflow-mcp");
  assert.equal(init.result.serverInfo.version, pkg.version);
  assert.match(init.result.instructions, /flow_status/);
  assert.match(init.result.instructions, /flow_wait/);
});

test("the server exits when the app closes stdin with nothing in progress, and on SIGTERM", async (t) => {
  const idle = await spawnServer(t, await freePort());
  idle.child.stdin.end();
  assert.deepEqual(await idle.within(15_000), { code: 0, signal: null });

  // Still in use over the localhost API (the Studio panel polls it): it stays up after the app has gone.
  const port = await freePort();
  const used = await spawnServer(t, port);
  const token = readFileSync(join(used.home, "token"), "utf8").trim();
  const asked = await fetch(`http://127.0.0.1:${port}/api/techniques`, { method: "POST", headers: { "x-flow-token": token }, body: "{}" });
  assert.equal(asked.status, 200);
  used.child.stdin.end();
  assert.equal(await used.within(7_000), "still running");
  used.child.kill("SIGTERM");
  assert.deepEqual(await used.within(5_000), { code: 0, signal: null });

  const stopped = await spawnServer(t, await freePort());
  stopped.child.kill("SIGTERM");
  assert.deepEqual(await stopped.within(5_000), { code: 0, signal: null });
});
