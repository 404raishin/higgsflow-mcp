import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { freePort, scratch, startClient } from "./helpers.mjs";

const stems = ({ text }) => JSON.parse(text).jobs.map((j) => j.scene);

test("scenes queued after a batch get numbers the batch does not use", async (t) => {
  const client = await startClient(t, { home: scratch(t), port: await freePort() });
  const batch = await client.call("flow_agent_images", { project: "Film", scenes: ["a red kite", "a blue boat", "a green lamp"] });
  assert.deepEqual(stems(batch), ["scene-01"]);
  const one = await client.call("flow_generate", { project: "Film", scenes: [{ prompt: "a yellow tram", type: "image" }] });
  assert.deepEqual(stems(one), ["scene-04"], "the batch saves scene-01 to scene-03");
  const more = await client.call("flow_agent_images", { project: "Film", scenes: ["a", "b"] });
  assert.deepEqual(stems(more), ["scene-05"]);
  const after = await client.call("flow_agent_images", { project: "Film", scenes: ["c"] });
  assert.deepEqual(stems(after), ["scene-07"], "nextStem counts all scenes of the previous batch");
});

test("retry batches with agent_numbers reserve their highest scene number", async (t) => {
  const home = scratch(t);
  const now = new Date().toISOString();
  writeFileSync(
    join(home, "jobs.json"),
    JSON.stringify({
      saved: Date.now(),
      jobs: [
        {
          id: "retry1",
          status: "done",
          files: [],
          attempts: 1,
          createdAt: now,
          finishedAt: now,
          params: {
            prompt: "Agent batch: 2 failed image(s) again",
            type: "image",
            max_credits: 0,
            agent_scenes: ["a", "b"],
            agent_numbers: [7, 12],
            output_dir: join(home, "Film"),
            file_stem: "scene-07",
          },
        },
      ],
    }),
  );
  const client = await startClient(t, { home, port: await freePort() });
  const one = await client.call("flow_generate", { project: "Film", scenes: [{ prompt: "next", type: "image" }] });
  assert.deepEqual(stems(one), ["scene-13"]);
  const batch = await client.call("flow_agent_images", { project: "Film", scenes: ["x"] });
  assert.deepEqual(stems(batch), ["scene-14"]);
});

test("an image whose reference was drawn by Flow says that mistakes are copied; the user's own photo and a crop do not", async (t) => {
  const home = scratch(t);
  const client = await startClient(t, { home, port: await freePort() });
  const photo = join(scratch(t), "photo.jpg"); // startClient keeps the films in `home`
  const note = async (...reference_images) => {
    const { text } = await client.call("flow_generate", { project: "Lamp", scenes: [{ prompt: "the lamp on a wall", type: "image", reference_images }] });
    return JSON.parse(text).jobs[0].note ?? "";
  };
  assert.match(await note(photo, join(home, "Lamp", "scene-01.jpeg")), /^scene-01\.jpeg was drawn by Flow/);
  assert.equal(await note(photo, join(home, "_photos", "photo-crop.jpg"), "asset:Lamp"), "");
});
