// One image or video from the prompt box, and finding its result again after an interruption.
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { Page } from "playwright-core";
import { inEnglish, projectRoot } from "../chrome.js";
import { cleanError } from "../errors.js";
import type { Job } from "../queue.js";
import { markNb3Exhausted, NB21_LABEL, recordImageUsage, shouldFallBack } from "../usage.js";
import { closeAgentPanel, setAgentMode } from "./agent.js";
import { applySettings, attachAsset, clearPrompt, typePrompt, uploadAsset } from "./composer.js";
import { downloadMedia } from "./downloads.js";
import {
  type FlowAsset, IMAGE_TIMEOUT_MS, lettersOnly, marksNow, type MediaKind, newTiles, promptOf, renameTile, scanGrid,
  scrollToTop, topMediaTile, topTiles, VIDEO_TIMEOUT_MS, waitForNewMedia,
} from "./grid.js";
import { checkTab, ensureProjectGrid, escapeRe, jobPage, markSent, pause, step, titleFor } from "./page.js";

// Drives one generation in the Flow tab and returns the downloaded file paths.
export async function runGeneration(job: Job): Promise<string[]> {
  const page = await jobPage(job);
  const s = job.params;

  await ensureProjectGrid(page);
  await closeAgentPanel(page);
  await setAgentMode(page, false);
  const clear = page.getByRole("button", { name: "Clear prompt" });
  if (await clear.isVisible().catch(() => false)) await clear.click();

  const quoted = await applySettings(page, job);
  if (quoted > s.max_credits) {
    job.quoted_credits = quoted;
    job.credits = 0;
    throw new Error(
      `Flow quotes ${quoted} credits for this scene, above max_credits=${s.max_credits}. Nothing was generated. Raise max_credits or pick a cheaper model/duration/variants.`,
    );
  }
  job.credits = quoted;

  if (s.first_frame) {
    await attachAsset(page, page.getByRole("button", { name: "Start", exact: true }), await uploadAsset(page, job, s.first_frame, "start"));
  }
  if (s.last_frame) {
    await attachAsset(page, page.getByRole("button", { name: "End", exact: true }), await uploadAsset(page, job, s.last_frame, "end"));
  }
  // Flow's composer offers Frames OR Ingredients, never both: a clip with first/last frames cannot also carry
  // reference images. The frames already pin the look, so the references are dropped and the job says so.
  const framesMode = s.type === "video" && Boolean(s.first_frame || s.last_frame);
  if (framesMode && s.reference_images?.length) {
    job.note = [job.note, `first/last frames were set, so ${s.reference_images.length} reference image(s) were skipped — Flow allows one or the other.`]
      .filter(Boolean)
      .join(" · ");
    s.reference_images = [];
  }
  for (const [i, ref] of (s.reference_images ?? []).entries()) {
    const name = await uploadAsset(page, job, ref, `ref${i + 1}`);
    await attachAsset(page, page.getByRole("button", { name: "Add ingredients to the prompt box" }), name);
  }
  const wanted = (s.reference_images ?? []).length;
  if (wanted) {
    const attached = await page.getByRole("button", { name: "Ingredient" }).count();
    if (attached < wanted) throw new Error(`Only ${attached} of ${wanted} reference image(s) attached in Flow; nothing was generated.`);
  }

  await typePrompt(page, s.prompt);
  const start = page.getByRole("button", { name: "Start generation" });
  if (!(await start.isEnabled())) throw new Error("Flow's Start generation button is disabled; the prompt or inputs were not accepted.");
  await scrollToTop(page);
  const before = await marksNow(page);
  const variants = s.variants ?? 1;
  markSent(job, { before, count: variants });
  await start.click();

  try {
    const fresh = await waitForNewMedia(page, before, variants, s.type === "image" ? IMAGE_TIMEOUT_MS : VIDEO_TIMEOUT_MS, s.type, job, s.prompt);
    job.progress = undefined;
    const saved = await saveResults(page, job, fresh);
    if (s.type === "image") recordImageUsage(s.model, saved.length, s.image_resolution);
    return saved;
  } catch (err) {
    const msg = cleanError(err);
    if (s.type === "image" && shouldFallBack(s.model, msg)) {
      job.sent = undefined;
      stepDown(job);
      return runGeneration(job);
    }
    throw err;
  }
}

async function saveResults(page: Page, job: Job, fresh: string[]): Promise<string[]> {
  const s = job.params;
  mkdirSync(s.output_dir, { recursive: true });
  const files: string[] = [];
  for (const [i, id] of fresh.entries()) {
    const label = fresh.length > 1 ? `${s.file_stem}-v${i + 1}` : s.file_stem;
    // Flow names clips itself and reuses those names, so two takes of one scene come back identically titled and
    // neither can be found by name afterwards. Renaming each finished tile to the scene's own file stem makes every
    // later lookup - download, continue, assemble - unambiguous. Best effort: a failed rename must not lose the clip.
    const newTitle = titleFor(job, label);
    // Found again after an interruption, it can carry its new name already.
    const renamed = id === `title:${newTitle}` || (await renameTile(page, await topMediaTile(page, id), newTitle).catch(() => false));
    if (renamed && !job.note?.includes(newTitle)) job.note = [job.note, `renamed in Flow to ${newTitle}`].filter(Boolean).join(" · ");
    await pause(page, 800);
    const stem = join(s.output_dir, label);
    // A video at rest has no media id, so it is tracked by its title - which the rename just changed. Looking for the
    // old title failed every such download after 30 s ("locator.waitFor: Timeout 30000ms exceeded ... aria-label=
    // <the prompt>", reported by a user, 2026-10-15) while the clip sat finished and renamed in Flow.
    const handle = renamed && id.startsWith("title:") ? `title:${newTitle}` : id;
    files.push(...(await downloadMedia(page, handle, stem, s.download_quality, job)));
    await pause(page, 1500);
  }
  return files;
}

// A Flow page that was opened after a generation started neither shows it rendering nor adds it when it is finished: the
// picture was there only after another load (2026-12-12, live). So whoever waits on a reopened page loads it again now
// and then, and an unchanged grid means nothing until it has been loaded for a good while.
export const RELOAD_MS = 15_000;
export const quietMs = (kind: MediaKind) => (kind === "image" ? 2.5 : 8) * 60_000;

export async function reloadGrid(page: Page): Promise<void> {
  await page.goto(inEnglish(projectRoot(page.url())!), { waitUntil: "domcontentloaded" });
  await pause(page, 3000);
  await ensureProjectGrid(page);
}

// Finds and saves the result of a generation that was already sent to Flow, without sending it again. Other scenes may
// have been made since, so a tile counts only when it carries this scene's own name or exactly this scene's prompt.
export async function collectSent(job: Job): Promise<string[]> {
  const page = await jobPage(job);
  const s = job.params;
  const { before, count } = job.sent!;
  const kind: MediaKind = s.type === "image" ? "image" : "video";
  step(job, "looking in Flow for the result of this scene");
  await ensureProjectGrid(page);
  await closeAgentPanel(page);
  const mine = new RegExp(`^${escapeRe(titleFor(job))}(-v\\d+)?$`);
  // Named by this tool after another scene of the same project.
  const named = new RegExp(`^${escapeRe(basename(s.output_dir))}-[a-z]+-\\d+(-v\\d+)?$`);
  const checked = new Map<string, boolean>();
  const known = (a: FlowAsset) => before.includes(a.id ?? "") || before.includes(`title:${a.name}`);
  let quietSince = Date.now();
  const giveUp = Date.now() + 4 * quietMs(kind);
  for (;;) {
    checkTab();
    // Everything above the first tile that was there before; the grid lists the newest first.
    const above = (await newTiles(page, before))?.tiles.filter((t) => t.failed === undefined).map((t) => ({ name: t.label, kind: t.kind as FlowAsset["kind"], id: t.id }));
    const seen: FlowAsset[] = above ?? (await scanGrid(page, (assets) => assets.some(known)));
    const first = above ? -1 : seen.findIndex(known);
    const others: string[] = [];
    for (const a of first < 0 ? seen : seen.slice(0, first)) {
      const id = a.id ?? `title:${a.name}`;
      if (a.kind !== kind || a.name.startsWith("fm-") || checked.get(id)) continue;
      if (mine.test(a.name)) {
        checked.set(id, true);
        continue;
      }
      if (named.test(a.name)) continue;
      others.push(a.name || id);
      if (checked.has(id)) continue;
      if (!above) await scanGrid(page, (assets) => assets.some((x) => x.id === a.id && x.name === a.name));
      if (!(await topTiles(page)).some((t) => t.id === id && !t.busy)) continue;
      const prompt = lettersOnly(await promptOf(page, id).catch(() => ""));
      if (prompt) checked.set(id, prompt === lettersOnly(s.prompt));
      await clearPrompt(page);
    }
    const found = [...checked].filter(([, yes]) => yes).map(([id]) => id);
    await scrollToTop(page);
    const rendering = (await topTiles(page)).some((t) => t.percent);
    if (rendering) quietSince = Date.now();
    if (found.length >= count || (found.length && !rendering && Date.now() - quietSince > 15_000)) return saveResults(page, job, found.slice(0, count));
    if (Date.now() - quietSince > quietMs(kind) || Date.now() > giveUp) {
      // Not knowing is not the same as "never made": the job stays marked, so a retry looks again and pays nothing.
      if (others.length)
        throw new Error(
          `This scene had been sent to Flow before the interruption. Flow shows new ${kind}(s) since then (${others.slice(0, 5).join(", ")}), but none could be matched to it for certain. ` +
            "Look at them in flow_assets: flow_download fetches the right one without paying again. Only if none is this scene, ask for it again with flow_generate.",
        );
      // An image is free, so a retry may simply make it. A clip costs credits: it stays marked, and the user decides.
      if (kind === "image") job.sent = undefined;
      throw new Error(
        "This scene had been sent to Flow before the interruption, but Flow still shows no result for it. It was not sent again. " +
          (kind === "image" ? "flow_retry makes it." : "Check flow_assets later (flow_retry looks again too, without paying); only if it never appears, ask for it again with flow_generate."),
      );
    }
    await pause(page, RELOAD_MS);
    checkTab();
    await reloadGrid(page);
  }
}

// The rest of this batch is drawn by Nano Banana 2.1.
export function stepDown(job: Job): void {
  markNb3Exhausted();
  job.params.model = NB21_LABEL;
  job.note = [job.note, `Fell back from Nano Banana 3 to ${NB21_LABEL} (daily limit reached).`].filter(Boolean).join(" · ");
}
