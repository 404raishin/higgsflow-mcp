#!/usr/bin/env node
import { cpSync, existsSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "higgsflow-mcp";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const src = join(repoRoot, "skills", NAME);
const home = homedir();

if (!existsSync(join(src, "SKILL.md"))) {
  console.error(`Skill source not found at ${src}`);
  process.exit(1);
}

let failed = 0;

const isLink = (p) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

// True when one folder is the other or holds it, after following links (a skills folder that is itself a link into
// this repository would otherwise make the copy delete its own source).
const overlaps = (a, b) => {
  const inside = (outer, inner) => {
    const rel = relative(outer, inner);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };
  return inside(a, b) || inside(b, a);
};
const real = (p) => {
  // The nearest folder that exists, resolved, plus the rest of the path as written.
  let head = p;
  const tail = [];
  while (!existsSync(head) && dirname(head) !== head) {
    tail.unshift(basename(head));
    head = dirname(head);
  }
  return join(realpathSync(head), ...tail);
};

function syncDir(dest, label) {
  try {
    copyInto(dest, label);
  } catch (err) {
    failed++;
    console.error(`  [fail] ${label}: ${dest}: ${err.message}`);
  }
}

function copyInto(dest, label) {
  if (overlaps(real(dest), real(src))) {
    console.log(`  [skip] ${label}: ${dest} is this repository's own skill folder`);
    return;
  }
  if (existsSync(dest) || isLink(dest)) {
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
  const cmdFile = join(cmdDir, `${NAME}.md`);
  try {
    mkdirSync(cmdDir, { recursive: true });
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
  } catch (err) {
    failed++;
    console.error(`  [fail] OpenCode command: ${cmdFile}: ${err.message}`);
  }
}

if (failed) {
  console.error(`${failed} could not be updated; see above. The others were.`);
  process.exit(1);
}
console.log("Done. Restart your assistant app if /higgsflow-mcp does not appear immediately.");
