// The project grid: reading its tiles, finding one, renaming it, and waiting for new ones to appear.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { HOME_DIR } from "../chrome.js";
import type { Job } from "../queue.js";
import { clearPrompt, composerBox } from "./composer.js";
import { checkTab, dismissOverlays, ensureProjectGrid, pause, projectPage, showAllMedia } from "./page.js";

export const IMAGE_TIMEOUT_MS = 3 * 60_000;
export const VIDEO_TIMEOUT_MS = 12 * 60_000;
export const FAILURE_TEXT = /failed|couldn.t|unable/i;

// Every finished tile carries its media id in data-media-id; some thumbnails also have it in the URL, but Flow
// serves signed /asb/ links with no uuid, so the attribute comes first and the URL is only a fallback.
// Video tiles at rest expose neither, and their signed thumbnail URL is re-signed over time - using it as a handle
// made old tiles look new. Titles are stable, so an id-less tile is identified by its title instead.
export const TILE_ID_JS = `(tile) => {
  if (tile.querySelector("flow-collection-tile")) return undefined;
  const media = tile.querySelector("img[data-media-id], video[data-media-id], img[src], video[src]");
  const id = media && (media.getAttribute("data-media-id") || media.getAttribute("src")?.match(/[0-9a-f]{8}-[0-9a-f-]{27}/)?.[0]);
  if (id) return id;
  const title = tile.getAttribute("aria-label");
  return title ? "title:" + title : undefined;
}`;

// The grid is virtualised and the top bar hides once it is scrolled, so every step starts from the top,
// where new tiles appear.
// The grid only needs a moment to draw when it actually moved; already at the top, nothing changes on the page.
export async function scrollToTop(page: Page): Promise<void> {
  const moved = await page.evaluate(() => {
    let moved = false;
    document.querySelectorAll(".page-container").forEach((e) => {
      if (e.scrollTop > 0) {
        e.scrollTop = 0;
        moved = true;
      }
    });
    return moved;
  });
  if (moved) await pause(page, 400);
}

// One screen down; false at the end of the grid.
export const scrollDown = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const el = document.querySelector(".page-container");
    if (!el) return false;
    const before = el.scrollTop;
    el.scrollTop = before + el.clientHeight * 0.8;
    return el.scrollTop > before;
  });

// Titles survive re-scans; the signed thumbnail URL used as a fallback handle does not (Flow re-signs it), so
// anything that has to find the same tile again should go through here.
// An image with a real media id is found by it, because Flow gives several images the same title.
export const MEDIA_UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
export const cssEscape = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, "\\a ");

// In Flow's recycling grid, DOM order is not screen order: the newest matching tile sits highest on screen, not
// necessarily first in the DOM. Skip 0x0 / hidden elements so collapsed nodes at (0,0) never beat visible tiles.
export async function topmost(locator: Locator): Promise<Locator> {
  if ((await locator.count()) <= 1) return locator.first();
  const index = await locator.evaluateAll((els) => {
    let best = -1;
    let bestTop = Infinity;
    let bestLeft = Infinity;
    for (let i = 0; i < els.length; i++) {
      const box = els[i].getBoundingClientRect();
      if (box.width === 0 && box.height === 0) continue;
      const top = Math.round(box.top);
      if (top < bestTop || (top === bestTop && box.left < bestLeft)) {
        best = i;
        bestTop = top;
        bestLeft = box.left;
      }
    }
    return best;
  });
  return index >= 0 ? locator.nth(index) : locator.first();
}

export const matchingTiles = (page: Page, id: string) =>
  page.locator(
    id.startsWith("title:")
      ? `flow-grid-tile-container[aria-label="${cssEscape(id.slice(6))}"]`
      : `flow-grid-tile-container:has([data-media-id="${cssEscape(id)}"]), flow-grid-tile-container:has([src*="${cssEscape(id)}"])`,
  );

export const tileOf = (page: Page, asset: FlowAsset): Promise<Locator> =>
  topmost(
    asset.name && !(asset.kind === "image" && MEDIA_UUID.test(asset.id ?? ""))
      ? page.locator(`flow-grid-tile-container[aria-label="${cssEscape(asset.name)}"]`)
      : matchingTiles(page, asset.id!),
  );

export const mediaTile = (page: Page, id: string) => matchingTiles(page, id).first();
export const topMediaTile = (page: Page, id: string): Promise<Locator> => topmost(matchingTiles(page, id));

// The tiles on screen, newest first, whatever order the recycling grid keeps them in.
interface Tile {
  // Its place among the page's tile elements, to act on this very one.
  at: number;
  id?: string;
  label: string;
  kind: "image" | "video" | "other";
  percent?: string;
  busy: boolean;
  // A failed generation stays in the grid for good as a <flow-error-tile> with Flow's own words for why.
  failed?: string;
}

export async function topTiles(page: Page): Promise<Tile[]> {
  return page.evaluate((js) => {
    const idOf = eval(js) as (t: Element) => string | undefined;
    const tiles = [...document.querySelectorAll("flow-grid-tile-container")].map((t, at) => {
      const box = t.getBoundingClientRect();
      const label = t.getAttribute("aria-label") ?? "";
      const kind = t.querySelector("flow-video-tile") ? "video" : t.querySelector("flow-image-tile") ? "image" : "other";
      const error = t.querySelector("flow-error-tile") as HTMLElement | null;
      // A title such as "50% off" is not progress.
      const percent = (label ? (t as HTMLElement).innerText.replaceAll(label, "") : (t as HTMLElement).innerText).match(/\d+%/)?.[0];
      return {
        at,
        top: Math.round(box.top),
        left: box.left,
        id: idOf(t),
        label,
        kind: kind as "image" | "video" | "other",
        percent,
        // For the first seconds after Start generation, before any "NN%" shows, a new video tile is titled with the
        // prompt itself and has no thumbnail; then it takes a short title of Flow's own and counts up; finished, it
        // has its thumbnail (watched live 2026-10-16). Without its picture a tile is not finished.
        busy:
          !error &&
          (!!percent ||
            (kind === "video" && !t.querySelector('img[alt="Generated video thumbnail"], video')) ||
            (kind === "image" && !t.querySelector("img"))),
        failed: error ? ((error.querySelector(".error-message-text") as HTMLElement | null)?.innerText || error.innerText).replace(/\s+/g, " ").trim() : undefined,
      };
    });
    return tiles.sort((a, b) => a.top - b.top || a.left - b.left);
  }, TILE_ID_JS);
}

// How a tile is recognised later. A failed one has no name at all, and one still rendering will change its name.
const FAILED = "failed";
const RENDERING = "rendering";
const markOf = (t: Tile): string => (t.failed !== undefined ? FAILED : t.label.startsWith("fm-") ? `title:${t.label}` : t.busy ? RENDERING : (t.id ?? `title:${t.label}`));
export const marksNow = async (page: Page): Promise<string[]> => (await topTiles(page)).map(markOf);

// The tiles added above the ones there before Start was pressed, or undefined when the tiles on screen are not that
// grid (scrolled down, another view). Going by "an id not seen before" alone took old failures, clips further down the
// grid and other people's pictures for the result, and never saw a new clip that Flow gave the title of an old one. So
// the old tiles are found again as a row, in their order, and whatever sits above them is new.
// `unsure`: a tile that was above them is gone or has another name, so one of the new ones may be that one.
export async function newTiles(page: Page, before: string[]): Promise<{ tiles: Tile[]; unsure: boolean } | undefined> {
  if (await page.evaluate(() => [...document.querySelectorAll(".page-container")].some((e) => e.scrollTop > 0))) return undefined;
  const now = await topTiles(page);
  const marks = now.map(markOf);
  // The longest run of old tiles still there, with gaps: length[i][j] counts it from before[i] and marks[j] on.
  const length = before.map(() => marks.map(() => 0).concat(0)).concat([marks.map(() => 0).concat(0)]);
  const same = (i: number, j: number) => before[i] !== RENDERING && before[i] === marks[j];
  for (let i = before.length - 1; i >= 0; i--)
    for (let j = marks.length - 1; j >= 0; j--) length[i][j] = Math.max(length[i + 1][j], length[i][j + 1], same(i, j) ? length[i + 1][j + 1] + 1 : 0);
  if (!length[0][0]) {
    // Nothing to go by but unfinished tiles, as when a project's very first clip is still rendering: count them.
    return before.some((m) => m !== RENDERING) ? undefined : { tiles: now.slice(0, Math.max(0, now.length - before.length)), unsure: before.length > 0 };
  }
  // Of two tiles that look the same, the lower one is the old one.
  for (let j = marks.length - 1; ; j--) {
    const i = before.findIndex((_, i) => same(i, j) && length[i + 1][j + 1] + 1 === length[0][0]);
    if (i < 0) continue;
    const rendering = before.slice(0, i).filter((m) => m === RENDERING).length;
    return { tiles: now.slice(0, Math.max(0, j - rendering)), unsure: i > 0 };
  }
}

// Flow says WHY a generation failed: a busy server, or a policy refusal such as "This prompt might violate our policies
// about generating prominent people". The second never succeeds on retry, so it must not be retried and the user must
// see Flow's own words, not a generic "failed".
const POLICY = /polic|violat|prominent|safety|not allowed|guideline/i;

// Flow's Retry replaces the failed tile with a fresh render of the same prompt and settings, free of charge.
// Tiles produced by Agent mode only offer Delete, so the button may not be there at all.
async function retryErrorTile(page: Page, tile: Locator): Promise<boolean> {
  await hoverTile(page, tile);
  const retry = tile.getByRole("button", { name: "Retry" });
  if (!(await retry.isVisible({ timeout: 2000 }).catch(() => false))) return false;
  await retry.click({ timeout: 10_000 });
  await pause(page, 1500);
  await scrollToTop(page);
  return true;
}

export type MediaKind = "image" | "video";

// How often a waiting job reads the grid, how long it waits after it has done something on the page, and how long a
// finished video's title must stay the same before it is trusted.
export const LOOK_MS = 1000;
export const ACTED_MS = 2000;
export const TITLE_SETTLE_MS = 2000;

// Our own uploads (first and last frames, references) are never the result, nor is a tile of the wrong kind such as the
// still that "Save frame" makes on the way to a continuation.
export const couldBe = (t: Tile, kind: MediaKind): boolean => !t.label.startsWith("fm-") && (t.kind === kind || (t.failed !== undefined && t.kind === "other"));

export async function waitForNewMedia(
  page: Page,
  before: string[],
  count: number,
  timeoutMs: number,
  kind: MediaKind,
  job?: Job,
  // The scene's prompt, when Flow keeps it word for word: tells the result from a clip somebody else started meanwhile.
  prompt?: string,
): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  let retriesLeft = job?.params.retries ?? 1;
  let failures = 0;
  let seen = "";
  let seenAt = 0;
  const others = new Set<string>();
  const checked = new Set<string>();
  // Looking is cheap and changes nothing on the page, so the grid is read every second. A round that did something on
  // the page (the menu, Reuse prompt, Retry) is still followed by the old two seconds before the next one.
  let wait = LOOK_MS;
  while (Date.now() < deadline) {
    await pause(page, wait);
    wait = LOOK_MS;
    checkTab();
    const added = await newTiles(page, before);
    const mine = (added?.tiles ?? []).filter((t) => couldBe(t, kind) && !others.has(t.id ?? ""));
    if (!added || (added.unsure && !mine.length)) {
      // Somebody scrolled the grid or picked a filter in the left-hand menu.
      await showAllMedia(page);
      await scrollToTop(page);
      wait = ACTED_MS;
      continue;
    }
    const ready = mine.filter((t) => !t.busy && t.failed === undefined && t.id);
    if (prompt && (added.unsure || mine.length > count)) {
      const unsure = ready.find((t) => !checked.has(t.id!));
      if (unsure) {
        const stored = lettersOnly(await promptOf(page, page.locator("flow-grid-tile-container").nth(unsure.at)).catch(() => ""));
        if (stored) {
          checked.add(unsure.id!);
          if (stored !== lettersOnly(prompt)) others.add(unsure.id!);
        }
        await clearPrompt(page);
        wait = ACTED_MS;
        continue;
      }
    }
    if (ready.length >= count) {
      const picked = ready.slice(0, count).map((t) => t.id!);
      // A video has no media id and is tracked by its title, which Flow may still change right after finishing: take
      // it only once the same titles have shown for two seconds, or the download looks for a name that no longer exists.
      const settled = !picked.some((id) => id.startsWith("title:")) || (picked.join("|") === seen && Date.now() - seenAt >= TITLE_SETTLE_MS);
      if (settled) return picked;
      if (picked.join("|") !== seen) seenAt = Date.now();
      seen = picked.join("|");
      if (job) job.progress = "Flow is finishing the video";
      continue;
    }
    if (job) job.progress = mine.map((t) => t.percent).filter(Boolean).join(", ") || undefined;
    const failed = mine.filter((t) => t.failed !== undefined);
    if (!failed.length || mine.some((t) => t.busy)) continue;
    failures += failed.length;
    const reason = failed[0].failed!;
    if (POLICY.test(reason)) {
      if (ready.length) {
        if (job) job.note = [job.note, `another variant was refused on policy grounds ("${reason}")`].filter(Boolean).join(" · ");
        return ready.map((t) => t.id!);
      }
      if (job) job.sent = undefined;
      const hint = /prominent|public figure|celebrit/i.test(reason)
        ? " Flow thinks a face in this scene looks like a real, well-known person, usually one from an uploaded photo or a character made from one. Retrying will not change that: use a character drawn from a description (flow_character with `describe`) instead."
        : " Retrying the same prompt will not change that.";
      throw new Error(`Flow refused this generation on policy grounds: "${reason}" Nothing was charged.${hint}`);
    }
    if (retriesLeft > 0) {
      retriesLeft--;
      if (job) job.progress = "Flow failed, retrying";
      if (await retryErrorTile(page, page.locator("flow-grid-tile-container").nth(failed[0].at))) {
        wait = ACTED_MS;
        continue;
      }
    }
    if (ready.length) return ready.map((t) => t.id!);
    if (job) job.sent = undefined;
    throw new Error(`Flow failed this generation ${failures} time(s) ("${reason || "Sorry, this image/video failed to generate"}"). Nothing was charged. Try again later or reword the prompt.`);
  }
  throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for Flow to finish.`);
}

// Flow reveals a tile's controls on a genuine pointer move, so the mouse is driven to the tile itself.
export async function hoverTile(page: Page, tile: Locator, settleMs = 900): Promise<void> {
  await tile.scrollIntoViewIfNeeded();
  const box = await tile.boundingBox();
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await pause(page, settleMs);
  } else {
    await tile.hover();
    await pause(page, settleMs);
  }
}

// Flow titles clips itself and happily reuses a title: two takes of the same scene both came back as "Woman climbing
// granite wall", which makes a clip impossible to identify by name and cost real time tonight. Renaming each finished
// tile to our own scene name fixes it at the source - the user's suggestion, and the right one.
export async function renameTile(page: Page, tile: Locator, title: string): Promise<boolean> {
  try {
    await hoverTile(page, tile);
    const more = tile.getByRole("button", { name: "More options" });
    if (!(await more.isVisible({ timeout: 3000 }).catch(() => false))) return false;
    await more.click();
    const rename = page.getByRole("menuitem", { name: "Rename", exact: true });
    if (!(await rename.isVisible({ timeout: 4000 }).catch(() => false))) {
      await page.keyboard.press("Escape");
      return false;
    }
    await rename.click();
    await pause(page, 1200);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(title, { delay: 8 });
    await page.keyboard.press("Enter");
    await pause(page, 1500);
    return true;
  } catch {
    await page.keyboard.press("Escape").catch(() => {});
    return false;
  }
}

// The prompt Flow keeps with a tile: "Reuse prompt" puts it in the composer.
export async function promptOf(page: Page, target: string | Locator): Promise<string> {
  const el = typeof target === "string" ? await topMediaTile(page, target) : target;
  await hoverTile(page, el);
  await el.getByRole("button", { name: "Reuse prompt" }).click({ timeout: 6000 });
  await pause(page, 900);
  return composerBox(page).innerText();
}

export const lettersOnly = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

export interface FlowAsset {
  name: string;
  // Only listAssets reports collections: everywhere else in this file a collection is not media and is passed over.
  kind: "image" | "video" | "scene" | "collection";
  id?: string;
}

// Walks the virtualised grid from the top and collects every tile it passes. Recycled tiles sometimes have no
// media id yet, so everything but a loaded image is keyed by title and the id is filled in from whichever pass saw it.
export async function scanGrid(page: Page, stopAt?: (assets: FlowAsset[]) => boolean, collections?: Set<string>): Promise<FlowAsset[]> {
  await dismissOverlays(page);
  await showAllMedia(page);
  await pause(page, 600);
  return scanView(page, stopAt, collections);
}

// The same for the view that is open, whichever it is.
export async function scanView(page: Page, stopAt?: (assets: FlowAsset[]) => boolean, collections?: Set<string>): Promise<FlowAsset[]> {
  await scrollToTop(page);
  const seen = new Map<string, FlowAsset>();
  for (let step = 0; step < 200; step++) {
    const batch = await page.evaluate(
      (js) =>
        [...document.querySelectorAll("flow-grid-tile-container")]
          .map((t) => {
            const box = t.getBoundingClientRect();
            return {
              top: Math.round(box.top),
              left: box.left,
              name: t.getAttribute("aria-label") ?? "",
              // A scene (several clips on one timeline) is its own tile type; lumping it in with images made it look
              // like a still in the Library and download as a ZIP of loose clips.
              kind: t.querySelector("flow-scene-tile") ? ("scene" as const) : t.querySelector("flow-video-tile") ? ("video" as const) : ("image" as const),
              id: (eval(js) as (t: Element) => string | undefined)(t),
              // A collection sits in the grid as a tile of its own (2026-11-07). It is not media, and its thumbnail
              // changes whenever something is added, so it would pass for a brand-new image.
              collection: !!t.querySelector("flow-collection-tile"),
            };
          })
          .sort((a, b) => a.top - b.top || a.left - b.left),
      TILE_ID_JS,
    );
    for (const { name, kind, id, collection } of batch) {
      if (collection && name) collections?.add(name);
      if (!name || collection) continue;
      const a: FlowAsset = { name, kind, id };
      // Images count one by one, by media id. Keyed by title, 20 pictures of one mug came back as the 5 different
      // titles Flow gave them, and the batch asked the agent to draw "missing" scenes it had already drawn.
      if (a.kind === "image" && MEDIA_UUID.test(a.id ?? "")) {
        seen.set(a.id!, a);
        continue;
      }
      const known = seen.get(a.name);
      if (!known) seen.set(a.name, a);
      else if (!known.id && a.id) known.id = a.id;
    }
    if (stopAt?.([...seen.values()])) break;
    const moved = await scrollDown(page);
    if (!moved) break;
    await pause(page, 700);
  }
  // A picture still loading has no media id on the first pass and one on the next: keep only the second entry.
  const loaded = new Set([...seen].filter(([key]) => MEDIA_UUID.test(key)).map(([, a]) => a.name));
  return [...seen].filter(([key, a]) => a.kind !== "image" || MEDIA_UUID.test(key) || !loaded.has(a.name)).map(([, a]) => a);
}

export async function listAssets(): Promise<FlowAsset[]> {
  const page = await projectPage();
  // From a scene, clip or character view the grid is not on screen, and the scan found nothing at all (2026-10-12:
  // a scene open in Flow listed as "no scenes"). Go back to the project's All media first.
  await ensureProjectGrid(page);
  const collections = new Set<string>();
  const assets = await scanGrid(page, undefined, collections);
  await scrollToTop(page);
  return [...assets, ...[...collections].map((name) => ({ name, kind: "collection" as const }))];
}

// An edit or an extension stays in the clip's own tile, which then gets the name of the new file. The old name goes on
// working, also for a job that was waiting under it.
const TITLES_FILE = join(HOME_DIR, "renamed-titles.json");
function renamedTitles(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(TITLES_FILE, "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}
export function rememberTitle(old: string, now: string): void {
  const all = renamedTitles();
  // The new name is a real one again, whatever it pointed at before.
  delete all[now.toLowerCase()];
  all[old.toLowerCase()] = now;
  mkdirSync(HOME_DIR, { recursive: true });
  writeFileSync(TITLES_FILE, JSON.stringify(all, null, 2));
}
export function currentTitle(title: string): string {
  const all = renamedTitles();
  const seen = new Set<string>();
  let now = title.trim();
  for (let key = now.toLowerCase(); all[key] && !seen.has(key); key = now.toLowerCase()) {
    seen.add(key);
    now = all[key];
  }
  return now;
}

// The item a title (or an image's id) means, left on screen: the whole title first, then the name it was given since,
// else the one title that starts that way. The newest clip that merely started the same used to win, and the wrong one was edited for credits.
export async function findAsset(page: Page, name: string, kind?: FlowAsset["kind"]): Promise<FlowAsset> {
  const what = kind ?? "asset";
  const said = name.trim().toLowerCase();
  const right = (a: FlowAsset) => !kind || a.kind === kind;
  const exact = (a: FlowAsset) => right(a) && (a.id === name || a.name.toLowerCase() === said);
  const all = await scanGrid(page, (assets) => assets.some(exact));
  const found = all.find(exact);
  if (found) return found;
  const now = currentTitle(name).toLowerCase();
  const renamed = all.filter((a) => right(a) && a.kind === "video" && a.name.toLowerCase() === now);
  const starts = renamed.length ? renamed.slice(0, 1) : all.filter((a) => right(a) && a.name.toLowerCase().startsWith(said));
  if (!starts.length) throw new Error(`No ${what} whose title starts with "${name}". Use flow_assets to list titles.`);
  if (starts.length > 1)
    throw new Error(`${starts.length} titles start with "${name}": ${starts.slice(0, 6).map((a) => `"${a.name}"`).join(", ")}. Give the whole title of the one you mean (flow_assets shows an id for images that share one).`);
  await scanGrid(page, (assets) => assets.some((a) => a.name === starts[0].name && a.id === starts[0].id));
  return starts[0];
}

// Moves one item in the open project to Flow's Trash. Flow keeps it there with Restore and Delete permanently, so this
// is recoverable - and it never deletes permanently. Flow asks NO confirmation (mapped 2026-10-01: the tile menu's
// "Move to trash" removes the tile at once), so whoever calls this must confirm with the user first. Matching is by
// EXACT title, and an ambiguous title is refused: Flow reuses titles, and trashing the wrong one is the worst outcome.
// How many tiles carry this exact title. scanGrid keeps one entry per title (the virtual grid shows the same tile again
// as it scrolls), so it can never see two items with the same name: trashAsset's "two share it" guard never fired,
// and Flow's agent reuses titles freely (three "Red fox sitting in snow" in one test, 2026-10-18). Images are told apart
// by their media ids; id-less videos only when two of them are on screen together.
async function countTitled(page: Page, name: string): Promise<number> {
  await scrollToTop(page);
  const ids = new Set<string>();
  let together = 0;
  for (let step = 0; step < 200; step++) {
    const found = await page.evaluate(
      ([js, title]) => {
        const idOf = eval(js) as (t: Element) => string | undefined;
        return [...document.querySelectorAll("flow-grid-tile-container")].filter((t) => t.getAttribute("aria-label") === title).map((t) => idOf(t) ?? "");
      },
      [TILE_ID_JS, name] as const,
    );
    together = Math.max(together, found.length);
    for (const id of found) if (id && !id.startsWith("title:")) ids.add(id);
    const moved = await scrollDown(page);
    if (!moved) break;
    await pause(page, 500);
  }
  await scrollToTop(page);
  return Math.max(ids.size, together);
}

export async function trashAsset(name: string): Promise<{ trashed: string }> {
  const page = await projectPage();
  await ensureProjectGrid(page);
  const byId = MEDIA_UUID.test(name);
  const means = (a: FlowAsset) => (byId ? a.kind === "image" && a.id === name : a.name === name);
  const same = (await scanGrid(page)).filter(means);
  if (!same.length) throw new Error(`Nothing in the open project is called "${name}".`);
  const copies = byId ? 1 : await countTitled(page, name);
  if (copies > 1) throw new Error(`${copies} items are called "${name}", so it isn't clear which one to trash. Give an image's id from flow_assets instead, or rename one in Flow first.`);
  // Scan again, stopping on the tile so it stays mounted in the virtual grid (no scrollToTop before acting on it).
  await scanGrid(page, (seen) => seen.some(means));
  const tile = await tileOf(page, same[0]);
  await hoverTile(page, tile);
  await tile.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Move to trash", exact: true }).click();
  await pause(page, 2000);
  if (await tile.count()) throw new Error(`"${name}" is still in the project - Flow did not move it to Trash.`);
  await scrollToTop(page);
  return { trashed: same[0].name };
}
