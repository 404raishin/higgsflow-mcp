// scripts/install-skills.mjs against a made-up home folder: it copies the skill, replaces an old copy, leaves links
// alone, and never deletes its own source when an app's skills folder is a link back into this repository.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const script = join(root, "scripts", "install-skills.mjs");
const skill = join(root, "skills", "higgsflow-mcp", "SKILL.md");
const linkDir = (target, path) => symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");

const install = (home) =>
  execFileSync(process.execPath, [script], { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8" });

test("copies the skill into each app that is there, and replaces an old copy", (t) => {
  const home = mkdtempSync(join(tmpdir(), "hf skills "));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, ".claude"));
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  const old = join(home, ".claude", "skills", "higgsflow-mcp");
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "stale.md"), "old");
  const out = install(home);
  assert.match(out, /\[ok\] +Claude Code/);
  assert.equal(readFileSync(join(old, "SKILL.md"), "utf8"), readFileSync(skill, "utf8"));
  assert.ok(!existsSync(join(old, "stale.md")), "the old copy was replaced");
  assert.ok(existsSync(join(home, ".config", "opencode", "skills", "higgsflow-mcp", "SKILL.md")));
  assert.ok(existsSync(join(home, ".config", "opencode", "commands", "higgsflow-mcp.md")));
  assert.ok(!existsSync(join(home, ".gemini")), "no folder made for an app that is not installed");
});

test("leaves a linked skill alone and never deletes its own source through a link", (t) => {
  const home = mkdtempSync(join(tmpdir(), "hf skills "));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  // Claude Code's whole skills folder is a link to this repository's skills folder.
  mkdirSync(join(home, ".claude"));
  linkDir(join(root, "skills"), join(home, ".claude", "skills"));
  // Antigravity's skill is a link to the skill itself.
  mkdirSync(join(home, ".gemini", "config", "skills"), { recursive: true });
  linkDir(join(root, "skills", "higgsflow-mcp"), join(home, ".gemini", "config", "skills", "higgsflow-mcp"));
  const out = install(home);
  assert.match(out, /\[skip\] Claude Code/);
  assert.match(out, /\[skip\] Antigravity/);
  assert.ok(existsSync(skill), "the repository's skill is still there");
});
