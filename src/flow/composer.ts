// The prompt box: its settings (model, aspect ratio, length, outputs), ingredients, uploads and typing.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import type { Locator, Page } from "playwright-core";
import type { Job, SceneParams } from "../queue.js";
import { normalizeModelName } from "../usage.js";
import { cssEscape, scrollToTop } from "./grid.js";
import { OUTPUT_ROOT } from "../chrome.js";
import { clearBackdrops, pause } from "./page.js";

export const settingsTrigger = (page: Page) => page.getByRole("button", { name: "Settings trigger" });

export async function clearPrompt(page: Page): Promise<void> {
  const clear = page.getByRole("button", { name: "Clear prompt" });
  if (await clear.isVisible().catch(() => false)) await clear.click().catch(() => {});
}

async function openSettings(page: Page): Promise<void> {
  const probe = page.getByRole("radio", { name: "Image", exact: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await probe.isVisible().catch(() => false)) return;
    await settingsTrigger(page).click();
    await probe.waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
  }
  if (!(await probe.isVisible().catch(() => false))) throw new Error("Could not open Flow's generation settings popover.");
}

async function pickRadio(page: Page, name: string | RegExp): Promise<void> {
  const radio = page.getByRole("radio", { name, exact: typeof name === "string" }).first();
  // The Escape that closes the model menu when no model change is needed can close the whole settings popover with
  // it (a brand-new project already on the newest Nano Banana: "Flow has no "x2" option"), so reopen it and look again.
  if (!(await radio.isVisible().catch(() => false))) await openSettings(page).catch(() => undefined);
  if (!(await radio.isVisible().catch(() => false))) {
    throw new Error(`Flow has no "${name}" option for the current mode/model.`);
  }
  if (!(await radio.isChecked())) {
    await radio.click();
    await pause(page, 500);
  }
}

// Image aspect ratios moved into a menu (mapped 2026-12-06): the composer's image settings and the agent's "Image defaults"
// both show a button "Aspect ratio: 16:9" that opens a menu of menuitemradio items named "<ratio> <name>" ("16:9
// Widescreen", "1:8 Skyscraper"); picking one closes only the menu. Video mode still has radios "16:9" / "9:16".
export const IMAGE_ASPECTS = ["21:9", "16:9", "4:3", "3:2", "5:4", "4:1", "8:1", "9:16", "3:4", "2:3", "4:5", "1:4", "1:8", "1:1"] as const;
// Every image model makes these. The other nine come from Nano Banana 3 and 2.1 only: on Pro or 2 Lite, picking one
// switches the model to 2.1 (and on 2.1 the model menu then disappears).
export const CLASSIC_ASPECTS = ["16:9", "9:16", "4:3", "3:4", "1:1"];

export async function pickAspect(page: Page, ratio: string, scope?: Locator): Promise<void> {
  const where = scope ?? page;
  const button = where.getByRole("button", { name: /^Aspect ratio:/ }).first();
  // The model menu's Escape can close the whole settings popover; open it again before deciding there is no menu.
  if (!scope && !(await button.isVisible().catch(() => false))) await openSettings(page).catch(() => undefined);
  if (!(await button.isVisible().catch(() => false))) {
    if (scope) throw new Error(`Flow's agent settings show no aspect ratio control (wanted ${ratio}).`);
    return pickRadio(page, ratio);
  }
  const current = () => button.getAttribute("aria-label").then((l) => (l ?? "").replace(/^Aspect ratio:\s*/, "").trim());
  if ((await current()) === ratio) return;
  await button.click();
  const item = page.getByRole("menuitemradio", { name: new RegExp(`^${ratio.replace(":", "\\:")}(\\s|$)`) }).first();
  if (!(await item.waitFor({ state: "visible", timeout: 4000 }).then(() => true, () => false))) {
    const offered = await page.getByRole("menuitemradio").allInnerTexts().catch(() => []);
    await page.keyboard.press("Escape");
    throw new Error(`Flow has no ${ratio} aspect ratio here. It offered: ${offered.map((t) => t.replace(/\s+/g, " ").trim()).join(", ")}`);
  }
  await item.click();
  await pause(page, 500);
  if ((await current()) !== ratio) throw new Error(`Flow did not switch the aspect ratio to ${ratio} (it shows ${await current()}).`);
}

// Image jobs use the newest Nano Banana unless another model is named (the user's call, 2026-10-13: "should always
// default to latest"). The menu then held Nano Banana Pro, 2 Lite and 2.1 - the plain "Nano Banana 2" was gone, and
// asking for it by name picked whichever came first. The newest is the highest version number that is not a Lite model,
// read from Flow's own menu, so a later 2.2 or 3 is picked with no code change.
const LATEST_IMAGE_MODEL = "latest";
const LEGACY_IMAGE_MODEL = /^\s*(nano banana( 2)?|latest)?\s*$/i;
export function newestNanoBanana(names: string[]): number {
  const version = (n: string) => /nano banana\s+(\d+(?:\.\d+)*)/i.exec(n)?.[1]?.split(".").map(Number);
  let best = -1;
  names.forEach((n, i) => {
    const v = version(n);
    if (!v || /\blite\b/i.test(n)) return;
    const b = best < 0 ? undefined : version(names[best])!;
    const newer = !b || v.some((x, k) => x !== (b[k] ?? 0) && v.slice(0, k).every((y, j) => y === (b[j] ?? 0)) && x > (b[k] ?? 0));
    if (newer) best = i;
  });
  return best;
}

export async function pickModel(page: Page, model: string): Promise<void> {
  const button = page.getByRole("button", { name: "Select model family" });
  const latest = model === LATEST_IMAGE_MODEL;
  const wantedNorm = normalizeModelName(model);
  // The nine image ratios added in December (21:9, 3:2, 5:4, 4:1, 8:1, 2:3, 4:5, 1:4, 1:8): on 2.1 picking one removes
  // the model menu, and Pro or 2 Lite switch to 2.1 (mapped 2026-12-06). Nano Banana 3 keeps its menu with all 14.
  if (!(await button.isVisible().catch(() => false))) {
    const shown = (await settingsTrigger(page).innerText().catch(() => "")).replace(/\s+/g, " ");
    if (latest || normalizeModelName(shown).includes(wantedNorm)) return;
    throw new Error(`Flow offers no model choice with this aspect ratio (it uses ${shown.match(/Nano Banana [\w.]+/)?.[0] ?? "a fixed model"}), so "${model}" cannot be used.`);
  }
  if (!latest && normalizeModelName(await button.innerText()).includes(wantedNorm)) return;
  await button.click();
  const items = page.getByRole("menuitem");
  await items.first().waitFor({ state: "visible", timeout: 5000 });
  const names = (await items.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  const index = latest ? newestNanoBanana(names) : names.findIndex((n) => normalizeModelName(n).includes(wantedNorm));
  const shown = normalizeModelName(await button.innerText());
  if (index < 0 || (latest && shown.includes(normalizeModelName(names[index])))) {
    // Nothing to change (already the newest, or no numbered Nano Banana here at all): close the menu, pick nothing.
    await page.keyboard.press("Escape");
    await clearBackdrops(page);
    if (index < 0 && !latest) throw new Error(`Model "${model}" not found. Available here: ${names.join(", ")}`);
    return;
  }
  await items.nth(index).click();
  await pause(page, 700);
}

// Omni 1.1 Flash (gone from Flow on 2026-12-05) had 4s/6s/8s/10s radios. Omni 1.2 Flash has a "Length" slider: an
// <input type=range> 0..12 that reads "Length 3 Sec" .. "Length 15 Sec" in the popover. The slider's own value is not
// in seconds, so it is moved by keys from its first step and the popover's own "<N> Sec" text is checked.
async function pickDuration(page: Page, seconds: number): Promise<void> {
  const slider = page.getByRole("slider", { name: "Length" });
  if (!(await slider.isVisible().catch(() => false))) return pickRadio(page, `${seconds}s`);
  const pane = page.locator(".cdk-overlay-pane:has(.credit-cost-label)").last();
  const shown = async () => Number(/Length\s*(\d+)\s*Sec/i.exec(await pane.innerText().catch(() => ""))?.[1] ?? NaN);
  await slider.focus();
  await page.keyboard.press("Home");
  await pause(page, 300);
  const min = await shown();
  const steps = Number(await slider.getAttribute("max")) - Number(await slider.getAttribute("min"));
  if (Number.isNaN(min) || seconds < min || seconds > min + steps) {
    throw new Error(`This model's clips run ${Number.isNaN(min) ? "a different range" : `${min} to ${min + steps} s`}; ${seconds} s is not one of them.`);
  }
  for (let i = 0; i < seconds - min; i++) await page.keyboard.press("ArrowRight");
  await pause(page, 500);
  if ((await shown()) !== seconds) throw new Error(`Flow's length slider did not land on ${seconds} s (it shows ${await shown()} s).`);
}

// Applies the scene settings and returns the credit cost Flow quotes for them.
// One Escape does not always shut the settings popover (2026-10-30: it stayed open after a run and its credit label
// swallowed the next click on the prompt box, so flow_character timed out). Check it is gone, and try again.
async function closeSettings(page: Page): Promise<void> {
  const popover = page.locator(".cdk-overlay-pane:has(.credit-cost-label)");
  for (let i = 0; i < 3; i++) {
    if (!(await popover.count())) return;
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
    await page.keyboard.press("Escape");
    // Gone as soon as it is gone; the old 400 ms is the most this waits.
    await popover.first().waitFor({ state: "detached", timeout: 400 }).catch(() => undefined);
  }
  if (await popover.count()) await page.getByRole("button", { name: "Settings trigger" }).click({ timeout: 5000 }).catch(() => undefined);
}

// Resolution and thinking level of an image (mapped 2026-12-13), the same radios in the composer's settings and in the
// agent's "Image defaults": "1k" | "2k" on Nano Banana 3, and "Low" | "Medium" | "High" on 3 and 2.1. 2 Lite has neither.
// Flow starts on 2k and keeps what was picked for every later image, so an image that asks for nothing is put back on 2k:
// one draft in 1k must not shrink the pictures after it. Answers with what had to be changed and what this model does not offer.
// `quietMs` is for the agent's panel, where a click right after another is undone when the earlier save comes back (up to
// 0.9 s later): wait around every click, and leave it to the caller to look again instead of calling it refused.
export async function pickImageDetail(page: Page, scope: Locator, s: Pick<SceneParams, "image_resolution" | "thinking">, quietMs = 0): Promise<{ changed: boolean; missing: string[] }> {
  const missing: string[] = [];
  let changed = false;
  if (quietMs) await pause(page, quietMs);
  const wanted: [string, string, boolean][] = [[s.image_resolution ?? "2k", s.image_resolution ?? "", s.image_resolution === "2k"]];
  if (s.thinking) wanted.push([s.thinking, `thinking level "${s.thinking}"`, true]);
  for (const [name, label, needed] of wanted) {
    const radio = scope.getByRole("radio", { name: new RegExp(`^${name}\\b`, "i") }).first();
    if (!(await radio.isVisible().catch(() => false))) {
      if (needed) missing.push(label);
      continue;
    }
    if (await radio.isChecked()) continue;
    changed = true;
    await radio.click({ timeout: 3000 });
    await pause(page, quietMs || 500);
    if (!quietMs && !(await radio.isChecked())) throw new Error(`Flow did not take "${name}" for this image.`);
  }
  return { changed, missing };
}

export function noteMissingDetail(job: Job, missing: string[]): void {
  if (!missing.length) return;
  const note = `${job.params.model ?? "This image model"} has no ${missing.join(" or ")}, so it was left out${missing.includes("2k") ? '; download_quality "upscaled" enlarges the picture afterwards' : ""}.`;
  if (!job.note?.includes(note)) job.note = [job.note, note].filter(Boolean).join(" · ");
}

export async function applySettings(page: Page, job: Job): Promise<number> {
  const s = job.params;
  const framesMode = Boolean(s.first_frame || s.last_frame);
  await openSettings(page);
  await pickRadio(page, s.type === "image" ? "Image" : "Video");
  if (s.type === "video") await pickRadio(page, framesMode ? "Frames" : "Ingredients");
  // Model before shape: on Nano Banana 2.1 a new shape (21:9 ...) hides the model menu, which would leave a job on 2.1
  // when the newest (Nano Banana 3 since 2026-12-08) keeps every shape and its menu.
  const model = s.type === "image" && LEGACY_IMAGE_MODEL.test(s.model ?? "") ? LATEST_IMAGE_MODEL : s.model;
  if (model) await pickModel(page, model);
  if (s.aspect_ratio) await pickAspect(page, s.aspect_ratio);
  if (s.type === "image") {
    // The Escape that closes the model menu may have closed this popover too (see pickRadio).
    await openSettings(page);
    noteMissingDetail(job, (await pickImageDetail(page, page.locator(".cdk-overlay-pane:has(.credit-cost-label)").last(), s)).missing);
  }
  if (s.type === "video" && s.resolution) await pickRadio(page, new RegExp(`^${s.resolution}`));
  if (s.type === "video" && s.duration) await pickDuration(page, s.duration);
  await pickRadio(page, `x${s.variants ?? 1}`);
  await pause(page, 600);
  // The quote is "<N> credits". Low balances add an "Add AI credits" banner link that the old /credits?$/ also matched.
  const costText = await page.getByRole("link", { name: /^\d[\d,]*\s+credits?$/ }).first().innerText();
  const cost = Number(costText.match(/\d+/)?.[0] ?? NaN);
  await closeSettings(page);
  if (Number.isNaN(cost)) throw new Error(`Could not read the credit cost from Flow ("${costText}").`);
  return cost;
}

export const ASSET_PREFIX = "asset:";

// Waits for THIS upload by its own name until Flow has finished processing it (its picture carries a media id), so
// a half-processed upload can never be taken for the next generation's result.
async function waitForUpload(page: Page, name: string, timeoutMs: number): Promise<void> {
  const tile = page.locator(`flow-grid-tile-container[aria-label="${cssEscape(name)}"]:has([data-media-id])`);
  await tile
    .first()
    .waitFor({ state: "attached", timeout: timeoutMs })
    .catch(() => {
      throw new Error(`Flow did not finish processing the upload "${name}" within ${Math.round(timeoutMs / 1000)}s.`);
    });
  await pause(page, 1000);
}

// Copies a file the caller named into our staging folder. On a Mac, Desktop, Documents and Downloads are protected
// per app, and the process Claude Desktop starts may not read them (2026-12-06: a reference under ~/Desktop failed an
// agent batch with "EPERM ... copyfile"). copyfile also copies extended attributes, so a plain read is tried before
// giving up, and the error then says what to do instead of quoting the system call.
export function stageCopy(file: string, dest: string): void {
  try {
    copyFileSync(file, dest);
    return;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "EPERM" && code !== "EACCES") throw e;
    try {
      writeFileSync(dest, readFileSync(file));
      return;
    } catch {
      throw new Error(
        `The system will not let higgsflow-mcp read ${file} (${code}). On a Mac, Desktop, Documents and Downloads are ` +
          `protected for each app: copy the file to a folder outside them (for example ${OUTPUT_ROOT}) and pass that path.`,
      );
    }
  }
}

// Uploads under a unique filename so the asset can be picked unambiguously afterwards.
// "asset:<name>" refers to something already in the Flow project (image, video, character) and skips the upload.
// The same file used by several scenes of one project is uploaded once and reused: without this every scene added
// another identical copy (fm-<job>-start.jpg) to the project. Keyed by project and file content, not path: a second
// Claude session hands its files over under a new path each call (remote.ts handOver). In memory only: a new process
// uploads once more, then reuses that copy.
const uploaded = new Map<string, string>();

export async function uploadAsset(page: Page, job: Job, file: string, label: string): Promise<string> {
  if (file.startsWith(ASSET_PREFIX)) return file.slice(ASSET_PREFIX.length).trim();
  if (!existsSync(file)) throw new Error(`File not found: ${file}`);
  const project = /\/project\/([0-9a-f-]+)/i.exec(page.url())?.[1] ?? "";
  const key = `${project}|${createHash("sha1").update(readFileSync(file)).digest("hex")}`;
  const known = project ? uploaded.get(key) : undefined;
  // If someone trashed the asset in Flow since, attaching it fails; restart the server to forget it.
  if (known) return known;
  const name = `fm-${job.id}-${label}${extname(file).toLowerCase()}`;
  const staging = mkdtempSync(join(tmpdir(), "higgsflow-mcp-"));
  try {
    stageCopy(file, join(staging, name));
    await scrollToTop(page);
    await page.getByRole("button", { name: "Add media menu" }).click();
    const chooser = page.waitForEvent("filechooser", { timeout: 10_000 });
    await page.getByRole("menuitem", { name: "Upload", exact: true }).click();
    await (await chooser).setFiles(join(staging, name));
    await waitForUpload(page, name, 90_000);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  if (project) uploaded.set(key, name);
  return name;
}

// The option that stands for `name` in an open picker. Options read "<name> Image|Video", a bare character name, or
// "<voice> <description>"; a long title is cut with "…" (read live 2026-12-12). The whole name counts first: "Me" also
// begins "Metal bottle on a table".
export async function optionByName(list: Locator, name: string): Promise<Locator | undefined> {
  if (!(await list.isVisible().catch(() => false))) return undefined;
  const said = name.trim().toLowerCase();
  const names = [...(await list.ariaSnapshot()).matchAll(/- option "((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, "$1").replace(/ (Image|Video|Avatar|Character|Voice)$/, "").toLowerCase());
  const at = (i: number) => list.getByRole("option").nth(i);
  const whole = names.indexOf(said);
  if (whole >= 0) return at(whole);
  const near = names.flatMap((n, i) => (n.startsWith(said) || (n.endsWith("…") && said.startsWith(n.slice(0, -1).trim())) ? [i] : []));
  if (new Set(near.map((i) => names[i])).size > 1)
    throw new Error(`Several things in Flow start with "${name}": ${near.slice(0, 6).map((i) => `"${names[i]}"`).join(", ")}. Give the whole title. Nothing was generated.`);
  return near.length ? at(near[0]) : undefined;
}

// The frame pickers attach on click; the ingredients picker only previews and needs "Add to prompt".
// Option names are "<asset name>" or "<asset name> Image|Video", so match on the prefix.
export async function attachAsset(page: Page, opener: Locator, assetName: string): Promise<void> {
  const list = page.getByRole("listbox", { name: "Asset list" });
  const all = page.getByRole("tab", { name: "All", exact: true });
  const shows = (l: Locator, ms: number) => l.waitFor({ state: "visible", timeout: ms }).then(() => true, () => false);
  // Twice on 2026-10-09 (a character, then an uploaded still) the click on the opener produced no picker at all, and
  // the job died waiting for it. It never reproduced when replayed, so it was something transient in the way - most
  // likely the upload menu still closing. Like the settings popover, the picker gets three tries, with Escape in
  // between to clear whatever caught the click. The Start/End frame pickers have no tabs, hence list OR All tab.
  let opened = false;
  for (let attempt = 0; attempt < 3 && !opened; attempt++) {
    if (attempt) {
      await page.keyboard.press("Escape");
      await pause(page, 800);
    }
    await opener.click();
    opened = await Promise.race([shows(list, 5000), shows(all, 5000)]);
  }
  if (!opened) throw new Error(`Flow's media picker did not open (three tries) while attaching "${assetName}". Nothing was generated.`);
  // The picker reopens on whichever tab was used last (Characters, after a character), so start from All each time.
  if ((await all.isVisible().catch(() => false)) && (await all.getAttribute("aria-selected")) !== "true") {
    await all.click();
    await pause(page, 1000);
  }
  await list.waitFor({ state: "visible", timeout: 10_000 });
  let option = await optionByName(list, assetName);
  // Voices, characters and avatars live behind their own tabs, so look there when "All" does not have it.
  if (!option) {
    for (const tab of ["Voices", "Characters", "Avatars", "Uploads"]) {
      const t = page.getByRole("tab", { name: tab, exact: true });
      if (!(await t.isVisible().catch(() => false))) continue;
      await t.click();
      await pause(page, 1200);
      option = await optionByName(list, assetName);
      if (option) break;
    }
  }
  if (!option) throw new Error(`Flow's media picker has nothing called "${assetName}" (flow_assets and flow_characters list the names). Nothing was generated.`);
  await option.click();
  const add = page.getByRole("button", { name: "Add to prompt", exact: true });
  if (await add.waitFor({ state: "visible", timeout: 1500 }).then(() => true, () => false)) await add.click().catch(() => {});
  await list.waitFor({ state: "hidden", timeout: 10_000 });
  await pause(page, 500);
}

// The composer's prompt box. A Tool opened beside the grid keeps its own "Tool Builder" box alive in the page
// (flow-applet-keep-alive, seen 2026-12-06), so a bare ".ProseMirror" can match two boxes; the composer is the one
// inside the project page, or inside the docked flow-agent-panel when Agent mode is open.
export const composerBox = (page: Page) => page.locator("flow-project-page flow-prompt-box .ProseMirror").first();

async function activePromptBox(page: Page): Promise<Locator> {
  const agentBox = page.locator("flow-agent-panel .ProseMirror").first();
  if (await agentBox.isVisible().catch(() => false)) return agentBox;
  const mainBox = composerBox(page);
  if (await mainBox.isVisible().catch(() => false)) return mainBox;
  return page.locator("flow-agent-panel .ProseMirror, flow-project-page flow-prompt-box .ProseMirror").first();
}

export async function typePrompt(page: Page, prompt: string): Promise<void> {
  const box = await activePromptBox(page);
  await box.click({ timeout: 15_000 });
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  // Enter submits in Flow, so the prompt goes in as a single line.
  await page.keyboard.type(prompt.replace(/\s*\n+\s*/g, " ").trim(), { delay: 8 });
  await pause(page, 500);
}
