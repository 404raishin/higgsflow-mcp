#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { LocalCore, schemas, type Core } from "./core.js";
import { cleanError } from "./errors.js";
import { PLAYBOOK } from "./playbook.js";
import { RemoteCore } from "./remote.js";
import { PORT, startServer } from "./server.js";
import { currentTask, dropTask, keepTask, keptTasks, readTask, type Task, TASK_ID } from "./tasks.js";
import { setting } from "./names.js";

// The version AI apps see in initialize, from package.json so it cannot drift from the release.
const VERSION = (() => {
  try {
    return String(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version ?? "0.0.0");
  } catch {
    return "0.0.0";
  }
})();

const local = new LocalCore();

// What the localhost API (the Studio panel, or another app's copy of this server) last asked of this process, so it is
// not shut down under someone who is still using it.
const served = { calls: 0, last: 0 };
const watch = (core: LocalCore): LocalCore =>
  new Proxy(core, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        served.last = Date.now();
        const out = value.apply(target, args);
        if (out instanceof Promise) {
          served.calls++;
          const done = () => {
            served.calls--;
            served.last = Date.now();
          };
          void out.then(done, done);
        }
        return out;
      };
    },
  });
const shared = watch(local);

let role: "owner" | "client" | "none" = "none";
let refusedReason: string | undefined;
try {
  role = await startServer(shared, undefined, { onOwner: () => local.keepJobs(PORT) });
  if (role === "none") {
    refusedReason = `Port ${PORT} is used by another program, so higgsflow-mcp cannot coordinate access to Flow safely. Set HIGGSFLOW_MCP_PORT to a free port and restart.`;
  }
} catch (err) {
  refusedReason = err instanceof Error ? err.message : String(err);
}

// When another program owns the port (or another higgsflow-mcp owns jobs.json on another port), refuse Flow tools rather
// than driving Chrome uncoordinated; local-only tools (assemble, narrate, captions, techniques, remotion...) still run.
function refuseFlow(base: Core, reason: string): Core {
  const no = () => Promise.reject(new Error(reason));
  return {
    ...base,
    status: no,
    generate: no,
    wait: no,
    cancel: no,
    retry: no,
    clear_jobs: no,
    assets: no,
    download: no,
    new_project: no,
    character: no,
    characters: no,
    character_edit: no,
    edit: no,
    extend: no,
    trash: no,
    continue_shot: no,
    agent: no,
    // Keep local-only methods bound to `base`.
    assemble: base.assemble,
    techniques: base.techniques,
    voices: base.voices,
    narrate: base.narrate,
    discard: base.discard.bind(base),
    set_key: base.set_key.bind(base),
    outputs: base.outputs.bind(base),
    transcribe: base.transcribe,
    caption_preview: base.caption_preview,
    captions: base.captions,
    presenter: base.presenter,
    vertical_preview: base.vertical_preview,
    vertical: base.vertical,
    remotion: base.remotion,
    caption_setup: base.caption_setup,
    contact_sheet: base.contact_sheet,
    crop_photo: base.crop_photo,
    frame_photos: base.frame_photos,
  };
}

const core: Core = refusedReason ? refuseFlow(local, refusedReason) : role === "client" ? new RemoteCore(shared) : local;
const studio = role === "none" || refusedReason ? undefined : `http://127.0.0.1:${PORT}`;

const server = new McpServer(
  { name: "higgsflow-mcp", title: "Higgsflow (Google Flow)", version: VERSION },
  {
    instructions:
      "Drives Google Flow in the user's own Chrome, plus free local video tools. Call flow_status first. Tools that spend the user's Flow credits say so: tell the user the cost and get their OK first. A call never holds on for more than about 45 s: a reply with still_working and a task_id is not a failure, so pass the task_id to flow_wait and do not repeat the call.",
    // The largest real call (flow_captions with 5000 timed words) is about 20000 elements.
    maxToolInputElements: 50_000,
  },
);

const shortPrompt = (prompt: string) => {
  const clean = prompt.replace(/^NO SUBTITLES, NO CAPTIONS, NO TEXT OF ANY KIND ON SCREEN\.\s*/i, "").replace(/\s+/g, " ").trim();
  return clean.length > 80 ? `${clean.slice(0, 79)}…` : clean;
};

const compactJob = (job: unknown) => {
  if (!job || typeof job !== "object") return job;
  const j = job as Record<string, unknown>;
  return typeof j.prompt === "string" ? { ...j, prompt: shortPrompt(j.prompt) } : j;
};

const compactJobs = (data: unknown): unknown => {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const obj = data as Record<string, unknown>;
  if (Array.isArray(obj.jobs)) return { ...obj, jobs: obj.jobs.map(compactJob) };
  if (typeof obj.prompt === "string" && typeof obj.scene === "string") return compactJob(obj);
  return obj;
};

// flow_status for an AI app: what is open or went wrong, and a little of what is finished. The whole list ran to
// thousands of words after a busy day, on every single call. The panel reads the full one over HTTP.
const SHOWN = { failed: 10, done: 5 };
const shortStatus = (data: unknown, all: boolean): unknown => {
  const status = data as { jobs?: { status: string; failed_scenes?: number[]; files?: string[]; attempts?: number }[]; image_usage?: { limits?: unknown } };
  const jobs = status.jobs ?? [];
  const groups = { open: [] as number[], failed: [] as number[], done: [] as number[] };
  jobs.forEach((j, i) => groups[j.status === "queued" || j.status === "running" ? "open" : j.status === "failed" || j.failed_scenes?.length ? "failed" : "done"].push(i));
  const shown = new Set(all ? jobs.keys() : [...groups.open, ...groups.failed.slice(-SHOWN.failed), ...groups.done.slice(-SHOWN.done)]);
  const { limits, ...usage } = status.image_usage ?? {};
  return {
    ...status,
    ...(status.image_usage ? { image_usage: usage } : {}),
    jobs: jobs.flatMap(({ files, attempts, ...j }, i) => (shown.has(i) ? [{ ...j, ...(attempts && attempts > 1 ? { attempts } : {}), ...(files?.length ? { files } : {}) }] : [])),
    ...(shown.size < jobs.length ? { more_jobs: `${jobs.length - shown.size} older finished or failed jobs are not listed; all_jobs: true shows them.` } : {}),
  };
};
let playbookSent = false;

// Work this process is doing for its own AI app, including slow calls that already answered still_working.
let working = 0;
const track = <T>(work: Promise<T>): Promise<T> => {
  working++;
  const done = () => void working--;
  void work.then(done, done);
  return work;
};

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
// Replies are compact JSON: indentation cost the AI app a fifth more tokens on every call and helps no one.
const reply = async (work: Promise<unknown>, extra: object = {}): Promise<ToolResult> => {
  try {
    const data = compactJobs(await track(work));
    const body = Array.isArray(data) ? data : { ...(data as object), ...extra };
    return { content: [{ type: "text", text: JSON.stringify(body) }] };
  } catch (err) {
    return { content: [{ type: "text", text: JSON.stringify({ error: cleanError(err) }) }], isError: true };
  }
};

// Most AI apps stop waiting on a tool after about a minute (the MCP default, and Codex's), but Flow is often slower: a
// character edit takes one to two minutes. The work carried on while the app reported "Request timed out", so finished
// work looked failed - and a shot was once paid for twice. No call holds on longer than this now; anything slower hands
// back a task id and keeps going, and flow_wait collects the answer.
// HIGGSFLOW_MCP_PATIENCE_MS lowers it for an app with a shorter limit (and lets a test reach the slow path quickly).
const PATIENCE_MS = Number(setting("PATIENCE_MS") ?? 45_000);
const WAIT_MS = Math.max(5_000, PATIENCE_MS - 5_000);
const tasks = new Map<string, Task>();

const patient = async (tool: string, start: () => Promise<unknown>): Promise<unknown> => {
  const task: Task = { task_id: `task-${randomUUID().slice(0, 8)}`, tool, started: new Date().toISOString(), status: "running", pid: process.pid };
  const work = track(currentTask.run({ id: task.task_id, tool }, start));
  const settled = work.then(
    (result) => {
      task.status = "done";
      task.result = result;
    },
    (err) => {
      task.status = "failed";
      task.error = cleanError(err);
    },
  );
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((r) => (timer = setTimeout(() => r("late"), PATIENCE_MS)));
  const first = await Promise.race([settled.then(() => "settled" as const), late]);
  clearTimeout(timer);
  if (first === "settled") {
    dropTask(task.task_id);
    return work;
  }
  tasks.set(task.task_id, task);
  // The owner process keeps its own record of the work it does for this one; an older owner does not.
  if (!readTask(task.task_id)) keepTask(task);
  void settled.then(() => keepTask(task));
  return {
    still_working: true,
    task_id: task.task_id,
    note: `Still being done - this is not a failure. Call flow_wait with job_ids ["${task.task_id}"] for the result, also after a restart, and do not call ${tool} again: the work has not stopped.`,
  };
};

// Task ids are answered from here, queued job ids by the queue; either way the call comes back inside the app's limit.
async function waitFor({ job_ids, timeout_seconds }: { job_ids?: string[]; timeout_seconds: number }): Promise<unknown> {
  const deadline = Date.now() + Math.min(timeout_seconds * 1000, WAIT_MS);
  const isTask = (id: string) => id.startsWith("task-");
  const mine = (job_ids ?? []).filter(isTask);
  const jobs = job_ids?.filter((id) => !isTask(id));
  // A task this process never started was started by an earlier one: its answer is on disk.
  const look = (id: string) => tasks.get(id) ?? readTask(id);
  while (Date.now() < deadline && mine.some((id) => look(id)?.status === "running")) await new Promise((r) => setTimeout(r, 1000));
  const done = mine.map((id): Partial<Task> => {
    const task = look(id);
    if (!task)
      return {
        task_id: id,
        status: "unknown",
        note: `No answer is kept under this id (${TASK_ID.test(id) ? "answers are kept for two days" : "it is not a task id"}). Check Flow (flow_assets, flow_characters) for what the call did before running it again.`,
      };
    if (task.status !== "running" && !task.collected) {
      const taken = { ...task, collected: true };
      if (tasks.has(id)) tasks.set(id, taken);
      if (task.status !== "stopped") keepTask(taken);
      else dropTask(id);
    }
    const { pid, collected, ...answer } = task;
    return answer;
  });
  const tasksFinished = done.every((t) => t.status !== "running" && t.status !== "unknown");
  if (mine.length && !jobs?.length) return { finished: tasksFinished, tasks: done };
  const left = Math.max(5, Math.floor((deadline - Date.now()) / 1000));
  const queued = (await core.wait({ job_ids: jobs, timeout_seconds: left })) as { finished: boolean };
  return mine.length ? { ...queued, finished: queued.finished && tasksFinished, tasks: done } : queued;
}

server.registerTool(
  "flow_status",
  {
    title: "Flow status",
    description:
      "Check the Flow Chrome session (signed in, project open, plan, credits left) and the generation queue. Call this first; it says what the user must fix before generating, and the first call returns the prompt playbook (playbook: true sends it again).",
    inputSchema: schemas.status,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  ({ playbook, all_jobs, ...args }) => {
    const book = playbook ?? !playbookSent;
    playbookSent ||= book;
    const waiting = keptTasks().filter((t) => !t.collected);
    return reply(patient("flow_status", () => core.status(args).then((s) => shortStatus(s, all_jobs ?? false))), {
      studio,
      ...(book ? { playbook: PLAYBOOK } : playbook === undefined ? { playbook: "Sent with an earlier flow_status; playbook: true sends it again." } : {}),
      ...(waiting.length ? { slow_calls: waiting.map(({ task_id, tool, started, status }) => ({ task_id, tool, started, status })) } : {}),
    });
  },
);

server.registerTool(
  "flow_generate",
  {
    title: "Queue Flow generations",
    description:
      "Queue one clip or image per scene in the open Flow project. Runs one at a time with human-like pauses and spends the user's Google AI credits (per video, at 720p: Omni 1.2 Flash 3 a second up to 10 s and 6 a second after, so 30 for 10 s and 60 for 15 s; at 360p a third of that; Veo 3.1 Lite 10; images 0). Each scene is checked against max_credits using Flow's own quote before anything is spent. Returns job ids immediately; use flow_wait for results.",
    inputSchema: schemas.generate,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  (args) => reply(core.generate(args)),
);

server.registerTool(
  "flow_wait",
  {
    title: "Wait for Flow jobs",
    description:
      "Wait for queued jobs (default: all), or for the task_id of a call that answered still_working, then return their status, results and file paths. Comes back within about 40 s even when they are still running: call again until finished is true.",
    inputSchema: schemas.wait,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  (args) => reply(waitFor(args)),
);

server.registerTool(
  "flow_cancel",
  {
    title: "Cancel a queued Flow job",
    description: "Cancel a job that has not started yet. A running generation cannot be cancelled.",
    inputSchema: schemas.cancel,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  (args) => reply(core.cancel(args)),
);

server.registerTool(
  "flow_retry",
  {
    title: "Retry failed Flow jobs",
    description: "Put failed jobs back in the queue with the same settings and file names (default: all failed jobs). Scenes already retry once on their own when Flow reports a failure. Retried videos spend credits again (images are free), so ask the user first. A clip refused because it cost more than its max_credits needs a higher max_credits here, with the user's OK. An image batch that finished with some images still failed (its job lists failed_scenes) is not run again whole: only those images are made again, saved under their own scene numbers.",
    inputSchema: schemas.retry,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  (args) => reply(core.retry(args)),
);

server.registerTool(
  "flow_clear_jobs",
  {
    title: "Tidy the job list",
    description: "Drop finished and cancelled jobs from the list that flow_status shows. Saved files and Flow itself are not touched. Queued and running jobs always stay, and so does any job whose result may still be waiting in Flow. Failed jobs stay too unless include_failed is true, which also drops a result that has been waiting for more than a day.",
    inputSchema: schemas.clear_jobs,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  (args) => reply(core.clear_jobs(args)),
);

server.registerTool(
  "flow_assets",
  {
    title: "List project media",
    description: "List the images, videos, scenes and collections in the open Flow project (title and kind). An agent image batch moves its images into a collection, so they no longer show one by one: pass `collection` to see them, and fetch them with flow_download's `collection`. Image and video titles can be used as 'asset:<title>' in flow_generate or with flow_download. Free.",
    inputSchema: schemas.assets,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  (args) => reply(patient("flow_assets", () => core.assets(args))),
);

server.registerTool(
  "flow_download",
  {
    title: "Download existing project media",
    description:
      "Download media that already exists in the Flow project, without regenerating it (no credits, including 1080p/2K upscales). Matches by the start of the title. `collection` fetches a whole Flow collection as ONE ZIP (originals, each under its own title): agent image batches put their images in a collection named <folder>-<job id> and download it that way.",
    inputSchema: schemas.download,
    // Not idempotent: a second call saves the same media again under the next free numbers.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  (args) => reply(patient("flow_download", () => core.download(args))),
);

server.registerTool(
  "flow_agent_images",
  {
    title: "Fast image batch via Flow's agent",
    description:
      "Hand up to 50 image scenes to Flow's own Agent mode, which renders them all in parallel (minutes for a whole batch instead of one paced job per scene) and enriches each prompt itself. Images only, 0 credits. Pass `references` (characters, places, objects, each with a short name) to attach them once in the agent's composer, the way its + button does, and `scene_references` to say which scenes use which, so a whole story stays on-model. Scenes the agent drops are asked for again, then made one by one with their references. The finished images are moved into one Flow collection (<folder>-<job id>) and downloaded as ONE ZIP of originals, not one by one; if that download stops, the job fails without making anything again and flow_download with `collection` fetches them. Less exact than flow_generate: the agent picks the wording, no techniques, and each image is matched back to its scene by its stored prompt. Returns a job id; use flow_wait.",
    inputSchema: schemas.agent,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  (args) => reply(core.agent(args)),
);

server.registerTool(
  "flow_edit",
  {
    title: "Edit an existing video",
    description:
      "Video-to-video edit of a clip already in the Flow project (relight, change weather/background, remove or restyle objects) using Flow's edit view. Queued like a generation; use flow_wait for the file. Spends credits without a prior quote (measured: 3 to 5 for each second of the clip), so ask the user before calling; max_credits holds it to an estimate of 5 a second. The edited version takes the clip's place in Flow under the same title; Flow keeps the earlier one in the clip's History.",
    inputSchema: schemas.edit,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  (args) => reply(core.edit(args)),
);

server.registerTool(
  "flow_extend",
  {
    title: "Extend a video",
    description:
      "Lengthen a clip already in the Flow project with Flow's own Extend: it continues the shot seamlessly from the clip's end, 3 to 10 s at a time, into the SAME clip, so extend it again for a longer continuous shot. The finished, longer clip is downloaded. Flow quotes the price first and max_credits is enforced (1 credit a second on a 360p clip, 3 on a 720p one). Google offers Extend only with a paid Google AI plan. Spends credits, so ask the user before calling. Queued; use flow_wait for the file.",
    inputSchema: schemas.extend,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  (args) => reply(core.extend(args)),
);

server.registerTool(
  "flow_continue",
  {
    title: "Continue a clip, keeping a character attached",
    description:
      "Start a new clip from the last frame of one already in the project, for a continuous take across a cut. It saves the source clip's real final frame, animates it through Flow's agent mode, and downloads the result. mode 'exact' (default) gives an invisible join - the clip opens on the actual last frame - but attached characters are ignored, so the likeness must come from that frame; mode 'likeness' keeps a character or your avatar locked at the cost of an only-approximate opening frame. Flow cannot do both at once. Agent mode shows no credit quote beforehand (about 30 credits for 10 s at 720p), so ask the user before calling. Queued like a generation; use flow_wait for the file.",
    inputSchema: schemas.continue_shot,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  (args) => reply(patient("flow_continue", () => core.continue_shot(args))),
);

server.registerTool(
  "flow_trash",
  {
    title: "Move an item to Flow's Trash",
    description:
      "Move one image, video or scene in the open Flow project to Flow's Trash, by its exact title from flow_assets (or an image's id, when several share a title). Recoverable: Flow keeps it in Trash with a Restore button. Never deletes permanently. Flow asks no confirmation of its own, so confirm with the user before calling. Refuses a title that two items share.",
    inputSchema: schemas.trash,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  (args) => reply(patient("flow_trash", () => core.trash(args))),
);

server.registerTool(
  "flow_character",
  {
    title: "Create a reusable character",
    description:
      "Create a reusable Flow character (person, mascot, product) so it looks the same in every scene. Free. Give `describe` and Flow draws the portrait first, or `image` to use a picture you already have; optionally a personality and a stock voice. Afterwards pass 'asset:<name>' in a scene's reference_images.",
    inputSchema: schemas.character,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  (args) => reply(patient("flow_character", () => core.character(args))),
);

server.registerTool(
  "flow_character_edit",
  {
    title: "Restyle an existing character",
    description:
      "Change how an existing character looks without creating a new one (Flow redraws the portrait in place, free), and save the new portrait to <films>/_cast. The character keeps its name, personality and voice, so every scene that references it picks up the new look. Pass `look` with the full updated description so scene prompts stop quoting the old one. With no `change` it only saves the current portrait.",
    inputSchema: schemas.character_edit,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  (args) => reply(patient("flow_character_edit", () => core.character_edit(args))),
);

server.registerTool(
  "flow_new_project",
  {
    title: "Start a new Flow project",
    description: "Create a new, empty Google Flow project and open it in the Flow window, optionally with a name - for starting a film or ad from scratch. Free. Characters belong to a project, so make them again in the new one.",
    inputSchema: schemas.new_project,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  (args) => reply(patient("flow_new_project", () => core.new_project(args))),
);

server.registerTool(
  "flow_characters",
  {
    title: "List characters",
    description: "List the reusable characters in the open Flow project. Each can be used in a scene as 'asset:<name>'. Free.",
    inputSchema: schemas.characters,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  () => reply(patient("flow_characters", () => core.characters())),
);

server.registerTool(
  "flow_techniques",
  {
    title: "Film technique presets",
    description:
      "List ready-made prompt phrases for camera moves, product shots, first→last-frame transitions, image commands, and presets distilled from Higgsfield: 18 product-video recipes (category recipe; start from a clean product frame, see img-product-start-frame), 16 camera angles and 16 lighting looks. Pass an id as a scene's `technique` in flow_generate. Without `category` this returns ids, categories and names only; pass a `category` to read the full phrases.",
    inputSchema: schemas.techniques,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  (args) =>
    reply(
      core.techniques(args).then((list) =>
        args.category ? list : (list as { id: string; category: string; name: string }[]).map(({ id, category, name }) => ({ id, category, name })),
      ),
    ),
);

server.registerTool(
  "flow_narrate",
  {
    title: "Record narration",
    description:
      "Record narration as an .m4a, free. The default `engine: \"kokoro\"` is Kokoro, a voice that runs on this computer: no key, no daily limit, any length, 28 English voices (flow_voices lists them; default am_michael) and a `speed`. The first Kokoro take downloads its model once (326 MB, about a minute). `engine: \"gemini\"` uses Google AI Studio's text-to-speech (the same voices Flow has, a free key in ~/.higgsflow-mcp/gemini-key, a daily limit, takes a short `style` note); if that limit is used up the line is recorded with Kokoro and the result says so. Neither costs credits. Record a whole narration in one take; flow_assemble can lay it over a film.",
    inputSchema: schemas.narrate,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  (args) => reply(patient("flow_narrate", () => core.narrate(args))),
);

server.registerTool(
  "flow_voices",
  {
    title: "List Flow voices",
    description: "Narrator voices available for flow_narrate: Kokoro's (free, on this computer, with whether its model is downloaded yet) and Google AI Studio's (with whether a key is set up).",
    inputSchema: schemas.voices,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  () => reply(core.voices()),
);

server.registerTool(
  "flow_assemble",
  {
    title: "Assemble clips into one video",
    description:
      "Join a project's downloaded scene clips in order into one MP4 (local ffmpeg, no credits). Keeps each clip's own sound and can lay a music track and a voiceover on top.",
    inputSchema: schemas.assemble,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  (args) => reply(patient("flow_assemble", () => core.assemble(args))),
);

server.registerTool(
  "flow_transcribe",
  {
    title: "Hear the words in a video or audio file",
    description:
      "Transcribe a video or audio file on this computer with every word's start and end time (whisper.cpp, local and free, about 100 languages; pass `language` when you know it. The first call in English downloads a 148 MB speech model once, in any other language a 574 MB one). Use the times to check a take said the right words and to cut lines out of it for flow_assemble's voice_lines.",
    inputSchema: schemas.transcribe,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  (args) => reply(patient("flow_transcribe", () => core.transcribe(args))),
);

server.registerTool(
  "flow_captions",
  {
    title: "Add captions to a video",
    description:
      "Burn spoken-word captions into a video, in the style short-form apps use, for landscape or vertical footage (local and free: whisper.cpp hears the words on this computer, nothing is uploaded). Styles: bold (big capitals, the spoken word lights up), highlight, reveal, clean, boxed. Works in about 100 languages, including ones written without spaces (Japanese, Chinese, Thai) and right to left (Arabic, Hebrew); pass `language` (en, es, tr, ja...) whenever you know it. The first call downloads a speech model once: 148 MB for English, 574 MB for other languages. Saves <name>-captions.mp4 plus an .srt. Before calling this, call flow_transcribe, show the user the words with any likely mishearings fixed, and get their OK: then pass the agreed words as `text` (matching words keep their timing), so the video is made once, right.",
    inputSchema: schemas.captions,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  (args) => reply(patient("flow_captions", () => core.captions(args))),
);

server.registerTool(
  "flow_vertical",
  {
    title: "Turn a wide film into a vertical one",
    description:
      "Make a 9:16 version (1080x1920) of a finished wide video for Reels, Shorts and TikTok, without generating anything in Flow (local ffmpeg, no credits). layout 'blur' (default) keeps the whole picture over a blurred copy of itself; 'center' cuts one slice of the full height; 'follow' moves the slice with the subject. Leave `path` out and it is worked out from what stands out in each shot; look at flow_contact_sheet pictures of the result, and where it frames the wrong thing correct the `path` and `whole` it returned and call again. With center and follow, an end card or other words too wide for the slice are found and shown whole. Saves <name>-vertical.mp4 next to the film. Start from the film WITHOUT captions (burnt-in words get cut or shrunk), then run flow_captions on the result with the `caption_position` returned here. When a film is planned as vertical from the start, generate its clips in 9:16 instead: that is sharper than cutting a wide one.",
    inputSchema: schemas.vertical,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  (args) => reply(patient("flow_vertical", () => core.vertical(args))),
);

server.registerTool(
  "flow_presenter",
  {
    title: "Talking presenter over footage",
    description:
      "Build an explainer from one recording of a talking presenter (an avatar video, say): each stretch shows them full frame, with an optional slow zoom, or in a circle in a corner over another clip. Their sound plays throughout. Local and free. Add music, loudness and watermark removal afterwards with flow_assemble.",
    inputSchema: schemas.presenter,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  (args) => reply(patient("flow_presenter", () => core.presenter(args))),
);

server.registerTool(
  "flow_to_remotion",
  {
    title: "Hand clips to a Remotion project",
    description:
      "Copy a project's clips, voice lines and music into a Remotion project and write a composition from them, with every clip and line as its own node to move and trim in Remotion Studio. Use it when the film needs titles, motion graphics, styled captions or several layers; flow_assemble is enough for a plain join. Local and free. The composition is added to the project's src/Root.tsx by itself, so it shows in Remotion Studio at once. Running it again refreshes the media and never overwrites the composition file. Does not render.",
    inputSchema: schemas.remotion,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  (args) => reply(patient("flow_to_remotion", () => core.remotion(args))),
);

server.registerTool(
  "flow_contact_sheet",
  {
    title: "Inspect a clip as a contact sheet",
    description:
      "Turn a local video clip (.mp4) into a JPEG contact sheet (default: 3 seconds at 8 fps on a 6x4 grid) so you can inspect every frame for product morphing, extra limbs, or stray text before showing the clip. Purely local FFmpeg, 0 credits.",
    inputSchema: schemas.contact_sheet,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  (args) => reply(patient("flow_contact_sheet", () => core.contact_sheet(args))),
);

server.registerTool(
  "flow_crop_photo",
  {
    title: "Cut a product photo to the product",
    description:
      "Cut one of the user's own photos down to the product and turn it so its label reads upright, before giving it to flow_generate as a reference. Flow copies a label, its colours and the number of holes or screws far better from a close, upright photo than from one where the product is small or sideways. Look at the photo first, give the box as fractions of the turned picture with a little room around the product, then look at the result. The photo itself is not changed. Local, 0 credits.",
    inputSchema: schemas.crop_photo,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  (args) => reply(patient("flow_crop_photo", () => core.crop_photo(args))),
);

server.registerTool(
  "flow_frame_photos",
  {
    title: "Give product pictures one size and margin",
    description:
      "Put finished product pictures (plain backdrop, one per angle) on the same square, centred, with the product filling the same share of each, so a set looks like one catalogue. White backgrounds get more white where needed; any other backdrop is only cut, and a picture with too little empty space is refused. Saves them in a framed folder beside the originals. It only scales, moves and cuts, so the product cannot change. Run it last, after every picture was checked against the real photo. Local, 0 credits.",
    inputSchema: schemas.frame_photos,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  (args) => reply(patient("flow_frame_photos", () => core.frame_photos(args))),
);

// Shutting down. The AI app closes stdin when it quits or drops this server; before this, the process that owned the port
// lived on for good after that, holding the port and Chrome with code that was never updated again. It still finishes
// what it is doing first: a tool call, a running generation (credits are being spent on it), queued jobs while they
// keep moving, and the localhost API while the Studio panel or another app's copy is using it. A queue stalled for
// QUEUE_STALL_MS is left in jobs.json, where the next owner carries on with it.
// SIGTERM and SIGINT are a request to stop now, and are obeyed at once, as before; jobs.json is already saved.
const CHECK_MS = 5_000;
const QUIET_MS = 2 * 60_000;
const QUEUE_STALL_MS = 10 * 60_000;
let closing = false;

const exit = async (code: number) => {
  await Promise.race([server.close().catch(() => {}), new Promise((r) => setTimeout(r, 1_000))]);
  process.exit(code);
};

const closeWhenIdle = async () => {
  if (closing) return;
  closing = true;
  let lastMoved = Date.now();
  let told = "";
  for (;;) {
    let why = "";
    if (working > 0) why = "a tool call is still running";
    else if (served.calls > 0 || Date.now() - served.last < QUIET_MS) why = "the Studio panel or another app is using it";
    else {
      const { jobs = [] } = (await local.wait({ timeout_seconds: 0 }).catch(() => ({}))) as { jobs?: { status: string }[] };
      if (jobs.some((j) => j.status === "running")) {
        lastMoved = Date.now();
        why = "a generation is running";
      } else if (jobs.some((j) => j.status === "queued") && Date.now() - lastMoved < QUEUE_STALL_MS) why = "jobs are still queued";
    }
    if (!why) break;
    if (why !== told) process.stderr.write(`higgsflow-mcp: the app closed the connection; exiting once nothing is in progress (${why}).\n`);
    told = why;
    await new Promise((r) => setTimeout(r, CHECK_MS));
  }
  await exit(0);
};

process.stdin.once("end", closeWhenIdle);
process.stdin.once("close", closeWhenIdle);
// The app is gone when stdout breaks (EPIPE); writing on would throw.
process.stdout.on("error", closeWhenIdle);
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void exit(0));
// A stray rejected promise must not take down a server that may be in the middle of a paid generation.
process.on("unhandledRejection", (err) => process.stderr.write(`higgsflow-mcp: unhandled error: ${cleanError(err)}\n`));

await server.connect(new StdioServerTransport());
