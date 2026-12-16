// Flow's characters: listing, creating and redrawing them, and their portraits on disk.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { HOME_DIR, inEnglish, OUTPUT_ROOT } from "../chrome.js";
import { cleanError } from "../errors.js";
import { freeName, safeName } from "../files.js";
import type { Job } from "../queue.js";
import { isDailyLimitError, markNb3Exhausted, NB21_LABEL, recordImageUsage, shouldFallBack } from "../usage.js";
import { ASSET_PREFIX, optionByName, pickModel } from "./composer.js";
import { downloadsNow, extensionOf, useOwnDownloadDir, waitForDownloadedFile } from "./downloads.js";
import { runGeneration } from "./generate.js";
import { FAILURE_TEXT, hoverTile, scrollToTop } from "./grid.js";
import { dismissOverlays, ensureProjectGrid, openProjectNav, pause, projectPage, showAllMedia } from "./page.js";

// A character tile's text without the Material icon names Flow renders in it ("Pip accessibility_new").
const characterName = (text: string) => text.replace(/\b(accessibility_new|person|movie|image|videocam|mic)\b/g, "").replace(/\s+/g, " ").trim();

// Characters live in their own left-nav section. With none yet, Flow shows a template chooser instead, so only
// entries that actually carry a character thumbnail count.
export async function listCharacters(): Promise<string[]> {
  const page = await projectPage();
  await dismissOverlays(page);
  await openProjectNav(page, "Characters");
  await pause(page, 2500);
  const names = await page.evaluate(() =>
    [...document.querySelectorAll("flow-character-tile")].map((t) => (t as HTMLElement).innerText.replace(/\s+/g, " ").trim()).filter(Boolean),
  );
  await ensureProjectGrid(page).catch(() => {});
  // "Me" is the user's own avatar.
  return [...new Set(names.map(characterName))].filter((n) => n && n !== "Me");
}

// A run that stopped half-way leaves Flow inside a character's editor, where the project navigation is gone. Done keeps
// whatever is on screen - leaving any other way could drop a finished edit - and then the grid is put back.
async function leaveCharacterEditor(page: Page): Promise<void> {
  if (/\/character(\/|$)/.test(new URL(page.url()).pathname)) {
    await page.getByRole("button", { name: /^Done( editing)?$/ }).first().click({ timeout: 5000 }).catch(() => {});
    await page.waitForURL((u) => !/\/character/.test(u.pathname), { timeout: 10_000 }).catch(() => {});
  }
  await ensureProjectGrid(page).catch(() => {});
}

// The portrait's own toolbar (Download image, Delete image) sits invisible with pointer events off until a real pointer
// moves over the picture - the same rule as grid tiles - so a plain click lands on the image and times out. That, plus
// Playwright's download event, is why an edit that worked never reached disk (2026-10-02). Point at the picture, then
// download through the same watched folders as every other file.
// Characters created via `describe` render with alt="Generated character image", while characters created from an
// uploaded/project image may not carry that exact alt text. Fall back to the largest visible portrait <img> in main.
async function findPortraitImage(page: Page): Promise<Locator> {
  const generated = page.getByRole("img", { name: "Generated character image" }).first();
  if (await generated.isVisible().catch(() => false)) return generated;
  const fallback = page.locator('main img[src]:not([alt=""]) , main img[src*="googleusercontent"], main img[src^="blob:"], main img[src^="data:"]');
  const count = await fallback.count();
  let bestIndex = -1;
  let bestArea = 0;
  for (let i = 0; i < Math.min(count, 20); i++) {
    const box = await fallback.nth(i).boundingBox().catch(() => null);
    if (box && box.width >= 100 && box.height >= 100 && box.width * box.height > bestArea) {
      bestArea = box.width * box.height;
      bestIndex = i;
    }
  }
  if (bestIndex >= 0) return fallback.nth(bestIndex);
  return generated;
}

async function savePortrait(page: Page, name: string): Promise<string> {
  await useOwnDownloadDir(page);
  mkdirSync(CAST_DIR, { recursive: true });
  const picture = await findPortraitImage(page);
  const button = page.getByRole("button", { name: "Download image", exact: true });
  const before = downloadsNow();
  let pressed = false;
  for (let attempt = 0; attempt < 3 && !pressed; attempt++) {
    await hoverTile(page, picture);
    pressed = await button.click({ timeout: 4000 }).then(
      () => true,
      () => false,
    );
  }
  if (!pressed) throw new Error("Flow never showed the portrait's Download image button");
  const file = await waitForDownloadedFile(page, before, 90_000);
  return asPortrait(file, name);
}

const CAST_DIR = join(OUTPUT_ROOT, "_cast");

// The newest portrait carries the character's name; the one before it, maybe of a namesake in another project, stays.
function asPortrait(made: string, name: string): string {
  const portrait = join(CAST_DIR, `${safeName(name)}${extensionOf(made)}`);
  // Any picture type, or a .jpeg kept by an older version would still be found first under this name.
  for (const ext of [".jpg", ".jpeg", ".png", ".webp"]) {
    const old = join(CAST_DIR, `${safeName(name)}${ext}`);
    if (old !== made && existsSync(old)) renameSync(old, freeName(old));
  }
  if (made === portrait) return portrait;
  renameSync(made, portrait);
  return portrait;
}

// Opens an existing character and restyles its portrait in place (Nano Banana, free) instead of making a new one.
// Without a change it only saves the character's current portrait: for a look changed by hand in Flow, or an edit whose
// portrait never reached disk.
export async function editCharacter(name: string, change?: string, job?: Job, model?: string): Promise<{ name: string; portrait?: string; note?: string }> {
  const page = await projectPage();
  await leaveCharacterEditor(page);
  await dismissOverlays(page);
  await openProjectNav(page, "Characters");
  await pause(page, 2500);

  const cards = page.locator("flow-character-tile");
  const index = (await cards.allInnerTexts()).findIndex((text) => characterName(text).toLowerCase() === name.trim().toLowerCase());
  const card = cards.nth(index);
  if (index < 0) throw new Error(`No character called "${name}". Use flow_characters to list them.`);
  await card.scrollIntoViewIfNeeded();
  await card.click();
  await page.waitForURL(/\/character\/[0-9a-f-]{36}/, { timeout: 20_000 });
  await pause(page, 2000);

  let fallbackNote: string | undefined;
  let activeModel = model;
  try {
    if (change) {
      // The editor has no Settings trigger: "Select model family" sits in its own prompt bar (mapped 2026-12-13).
      const chooseModel = async (wanted: string): Promise<boolean> =>
        (await page.getByRole("button", { name: "Select model family" }).isVisible().catch(() => false)) &&
        (await pickModel(page, wanted).then(() => true, () => false));
      // A redraw that failed leaves NO portrait chosen (its place holds "Failed", and the tab says "Create portrait"), and
      // picking one from the History does nothing then. Asked again like that, Flow drew a stranger from the words alone
      // (2026-12-13). Loading the page again drops the failed step, but chooses the FIRST portrait of the History, not the
      // newest, so the one chosen now is picked again by its id.
      const missing = page.getByRole("button", { name: "Create portrait" });
      const portraits = page.locator(".history-step");
      const chosen = await portraits.locator("flow-tile-container.selected img[data-media-id]").first().getAttribute("data-media-id", { timeout: 3000 }).catch(() => null);
      const bringBack = async (): Promise<void> => {
        await page.reload();
        await page.getByRole("img", { name: "Generated character image" }).first().waitFor({ state: "visible", timeout: 20_000 }).catch(() => {});
        await pause(page, 1500);
        if (!chosen) return;
        const wanted = `flow-tile-container.selected img[data-media-id="${chosen}"]`;
        if (await portraits.locator(wanted).count()) return;
        await portraits.locator(`img[data-media-id="${chosen}"]`).first().click({ timeout: 8000 });
        await portraits.locator(wanted).first().waitFor({ state: "attached", timeout: 8000 });
        await pause(page, 800);
      };
      const attemptRedraw = async (): Promise<void> => {
        if (await missing.isVisible().catch(() => false)) throw new Error(`Flow shows no portrait of ${name} to change. Nothing was drawn; open the character in Flow and choose a portrait from its History.`);
        const portraitImg = await findPortraitImage(page);
        const before = await portraitImg.getAttribute("src").catch(() => null);

        const box = page.locator(".ProseMirror").last();
        await box.click();
        await page.keyboard.press("ControlOrMeta+a");
        // Delete leaves a full selection standing in this editor; Backspace clears it (mapped 2026-10-02).
        await page.keyboard.press("Backspace");
        // The character editor always draws a wide 16:9 picture (1376x768), whatever shape the portrait was. Told only "make
        // his coat red", it filled the frame with three Pips side by side (2026-10-02), so every edit pins a single figure.
        const told = `${change.replace(/\s*\n+\s*/g, " ").trim().replace(/[.\s]*$/, ".")} Exactly one ${name} in the picture: never add copies of ${name} or extra poses side by side.`;
        await page.keyboard.type(told, { delay: 8 });
        await pause(page, 600);
        const start = page.getByRole("button", { name: "Start generation" });
        if (!(await start.isEnabled())) throw new Error("Flow did not accept the change (Start generation stayed disabled).");
        await start.click();

        const deadline = Date.now() + 4 * 60_000;
        // The first look waits three seconds as before (a notice of an earlier try may still be fading); after that the
        // page is only read, so once a second is enough to see the new portrait.
        for (let look = 0; ; look++) {
          await pause(page, look ? 1000 : 3000);
          // A refusal takes the picture away: without a limit of its own, this waited 30 s for it each time round.
          const now = await portraitImg.getAttribute("src", { timeout: 1000 }).catch(() => null);
          const mainText = (await page.locator("main").first().innerText().catch(() => "")).replaceAll(told, "");
          const toastText = (await page.locator('[role="alert"], .mat-mdc-snack-bar-label, .cdk-overlay-container').allInnerTexts().catch(() => [])).join("\n");
          const combined = `${mainText}\n${toastText}`;
          const pct = mainText.match(/\d+%/)?.[0];
          if (job) job.progress = pct ?? "redrawing character";
          if (now && now !== before && !pct) break;
          if (!pct) {
            const limitLine = combined.split("\n").map((l) => l.trim()).find((l) => isDailyLimitError(l));
            if (limitLine) throw new Error(limitLine.slice(0, 300));
            const failLine = toastText.split("\n").map((l) => l.trim()).find((l) => FAILURE_TEXT.test(l));
            if (failLine) throw new Error(`Flow reported an error redrawing ${name}: ${failLine.slice(0, 300)}`);
          }
          if (Date.now() > deadline) throw new Error("Timed out waiting for Flow to redraw the character.");
        }
        if (job) job.progress = undefined;
      };

      if (activeModel && !(await chooseModel(activeModel))) {
        fallbackNote = `Flow's character editor offered no way to choose ${activeModel}, so it drew with the model already set there.`;
        activeModel = undefined;
      }
      try {
        await attemptRedraw();
      } catch (err) {
        if (!shouldFallBack(activeModel, cleanError(err))) throw err;
        markNb3Exhausted();
        if (await missing.isVisible().catch(() => false)) await bringBack();
        // Without the other model a second try would only meet the same limit.
        if (!(await chooseModel(NB21_LABEL))) throw err;
        activeModel = NB21_LABEL;
        fallbackNote = `Fell back from Nano Banana 3 to ${NB21_LABEL} (daily limit reached).`;
        await attemptRedraw();
      }
      recordImageUsage(activeModel, 1);
    }

    // From here on the edit is done in Flow. A failed download must never throw that away, so it becomes a note instead.
    let portrait: string | undefined;
    let saveNote: string | undefined;
    try {
      portrait = await savePortrait(page, name);
    } catch (err) {
      const reason = cleanError(err);
      saveNote = change
        ? `${name} was changed in Flow, but the new portrait could not be saved (${reason}). Call flow_character_edit with just the name to save it.`
        : `The portrait could not be saved (${reason}).`;
    }
    const note = [fallbackNote, saveNote].filter(Boolean).join(" · ") || undefined;
    return { name, portrait, note };
  } finally {
    if (job) job.progress = undefined;
    await leaveCharacterEditor(page).catch(() => {});
    const clear = page.getByRole("button", { name: "Clear prompt" });
    if (await clear.isVisible().catch(() => false)) await clear.click().catch(() => {});
  }
}

export interface CharacterParams {
  name: string;
  image?: string;
  describe?: string;
  aspect_ratio?: string;
  model?: string;
  personality?: string;
  voice?: string;
}

// Creates a reusable Flow character from an image (local file, or "asset:<title>" already in the project).
// Afterwards it can be attached to any scene as reference "asset:<character name>".
// What each character looks like, so scenes can hold Flow to the same design instead of letting it redraw.
// Kept on disk so a restarted server still knows the cast.
const LOOKS_FILE = join(HOME_DIR, "characters.json");
const loadLooks = (): Record<string, string> => {
  try {
    return JSON.parse(readFileSync(LOOKS_FILE, "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
};
export const characterLook = (name: string): string | undefined => loadLooks()[name.toLowerCase()];
export function forgetCharacter(name: string): void {
  const all = loadLooks();
  if (!(name.toLowerCase() in all)) return;
  delete all[name.toLowerCase()];
  writeFileSync(LOOKS_FILE, JSON.stringify(all, null, 2));
}
export function rememberCharacter(name: string, look: string): void {
  const all = { ...loadLooks(), [name.toLowerCase()]: look.trim() };
  mkdirSync(HOME_DIR, { recursive: true });
  writeFileSync(LOOKS_FILE, JSON.stringify(all, null, 2));
}

export async function createCharacter(c: CharacterParams, job?: Job): Promise<{ name: string; url: string; portrait?: string; note?: string }> {
  const page = await projectPage();
  // A description generates the portrait first (free image), then the character is built from that picture.
  let portrait: string | undefined;
  let portraitNote: string | undefined;
  if (!c.image) {
    if (!c.describe) throw new Error("Pass either an image or a description for the character.");
    if (job) job.progress = "drawing the character";
    const tempJob = {
      ...(job ?? ({ id: "char", status: "running", files: [], attempts: 1, createdAt: "" } as unknown as Job)),
      files: [],
      note: undefined as string | undefined,
      params: {
        prompt: c.describe,
        type: "image" as const,
        model: c.model,
        max_credits: 0,
        aspect_ratio: (c.aspect_ratio as "3:4") ?? "3:4",
        output_dir: CAST_DIR,
        file_stem: safeName(c.name),
      },
    } as Job;
    const made = await runGeneration(tempJob);
    portraitNote = tempJob.note;
    portrait = asPortrait(made[0], c.name);
    c = { ...c, image: portrait };
  }
  const image = c.image!;
  const projectUrl = page.url();
  await dismissOverlays(page);
  await scrollToTop(page);

  await openProjectNav(page, "Characters");
  await pause(page, 1500);
  // With no characters yet Flow jumps straight to the creation page.
  const create = page.getByRole("button", { name: "New character" });
  if (await create.isVisible().catch(() => false)) await create.click();
  await page.waitForURL(/\/character$/, { timeout: 15_000 });

  if (image.startsWith(ASSET_PREFIX)) {
    const title = image.slice(ASSET_PREFIX.length).trim();
    await page.getByRole("button", { name: "Add from project", exact: true }).click();
    const list = page.getByRole("listbox", { name: "Asset list" });
    await list.waitFor({ state: "visible", timeout: 10_000 });
    let option = await optionByName(list, title);
    if (!option) {
      await page.getByRole("tab", { name: "Uploads" }).click();
      await pause(page, 1000);
      option = await optionByName(list, title);
    }
    if (!option) {
      await page.keyboard.press("Escape");
      throw new Error(`No image titled "${title}" in the Flow project. Use flow_assets to list titles.`);
    }
    await option.click();
    await page.getByRole("button", { name: "Add media", exact: true }).click();
  } else {
    if (!existsSync(image)) throw new Error(`File not found: ${image}`);
    const chooser = page.waitForEvent("filechooser", { timeout: 10_000 });
    await page.getByRole("button", { name: "Upload", exact: true }).click();
    await (await chooser).setFiles(image);
  }
  await page.waitForURL(/\/character\/[0-9a-f-]{36}/, { timeout: 90_000 });
  const url = page.url();

  const name = page.getByRole("textbox", { name: "Character name" });
  await name.waitFor({ state: "visible", timeout: 15_000 });
  await name.fill(c.name);
  await name.press("Enter");
  if (c.personality) await page.getByRole("textbox", { name: "Character personality" }).fill(c.personality);

  if (c.voice) {
    await page.getByRole("button", { name: "Select a voice" }).click();
    const voices = page.getByRole("listbox", { name: "Asset list" });
    await voices.waitFor({ state: "visible", timeout: 10_000 });
    const option = await optionByName(voices, c.voice);
    if (!option) {
      const available = (await voices.getByRole("option").allInnerTexts()).map((t) => t.split("\n").filter((l) => l && l !== "voice_selection").join(" - "));
      await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
      throw new Error(`Voice "${c.voice}" not found. Character was created without a voice. Available: ${available.join("; ")}`);
    }
    await option.click();
    // "Customize performance" would turn this into generating a new voice (preview + save); stock voices only.
    await page.getByRole("button", { name: "Add to character", exact: true }).click();
    await pause(page, 1000);
  }

  // Flow labels this "Done editing" or just "Done" depending on the panel state.
  await page.getByRole("button", { name: /^Done( editing)?$/ }).first().click();
  await page.waitForURL((u) => !/\/character/.test(u.pathname), { timeout: 15_000 }).catch(() => page.goto(inEnglish(projectUrl)));
  await pause(page, 1000);
  // Flow drops the new character into the composer; leave the composer empty for the next job.
  const clear = page.getByRole("button", { name: "Clear prompt" });
  if (await clear.isVisible().catch(() => false)) await clear.click();
  await showAllMedia(page);
  if (c.describe) rememberCharacter(c.name, c.describe);
  return { name: c.name, url, portrait, ...(portraitNote ? { note: portraitNote } : {}) };
}
