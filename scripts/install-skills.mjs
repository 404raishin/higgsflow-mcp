#!/usr/bin/env node
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "higgsflow-mcp";
// The command was /flow-mcp until 2026-12-13.
const OLD_NAME = "flow-mcp";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const src = join(repoRoot, "skills", NAME);
const home = homedir();

if (!existsSync(join(src, "SKILL.md"))) {
  console.error(`Skill source not found at ${src}`);
  process.exit(1);
}

// Takes away the copy this script made under the old name, or both commands would be listed. Anything else is left alone.
function dropOld(dest) {
  const old = join(dirname(dest), OLD_NAME);
  const stat = lstatSync(old, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink()) {
    if (!existsSync(old)) unlinkSync(old); // it pointed at the folder that was renamed
    return;
  }
  const skill = join(old, "SKILL.md");
  if (!existsSync(skill) || !/^name: flow-mcp\r?\n[\s\S]*^# Flow director/m.test(readFileSync(skill, "utf8"))) return;
  rmSync(old, { recursive: true, force: true });
  console.log(`  [old]  removed ${old}`);
}

function syncDir(dest, label) {
  dropOld(dest);
  if (existsSync(dest)) {
    const stat = lstatSync(dest);
    if (stat.isSymbolicLink()) {
      console.log(`  [skip] ${label}: ${dest} is already linked`);
      return;
    }
    rmSync(dest, { recursive: true, force: true });
  }
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest, { recursive: true });
  console.log(`  [ok]   ${label}: ${dest}`);
}

console.log("Syncing higgsflow-mcp directing skill (/higgsflow-mcp)...");

// Claude Code
if (existsSync(join(home, ".claude"))) {
  syncDir(join(home, ".claude", "skills", NAME), "Claude Code");
}

// Antigravity (must be a real directory, not a Windows junction)
if (existsSync(join(home, ".gemini"))) {
  syncDir(join(home, ".gemini", "config", "skills", NAME), "Antigravity");
}

// OpenCode (skill + /higgsflow-mcp slash command)
if (existsSync(join(home, ".config", "opencode"))) {
  syncDir(join(home, ".config", "opencode", "skills", NAME), "OpenCode skill");
  const cmdDir = join(home, ".config", "opencode", "commands");
  mkdirSync(cmdDir, { recursive: true });
  const oldCmd = join(cmdDir, `${OLD_NAME}.md`);
  if (existsSync(oldCmd) && readFileSync(oldCmd, "utf8").includes("skills/flow-mcp/SKILL.md")) rmSync(oldCmd);
  const cmdFile = join(cmdDir, `${NAME}.md`);
  writeFileSync(
    cmdFile,
    `---
description: Make AI videos and images with Google Flow through higgsflow-mcp (modes: product, ugc, cartoon, story, images, edit)
---
Read and follow the higgsflow-mcp skill at \`~/.config/opencode/skills/higgsflow-mcp/SKILL.md\` (and the matching mode guide in \`references/\`) to handle the user's request:

$ARGUMENTS
`,
    "utf8",
  );
  console.log(`  [ok]   OpenCode command: ${cmdFile}`);
}

console.log("Done. Restart your assistant app if /higgsflow-mcp does not appear immediately.");
