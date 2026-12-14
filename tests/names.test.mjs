import "./isolate.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "./helpers.mjs";
import { homeFolder, isOurs, setting } from "../dist/names.js";

test("settings are read under the new name, then the old one", () => {
  process.env.FLOW_MCP_TEST_NAME = "old";
  assert.equal(setting("TEST_NAME"), "old");
  process.env.HIGGSFLOW_MCP_TEST_NAME = "new";
  assert.equal(setting("TEST_NAME"), "new");
});

test("the old folder is used only while there is no new one", (t) => {
  const base = scratch(t);
  const pick = () => homeFolder(".higgsflow-mcp", ".flow-mcp", base);
  assert.equal(pick(), join(base, ".higgsflow-mcp"));
  mkdirSync(join(base, ".flow-mcp"));
  assert.equal(pick(), join(base, ".flow-mcp"));
  mkdirSync(join(base, ".higgsflow-mcp"));
  assert.equal(pick(), join(base, ".higgsflow-mcp"));
});

test("a running copy is known by either name, anything else is not", () => {
  assert.ok(isOurs("flow-mcp") && isOurs("higgsflow-mcp"));
  assert.ok(!isOurs("other") && !isOurs(undefined));
});
