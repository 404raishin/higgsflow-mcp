import assert from "node:assert/strict";
import { test } from "node:test";
import { scratch, startClient } from "./helpers.mjs";

const stems = ({ text }) => JSON.parse(text).jobs.map((j) => j.scene);

test("scenes queued after a batch get numbers the batch does not use", async (t) => {
  const client = await startClient(t, { home: scratch(t), port: 8797 });
  const batch = await client.call("flow_agent_images", { project: "Film", scenes: ["a red kite", "a blue boat", "a green lamp"] });
  assert.deepEqual(stems(batch), ["scene-01"]);
  const one = await client.call("flow_generate", { project: "Film", scenes: [{ prompt: "a yellow tram", type: "image" }] });
  assert.deepEqual(stems(one), ["scene-04"], "the batch saves scene-01 to scene-03");
  const more = await client.call("flow_agent_images", { project: "Film", scenes: ["a", "b"] });
  assert.deepEqual(stems(more), ["scene-05"]);
});
