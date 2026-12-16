// Manual end-to-end check: node scripts/e2e.mjs <project> '<scenes json>'
// Video scenes spend Flow credits; image scenes cost none and exercise the same pipeline.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [project, scenesJson] = process.argv.slice(2);
if (!project || !scenesJson) {
  console.error("Usage: node scripts/e2e.mjs <project> '<scenes json>'   (video scenes spend credits)");
  process.exit(2);
}
let scenes;
try {
  scenes = JSON.parse(scenesJson);
} catch (err) {
  console.error(`The scenes are not valid JSON: ${err.message}`);
  process.exit(2);
}

// The server next to this script, whatever folder the check is started from, run by this same Node.
const server = fileURLToPath(new URL("../dist/index.js", import.meta.url));
if (!existsSync(server)) {
  console.error(`${server} is missing. Run npm run build first.`);
  process.exit(2);
}

const client = new Client({ name: "e2e", version: "0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: process.env }));
const call = async (name, args = {}) => {
  const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 960_000 });
  const body = JSON.parse(reply.content[0].text);
  if (reply.isError) throw new Error(`${name}: ${body.error ?? reply.content[0].text}`);
  return body;
};

try {
  console.log("STATUS", JSON.stringify((await call("flow_status")).flow));
  const gen = await call("flow_generate", { project, scenes });
  console.log("QUEUED", gen.jobs.map((j) => j.id), gen.output_dir);
  let done;
  do {
    done = await call("flow_wait", { timeout_seconds: 60 });
    console.log(new Date().toISOString().slice(11, 19), done.pacing ?? "", done.jobs.map((j) => `${j.id}:${j.status}${j.progress ? ` ${j.progress}` : ""}`).join("  "));
  } while (!done.finished);
  console.log("RESULT", JSON.stringify(done.jobs, null, 1));
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await client.close();
}
process.exit(process.exitCode ?? 0);
