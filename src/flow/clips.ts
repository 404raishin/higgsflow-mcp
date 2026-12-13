// Work on a clip Flow already has: edit, extend and continue.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import type { Job } from "../queue.js";
import { closeAgentPanel, restoreAgent, setAgentMode, setAgentSettings } from "./agent.js";
import { attachAsset, typePrompt } from "./composer.js";
import { downloadMedia, downloadTile } from "./downloads.js";
import {
  couldBe, cssEscape, FAILURE_TEXT, findAsset, type FlowAsset, hoverTile, lettersOnly, marksNow, newTiles, rememberTitle,
  renameTile, scrollToTop, tileOf, topMediaTile, topmost, VIDEO_TIMEOUT_MS, waitForNewMedia,
} from "./grid.js";
import { checkTab, ensureProjectGrid, jobPage, markSent, pause, readCredits, step, tabGone, titleFor } from "./page.js";

const EDIT_TIMEOUT_MS = 10 * 60_000;

// Flow names no price before an edit or a continuation, so the cap is held against what they have cost: an edit of a
// 4 s clip took 20 credits, and the longest usual continuation is 10 s at 720p, 3 credits a second.
const EDIT_CREDITS_PER_SECOND = 5;
const CONTINUE_CREDITS = 30;

function checkEstimate(job: Job, what: string, estimate: number, balance?: number): void {
  const { max_credits } = job.params;
  const short = balance !== undefined && balance < estimate;
  if (estimate <= max_credits && !short) return;
  job.quoted_credits = estimate;
  job.credits = 0;
  throw new Error(
    `${what} is likely to cost about ${estimate} credits (an estimate: Flow names no price beforehand), ` +
      (short ? `and only ${balance} are left. Nothing was generated.` : `above max_credits=${max_credits}. Nothing was generated. Raise max_credits if that is fine.`),
  );
}

// A video at rest loses its media id, so a new tile is remembered by its title before it is downloaded; of several with
// that title it is the newest.
const newHandle = async (page: Page, id: string): Promise<string> => {
  const title = await (await topMediaTile(page, id)).getAttribute("aria-label", { timeout: 5000 }).catch(() => null);
  return title ? `title:${title}` : id;
};

// Gives the finished clip the name of its file, as scenes get. Done after the download, and a failure changes nothing:
// the clip is paid for and saved by then. `result` is a new tile's handle (newHandle) or the clip that was worked on.
async function nameResult(page: Page, job: Job, result: string | FlowAsset): Promise<void> {
  const title = titleFor(job);
  try {
    step(job, "naming the clip in Flow");
    const isNew = typeof result === "string";
    if (isNew) await scrollToTop(page);
    const tile = isNew ? await topMediaTile(page, result) : await tileOf(page, await findAsset(page, result.name, "video"));
    if (!(await renameTile(page, tile, title))) return;
    if (!isNew) rememberTitle(result.name, title);
    job.note = [job.note, isNew ? `renamed in Flow to ${title}` : `"${result.name}" is now called ${title} in Flow`].filter(Boolean).join(" · ");
  } catch {
    // It keeps the name it has.
  } finally {
    job.progress = undefined;
  }
}

// The length the edit view shows ("Total duration: 00:04:00", minutes:seconds:frames), in seconds.
async function shownSeconds(page: Page): Promise<number | undefined> {
  const t = /Total duration:?\s*(\d+):(\d+):(\d+)/.exec(await page.locator("main").first().innerText())?.slice(1).map(Number);
  return t && t[0] * 60 + t[1] + (t[2] ? 1 : 0);
}

// Video-to-video edit in Flow's edit view ("make it sunset", "remove the cup"). Flow shows no quote here, so the
// cost is measured from the balance instead (a 4 s Omni clip cost 20 credits in September 2026, a 3 s one 9 in December).
// Since 2026-12-13 the edit is a new step in the clip's own History and the grid keeps one tile, whose download is the
// newest step; before that it was a new tile. Both are looked for.
export async function runEdit(job: Job): Promise<string[]> {
  const page = await jobPage(job);
  const s = job.params;
  const title = s.edit_asset!;

  await ensureProjectGrid(page);
  const balance = await readCredits(page).catch(() => undefined);
  // New tiles always appear at the top, so the "before" snapshot is taken there, ahead of the search: scrolling
  // back to the top after the scan would unmount the tile we are about to click (the grid is virtualised).
  const before = await marksNow(page);
  const found = await findAsset(page, title, "video");

  step(job, "opening edit view");
  const tile = await tileOf(page, found);
  await tile.scrollIntoViewIfNeeded();
  await tile.click();
  await page.waitForURL(/\/edit\//, { timeout: 20_000 });
  await pause(page, 2500);

  // A clip whose length cannot be read is taken for a short one, 4 s.
  try {
    checkEstimate(job, "This edit", ((await shownSeconds(page)) || 4) * EDIT_CREDITS_PER_SECOND, balance);
  } catch (err) {
    await page.getByRole("button", { name: "Back button to go to previous page" }).click().catch(() => {});
    throw err;
  }

  step(job, "submitting edit");
  // The steps are in the page even while the History panel is folded away.
  const steps = page.locator(".editor-history-container .history-step");
  const stepsBefore = await steps.count();
  const box = page.locator(".ProseMirror").last();
  await box.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  const prompt = s.prompt.replace(/\s*\n+\s*/g, " ").trim();
  await page.keyboard.type(prompt, { delay: 8 });
  await pause(page, 600);
  const start = page.getByRole("button", { name: "Start generation" });
  if (!(await start.isEnabled())) throw new Error("Flow did not accept the edit prompt (Start generation stayed disabled).");
  markSent(job, { before, count: 1, look: true });
  await start.click();
  step(job, "waiting for render");

  // Progress shows as "NN% <prompt>" inside the edit view and disappears when the edit is ready.
  const deadline = Date.now() + EDIT_TIMEOUT_MS;
  let seenProgress = false;
  for (;;) {
    await pause(page, 3000);
    checkTab();
    const text = (await page.locator("main").first().innerText()).replaceAll(prompt, "").replaceAll(found.name, "");
    const pct = text.match(/(\d+)%/)?.[0];
    job.progress = pct ?? (seenProgress ? "finishing render" : "waiting for render");
    if (pct) seenProgress = true;
    else if (seenProgress) break;
    const failure = text.split("\n").find((l) => FAILURE_TEXT.test(l));
    if (!pct && failure && Date.now() > deadline - EDIT_TIMEOUT_MS + 15_000) {
      job.sent = undefined;
      throw new Error(`Flow reported a failed edit: ${failure.slice(0, 300)}`);
    }
    if (Date.now() > deadline) throw new Error("Timed out waiting for Flow to finish the edit.");
  }
  job.progress = undefined;
  const inPlace = (await steps.count()) > stepsBefore;
  // A step that came without a picture is a failed edit: the tile would hand over the clip as it was.
  if (inPlace && !(await steps.last().locator("flow-video-tile img, flow-video-tile video").first().waitFor({ state: "attached", timeout: 15_000 }).then(() => true, () => false))) {
    const said = (await steps.last().innerText().catch(() => "")).replaceAll(prompt, "").split("\n").find((l) => FAILURE_TEXT.test(l));
    await page.getByRole("button", { name: "Back button to go to previous page" }).click().catch(() => {});
    if (said) job.sent = undefined;
    throw new Error(`Flow added no edited clip${said ? `: ${said.slice(0, 300)}` : "."} Check the clip's History in Flow before trying again.`);
  }

  await page.getByRole("button", { name: "Back button to go to previous page" }).click();
  await pause(page, 2500);
  await ensureProjectGrid(page);
  mkdirSync(s.output_dir, { recursive: true });
  const target = join(s.output_dir, s.file_stem);
  let saved: string[];
  if (inPlace) {
    const edited = await findAsset(page, found.name, "video");
    saved = await downloadTile(page, () => tileOf(page, edited), target, s.download_quality ?? "original", edited, job);
    await nameResult(page, job, edited);
  } else {
    const fresh = await waitForNewMedia(page, before, 1, 90_000, "video");
    const handle = await newHandle(page, fresh[0]);
    saved = await downloadMedia(page, fresh[0], target, s.download_quality, job);
    await nameResult(page, job, handle);
  }
  const after = await readCredits(page).catch(() => undefined);
  if (balance !== undefined && after !== undefined) job.credits = balance - after;
  return saved;
}

// Flow's Extend (mapped and run live 2026-11-24): in the clip's scene editor, the `Add clip` button after the timeline
// clip opens a menu with "Extend"; the prompt box becomes "What happens next?", and the `Settings trigger` opens an
// "Extend Length" slider (3-10, value = seconds) with a quote. Flow adds the new seconds to the SAME clip and the same
// grid tile (no new tile), so the finished file is that tile downloaded again: 3 s + 3 s came back as one 6.0 s clip
// with a seamless join. Escape with no menu open leaves the editor, so popovers are closed by clicking their trigger.
export async function runExtend(job: Job): Promise<string[]> {
  const page = await jobPage(job);
  const s = job.params;
  const title = s.extend_asset!;
  const seconds = s.duration ?? 8;

  await ensureProjectGrid(page);
  await closeAgentPanel(page);
  await setAgentMode(page, false);
  const found = await findAsset(page, title, "video");
  const tile = await tileOf(page, found);
  await tile.scrollIntoViewIfNeeded();
  await tile.click();
  await page.waitForURL(/\/edit\//, { timeout: 20_000 });
  await pause(page, 2500);

  const before = await shownSeconds(page);
  const leave = async () => {
    const exit = page.getByRole("button", { name: "Exit extend mode" });
    if (await exit.isVisible().catch(() => false)) await exit.click().catch(() => {});
    await page.getByRole("button", { name: "Back button to go to previous page" }).click().catch(() => {});
    await pause(page, 2000);
  };

  await page.getByRole("button", { name: "Add clip" }).last().click();
  await page.getByRole("menuitem", { name: /Extend/ }).click({ timeout: 8000 });
  const box = page.getByRole("textbox", { name: "What happens next?" });
  await box.waitFor({ state: "visible", timeout: 10_000 });

  // Length and quote. The slider's value is the length in seconds.
  const trigger = page.getByRole("button", { name: "Settings trigger" });
  await trigger.click();
  const slider = page.getByRole("slider", { name: "Extend Length" });
  await slider.waitFor({ state: "visible", timeout: 8000 });
  // One Escape closes this popover (checked live); with nothing open, Escape would leave the editor, so only then.
  const closePopover = async () => {
    if (!(await slider.isVisible().catch(() => false))) return;
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
    await page.keyboard.press("Escape");
    await slider.waitFor({ state: "hidden", timeout: 4000 }).catch(() => {});
  };
  const min = Number(await slider.getAttribute("min"));
  const max = Number(await slider.getAttribute("max"));
  if (seconds < min || seconds > max) {
    await closePopover();
    await leave();
    throw new Error(`Flow extends by ${min} to ${max} s at a time; ${seconds} s is outside that. Nothing was generated.`);
  }
  await slider.focus();
  await page.keyboard.press("Home");
  for (let i = 0; i < seconds - min; i++) await page.keyboard.press("ArrowRight");
  await pause(page, 500);
  const quote = await page.getByRole("link", { name: /^\d[\d,]*\s+credits?$/ }).first().innerText();
  const cost = Number(quote.match(/\d+/)?.[0] ?? NaN);
  const landed = Number(await slider.inputValue());
  await closePopover();
  await pause(page, 400);
  if (landed !== seconds) {
    await leave();
    throw new Error(`Flow's Extend Length slider did not land on ${seconds} s (it shows ${landed} s). Nothing was generated.`);
  }
  if (Number.isNaN(cost) || cost > s.max_credits) {
    if (!Number.isNaN(cost)) job.quoted_credits = cost;
    job.credits = 0;
    await leave();
    throw new Error(`Flow quotes ${quote} for this extension, above max_credits=${s.max_credits}. Nothing was generated. Raise max_credits or extend by fewer seconds.`);
  }
  job.credits = cost;

  await box.click();
  const prompt = s.prompt.replace(/\s*\n+\s*/g, " ").trim();
  await page.keyboard.type(prompt, { delay: 8 });
  await pause(page, 600);
  const start = page.getByRole("button", { name: "Start generation" });
  if (!(await start.isEnabled())) {
    await leave();
    throw new Error("Flow did not accept the extension prompt (Start generation stayed disabled). Nothing was generated.");
  }
  markSent(job, { before: [], count: 1, look: true });
  await start.click();

  // While it renders the timeline clip carries the class `is-extend-generating` and the view shows "NN%".
  const generating = page.locator(".timeline-contents .is-extend-generating");
  const deadline = Date.now() + EDIT_TIMEOUT_MS;
  let seen = false;
  for (;;) {
    await pause(page, 3000);
    checkTab();
    const busy = (await generating.count()) > 0;
    const text = (await page.locator("main").first().innerText()).replaceAll(prompt, "").replaceAll(found.name, "");
    const pct = text.match(/(\d+)%/)?.[0];
    job.progress = pct;
    if (busy || pct) seen = true;
    else if (seen) break;
    else if (Date.now() > deadline - EDIT_TIMEOUT_MS + 20_000) {
      const failure = text.split("\n").find((l) => FAILURE_TEXT.test(l));
      if (failure) job.sent = undefined;
      throw new Error(`Flow did not start the extension${failure ? `: ${failure.slice(0, 300)}` : "."} Check the clip in Flow before trying again.`);
    }
    if (Date.now() > deadline) throw new Error("Timed out waiting for Flow to finish the extension. Check the clip in Flow before trying again: it may still finish and be charged.");
  }
  job.progress = undefined;
  const after = await shownSeconds(page);
  if (before && after && after <= before) {
    const failure = (await page.locator("main").first().innerText()).split("\n").find((l) => FAILURE_TEXT.test(l));
    await page.getByRole("button", { name: "Back button to go to previous page" }).click().catch(() => {});
    if (failure) job.sent = undefined;
    throw new Error(`Flow finished but the clip did not get longer (still ${before} s)${failure ? `: ${failure.slice(0, 300)}` : ""}.`);
  }

  await page.getByRole("button", { name: "Back button to go to previous page" }).click();
  await pause(page, 2500);
  mkdirSync(s.output_dir, { recursive: true });
  await ensureProjectGrid(page);
  const longer = await findAsset(page, found.name, "video");
  const saved = await downloadTile(page, () => tileOf(page, longer), join(s.output_dir, s.file_stem), s.download_quality ?? "original", longer, job);
  await nameResult(page, job, longer);
  return saved;
}

// Hands a whole multi-scene script to Flow's own agent, which generates every image in parallel (seconds instead
// of one paced job per scene). Scenes the agent drops are asked for again, then re-run one by one as a last resort.
// Continues a clip from its own last frame WITH characters still attached - the combination the composer refuses.
// Flow's composer offers Frames OR Ingredients, never both, but agent mode does both, and this is the route the user
// demonstrated: save the clip's last frame, Animate that image (which switches Flow into agent mode by itself), then
// add the avatar or character as a second chip. Verified step by step against the live UI on 2026-09-20.
export async function runContinue(job: Job): Promise<string[]> {
  const page = await jobPage(job);
  const s = job.params;
  const balance = await readCredits(page).catch(() => undefined);
  checkEstimate(job, "This continuation", CONTINUE_CREDITS, balance);

  await ensureProjectGrid(page);
  const source = await findAsset(page, s.continue_from!, "video");

  try {
    // 1. Open the clip and park the playhead on its final frame, then let Flow save that frame as an image.
    step(job, "saving last frame");
    const tile = await tileOf(page, source);
    await hoverTile(page, tile);
    await tile.click();
    await page.waitForURL(/\/edit\//, { timeout: 20_000 });
    await pause(page, 3000);
    await page.getByRole("button", { name: "Skip to next clip" }).click({ timeout: 15_000 });
    await pause(page, 2000);
    await page.getByRole("button", { name: "Save frame" }).click({ timeout: 15_000 });
    await pause(page, 4000);

    step(job, "returning to project");
    const backBtn = page.getByRole("button", { name: "Back button to go to previous page" });
    if (await backBtn.isVisible().catch(() => false)) {
      await backBtn.click({ timeout: 10_000 }).catch(() => {});
      await page.waitForURL((u) => !/\/edit\//.test(u.pathname), { timeout: 15_000 }).catch(() => {});
    }
    await pause(page, 2000);
    await ensureProjectGrid(page);
    await scrollToTop(page);

    // 2. Animate the frame we just saved. Flow names it after the source and puts the newest copy at the top, and
    //    the click also flips Agent on, which is what lets a character ride along.
    step(job, "attaching frame");
    const frames = page.locator(`flow-grid-tile-container[aria-label="${cssEscape(`Saved frame from ${source.name}`)}"]`);
    await frames.first().waitFor({ state: "visible", timeout: 25_000 });
    const frame = await topmost(frames);
    await hoverTile(page, frame);
    await frame.getByRole("button", { name: "More options" }).click({ timeout: 10_000 });
    await pause(page, 1200);
    await page.getByRole("menuitem", { name: "Animate", exact: true }).click({ timeout: 10_000 });
    await pause(page, 3000);
    await setAgentMode(page, true);

    // 3. The second chip: an avatar ("Me") or any character. Only useful in likeness mode - Flow's first-frame tool
    //    (I2V) ignores extra references, and attaching one just makes the agent stop and ask which we meant.
    for (const name of s.continue_mode === "likeness" ? (s.attach ?? []) : []) {
      await attachAsset(page, page.getByRole("button", { name: "Add ingredients to the prompt box" }), name);
      await pause(page, 1200);
    }

    // 4. Agent mode asks for confirmation unless told not to, which would stall an unattended run.
    step(job, "configuring agent");
    await setAgentSettings(page, "Never", s.aspect_ratio ?? "16:9");
    // Agent mode treats both chips as ingredients and decides what to do with them. Attaching the saved frame is not
    // enough - without being told, the agent reads it as a style reference and stages a fresh shot. It has to be told
    // in words that the frame IS the opening frame. (Cost 15 credits to learn on 2026-09-20.)
    const cast = (s.attach ?? []).join(" and ");
    const exact = s.continue_mode !== "likeness";
    // Naming the tool settles it in one go. Flow offers first-frame animation (I2V), which continues an image exactly
    // but ignores other references, or reference-to-video (R2V), which honours a character but only approximates the
    // frame. Left unsaid, the agent stops mid-run and asks - which stalls an unattended job.
    const ask =
      (exact
        ? `Use I2V, Flow's first frame animation tool. The attached frame is the FIRST FRAME of this clip: begin exactly ` +
          `on it, with the same framing, lighting, colours, wardrobe and set, and continue from there with no cut, as an ` +
          `unbroken continuation of the shot it came from. Do not use any other reference.`
        : `Use R2V, reference-to-video, with the attached frame and ${cast || "the attached reference"} both as references, ` +
          `so the look and the person stay consistent through the clip. Open as close to the attached frame as you can.`) +
        ` ${s.prompt}`;
    step(job, "submitting prompt");
    await typePrompt(page, ask);
    const before = await marksNow(page);
    const lines = async () => (await page.locator("body").innerText()).split("\n").map((l) => l.trim());
    const old = new Set(await lines());
    step(job, "generating");
    markSent(job, { before, count: 1, look: true });
    await page.getByRole("button", { name: "Start generation" }).click({ timeout: 15_000 });

    // The agent sometimes still stops to ask which tool to use. Nobody is watching an unattended run, so answer it. Only
    // its own new words count: the request itself stays on the page and names both tools, and answering that was a
    // second, paid, request.
    for (let i = 0; i < 12; i++) {
      await pause(page, 5000);
      checkTab();
      if ((await newTiles(page, before))?.tiles.some((t) => couldBe(t, "video"))) break;
      const said = (await lines()).filter((l) => l && !old.has(l) && !lettersOnly(ask).includes(lettersOnly(l))).join(" ");
      if (/\d{1,3}%/.test(said)) break;
      if (!/Would you like to|which you prefer/i.test(said)) continue;
      job.progress = "answering the agent's question";
      await typePrompt(
        page,
        exact
          ? "Use I2V, first frame animation. Start exactly on that frame and continue from it with no cut. Do not use the other reference."
          : "Use R2V, reference-to-video, using both attached references so the person stays consistent.",
      );
      await page.keyboard.press("Enter");
      await pause(page, 6000);
      break;
    }

    const fresh = await waitForNewMedia(page, before, 1, VIDEO_TIMEOUT_MS, "video", job);
    job.progress = undefined;
    mkdirSync(s.output_dir, { recursive: true });
    const handle = await newHandle(page, fresh[0]);
    const saved = await downloadMedia(page, fresh[0], join(s.output_dir, s.file_stem), s.download_quality, job);
    await nameResult(page, job, handle);
    const after = await readCredits(page).catch(() => undefined);
    if (balance !== undefined && after !== undefined) job.credits = balance - after;
    return saved;
  } finally {
    // On a tab that is gone, or showing something else by now, there is nothing to put back; runJob does it on the new one.
    if (!tabGone()) await restoreAgent(page);
  }
}
