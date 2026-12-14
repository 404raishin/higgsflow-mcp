import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// The tool was called flow-mcp until 2026-12-14. Settings and folders made under the old name keep working, and copies of
// both ages must agree on one home folder: two job lists would drive one Flow window.

/** A setting from the environment: HIGGSFLOW_MCP_<name>, or the older FLOW_MCP_<name>. */
export const setting = (name: string): string | undefined => process.env[`HIGGSFLOW_MCP_${name}`] ?? process.env[`FLOW_MCP_${name}`];

/** ~/<name>, or the folder of the old name while only that one exists. */
export function homeFolder(name: string, oldName: string, base = homedir()): string {
  const current = join(base, name);
  const old = join(base, oldName);
  return !existsSync(current) && existsSync(old) ? old : current;
}

/** Where finished films and pictures go. */
export const OUTPUT_ROOT = setting("OUTPUT") ?? homeFolder("higgsflow-mcp-out", "flow-mcp-out");

/** What a running copy says it is on /api/health. Copies of either age look for exactly this, so it stays the old name. */
export const HEALTH_NAME = "flow-mcp";
export const isOurs = (name: unknown): boolean => name === HEALTH_NAME || name === "higgsflow-mcp";
