/** A setting from the environment: HIGGSFLOW_MCP_<name>. */
export const setting = (name: string): string | undefined => process.env[`HIGGSFLOW_MCP_${name}`];

/** What a running copy says it is on /api/health. */
export const HEALTH_NAME = "higgsflow-mcp";
export const isOurs = (name: unknown): boolean => name === HEALTH_NAME;
