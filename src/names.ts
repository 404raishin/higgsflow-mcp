import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** A setting from the environment: HIGGSFLOW_MCP_<name>. */
export const setting = (name: string): string | undefined => process.env[`HIGGSFLOW_MCP_${name}`];

/** ~/<name>. A folder from before the rename (2026-12-14) is used until it is moved: it holds the Flow sign-in. */
export function homeFolder(name: string, oldName: string, base = homedir()): string {
  const current = join(base, name);
  const old = join(base, oldName);
  return !existsSync(current) && existsSync(old) ? old : current;
}

/** Where finished films and pictures go. */
export const OUTPUT_ROOT = setting("OUTPUT") ?? homeFolder("higgsflow-mcp-out", "flow-mcp-out");

/** What a running copy says it is on /api/health. */
export const HEALTH_NAME = "higgsflow-mcp";
export const isOurs = (name: unknown): boolean => name === HEALTH_NAME;
