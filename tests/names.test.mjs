import "./isolate.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "./helpers.mjs";
import { homeFolder, isOurs } from "../dist/names.js";

test("the old folder is used only while there is no new one", (t) => {
  const base = scratch(t);
  const pick = () => homeFolder(".higgsflow-mcp", ".flow-mcp", base);
  assert.equal(pick(), join(base, ".higgsflow-mcp"));
  mkdirSync(join(base, ".flow-mcp"));
  assert.equal(pick(), join(base, ".flow-mcp"));
  mkdirSync(join(base, ".higgsflow-mcp"));
  assert.equal(pick(), join(base, ".higgsflow-mcp"));
});

test("only a copy that answers with the tool's own name counts as ours", () => {
  assert.ok(isOurs("higgsflow-mcp"));
  assert.ok(!isOurs("flow-mcp") && !isOurs("other") && !isOurs(undefined));
});
