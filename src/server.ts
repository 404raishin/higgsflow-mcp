import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, createReadStream, createWriteStream, mkdirSync, renameSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { pipeline } from "node:stream";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { CACHE_DIR as CAPTIONS_DIR } from "./captions.js";
import { HOME_DIR } from "./chrome.js";
import { OUTPUT_ROOT, schemas, type Core } from "./core.js";
import { cleanError } from "./errors.js";
import { isReallyInside, safeName } from "./files.js";
import { keepTask, type Task, TASK_ID } from "./tasks.js";
import { HEALTH_NAME, isOurs, setting } from "./names.js";

export const PORT = Number(setting("PORT") ?? 8787);
export const TOKEN_FILE = join(HOME_DIR, "token");
const UPLOAD_DIR = join(HOME_DIR, "uploads");
const STUDIO_HTML = fileURLToPath(new URL("../studio/index.html", import.meta.url));
const MAX_UPLOAD = 200 * 1024 * 1024;

const MIME: Record<string, string> = {
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".gif": "image/gif",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4",
};

// Studio may not be framed by another page (clickjacking), and nothing it sends is to be read as another type.
const SAFE_HEADERS = { "x-content-type-options": "nosniff", "x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'" };

const json = (res: ServerResponse, code: number, data: unknown) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store", ...SAFE_HEADERS });
  res.end(JSON.stringify(data));
};

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        fail(new Error("Body too large."));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => ok(Buffer.concat(chunks)));
    req.on("error", fail);
  });
}

// Straight to disk as it arrives: a 200 MB clip held whole in memory, then written in one blocking call, stalled every
// other request (and the queue's own timers) for the length of the write.
function saveBody(req: IncomingMessage, path: string, limit: number): Promise<void> {
  return new Promise((ok, fail) => {
    let size = 0;
    const out = createWriteStream(path);
    const stop = (err: Error) => {
      req.unpipe(out);
      out.destroy();
      req.destroy();
      rmSync(path, { force: true });
      fail(err);
    };
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) stop(new Error("Body too large."));
    });
    req.on("error", stop);
    out.on("error", stop);
    out.on("finish", ok);
    req.pipe(out);
  });
}

// Compared in constant time, so the answer's timing says nothing about how much of a guess was right.
function sameToken(given: unknown, token: string): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

const inside = (file: string, dir: string) => {
  const rel = relative(resolve(dir), resolve(file));
  return Boolean(rel) && !rel.startsWith("..") && !isAbsolute(rel);
};

function sendMedia(req: IncomingMessage, res: ServerResponse, file: string) {
  if (!(inside(file, OUTPUT_ROOT) || inside(file, UPLOAD_DIR) || inside(file, CAPTIONS_DIR))) return json(res, 404, { error: "Not found." });
  // Judged again by where links really lead, so a link in one of these folders cannot serve a file from elsewhere.
  if (!(isReallyInside(OUTPUT_ROOT, file) || isReallyInside(UPLOAD_DIR, file) || isReallyInside(CAPTIONS_DIR, file))) return json(res, 404, { error: "Not found." });
  let size: number;
  let tag: string;
  let modified: string;
  try {
    const st = statSync(file);
    if (!st.isFile()) return json(res, 404, { error: "Not found." });
    size = st.size;
    tag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    modified = st.mtime.toUTCString();
  } catch {
    return json(res, 404, { error: "Not found." });
  }
  const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
  // The panel draws its gallery again after every finished job. With a tag the browser asks "still the same?" and gets an
  // empty 304 instead of every picture and the start of every clip once more. A file made again under the same name has
  // another size or time, so another tag. no-cache: always asked, never taken from the cache unasked.
  const validators = { etag: tag, "last-modified": modified, "cache-control": "private, no-cache" };
  const matches = (header: string | undefined) => Boolean(header?.split(",").some((t) => t.trim().replace(/^W\//, "") === tag));
  if (req.headers["if-none-match"] ? matches(req.headers["if-none-match"]) : req.headers["if-modified-since"] === modified) {
    res.writeHead(304, validators);
    return void res.end();
  }
  const ifRange = req.headers["if-range"];
  // A range of a file that has changed since the browser saw it would mix two files: send the whole new one instead.
  const header = ifRange && ifRange !== tag && ifRange !== modified ? undefined : req.headers.range;
  if (header) {
    const range = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    const unsatisfiable = () => {
      res.writeHead(416, { "content-range": `bytes */${size}` });
      res.end();
    };
    if (!range || size === 0 || (!range[1] && !range[2])) return unsatisfiable();
    let start: number;
    let end: number;
    if (!range[1]) {
      const suffix = Number(range[2]);
      if (!suffix) return unsatisfiable();
      start = Math.max(0, size - suffix);
      end = size - 1;
    } else {
      start = Number(range[1]);
      end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    }
    if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= size || start > end) return unsatisfiable();
    res.writeHead(206, { "content-type": type, "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1, "x-content-type-options": "nosniff", ...validators });
    return pipeline(createReadStream(file, { start, end }), res, () => {});
  }
  res.writeHead(200, { "content-type": type, "accept-ranges": "bytes", "content-length": size, "x-content-type-options": "nosniff", ...validators });
  if (size === 0) return void res.end();
  pipeline(createReadStream(file), res, () => {});
}

export type ServerRole = "owner" | "client" | "none";

// Serves the Studio panel and a JSON API on localhost. Returns "client" when another higgsflow-mcp process already
// owns the port (that process owns the Flow tab and the queue), "none" when the port is taken by something else.
// `token` is passed on by a process that takes over, so a Studio page that is already open keeps working.
export async function startServer(
  core: Core,
  token = randomBytes(24).toString("hex"),
  { onOwner }: { onOwner?: () => Promise<void> } = {},
): Promise<ServerRole> {
  mkdirSync(UPLOAD_DIR, { recursive: true });
  const allowedHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
  // Hold incoming requests until owner setup (keepJobs + token write) finishes, so racing clients never see 401 or an
  // empty un-restored queue.
  let markReady!: () => void;
  const ready = new Promise<void>((r) => (markReady = r));

  const server = createServer(async (req, res) => {
    try {
      await ready;
      // The Host check blocks DNS-rebinding; the token blocks other local pages from driving the queue.
      if (!allowedHosts.has(req.headers.host ?? "")) return json(res, 403, { error: "Bad host." });
      const url = new URL(req.url ?? "/", `http://${req.headers.host}`);

      if (req.method === "GET" && url.pathname === "/api/health") return json(res, 200, { name: HEALTH_NAME });
      if (url.pathname === "/favicon.ico") return void res.writeHead(204).end();
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...SAFE_HEADERS });
        return res.end(readFileSync(STUDIO_HTML, "utf8").replace("__FLOW_TOKEN__", token));
      }

      const given = req.headers["x-flow-token"] ?? url.searchParams.get("token");
      if (!sameToken(given, token)) return json(res, 401, { error: "Missing or wrong token." });

      if (req.method === "GET" && url.pathname === "/media") return sendMedia(req, res, url.searchParams.get("path") ?? "");

      if (req.method === "POST" && url.pathname === "/api/upload") {
        const name = safeName(basename(url.searchParams.get("name") ?? "upload"));
        const path = join(UPLOAD_DIR, `${randomBytes(4).toString("hex")}-${name}`);
        await saveBody(req, path, MAX_UPLOAD);
        return json(res, 200, { path });
      }

      const method = url.pathname.match(/^\/api\/(\w+)$/)?.[1] as keyof Core | undefined;
      // Only the tools themselves: internal methods of the core (keepJobs, enqueue...) are not reachable over HTTP.
      if (req.method === "POST" && method && Object.hasOwn(schemas, method) && typeof core[method] === "function") {
        const raw = (await readBody(req, 1024 * 1024)).toString() || "{}";
        const schema = (schemas as Record<string, z.ZodTypeAny>)[method];
        const args = schema ? schema.parse(JSON.parse(raw)) : undefined;
        const work = (core[method] as (a: unknown) => Promise<unknown>)(args);
        // Kept on disk as well: the process that asked may be gone by the time a slow answer is ready.
        const [id, tool] = String(req.headers["x-flow-task"] ?? "").split(" ");
        if (TASK_ID.test(id)) {
          const task: Task = { task_id: id, tool: tool ?? method, started: new Date().toISOString(), status: "running", pid: process.pid };
          keepTask(task);
          const result = await work.catch((err) => {
            keepTask({ ...task, status: "failed", error: cleanError(err) });
            throw err;
          });
          keepTask({ ...task, status: "done", result });
        }
        return json(res, 200, await work);
      }
      json(res, 404, { error: "Not found." });
    } catch (err) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const message = err instanceof z.ZodError ? err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : cleanError(err);
      json(res, 400, { error: message });
    }
  });

  const listening = await new Promise<boolean>((ok) => {
    server.once("error", () => ok(false));
    server.listen(PORT, "127.0.0.1", () => ok(true));
  });
  if (listening) {
    try {
      await onOwner?.();
    } catch (err) {
      await new Promise<void>((r) => server.close(() => r()));
      markReady();
      throw err;
    }
    mkdirSync(HOME_DIR, { recursive: true, mode: 0o700 });
    const side = `${TOKEN_FILE}.${process.pid}`;
    writeFileSync(side, token, { mode: 0o600 });
    chmodSync(side, 0o600);
    renameSync(side, TOKEN_FILE);
    markReady();
    return "owner";
  }
  // The port is taken. Who has it matters enormously: becoming a second LOCAL core means two processes drive the same
  // Flow tab with separate queues, which is how a shot got generated and charged twice while flow_status reported an
  // empty queue (2026-09-20). Claude Desktop starts several of these at once and the owner is often still booting, or
  // busy inside a Playwright call, so one 2 s health check timing out proves nothing.
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(3000) });
      const other = (await res.json().catch(() => null)) as { name?: string } | null;
      if (isOurs(other?.name)) return "client";
      // Any valid HTTP response from something that is NOT higgsflow-mcp (HTML, 404, another JSON API) means the port
      // belongs to another program.
      return "none";
    } catch {
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  // Never confirmed, but something holds the port and it is most likely a busy sibling. Defer to it: a client whose
  // calls fail loudly is far better than a second process silently spending the user's credits.
  return "client";
}
