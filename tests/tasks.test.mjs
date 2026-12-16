// A call that outlasts the app's patience answers with a task id; a restart of the tool must not lose what came of it.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { scratch, startClient } from "./helpers.mjs";

const freePort = () => new Promise((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });
const hasty = { env: { HIGGSFLOW_MCP_PATIENCE_MS: "20" } };
const started = async (client) => {
  const out = JSON.parse((await client.call("flow_assets")).text);
  assert.equal(out.still_working, true);
  return out.task_id;
};
// Stands in for Chrome's DevTools port: it answers, slowly, with nothing to connect to. The owner's call then fails in
// well under a second instead of waiting 20 s for a Chrome that never starts, and still outlasts the 20 ms patience.
async function slowNoChrome(t) {
  const server = createServer((_req, res) => setTimeout(() => res.end("{}"), 300));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  return { HIGGSFLOW_MCP_CDP_PORT: String(server.address().port) };
}
const wait = async (client, id) => JSON.parse((await client.call("flow_wait", { job_ids: [id], timeout_seconds: 60 })).text);

test("the answer of a slow call outlives the process that asked for it", async (t) => {
  const home = scratch(t);
  const port = await freePort();
  const env = await slowNoChrome(t);
  await startClient(t, { home, port, env });
  const asking = await startClient(t, { home, port, env: { ...env, ...hasty.env } });
  const id = await started(asking);
  await asking.stop();
  const next = await startClient(t, { home, port, env });
  const out = await wait(next, id);
  assert.equal(out.finished, true);
  // No Chrome in a test, so the answer is the owner's error; what counts is that it arrived.
  assert.equal(out.tasks[0].status, "failed");
  assert.match(out.tasks[0].error, /\w/);
  assert.equal(out.tasks[0].pid, undefined);
  // Handed over: flow_status stops announcing it, and it is still there for who asks again.
  assert.equal(JSON.parse(readFileSync(join(home, "tasks", `${id}.json`), "utf8")).collected, true);
  assert.equal((await wait(next, id)).tasks[0].status, "failed");
});

test("work that died with its process is called stopped, and an id nobody knows is said to be unknown", async (t) => {
  const home = scratch(t);
  const port = await freePort();
  const only = await startClient(t, { home, port, ...hasty });
  const id = await started(only);
  await only.stop();
  // Closed in the middle of it, whatever it had got to by then.
  const file = join(home, "tasks", `${id}.json`);
  const kept = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...kept, status: "running", error: undefined }));
  const next = await startClient(t, { home, port });
  const out = await wait(next, id);
  assert.equal(out.finished, true);
  assert.equal(out.tasks[0].status, "stopped");
  assert.match(out.tasks[0].note, /Look in Flow/);
  assert.equal(existsSync(file), false);
  const unknown = await wait(next, "task-00000000");
  assert.equal(unknown.finished, false);
  assert.equal(unknown.tasks[0].status, "unknown");
  assert.match((await wait(next, "task-../../token")).tasks[0].note, /not a task id/);
  // A call that answers in time leaves nothing behind.
  await next.call("flow_transcribe", { file: join(home, "none.mp4") });
  assert.deepEqual(readdirSync(join(home, "tasks")), []);
});
