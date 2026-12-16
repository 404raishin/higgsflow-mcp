// Getting a file out of Flow: the download menu, Chrome's download events and unpacking.
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CDPSession, Locator, Page } from "playwright-core";
import { HOME_DIR } from "../chrome.js";
import { keepTake } from "../files.js";
import { extractZip } from "../platform.js";
import type { Job } from "../queue.js";
import { cssEscape, findAsset, type FlowAsset, hoverTile, lettersOnly, matchingTiles, MEDIA_UUID, scrollToTop, tileOf, topmost } from "./grid.js";
import { ensureProjectGrid, pause, projectPage } from "./page.js";
import { recordUpscale } from "../usage.js";

export type DownloadQuality = "original" | "upscaled";

export async function downloadMedia(page: Page, mediaId: string, targetStem: string, quality: DownloadQuality = "original", job?: Job): Promise<string[]> {
  // A tile that has just finished rendering is still settling and the grid re-renders around it, so give it a moment.
  await scrollToTop(page);
  const matches = matchingTiles(page, mediaId);
  await settled(page, matches, 2500);
  await matches.first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => {
    throw new Error(
      `The finished file is in Flow but could not be found again in the grid${mediaId.startsWith("title:") ? ` (looked for "${mediaId.slice(6)}")` : ""}. ` +
        `Nothing is lost: flow_download fetches it by its title without spending credits again.`,
    );
  });
  const tile = await topmost(matches);
  // Grab the title NOW, while the id still resolves, so the download can re-find this exact tile later even if the
  // virtualised grid unmounts and remounts it between steps.
  const title = (await tile.getAttribute("aria-label").catch(() => null)) ?? undefined;
  return downloadTile(page, tileByIdOrTitle(page, mediaId, title), targetStem, quality, { name: title, id: mediaId }, job);
}

// Waits until the grid and these tiles have kept their places for three looks in a row (750 ms), and at most `ceilingMs`,
// which is what this wait used to be as a plain pause. Only reads the page. With no such tile yet it waits the whole
// ceiling, as before.
export async function settled(page: Page, tiles: Locator, ceilingMs: number): Promise<void> {
  const deadline = Date.now() + ceilingMs;
  let last = "";
  let same = 0;
  for (;;) {
    const now = await tiles
      .evaluateAll((els) =>
        els.length
          ? `${document.querySelectorAll("flow-grid-tile-container").length}:` +
            els.map((e) => { const b = e.getBoundingClientRect(); return [b.top, b.left, b.width, b.height].map(Math.round).join(","); }).join("|")
          : "",
      )
      .catch(() => "");
    same = now && now === last ? same + 1 : 0;
    last = now;
    if (same >= 3) return;
    const left = deadline - Date.now();
    if (left <= 0) return;
    await pause(page, Math.min(250, left));
  }
}

type TileResolver = () => Promise<Locator>;

// Re-finds the tile on every attempt instead of trusting one handle that may have been unmounted by the virtual grid:
// by id first, then by title. NOT a confirmed root cause for the post-generation download failures - the failure has
// never reproduced on a settled tile - but it removes one whole class of staleness, and the menu dump below is what
// will actually explain the next one. An empty "Untitled Scene" placeholder holds no media and its menu has no
// Download, so :has([src]) makes sure we never grab one by title.
function tileByIdOrTitle(page: Page, id: string, title?: string): TileResolver {
  return async () => {
    const byId = matchingTiles(page, id);
    if (await byId.count()) return topmost(byId);
    if (title) {
      const byTitle = page.locator(`flow-grid-tile-container[aria-label="${cssEscape(title)}"]:has([src])`);
      if (await byTitle.count()) return topmost(byTitle);
    }
    throw new Error(
      `The finished tile is no longer in the grid${title ? ` ("${title}")` : ""}. The media is still in Flow: flow_download fetches it without spending credits again.`,
    );
  };
}

const DOWNLOAD_DIR = join(HOME_DIR, "downloads");

// What Flow's own Chrome says it has downloaded, by download id: the file once it is complete. Only these files are ever
// touched. Watching ~/Downloads for "something new" took whatever the user saved there from their own browser while a
// job ran, and moved it into the project (replayed 2026-12-12 with a stand-in bank statement).
const arrived = new Map<string, { name: string; file?: string }>();
const downloadSessions = new WeakMap<Page, CDPSession>();
// Whoever waits for a file is woken the moment Chrome reports one finished, instead of at its next look.
const waiting = new Set<() => void>();
const finished = () => [...waiting].forEach((wake) => wake());

// Playwright keeps a download in a per-connection temp file it can delete from under us; pointing Chrome itself at a
// directory we own makes the bytes ours the moment they land.
export async function useOwnDownloadDir(page: Page): Promise<void> {
  // Setting this once per process was not enough: another CDP client attaching resets it browser-wide, and Chrome
  // quietly goes back to ~/Downloads. Every file we "could not download" tonight was sitting there the whole time,
  // so this is re-asserted before every single download rather than cached behind a flag.
  mkdirSync(DOWNLOAD_DIR, { recursive: true });
  let cdp = downloadSessions.get(page);
  if (!cdp) {
    cdp = await page.context().newCDPSession(page);
    downloadSessions.set(page, cdp);
    cdp.on("Browser.downloadWillBegin", (e) => void arrived.set(e.guid, { name: e.suggestedFilename }));
    // The path is where Chrome really put it, also when another client has reset the folder: its own Downloads then.
    cdp.on("Browser.downloadProgress", (e) => {
      const file = (e as { filePath?: string }).filePath ?? join(DOWNLOAD_DIR, e.guid);
      if (e.state === "completed") {
        arrived.set(e.guid, { name: arrived.get(e.guid)?.name ?? "", file });
        finished();
      }
    });
  }
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: DOWNLOAD_DIR, eventsEnabled: true });
}

// The downloads known before a new one is asked for.
export const downloadsNow = (): Set<string> => new Set(arrived.keys());

// Flow names a tile's file "<title with _>_<first 8 characters of its media id>.jpg", with "_2K" and the like after the id
// for an upscale (read live 2026-12-12). A file that plainly carries another tile's name is a late answer to an earlier
// request: taken as it came, scene 1's clip was saved as scene 2.
function belongsTo(fileName: string, tile: { name?: string; id?: string }): boolean {
  const parts = /^(.*)_([0-9a-f]{8})(?:_[0-9a-z]+)?\.\w+$/i.exec(fileName);
  if (!parts) return true;
  if (MEDIA_UUID.test(tile.id ?? "")) return tile.id!.slice(0, 8).toLowerCase() === parts[2].toLowerCase();
  const [theirs, ours] = [lettersOnly(parts[1]), lettersOnly(tile.name ?? "")];
  return !theirs || !ours || theirs.startsWith(ours) || ours.startsWith(theirs);
}

class NoFile extends Error {}
// Set once a request has gone unanswered: only then can a file belong to an earlier one.
let owed = false;

// Waits for the next file Flow's Chrome finishes downloading (the one of `tile`, when it is a tile's) and returns it.
export async function waitForDownloadedFile(page: Page, before: Set<string>, timeoutMs: number, tile?: { name?: string; id?: string }): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let wake = () => {};
    const news = new Promise<void>((r) => (wake = r));
    waiting.add(wake);
    try {
      // Still a look every 250 ms (a file can be reported before it is on disk), and the page's own timer, so a closed tab ends the wait.
      await Promise.race([pause(page, 250), news]);
    } finally {
      waiting.delete(wake);
    }
    for (const [id, { name, file }] of arrived) if (!before.has(id) && file && existsSync(file) && (!owed || !tile || belongsTo(name, tile))) return file;
  }
  owed = true;
  throw new NoFile("Flow was asked for the download but Chrome never reported a finished file.");
}

// Chrome's "allowAndName" writes each download under a bare id with NO extension, so there is nothing to copy from
// the filename and everything was landing as .mp4 - including stills, which arrived as clip-01.mp4. Read the first
// bytes instead and name the file after what it actually is.
export function extensionOf(file: string): string {
  const head = Buffer.alloc(12);
  const fd = openSync(file, "r");
  try {
    readSync(fd, head, 0, 12, 0);
  } finally {
    closeSync(fd);
  }
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return ".jpg"; // not .jpeg: the owner wants one common ending
  if (head[0] === 0x89 && head.subarray(1, 4).toString("latin1") === "PNG") return ".png";
  if (head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP") return ".webp";
  if (head.subarray(4, 8).toString("latin1") === "ftyp") return ".mp4";
  if (head.subarray(0, 4).toString("latin1") === "GIF8") return ".gif";
  // Flow hands back a ZIP when one tile holds several takes (a generation made at x2-x4): the takes come bundled.
  if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) return ".zip";
  // Anything else is unknown. Naming it .mp4 (the old fallback) made two ZIPs look like broken videos and broke a cut.
  return ".bin";
}

// Unpacks a multi-take ZIP into <stem>.mp4, <stem>-v2.mp4, ... - the same names a multi-variant generation gets - so
// every take is usable instead of one unplayable archive. The ZIP is kept beside them, renamed, in case it is wanted.
function unpackTakes(zip: string, targetStem: string): string[] {
  const work = mkdtempSync(join(tmpdir(), "flow-takes-"));
  const takes = extractZip(zip, work).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const out: string[] = [];
  for (const [i, path] of takes.entries()) out.push(keepTake(path, `${targetStem}${i ? `-v${i + 1}` : ""}${extensionOf(path)}`));
  rmSync(work, { recursive: true, force: true });
  keepTake(zip, `${targetStem}-takes.zip`);
  if (!out.length) throw new Error("Flow sent a ZIP with nothing usable inside it.");
  return out;
}

export async function downloadTile(
  page: Page,
  target: Locator | TileResolver,
  targetStem: string,
  quality: DownloadQuality,
  which: { name?: string; id?: string },
  job?: Job,
): Promise<string[]> {
  await useOwnDownloadDir(page);
  const resolve: TileResolver = typeof target === "function" ? target : async () => target;
  const before = downloadsNow();
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    let enlarged = false;
    try {
      const tile = await resolve();
      // Flow only shows a tile's toolbar for a real pointer move over it - Playwright's hover() does not trigger it.
      // The toolbar's "More options" beats a right-click, which can land on the <video> and raise Chrome's own menu.
      await hoverTile(page, tile, 250);
      const more = tile.getByRole("button", { name: "More options" });
      // isVisible() answers at once whatever timeout it is given, so wait for the button itself.
      if (await more.waitFor({ state: "visible", timeout: 3000 }).then(() => true, () => false)) await more.click();
      else await tile.click({ button: "right" });
      const download = page.getByRole("menuitem", { name: "Download", exact: true });
      if (!(await download.isVisible({ timeout: 8000 }).catch(() => false))) {
        // Saying what Flow actually offered turns "locator timed out" into something that explains itself next time.
        const items = await page.locator('[role="menuitem"]').evaluateAll((ms) => ms.map((m) => (m.textContent ?? "").replace(/\s+/g, " ").trim()));
        throw new Error(items.length ? `Flow's tile menu has no Download item. It offered: ${items.join(" | ")}` : "Flow's tile menu did not open.");
      }
      await download.click({ timeout: 10_000 });
      // Size submenu: "720p Original size" / "1K Original size", or the best upscale the plan allows.
      const original = page.getByRole("menuitem", { name: /original/i }).first();
      if (await original.waitFor({ state: "visible", timeout: 3000 }).then(() => true, () => false)) {
        const upscaled = page.locator('[role="menuitem"]:not([aria-disabled="true"]):not([disabled])').filter({ hasText: /upscaled/i }).first();
        enlarged = quality === "upscaled" && (await upscaled.isVisible().catch(() => false));
        await (enlarged ? upscaled : original).click();
      }
      // Upscales are rendered on demand, so they can take minutes to appear.
      const file = await waitForDownloadedFile(page, before, quality === "upscaled" ? 600_000 : 180_000, which);
      const kind = extensionOf(file);
      let saved: string[];
      if (kind === ".zip") saved = unpackTakes(file, targetStem);
      else {
        saved = [keepTake(file, `${targetStem}${kind}`)];
      }
      if (enlarged) recordUpscale(/\.(mp4|webm|mov)$/i.test(saved[0] ?? "") ? "video" : "image", saved.length);
      await page.keyboard.press("Escape");
      await scrollToTop(page);
      return saved;
    } catch (err) {
      lastError = err;
      await page.keyboard.press("Escape").catch(() => {});
      // An upscale that never came is not asked for again: each request takes ten minutes, and past 10 s of video costs
      // credits.
      if (err instanceof NoFile && quality === "upscaled") {
        quality = "original";
        if (job) job.note = [job.note, "Flow never delivered the upscaled file, so this is the original size"].filter(Boolean).join(" · ");
      }
      await pause(page, 2000);
    }
  }
  throw lastError;
}

export async function downloadAsset(name: string, targetStem: string, quality: DownloadQuality): Promise<string[]> {
  const page = await projectPage();
  await ensureProjectGrid(page);
  const found = await findAsset(page, name);
  if (found.kind === "scene") return downloadScene(page, found, targetStem);
  return downloadTile(page, () => tileOf(page, found), targetStem, quality, found);
}

// A scene's tile menu downloads a ZIP of its loose clips, which is not what anyone wants. The whole scene comes out as
// ONE stitched file from inside the scene view: open the scene, press "Download scene", and Flow shows "Exporting your
// scene..." before the file arrives (a 29 s scene took a few seconds). The user showed this route; verified 2026-10-01.
// Nothing may be pressed while it exports - an Escape here cancelled an earlier attempt.
async function downloadScene(page: Page, scene: FlowAsset, targetStem: string): Promise<string[]> {
  await useOwnDownloadDir(page);
  const tile = await tileOf(page, scene);
  await hoverTile(page, tile);
  const box = await tile.boundingBox();
  if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  else await tile.click();
  await page.waitForURL(/\/scene\//, { timeout: 30_000 });
  await pause(page, 3000);
  const before = downloadsNow();
  await page.getByRole("button", { name: "Download scene", exact: true }).click();
  const file = await waitForDownloadedFile(page, before, 600_000);
  const target = keepTake(file, `${targetStem}${extensionOf(file)}`);
  await page.getByRole("button", { name: "Back button to go to previous page" }).click().catch(() => {});
  await pause(page, 2000);
  await ensureProjectGrid(page).catch(() => {});
  return [target];
}
