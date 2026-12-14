import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { cleanError } from "./errors.js";
import { freeName } from "./files.js";
import { isOurs, setting } from "./names.js";

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export interface SceneParams {
  prompt: string;
  type: "video" | "image";
  max_credits: number;
  duration?: number;
  resolution?: "360p" | "720p";
  image_resolution?: "1k" | "2k";
  thinking?: "low" | "medium" | "high";
  model?: string;
  aspect_ratio?: string;
  variants?: number;
  first_frame?: string;
  first_frame_at?: number;
  last_frame?: string;
  reference_images?: string[];
  chain_from?: string;
  reference_from?: string;
  edit_asset?: string;
  // Title of a video in the Flow project to lengthen with Flow's Extend; `duration` is the seconds to add (3-10).
  extend_asset?: string;
  // Asked for without sound (for an extension: the new seconds), so a film can mute it.
  silent?: boolean;
  agent_scenes?: string[];
  // The scene number each agent scene is saved as. A retry of scenes 7 and 12 keeps scene-07 and scene-12; without it
  // the numbers run on from file_stem.
  agent_numbers?: number[];
  // Reference images for an agent batch: attached once as ingredients in the agent composer (absolute paths, uploaded
  // once, or "asset:<title>"), with a short name each, plus which of them every scene uses (names, per scene).
  agent_refs?: { image: string; name: string }[];
  agent_scene_refs?: string[][];
  // Flow asset names of agent_refs after upload, so a retry round re-attaches without uploading again.
  agent_ref_assets?: string[];
  continue_from?: string;
  attach?: string[];
  continue_mode?: "exact" | "likeness";
  retries?: number;
  download_quality?: "original" | "upscaled";
  output_dir: string;
  file_stem: string;
}

// Written down just before Start generation is pressed. From then on Flow may be charging, so this job is never simply run
// again: its result is looked for in Flow instead (runJob in flow.ts). Cleared once the result is saved, or once Flow
// says nothing was charged.
export interface Sent {
  // What the top of the grid held before: only tiles above those can be the result.
  before: string[];
  count: number;
  // An image batch: the scenes asked for and, once matched, which image is which file.
  agent?: { indexes: number[]; wanted?: { scene: number; id: string; stem: string }[] };
  // An edit, extension or continuation. Its result cannot be told apart safely afterwards, so the user has to look.
  look?: boolean;
}

export interface Job {
  id: string;
  status: JobStatus;
  params: SceneParams;
  files: string[];
  attempts: number;
  credits?: number;
  // Quoted cost when Flow's quote exceeded max_credits (nothing was generated, so credits stays 0).
  quoted_credits?: number;
  progress?: string;
  note?: string;
  error?: string;
  // Scene numbers a batch still could not make after all its own retries; flow_retry redoes just these.
  failed_scenes?: number[];
  createdAt: string;
  finishedAt?: string;
  // The Flow project it runs in, so it goes back there and not to whatever is open by then.
  project?: string;
  sent?: Sent;
  // True once a request was actually submitted to Flow on this run; pre-submit failures do not trigger pacing cooldown.
  submitted?: boolean;
  // Picked up again after the tab or the program went away: scenes already on disk are not made twice.
  resumed?: boolean;
  // Read back from disk, from before this program started.
  restored?: boolean;
}

// Set by the queue that keeps its jobs on disk; a runner calls it when something must not be forgotten.
export let saveJobs = (): void => {};

export type JobRunner = (job: Job) => Promise<string[]>;

// Flow is driven like a careful person would: one generation at a time, with a
// randomised pause between them.
const PAUSE_MIN_MS = Number(setting("PAUSE_MIN_S") ?? 25) * 1000;
const PAUSE_MAX_MS = Number(setting("PAUSE_MAX_S") ?? 70) * 1000;

// How long after its last sign of life an earlier program's jobs still go on by themselves.
const CARRY_ON_MS = 10 * 60_000;

const keepInTrim = (j: Job) => j.status === "queued" || j.status === "running" || Boolean(j.sent);

// Keep at most `limit` jobs, dropping oldest finished ones first, without ever dropping open or `sent` jobs.
function trimJobs(all: Job[], limit = 200): Job[] {
  if (all.length <= limit) return all;
  let drop = all.length - limit;
  return all.filter((j) => {
    if (drop > 0 && !keepInTrim(j)) {
      drop--;
      return false;
    }
    return true;
  });
}

async function otherOwnerAlive(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return false;
    const data = (await res.json()) as { name?: string };
    return isOurs(data?.name);
  } catch {
    return false;
  }
}

export class JobQueue {
  private jobs = new Map<string, Job>();
  private working = false;
  private lastFinished = 0;
  pausedReason: string | null = null;

  constructor(private runner: JobRunner) {}

  // Keeps the jobs in a file, and takes over the ones an earlier program left there. Only the process that owns Flow
  // may do this. A queue that lived in memory alone looked empty after a restart while Flow went on charging for a
  // shot, which was then paid for twice (2026-09-20).
  async keepIn(file: string, port?: number): Promise<void> {
    let loaded: { saved: number; port?: number; jobs: Job[] } = { saved: 0, jobs: [] };
    if (existsSync(file)) {
      let parsed: { saved: number; port?: number; jobs: Job[] } | undefined;
      let corrupt = false;
      let lastReadError: unknown;
      for (let attempt = 0; attempt < 6; attempt++) {
        let text: string;
        try {
          text = readFileSync(file, "utf8");
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === "ENOENT") break;
          lastReadError = err;
          if (attempt < 5) await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
          continue;
        }
        try {
          const raw = JSON.parse(text) as { saved?: unknown; port?: unknown; jobs?: unknown };
          if (raw && typeof raw === "object" && Array.isArray(raw.jobs)) {
            parsed = {
              saved: typeof raw.saved === "number" ? raw.saved : 0,
              port: typeof raw.port === "number" ? raw.port : undefined,
              jobs: raw.jobs as Job[],
            };
            corrupt = false;
            break;
          }
          corrupt = true;
        } catch {
          corrupt = true;
        }
        if (attempt < 5) await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
      }
      if (parsed) loaded = parsed;
      else if (corrupt && existsSync(file)) {
        try {
          renameSync(file, freeName(`${file}.bad`));
        } catch (err) {
          console.error(`[higgsflow-mcp] could not move unreadable job list aside: ${(err as Error).message}`);
        }
      } else if (lastReadError) {
        throw new Error(`Could not read ${file}: ${lastReadError instanceof Error ? lastReadError.message : String(lastReadError)}`);
      }
    }
    if (loaded.port && port && loaded.port !== port && (await otherOwnerAlive(loaded.port))) {
      throw new Error(
        `Another higgsflow-mcp owner is still running on port ${loaded.port} and owns ${file}. ` +
          `Use HIGGSFLOW_MCP_PORT=${loaded.port} to talk to it, or set a separate HIGGSFLOW_MCP_HOME.`,
      );
    }
    const { saved, jobs } = loaded;
    // Another app taking over within minutes carries on. Hours later nobody may be watching, so nothing starts by
    // itself: the jobs wait as failed, and flow_retry goes on with them.
    const fresh = Date.now() - saved < CARRY_ON_MS;
    const age = (j: Job) => Date.now() - Date.parse(j.finishedAt ?? j.createdAt);
    const mine = [...this.jobs.values()];
    this.jobs.clear();
    for (const job of jobs) {
      const open = job.status === "queued" || job.status === "running";
      if (!open && age(job) > (job.status === "failed" ? 7 : 1) * 86400_000) continue;
      job.restored = true;
      job.progress = undefined;
      if (open) {
        if (job.status === "running") job.resumed = true;
        job.status = fresh ? "queued" : "failed";
        if (!fresh) {
          job.finishedAt = new Date().toISOString();
          job.error = job.sent
            ? "higgsflow-mcp was closed while Flow was making this. flow_retry looks for the result in Flow first and does not pay again."
            : "higgsflow-mcp was closed before this was made, and nothing was sent to Flow. flow_retry makes it.";
        }
      }
      this.jobs.set(job.id, job);
      if (job.finishedAt) this.lastFinished = Math.max(this.lastFinished, Date.parse(job.finishedAt));
    }
    for (const job of mine) this.jobs.set(job.id, job);
    saveJobs = () => {
      const kept = trimJobs(this.list());
      // Written beside and swapped in, so a program killed halfway never leaves half a file.
      // A virus scanner holding the file for a moment must not stop a job; the next change saves again.
      try {
        writeFileSync(`${file}.part`, JSON.stringify({ saved: Date.now(), ...(port ? { port } : {}), jobs: kept }), { mode: 0o600 });
        renameSync(`${file}.part`, file);
      } catch (err) {
        console.error(`[higgsflow-mcp] could not save the job list: ${(err as Error).message}`);
      }
    };
    saveJobs();
    void this.work();
  }

  add(params: SceneParams, project?: string): Job {
    const job: Job = {
      id: randomUUID().slice(0, 8),
      status: "queued",
      params,
      files: [],
      attempts: 0,
      createdAt: new Date().toISOString(),
      ...(project ? { project } : {}),
    };
    this.jobs.set(job.id, job);
    saveJobs();
    void this.work();
    return job;
  }

  get busy(): boolean {
    return this.list().some((j) => j.status === "running");
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  list(): Job[] {
    return [...this.jobs.values()];
  }

  // Puts a failed or cancelled job back in line with the same settings and file name.
  // `maxCredits` is a new cap for a clip refused over its price. Images never cost anything, so theirs stays as it is.
  retry(id: string, maxCredits?: number): Job | undefined {
    const job = this.jobs.get(id);
    if (job && (job.status === "failed" || job.status === "cancelled")) {
      job.status = "queued";
      job.error = undefined;
      job.note = undefined;
      job.finishedAt = undefined;
      job.restored = undefined;
      job.quoted_credits = undefined;
      if (maxCredits !== undefined && job.params.type === "video") job.params.max_credits = maxCredits;
      saveJobs();
      void this.work();
    }
    return job;
  }

  cancel(id: string): Job | undefined {
    const job = this.jobs.get(id);
    if (job && job.status === "queued") {
      job.status = "cancelled";
      job.finishedAt = new Date().toISOString();
      saveJobs();
    }
    return job;
  }

  // Drops finished jobs from the list; the files they made stay. Kept: anything open, anything Flow may have charged for
  // and that is still to be looked for (`sent`; a day at most once failed jobs may go too), and a finished scene that a
  // waiting one starts from.
  clear(failedToo: boolean): { cleared: number; kept: number } {
    const all = this.list();
    const open = all.filter((j) => j.status === "queued" || j.status === "running");
    const needed = new Set(open.flatMap((j) => [j.params.chain_from, j.params.reference_from]));
    let cleared = 0;
    for (const job of all) {
      const unfinished = job.status === "failed" || Boolean(job.failed_scenes?.length);
      const lookedFor = job.sent && !(failedToo && Date.now() - Date.parse(job.finishedAt ?? job.createdAt) > 86400_000);
      if (open.includes(job) || lookedFor || needed.has(job.id) || (unfinished && !failedToo)) continue;
      this.jobs.delete(job.id);
      cleared++;
    }
    if (cleared) saveJobs();
    return { cleared, kept: this.jobs.size };
  }

  private async work(): Promise<void> {
    if (this.working) return;
    this.working = true;
    // Shows in the file that this program is alive, however long one clip takes.
    const alive = setInterval(() => saveJobs(), 30_000);
    try {
      for (;;) {
        const job = this.list().find((j) => j.status === "queued");
        if (!job) return;
        if (this.lastFinished) {
          const pause = PAUSE_MIN_MS + Math.random() * (PAUSE_MAX_MS - PAUSE_MIN_MS);
          const remaining = this.lastFinished + pause - Date.now();
          if (remaining > 0) {
            this.pausedReason = `pacing: next generation in ${Math.ceil(remaining / 1000)}s`;
            await new Promise((r) => setTimeout(r, remaining));
            this.pausedReason = null;
          }
        }
        if (job.status !== "queued") continue;
        job.status = "running";
        job.restored = undefined;
        job.submitted = false;
        job.attempts++;
        saveJobs();
        try {
          job.files = await this.runner(job);
          job.status = "done";
          job.error = undefined;
        } catch (err) {
          job.error = cleanError(err);
          // Failed tiles are already retried inside Flow (its own Retry button). Timeouts and other errors are never
          // retried automatically: Flow may already have spent credits.
          job.status = "failed";
        }
        job.finishedAt = new Date().toISOString();
        // Only start the pacing cooldown when something was actually submitted to Flow (not on pre-submit quota,
        // max_credits, or UI errors).
        if (job.status === "done" || job.submitted || Boolean(job.sent)) {
          this.lastFinished = Date.now();
        }
        saveJobs();
      }
    } finally {
      clearInterval(alive);
      this.working = false;
    }
  }
}
