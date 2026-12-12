import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import { HOME_DIR } from "./chrome.js";
import { assembleHere, captionPreviewHere, captionSetupHere, captionsHere, narrateHere, presenterHere, remotionHere, techniquesHere, transcribeHere, voicesHere, type Core, type LocalCore } from "./core.js";
import { stageCopy } from "./flow.js";
import { PORT, TOKEN_FILE, startServer } from "./server.js";

// The owner process may not be allowed to read the folders macOS protects per app (Claude Desktop's own flow-mcp got
// EPERM on a reference under ~/Desktop), while this process can. So files there are copied into HOME_DIR/uploads
// before the job is handed over, and the owner gets that path instead.
const PROTECTED = ["Desktop", "Documents", "Downloads"].map((d) => join(homedir(), d));
const FILE_KEYS = new Set(["first_frame", "last_frame", "reference_images", "image"]);

function handOver(path: string, seen: Map<string, string>): string {
  if (!isAbsolute(path) || !existsSync(path)) return path;
  const inside = (dir: string) => {
    const rel = relative(dir, path);
    return !rel.startsWith("..") && !isAbsolute(rel);
  };
  if (!PROTECTED.some(inside)) return path;
  const done = seen.get(path);
  if (done) return done;
  const dir = join(HOME_DIR, "uploads");
  mkdirSync(dir, { recursive: true });
  // Hand-over copies are only needed until the job has uploaded them: clear out any older than a week.
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    try {
      if (/^ho-/.test(f) && Date.now() - statSync(p).mtimeMs > 7 * 86400_000) rmSync(p);
    } catch {}
  }
  const dest = join(dir, `ho-${Date.now().toString(36)}-${basename(path)}`);
  stageCopy(path, dest);
  seen.set(path, dest);
  return dest;
}

export function stageFiles(value: unknown, key = "", seen = new Map<string, string>()): unknown {
  if (Array.isArray(value)) return value.map((v) => stageFiles(v, key, seen));
  if (typeof value === "string") return FILE_KEYS.has(key) ? handOver(value, seen) : value;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, stageFiles(v, k, seen)]));
  }
  return value;
}

// Used when another flow-mcp process (Studio or a second Claude client) already owns the Flow tab and queue.
const readToken = () => readFileSync(TOKEN_FILE, "utf8").trim();

async function post(method: string, args: unknown): Promise<unknown> {
  const res = await fetch(`http://127.0.0.1:${PORT}/api/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-flow-token": readToken() },
    body: JSON.stringify(args ?? {}),
  });
  const data = (await res.json()) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `flow-mcp owner process answered ${res.status}`);
  return data;
}

// Nothing listens on the port any more: the owner has exited, and this request never reached anyone. A timeout proves
// neither (the owner may only be busy), so it is never a reason to take over.
const refused = (err: unknown) => (err as { cause?: { code?: string } })?.cause?.code === "ECONNREFUSED";

// Asking these twice changes nothing.
const HARMLESS = new Set(["status", "assets", "characters", "outputs", "wait"]);

// When the owner exits, one of the remaining processes takes its place: binding the port is atomic, so only one can,
// and it goes on with the owner's jobs from disk. The others stay clients of the new owner.
const WATCH_MS = 10_000;

export class RemoteCore implements Core {
  private owner = false;
  private taking?: Promise<void>;

  constructor(private local: LocalCore) {
    // Queued work must go on even when nobody asks for anything.
    setInterval(() => {
      if (this.owner) return;
      fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(5000) }).catch((err) => {
        if (refused(err)) this.takeOver().catch(() => {});
      });
    }, WATCH_MS).unref();
  }

  private takeOver(): Promise<void> {
    this.taking ??= (async () => {
      const role = await startServer(this.local, existsSync(TOKEN_FILE) ? readToken() : undefined);
      if (role === "none") throw new Error(`Port ${PORT} is now used by another program. Restart this app, or set FLOW_MCP_PORT to a free port.`);
      if (role === "client") return;
      await this.local.keepJobs(PORT);
      this.owner = true;
    })().finally(() => (this.taking = undefined));
    return this.taking;
  }

  private async call(method: string, args: unknown): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      if (this.owner) return (this.local[method as keyof Core] as (a: unknown) => Promise<unknown>)(args);
      try {
        return await post(method, args);
      } catch (err) {
        if (attempt >= 3 || !(err instanceof TypeError)) throw err; // an answer from the owner, not a lost connection
        if (refused(err)) await this.takeOver();
        else if (!HARMLESS.has(method))
          throw new Error(`The flow-mcp process that was driving Flow closed during this call, so the work may already have been queued or done. Look at flow_status and flow_assets before calling ${method} again.`);
        else await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  status = (a: unknown) => this.call("status", a);
  generate = (a: unknown) => this.call("generate", stageFiles(a));
  cancel = (a: unknown) => this.call("cancel", a);
  retry = (a: unknown) => this.call("retry", a);
  assets = (a: unknown) => this.call("assets", a);
  download = (a: unknown) => this.call("download", a);
  // Run here, not in the owner: they never touch Chrome, and the owner may be running older code.
  assemble = assembleHere;
  techniques = techniquesHere;
  voices = voicesHere;
  narrate = narrateHere;
  new_project = (a: unknown) => this.call("new_project", a);
  character = (a: unknown) => this.call("character", stageFiles(a));
  characters = () => this.call("characters", {});
  character_edit = (a: unknown) => this.call("character_edit", a);
  edit = (a: unknown) => this.call("edit", a);
  extend = (a: unknown) => this.call("extend", a);
  trash = (a: unknown) => this.call("trash", a);
  discard = (a: unknown) => this.call("discard", a);
  set_key = (a: unknown) => this.call("set_key", a);
  continue_shot = (a: unknown) => this.call("continue_shot", stageFiles(a));
  agent = (a: unknown) => this.call("agent", stageFiles(a));
  outputs = () => this.call("outputs", {});
  // Captions, like narration, run here: they never touch the Flow Chrome.
  transcribe = transcribeHere;
  caption_preview = captionPreviewHere;
  captions = captionsHere;
  presenter = presenterHere;
  remotion = remotionHere;
  caption_setup = captionSetupHere;

  // Long waits are split up so no single HTTP request outlives a single call window.
  async wait(a: { job_ids?: string[]; timeout_seconds: number }): Promise<unknown> {
    const deadline = Date.now() + a.timeout_seconds * 1000;
    for (;;) {
      const left = Math.ceil((deadline - Date.now()) / 1000);
      const out = (await this.call("wait", { ...a, timeout_seconds: Math.max(5, Math.min(120, left)) })) as {
        finished: boolean;
        jobs?: { status: string }[];
      };
      const stillActive = out.jobs?.some((j) => j.status === "queued" || j.status === "running") ?? false;
      if (out.finished || !stillActive || left <= 120) return out;
    }
  }
}
