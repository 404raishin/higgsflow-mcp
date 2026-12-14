import test from "node:test";
import assert from "node:assert/strict";
import { isOurs } from "../dist/names.js";

test("only a copy that answers with the tool's own name counts as ours", () => {
  assert.ok(isOurs("higgsflow-mcp"));
  assert.ok(!isOurs("other") && !isOurs(undefined));
});
