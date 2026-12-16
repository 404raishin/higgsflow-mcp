// Keeps the docs honest about the code: tool count, tool names, setting names, the Node version and the files that
// a package would ship. Reads files only; needs neither Chrome nor ffmpeg.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (file) => readFileSync(join(root, file), "utf8");
const sources = () => {
  const out = [];
  const walk = (dir) => {
    for (const f of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (f.isDirectory()) walk(join(dir, f.name));
      else if (f.name.endsWith(".ts")) out.push(read(join(dir, f.name)));
    }
  };
  walk("src");
  return out.join("\n");
};

const index = read("src/index.ts");
const tools = [...index.matchAll(/server\.registerTool\(\s*"([a-z_]+)"/g)].map((m) => m[1]);
const DOCS = ["README.md", "GETTING-STARTED.md", "OVERVIEW.md", "CLAUDE.md", "docs/PROGRESS.md"];

test("every doc that counts the tools gives the number the server registers", () => {
  assert.ok(tools.length > 0, "found the tools in src/index.ts");
  assert.equal(new Set(tools).size, tools.length, "no tool is registered twice");
  assert.match(read("README.md"), new RegExp(`^${tools.length} tools\\.`, "m"));
  assert.match(read("OVERVIEW.md"), new RegExp(`The toolkit: ${tools.length} tools`));
  assert.match(read("CLAUDE.md"), new RegExp(`\\(${tools.length} tools\\)`));
});

test("the README's tool table names every tool", () => {
  const readme = read("README.md");
  const missing = tools.filter((t) => !readme.includes(`\`${t}\``));
  assert.deepEqual(missing, []);
});

test("every HIGGSFLOW_MCP_ setting the docs name is one the code reads", () => {
  const code = sources();
  const real = new Set([...code.matchAll(/setting\("([A-Z_]+)"\)/g)].map((m) => m[1]));
  for (const doc of DOCS) {
    const named = [...read(doc).matchAll(/HIGGSFLOW_MCP_([A-Z][A-Z_]*[A-Z])/g)].map((m) => m[1]);
    const unknown = [...new Set(named)].filter((n) => !real.has(n));
    assert.deepEqual(unknown, [], `${doc} names settings the code does not read`);
  }
});

test("package.json's engines match the Node version the docs ask for", () => {
  const pkg = JSON.parse(read("package.json"));
  const floor = Number(/^>=(\d+)/.exec(pkg.engines?.node ?? "")?.[1]);
  assert.ok(floor >= 22, "engines.node is >=22 or higher (node --test with a glob and --test-force-exit)");
  for (const doc of ["README.md", "GETTING-STARTED.md"]) {
    const asked = Number(/Node\.js\]?(?:\([^)]*\))?\**\s*(\d+) or newer/.exec(read(doc))?.[1]);
    assert.equal(asked, floor, `${doc} asks for the same Node version as engines.node`);
  }
});

test("the files a package would ship exist, and the panel page is among them", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0);
  for (const f of pkg.files.filter((f) => f !== "dist")) assert.ok(existsSync(join(root, f)), `${f} exists`);
  assert.ok(pkg.files.includes("studio"), "studio/index.html is served at run time");
  assert.ok(pkg.files.includes("dist"));
  assert.equal(pkg.bin?.["higgsflow-mcp"], "dist/index.js");
});

test("every source file CLAUDE.md names exists", () => {
  const named = [...read("CLAUDE.md").matchAll(/`(src\/[\w/.-]+\.ts)`/g)].map((m) => m[1]);
  assert.ok(named.length > 10);
  const missing = named.filter((f) => !existsSync(join(root, f)));
  assert.deepEqual(missing, []);
});
