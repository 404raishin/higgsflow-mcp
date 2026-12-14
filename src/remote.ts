import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import { HOME_DIR } from "./chrome.js";
import { assembleHere, captionPreviewHere, captionSetupHere, captionsHere, contactSheetHere, cropPhotoHere, framePhotosHere, narrateHere, presenterHere, remotionHere, verticalHere, techniquesHere, transcribeHere, voicesHere, type Core, type LocalCore } from "./core.js";
import { stageCopy } from "./flow.js";
import { PORT, TOKEN_FILE, startServer } from "./server.js";
import { currentTask } from "./tasks.js";
import { previewVertical } from "./vertical.js";
import { isOurs, setting } from "./names.js";

// The owner process may not be allowed to read the folders macOS protects per app (Claude Desktop's own higgsflow-mcp got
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

// Used when another higgsflow-mcp process (Studio or a second Claude client) already owns the Flow tab and queue.
const readToken = () => readFileSync(TOKEN_FILE, "utf8").trim();

// Network-level failure talking to the owner (distinct from an HTTP error answer the owner returned).
class TransportError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

// Uses node:http rather than fetch: undici's fetch cuts requests after 300 s (headersTimeout) and looks like a crashed
// owner during long downloads or queued direct tools.
function requestJson(
  path: string,
  { method = "GET", headers = {}, body, timeoutMs }: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {},
): Promise<{ status: number; raw: string }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    const payload = body === undefined ? undefined : Buffer.from(body, "utf8");
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: PORT,
        path,
        method,
        headers: payload ? { ...headers, "content-length": String(payload.length) } : headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          if (!res.complete) return done(() => reject(new TransportError("Connection closed before the response finished.", "ECONNRESET")));
          done(() => resolve({ status: res.statusCode ?? 0, raw: Buffer.concat(chunks).toString("utf8") }));
        });
        res.on("error", (err: NodeJS.ErrnoException) => done(() => reject(new TransportError(err.message, err.code))));
        res.on("close", () => {
          if (!res.complete) done(() => reject(new TransportError("Connection closed before the response finished.", "ECONNRESET")));
        });
      },
    );
    if (timeoutMs) {
      req.setTimeout(timeoutMs, () => {
        req.destroy();
        done(() => reject(new TransportError(`Timed out after ${Math.round(timeoutMs / 1000)} s.`, "ETIMEDOUT")));
      });
    }
    req.on("error", (err: NodeJS.ErrnoException) => done(() => reject(new TransportError(err.message, err.code))));
    if (payload) req.write(payload);
    req.end();
  });
}

const HEALTH_TIMEOUT_MS = Number(setting("HEALTH_TIMEOUT_MS") ?? 5000);

// Checks that a live higgsflow-mcp owner answers before sending a call: a port that accepts TCP connections but never
// answers gets a clear error instead of hanging forever or pretending the owner crashed mid-call.
async function checkHealth(): Promise<void> {
  let res: { status: number; raw: string };
  try {
    res = await requestJson("/api/health", { timeoutMs: HEALTH_TIMEOUT_MS });
  } catch (err) {
    if (err instanceof TransportError && err.code === "ETIMEDOUT") {
      throw new Error(
        `Port ${PORT} accepted the connection but did not answer /api/health within ${Math.round(HEALTH_TIMEOUT_MS / 1000)} s. ` +
          `Another program may be stuck on that port, or the higgsflow-mcp owner is unresponsive. Restart it or set HIGGSFLOW_MCP_PORT to a free port.`,
      );
    }
    throw err;
  }
  let data: { name?: string } | null = null;
  try {
    data = JSON.parse(res.raw) as { name?: string };
  } catch {}
  if (res.status !== 200 || !isOurs(data?.name)) {
    throw new Error(`Port ${PORT} is answered by another program, not higgsflow-mcp. Set HIGGSFLOW_MCP_PORT to a free port and restart.`);
  }
}

async function post(method: string, args: unknown): Promise<unknown> {
  await checkHealth();
  const task = currentTask.getStore();
  const { status, raw } = await requestJson(`/api/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-flow-token": readToken(), ...(task ? { "x-flow-task": `${task.id} ${task.tool}` } : {}) },
    body: JSON.stringify(args ?? {}),
  });
  let data: { error?: string };
  try {
    data = JSON.parse(raw) as { error?: string };
  } catch {
    throw new Error(`higgsflow-mcp owner process answered ${status} with an unreadable body.`);
  }
  if (status < 200 || status >= 300) {
    // This process checked the arguments before it sent them, so an option the owner does not know is newer than the owner.
    const older = /Unrecognized key/.test(data.error ?? "") ? " Another app on this PC started higgsflow-mcp earlier and still runs an older version without this option. Restart that app, or leave the option out. Nothing was started." : "";
    throw new Error((data.error ?? `higgsflow-mcp owner process answered ${status}`) + older);
  }
  return data;
}

// Nothing listens on the port any more: the owner has exited, and this request never reached anyone. A timeout proves
// neither (the owner may only be busy), so it is never a reason to take over.
const refused = (err: unknown) => err instanceof TransportError && err.code === "ECONNREFUSED";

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
      requestJson("/api/health", { timeoutMs: HEALTH_TIMEOUT_MS }).catch((err) => {
        if (refused(err)) this.takeOver().catch(() => {});
      });
    }, WATCH_MS).unref();
  }

  private takeOver(): Promise<void> {
    this.taking ??= (async () => {
      const role = await startServer(this.local, existsSync(TOKEN_FILE) ? readToken() : undefined, {
        onOwner: () => this.local.keepJobs(PORT),
      });
      if (role === "none") throw new Error(`Port ${PORT} is now used by another program. Restart this app, or set HIGGSFLOW_MCP_PORT to a free port.`);
      if (role === "client") return;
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
        if (attempt >= 3 || !(err instanceof TransportError)) throw err; // an answer from the owner, not a lost connection
        if (refused(err)) await this.takeOver();
        else if (!HARMLESS.has(method))
          throw new Error(`The higgsflow-mcp process that was driving Flow closed during this call, so the work may already have been queued or done. Look at flow_status and flow_assets before calling ${method} again.`);
        else await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  status = (a: unknown) => this.call("status", a);
  generate = (a: unknown) => this.call("generate", stageFiles(a));
  cancel = (a: unknown) => this.call("cancel", a);
  retry = (a: unknown) => this.call("retry", a);
  clear_jobs = (a: unknown) => this.call("clear_jobs", a);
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
  vertical_preview = previewVertical;
  vertical = verticalHere;
  remotion = remotionHere;
  caption_setup = captionSetupHere;
  contact_sheet = contactSheetHere;
  crop_photo = cropPhotoHere;
  frame_photos = framePhotosHere;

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
