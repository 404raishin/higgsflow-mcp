// Collections: gathering a batch's tiles into one and fetching it as a single ZIP.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { HOME_DIR, inEnglish } from "../chrome.js";
import { keepTake, safeName } from "../files.js";
import { extractZip } from "../platform.js";
import type { Job } from "../queue.js";
import { downloadsNow, extensionOf, useOwnDownloadDir, waitForDownloadedFile } from "./downloads.js";
import { listAssets, mediaTile, scanView, scrollDown, scrollToTop, TILE_ID_JS, topTiles } from "./grid.js";
import { ensureProjectGrid, leaveSideMenu, pause, projectPage, step } from "./page.js";

// ---- Collections: the whole batch in ONE download (mapped live 2026-11-07, the user's idea) ----------------------
// Left menu "Library" -> `Create collection` adds an entry to list "Collections" with a textbox "Rename item".
// Cmd+click (Ctrl elsewhere - not checked on a PC) selects grid tiles (an inner ".selected"); dragging one of them
// with the key still held drops the whole selection on a collection entry. That MOVES the images out of All media
// into the collection, which also shows in the grid as a <flow-collection-tile>. In the collection's own view
// (/project/<id>/collection/<uuid>) the top bar's `More options` has `Download collection`: one ZIP of the originals,
// each named "<title with _>_<first 8 characters of its media id>.jpg". 1 image came down in 1.2 s.
const SELECT_KEY = process.platform === "darwin" ? "Meta" : "Control";

export class CollectionError extends Error {}

const collectionEntry = (page: Page, name: string) =>
  page.getByRole("list", { name: "Collections" }).getByRole("button", { name, exact: true });

async function ensureCollection(page: Page, name: string): Promise<Locator> {
  const entry = collectionEntry(page, name);
  if (await entry.isVisible().catch(() => false)) return entry;
  if (await entry.count().catch(() => 0)) {
    // It exists but the Library section is folded away.
    await page.getByRole("button", { name: "Toggle library" }).click({ timeout: 4000 }).catch(() => {});
    await leaveSideMenu(page);
    await pause(page, 600);
    if (await entry.isVisible().catch(() => false)) return entry;
  }
  const create = page.getByRole("button", { name: "Create collection" });
  if (!(await create.isVisible().catch(() => false)))
    throw new CollectionError('Flow\'s left-hand menu shows no "Create collection" button, so the images could not be gathered into one download.');
  await create.click({ timeout: 5000 });
  const box = page.getByRole("textbox", { name: "Rename item" }).first();
  await box.waitFor({ state: "visible", timeout: 8000 }).catch(() => {
    throw new CollectionError("Flow made a collection but offered no name box for it.");
  });
  await box.fill(name);
  await box.press("Enter");
  await leaveSideMenu(page);
  await pause(page, 1000);
  if (!(await entry.isVisible().catch(() => false))) throw new CollectionError(`The new collection "${name}" does not show in Flow's left-hand menu.`);
  return entry;
}

const isSelected = (tile: Locator) => tile.locator(".selected").count().then((n) => n > 0, () => false);

async function selectClick(page: Page, tile: Locator): Promise<void> {
  await tile.scrollIntoViewIfNeeded().catch(() => {});
  const box = await tile.boundingBox();
  if (!box) return;
  // Upper middle of the tile: clear of the hover buttons in the corners and the title along the bottom.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.4);
  await pause(page, 120);
  await page.keyboard.down(SELECT_KEY);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up(SELECT_KEY);
  await pause(page, 220);
}

// Selects exactly these tiles (anything selected before is let go first) and returns the last one selected, which is
// on screen and becomes the drag handle.
async function selectTiles(page: Page, ids: string[]): Promise<string | undefined> {
  for (const tile of await page.locator("flow-grid-tile-container:has(.selected)").all()) {
    const id = await tile.evaluate((t, js) => (eval(js) as (t: Element) => string | undefined)(t), TILE_ID_JS).catch(() => undefined);
    if (!id || !ids.includes(id)) await selectClick(page, tile);
  }
  await scrollToTop(page);
  const left = new Set(ids);
  let last: string | undefined;
  for (let step = 0; step < 200 && left.size; step++) {
    for (const id of [...left]) {
      const tile = mediaTile(page, id);
      if (!(await tile.count())) continue;
      if (!(await isSelected(tile))) await selectClick(page, tile);
      if (await isSelected(tile)) {
        left.delete(id);
        last = id;
      }
    }
    if (!left.size) break;
    const moved = await scrollDown(page);
    if (!moved) break;
    await pause(page, 700);
  }
  // The handle has to be on screen for the drag.
  if (last) await mediaTile(page, last).scrollIntoViewIfNeeded().catch(() => {});
  return last;
}

async function dragSelectionTo(page: Page, handle: string, entry: Locator): Promise<void> {
  const tile = await mediaTile(page, handle).boundingBox();
  const target = await entry.boundingBox();
  if (!tile || !target) throw new CollectionError("The images or the collection were not on screen for the drag.");
  const x = tile.x + tile.width / 2;
  const y = tile.y + tile.height * 0.4;
  await page.mouse.move(x, y);
  await page.keyboard.down(SELECT_KEY);
  await page.mouse.down();
  await page.mouse.move(x + 8, y + 8, { steps: 4 });
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 20 });
  await pause(page, 500);
  await page.mouse.up();
  await page.keyboard.up(SELECT_KEY);
  await pause(page, 1500);
}

// Media ids inside the open collection view (small, but walked like the grid in case it is long).
async function idsInView(page: Page): Promise<Set<string>> {
  const ids = new Set<string>();
  await scrollToTop(page);
  for (let step = 0; step < 100; step++) {
    for (const { id } of await topTiles(page)) if (id) ids.add(id);
    const moved = await scrollDown(page);
    if (!moved) break;
    await pause(page, 600);
  }
  return ids;
}

async function openCollection(page: Page, name: string): Promise<void> {
  await ensureProjectGrid(page);
  const entry = await ensureCollection(page, name);
  await entry.click({ timeout: 5000 });
  await leaveSideMenu(page);
  await page.waitForURL(/\/collection\//, { timeout: 15_000 }).catch(() => {
    throw new CollectionError(`Flow did not open the collection "${name}".`);
  });
  await pause(page, 2500);
}

// A collection's page lists images moved in during this visit only once it is loaded afresh.
async function reloadCollection(page: Page): Promise<void> {
  await page.goto(inEnglish(page.url()), { waitUntil: "domcontentloaded" });
  await page.locator("flow-grid-tile-container").first().waitFor({ state: "visible", timeout: 20_000 }).catch(() => {});
  await pause(page, 2000);
}

// In the collection's own view: top bar More options -> Download collection -> one ZIP.
async function downloadOpenCollection(page: Page, timeoutMs: number): Promise<string> {
  await useOwnDownloadDir(page);
  await page.mouse.move(2, 2); // no tile toolbar may be showing: tiles have their own "More options"
  // Flow hides its top bar once the grid is scrolled, and counting the collection scrolls it.
  await scrollToTop(page);
  await pause(page, 600);
  const before = downloadsNow();
  // The top bar's own button lives in <flow-more-options-menu>; every tile in the collection also carries a hidden
  // "More options", and .first() picked one of those once the collection held 20 (click timed out).
  await page.locator("flow-more-options-menu").getByRole("button", { name: "More options", exact: true }).first().click({ timeout: 8000 });
  const item = page.getByRole("menuitem", { name: "Download collection" });
  if (!(await item.waitFor({ state: "visible", timeout: 6000 }).then(() => true, () => false))) {
    await page.keyboard.press("Escape").catch(() => {});
    throw new CollectionError('The collection\'s menu has no "Download collection".');
  }
  await item.click();
  const zip = await waitForDownloadedFile(page, before, timeoutMs).catch(() => {
    throw new CollectionError("Flow was asked for the collection's ZIP but no file arrived.");
  });
  if (extensionOf(zip) !== ".zip") throw new CollectionError(`Flow's collection download was not a ZIP (${extensionOf(zip)}).`);
  return zip;
}

// Unpacks a collection ZIP. With `wanted`, each image is saved as its stem (matched by the media id in its name);
// without, every image keeps its own name. Returns the saved files and the ids that were not in the ZIP.
function unpackCollection(zip: string, dir: string, wanted?: { id: string; stem: string }[]): { files: string[]; saved: Map<string, string> } {
  const work = mkdtempSync(join(tmpdir(), "flow-collection-"));
  try {
    const entries = extractZip(zip, work);
    const files: string[] = [];
    const saved = new Map<string, string>();
    if (dir) mkdirSync(dir, { recursive: true });
    if (!wanted) {
      for (const p of entries) {
        files.push(keepTake(p, join(dir, safeName(basename(p, extname(p))) + extensionOf(p))));
      }
      return { files, saved };
    }
    const byId = new Map<string, string>();
    for (const p of entries) byId.set(basename(p, extname(p)).match(/_([0-9a-f]{8})$/)?.[1] ?? p, p);
    for (const w of wanted) {
      const p = byId.get(w.id.slice(0, 8));
      if (!p) continue;
      const dest = keepTake(p, `${w.stem}${extensionOf(p)}`);
      byId.delete(w.id.slice(0, 8));
      files.push(dest);
      saved.set(w.id, dest);
    }
    // Somebody may have dragged another picture into the collection: it is saved too, under its own name.
    if (dir) for (const p of byId.values()) files.push(keepTake(p, join(dir, safeName(basename(p, extname(p))) + extensionOf(p))));
    return { files, saved };
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(zip, { force: true });
  }
}

// Moves these grid images into the collection `name` and fetches them all in one ZIP, each saved as its stem.
// Never falls back to another way of downloading (the user's rule: a failed step stops and says so): it throws a
// CollectionError naming where the images are.
export async function collectAndDownload(page: Page, job: Job | undefined, name: string, wanted: { id: string; stem: string }[]): Promise<Map<string, string>> {
  try {
    return await collectAndDownloadOnce(page, job, name, wanted);
  } catch (err) {
    // Any failure in here (a Playwright timeout included) is a download problem, never a reason to generate again.
    if (err instanceof CollectionError) throw err;
    await ensureProjectGrid(page).catch(() => {});
    throw new CollectionError(`Gathering the images into the collection "${name}" stopped: ${(err as Error).message.split("\n")[0]}`);
  }
}

async function collectAndDownloadOnce(page: Page, job: Job | undefined, name: string, wanted: { id: string; stem: string }[]): Promise<Map<string, string>> {
  const ids = wanted.map((w) => w.id);
  let inside = new Set<string>();
  // A collection made earlier in this batch may already hold some of them (they are no longer in All media then).
  await ensureProjectGrid(page);
  if (await collectionEntry(page, name).count().catch(() => 0)) {
    await openCollection(page, name);
    inside = await idsInView(page);
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const todo = ids.filter((id) => !inside.has(id));
    if (!todo.length) break;
    await ensureProjectGrid(page);
    const entry = await ensureCollection(page, name);
    if (job) step(job, `selecting ${todo.length} image(s) for the collection`);
    const handle = await selectTiles(page, todo);
    if (!handle) throw new CollectionError(`None of the ${todo.length} image(s) could be selected in Flow's grid.`);
    if (job) step(job, `moving ${todo.length} image(s) into the collection "${name}"`);
    await dragSelectionTo(page, handle, entry);
    await openCollection(page, name);
    await reloadCollection(page);
    inside = await idsInView(page);
  }
  if (!page.url().includes("/collection/")) {
    await openCollection(page, name);
    inside = await idsInView(page);
  }
  const notMoved = ids.filter((id) => !inside.has(id));
  if (notMoved.length) {
    await ensureProjectGrid(page).catch(() => {});
    throw new CollectionError(
      `${notMoved.length} of ${ids.length} image(s) would not go into the collection "${name}"; they are still in All media. ` +
        `Nothing was downloaded one by one instead.`,
    );
  }
  // Flow builds the ZIP in the page from the images it has loaded, and one that has only just arrived can be left out
  // (2026-11-07: 1 of 2 missing, both there on the next try). So the ZIP is checked against the list and the
  // collection downloaded again for whatever is missing.
  // Which image becomes which file, written down first: if the download stops, downloadCollection can still name
  // every file after its scene instead of Flow's title.
  writeManifest(name, wanted);
  const saved = new Map<string, string>();
  let pending = wanted;
  const here = page.url();
  for (let attempt = 0; attempt < 4 && pending.length; attempt++) {
    // The collection page only lists images moved in during this visit once it is loaded afresh: without a reload
    // its ZIP held 8 of 20 three times running; after one, all 20.
    if (attempt) await pause(page, attempt * 5000);
    await page.goto(inEnglish(here), { waitUntil: "domcontentloaded" });
    await page.locator("flow-grid-tile-container").first().waitFor({ state: "visible", timeout: 20_000 }).catch(() => {});
    await pause(page, 2500);
    if (job) step(job, `downloading the collection "${name}" as one ZIP${attempt ? ` (again, for ${pending.length} missing)` : ""}`);
    const zip = await downloadOpenCollection(page, 60_000 + ids.length * 3000);
    for (const [id, file] of unpackCollection(zip, "", pending).saved) saved.set(id, file);
    pending = pending.filter((w) => !saved.has(w.id));
  }
  await ensureProjectGrid(page).catch(() => {});
  if (pending.length)
    throw new CollectionError(`The collection "${name}" downloaded 4 times, but ${pending.length} of ${ids.length} image(s) were never in its ZIP.`);
  return saved;
}

export interface CollectionItem {
  name: string;
  kind: "image" | "video" | "scene" | "collection";
  collection: string;
  id?: string;
  // The file a batch saved it as, e.g. scene-03: Flow's own titles do not say which scene a picture is.
  scene?: string;
}

// What is inside a collection, or inside every one of them ("all"). Its pictures are no longer in All media.
export async function listCollection(name: string): Promise<CollectionItem[]> {
  const page = await projectPage();
  await ensureProjectGrid(page);
  // The left menu names them all at once; with the menu folded away they are still tiles in the grid.
  const menu = await page.getByRole("list", { name: "Collections" }).getByRole("button").allInnerTexts().catch(() => []);
  const named = menu.map((n) => n.trim()).filter(Boolean);
  const names = named.length ? named : (await listAssets()).filter((a) => a.kind === "collection").map((a) => a.name);
  const wanted = name.toLowerCase() === "all" ? names : names.filter((n) => n.toLowerCase() === name.trim().toLowerCase());
  if (!wanted.length) throw new Error(names.length ? `This Flow project has no collection "${name}". It has: ${names.join(", ")}` : "This Flow project has no collections.");
  const found: CollectionItem[] = [];
  try {
    for (const collection of wanted) {
      await openCollection(page, collection);
      await reloadCollection(page);
      const saved = new Map(readManifest(collection)?.map((m) => [m.id, basename(m.stem)]));
      for (const { name, kind, id } of await scanView(page)) found.push({ name, kind, collection, ...(id ? { id } : {}), ...(id && saved.has(id) ? { scene: saved.get(id) } : {}) });
    }
  } finally {
    await ensureProjectGrid(page).catch(() => {});
  }
  return found;
}

const MANIFESTS = join(HOME_DIR, "collections");
const manifestFile = (name: string) => join(MANIFESTS, `${safeName(name)}.json`);

const readManifest = (name: string) => (existsSync(manifestFile(name)) ? (JSON.parse(readFileSync(manifestFile(name), "utf8")) as { id: string; stem: string }[]) : undefined);

function writeManifest(name: string, wanted: { id: string; stem: string }[]): void {
  mkdirSync(MANIFESTS, { recursive: true });
  const old = readManifest(name) ?? [];
  const merged = [...old.filter((o) => !wanted.some((w) => w.id === o.id)), ...wanted];
  writeFileSync(manifestFile(name), JSON.stringify(merged, null, 1));
}

// The whole collection in one ZIP. A collection made by an image batch is saved under the batch's scene names (its
// manifest says which image is which scene); any other collection keeps Flow's titles. Both land in `dir`: going by
// the manifest's full paths put them back in the batch's first folder, whatever folder was asked for.
export async function downloadCollection(name: string, dir: string): Promise<{ files: string[]; note?: string }> {
  const page = await projectPage();
  await openCollection(page, name);
  await page.goto(inEnglish(page.url()), { waitUntil: "domcontentloaded" });
  await pause(page, 3000);
  const zip = await downloadOpenCollection(page, 300_000);
  const manifest = readManifest(name);
  const out = unpackCollection(zip, dir, manifest?.map((m) => ({ ...m, stem: join(dir, basename(m.stem)) })));
  await ensureProjectGrid(page).catch(() => {});
  const gone = manifest?.filter((m) => !out.saved.has(m.id)).map((m) => basename(m.stem)) ?? [];
  return { files: out.files, note: gone.length ? `Not in the collection's ZIP: ${gone.join(", ")}. Flow may still hold them outside the collection (flow_assets).` : undefined };
}
