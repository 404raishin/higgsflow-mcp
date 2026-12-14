// Calls that outlast the app's patience (index.ts) hand back a task id. What became of each is kept on disk by whichever
// process does the work, so flow_wait still has the answer after the AI app, and this tool with it, was restarted.
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import { HOME_DIR } from "./chrome.js";

export interface Task {
  task_id: string;
  tool: string;
  started: string;
  // stopped: the process that did the work is gone, and never wrote an answer.
  status: "running" | "done" | "failed" | "stopped" | "unknown";
  result?: unknown;
  error?: string;
  note?: string;
  // The process doing the work.
  pid?: number;
  // flow_wait has handed the answer over.
  collected?: boolean;
}

const DIR = join(HOME_DIR, "tasks");
const KEEP_MS = 2 * 86400_000;
export const TASK_ID = /^task-[0-9a-f]{8}$/;
const fileOf = (id: string) => join(DIR, `${id}.json`);

// The task a piece of work belongs to, so the call to the owner process (remote.ts) can name it.
export const currentTask = new AsyncLocalStorage<{ id: string; tool: string }>();

export function keepTask(task: Task): void {
  try {
    mkdirSync(DIR, { recursive: true });
    writeFileSync(`${fileOf(task.task_id)}.${process.pid}`, JSON.stringify(task), { mode: 0o600 });
    renameSync(`${fileOf(task.task_id)}.${process.pid}`, fileOf(task.task_id));
  } catch (err) {
    // The answer still reaches whoever is waiting now; only a restart would lose it.
    console.error(`[higgsflow-mcp] could not keep the answer of ${task.tool}: ${(err as Error).message}`);
  }
}

export const dropTask = (id: string): void => rmSync(fileOf(id), { force: true });

// These work on this computer alone: running one again costs nothing and touches nothing in Flow.
const LOCAL = new Set(["flow_assemble", "flow_captions", "flow_narrate", "flow_presenter", "flow_to_remotion", "flow_transcribe", "flow_vertical"]);

function running(task: Task): boolean {
  // After a restart of the computer the same number may belong to another program.
  if (!task.pid || Date.parse(task.started) < Date.now() - uptime() * 1000) return false;
  try {
    process.kill(task.pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function readTask(id: string): Task | undefined {
  if (!TASK_ID.test(id)) return undefined;
  let task: Task;
  try {
    task = JSON.parse(readFileSync(fileOf(id), "utf8")) as Task;
  } catch {
    return undefined;
  }
  if (task.status !== "running" || running(task)) return task;
  return {
    ...task,
    status: "stopped",
    note: LOCAL.has(task.tool)
      ? `The program was closed in the middle of this. Nothing was spent and nothing changed in Flow: call ${task.tool} again.`
      : `The program was closed in the middle of this, so it may be half done. Look in Flow (flow_assets, flow_characters) before calling ${task.tool} again.`,
  };
}

// Every answer still on disk; the old ones are thrown away on the way.
export function keptTasks(): Task[] {
  let names: string[];
  try {
    names = readdirSync(DIR);
  } catch {
    return [];
  }
  const found: Task[] = [];
  for (const name of names) {
    try {
      if (Date.now() - statSync(join(DIR, name)).mtimeMs > KEEP_MS) rmSync(join(DIR, name), { force: true });
      else if (name.endsWith(".json")) {
        const task = readTask(name.slice(0, -5));
        if (task) found.push(task);
      }
    } catch {
      // Another process cleared it first.
    }
  }
  return found;
}
