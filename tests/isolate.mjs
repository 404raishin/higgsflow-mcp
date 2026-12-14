// Import this first in any test that loads dist/ in its own process. dist/chrome.js reads HIGGSFLOW_MCP_HOME the moment it is
// loaded, and imports run in order, so nothing below can reach the user's own ~/.higgsflow-mcp or films folder. Without it a
// test marked Nano Banana 3 as used up in the user's real usage.json (2026-12-13).
import { join } from "node:path";
import { scratch } from "./helpers.mjs";

const home = scratch();
Object.assign(process.env, { HIGGSFLOW_MCP_HOME: home, HIGGSFLOW_MCP_OUTPUT: join(home, "out") });
delete process.env.HIGGSFLOW_MCP_REMOTION;
delete process.env.FLOW_MCP_REMOTION;
