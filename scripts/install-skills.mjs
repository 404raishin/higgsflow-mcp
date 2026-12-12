#!/usr/bin/env node
import { cpSync, existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const src = join(repoRoot, "skills", "flow-mcp");
const home = homedir();

if (!existsSync(join(src, "SKILL.md"))) {
  console.error(`Skill source not found at ${src}`);
  process.exit(1);
}

function syncDir(dest, label) {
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

console.log("Syncing higgsflow-mcp directing skill (/flow-mcp)...");

// Claude Code
if (existsSync(join(home, ".claude"))) {
  syncDir(join(home, ".claude", "skills", "flow-mcp"), "Claude Code");
}

// Antigravity (must be a real directory, not a Windows junction)
if (existsSync(join(home, ".gemini"))) {
  syncDir(join(home, ".gemini", "config", "skills", "flow-mcp"), "Antigravity");
}

// OpenCode (skill + /flow-mcp slash command)
if (existsSync(join(home, ".config", "opencode"))) {
  syncDir(join(home, ".config", "opencode", "skills", "flow-mcp"), "OpenCode skill");
  const cmdDir = join(home, ".config", "opencode", "commands");
  mkdirSync(cmdDir, { recursive: true });
  const cmdFile = join(cmdDir, "flow-mcp.md");
  writeFileSync(
    cmdFile,
    `---
description: Make AI videos and images with Google Flow through higgsflow-mcp (modes: product, ugc, cartoon, story, images, edit)
---
Read and follow the flow-mcp skill at \`~/.config/opencode/skills/flow-mcp/SKILL.md\` (and the matching mode guide in \`references/\`) to handle the user's request:

$ARGUMENTS
`,
    "utf8",
  );
  console.log(`  [ok]   OpenCode command: ${cmdFile}`);
}

console.log("Done. Restart your assistant app if /flow-mcp does not appear immediately.");
