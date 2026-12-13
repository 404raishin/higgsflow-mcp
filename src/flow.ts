// Everything the rest of the app may use of the Flow driver. The driver itself lives in src/flow/.
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { markSilent, silentFrom } from "./files.js";
import { restoreAgent, runAgentBatch, UNATTENDED } from "./flow/agent.js";
import { runContinue, runEdit, runExtend } from "./flow/clips.js";
import { collectSent, runGeneration } from "./flow/generate.js";
import { currentTitle } from "./flow/grid.js";
import { forgetTab, jobPage, step, tabGone } from "./flow/page.js";
import { probe } from "./media.js";
import type { Job } from "./queue.js";

export { characterLook, type CharacterParams, createCharacter, editCharacter, forgetCharacter, listCharacters, rememberCharacter } from "./flow/characters.js";
export { downloadCollection, listCollection } from "./flow/collections.js";
export { CLASSIC_ASPECTS, IMAGE_ASPECTS, stageCopy } from "./flow/composer.js";
export { downloadAsset, type DownloadQuality } from "./flow/downloads.js";
export { currentTitle, type FlowAsset, listAssets, trashAsset } from "./flow/grid.js";
export { createProject, type FlowState, getFlowState } from "./flow/page.js";

const LOOK =
  "Flow had already been asked for this when it was interrupted, so it may be finished and charged. Look at flow_assets: flow_download fetches it " +
  "without paying again (an extension is in the original clip). This job does not run again by itself; call the tool again only if Flow has nothing.";

// Notes which of the saved clips are to be silent in a film. An extension asked for silence in its new seconds only, so
// what came before keeps its sound, unless that was silent already.
async function noteSilence(job: Job, source: string | undefined, files: string[]): Promise<void> {
  const p = job.params;
  if (!p.silent) return;
  for (const file of files) {
    try {
      const before = source && existsSync(source) ? silentFrom(source) : undefined;
      markSilent(file, p.extend_asset ? before ?? Math.max(0, (await probe(file)).picture - (p.duration ?? 8)) : 0);
    } catch {
      // Without the note the clip keeps its sound in a film.
    }
  }
}

// The file of the clip an extension starts from, when it has the name this tool gave it.
function sourceFile(job: Job): string | undefined {
  const { extend_asset, output_dir } = job.params;
  const title = extend_asset && currentTitle(extend_asset);
  const prefix = `${basename(output_dir)}-`;
  return title && title.startsWith(prefix) ? join(output_dir, `${title.slice(prefix.length)}.mp4`) : undefined;
}

// Runs a job, and carries on when the tab disappears: from the start when nothing had been sent to Flow yet, and by
// looking for the result in Flow when it had.
export async function runJob(job: Job): Promise<string[]> {
  const p = job.params;
  const run = p.continue_from ? runContinue : p.agent_scenes ? runAgentBatch : p.edit_asset ? runEdit : p.extend_asset ? runExtend : runGeneration;
  if (existsSync(UNATTENDED)) await jobPage(job).then(restoreAgent).catch(() => {});
  // Read now: the extension renames the clip.
  const source = sourceFile(job);
  for (let lost = 0; ; ) {
    forgetTab();
    if (job.sent?.look) throw new Error(LOOK);
    try {
      const files = await (job.sent && run === runGeneration ? collectSent(job) : run(job));
      job.sent = undefined;
      await noteSilence(job, source, files);
      return files;
    } catch (err) {
      if (!tabGone()) throw err;
      if (++lost > 3) throw new Error(`The Flow tab kept being closed or taken to another address, so this stopped. ${job.sent ? "flow_retry looks for the result in Flow and does not pay again." : "Nothing was sent to Flow; flow_retry starts it again."}`);
      job.resumed = true;
      const note = "the Flow tab was closed or moved during this job and opened again";
      if (!job.note?.includes(note)) job.note = [job.note, note].filter(Boolean).join(" · ");
      step(job, "the Flow tab was closed or moved, opening it again");
      // Closing the last window ends Chrome, which needs a moment before it can be started again.
      await new Promise((r) => setTimeout(r, 4000));
      if (job.sent?.look) await jobPage(job).then(restoreAgent).catch(() => {});
    }
  }
}
