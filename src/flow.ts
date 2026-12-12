import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import type { CDPSession, Locator, Page } from "playwright-core";
import { HOME_DIR, getFlowPage, inEnglish, lastProject, projectRoot, rememberProject, signedOut } from "./chrome.js";
import { cleanError } from "./errors.js";
import { freeName, keepTake, safeName } from "./files.js";
import { saveJobs, type Job, type Sent } from "./queue.js";
import { extractZip } from "./platform.js";
import { isDailyLimitError, markNb3Exhausted, NB21_LABEL, normalizeModelName, recordImageUsage, shouldFallBack } from "./usage.js";

export interface FlowState {
  url: string;
  signedIn: boolean;
  inProject: boolean;
  plan?: string;
  credits_remaining?: number;
  composer?: string;
  hint?: string;
  note?: string;
}

const IMAGE_TIMEOUT_MS = 3 * 60_000;
const VIDEO_TIMEOUT_MS = 12 * 60_000;
const FAILURE_TEXT = /failed|couldn.t|unable/i;

const pause = (page: Page, ms: number) => page.waitForTimeout(ms);

// `detailed` opens the account panel to read the balance, so it must not run while a generation is driving the page.
export async function getFlowState(detailed = false): Promise<FlowState> {
  const page = await getFlowPage();
  const url = page.url();
  // Signed-out visitors are bounced to the marketing page or Google's sign-in.
  const signedIn = !signedOut(url);
  const inProject = /\/project\//.test(url);
  const state: FlowState = { url, signedIn, inProject };
  if (!signedIn) state.hint = "Not signed in. Sign in to Google in the Flow Chrome window (it comes up by itself; if it was put away, it is on the taskbar), or run `npm run login`.";
  else if (!inProject && lastProject()) state.note = `No project is open in the Flow window; work goes on in the last one used (${lastProject()}).`;
  else if (!inProject) state.hint = "Signed in, but no project is open. Make one with flow_new_project, or open one in the Flow Chrome window (it is on the taskbar).";
  else if (detailed) {
    const account = await readAccount(page).catch(() => undefined);
    state.plan = account?.plan;
    state.credits_remaining = account?.credits;
    state.composer = await settingsTrigger(page).innerText().then((t) => t.replace(/\s+/g, " ").trim(), () => undefined);
  }
  return state;
}

// The Flow tab on a project: the one open in the window, the one a job belongs to (`want`), or the last one used.
async function projectPage(want?: string): Promise<Page> {
  const page = await getFlowPage();
  if (signedOut(page.url())) throw new Error((await getFlowState()).hint);
  const open = projectRoot(page.url());
  const go = want ?? open ?? lastProject();
  if (!go) throw new Error((await getFlowState()).hint);
  if (go !== open) {
    await page.goto(inEnglish(go), { waitUntil: "domcontentloaded" });
    await pause(page, 3000);
    if (projectRoot(page.url()) !== go) throw new Error(`Flow would not open the project ${go}. It may have been deleted: open or create another one (flow_new_project).`);
  }
  rememberProject(go);
  return page;
}

// ---- When the Flow tab goes away in the middle of a job --------------------------------------------------------
// The Flow window looks like any other Chrome window, so people use it: they close it, or type another address into the
// tab. Every step after that failed on a timeout, with a clip perhaps already paid for.
let working: { page: Page; root: string; away?: RegExp } | undefined;

async function jobPage(job: Job): Promise<Page> {
  const page = await projectPage(job.project);
  job.project = projectRoot(page.url());
  const p = job.params;
  // Edits, extensions and continuations open a clip themselves, and an image batch its collection; everything else works
  // in the grid from start to end.
  const away = p.edit_asset || p.extend_asset || p.continue_from ? undefined : p.agent_scenes ? /\/(edit|scene|character|tools?)(\/|$)/ : /\/(edit|scene|character|tools?|collection)(\/|$)/;
  working = { page, root: job.project!, away };
  return page;
}

// Also when someone opened a clip to look at it: same project, but the grid the job is watching is no longer there.
const tabGone = (): boolean =>
  !!working &&
  (working.page.isClosed() ||
    projectRoot(working.page.url()) !== working.root ||
    !!working.away?.test(new URL(working.page.url()).pathname));

// For the long waits: a page that is no longer Flow's shows no progress and no result, which looks like "not yet".
function checkTab(): void {
  if (tabGone()) throw new Error("The Flow tab was closed or taken to another address.");
}

// Writes down that Flow is about to be asked, before the button is pressed.
function markSent(job: Job, sent: Sent): void {
  job.sent = sent;
  job.submitted = true;
  saveJobs();
}

const LOOK =
  "Flow had already been asked for this when it was interrupted, so it may be finished and charged. Look at flow_assets: flow_download fetches it " +
  "without paying again (an extension is in the original clip). This job does not run again by itself; call the tool again only if Flow has nothing.";

// Runs a job, and carries on when the tab disappears: from the start when nothing had been sent to Flow yet, and by
// looking for the result in Flow when it had.
export async function runJob(job: Job): Promise<string[]> {
  const p = job.params;
  const run = p.continue_from ? runContinue : p.agent_scenes ? runAgentBatch : p.edit_asset ? runEdit : p.extend_asset ? runExtend : runGeneration;
  if (existsSync(UNATTENDED)) await jobPage(job).then(restoreAgent).catch(() => {});
  for (let lost = 0; ; ) {
    working = undefined;
    if (job.sent?.look) throw new Error(LOOK);
    try {
      const files = await (job.sent && run === runGeneration ? collectSent(job) : run(job));
      job.sent = undefined;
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

// Menus close on Escape; the account panel does not and needs its own close button.
async function dismissOverlays(page: Page): Promise<void> {
  await leaveSideMenu(page);
  await closeWhatsNew(page);
  await page.keyboard.press("Escape");
  const closePanel = page.getByRole("button", { name: "Close account panel" });
  if (await closePanel.isVisible().catch(() => false)) await closePanel.click({ timeout: 5000 }).catch(() => {});
  await clearBackdrops(page);
}

// Flow's "What's new" popup (mapped 2026-12-06 after every image job of another app failed on 'Settings trigger').
// After an update Flow opens dialog "What's new" (`flow-change-log-modal`) over the project once: an iframe of slides
// whose `Next` controls are labels with role=button, and below it `View all changelogs` (closes it and leaves the
// project for /changelogs) and `Get started`. Escape and the blurred backdrop do nothing and `Get started` stays
// disabled until the last slide has been shown, so the page behind it cannot be used and every step waits out its
// timeout. This pages through the slides and presses Get started; if that never enables, View all changelogs closes
// it and the project is loaded again.
async function closeWhatsNew(page: Page): Promise<boolean> {
  const modal = page.locator("flow-change-log-modal");
  if (!(await modal.count().catch(() => 0))) return false;
  if (process.env.FLOW_MCP_DEBUG) console.error("[flow-mcp] closing Flow's What's new popup");
  const start = modal.getByRole("button", { name: "Get started" });
  const slides = modal.frameLocator("iframe");
  for (let i = 0; i < 15 && !(await start.isEnabled().catch(() => false)); i++) {
    const next = slides.getByRole("button", { name: "Next" }).locator("visible=true").first();
    if (!(await next.count().catch(() => 0))) {
      await pause(page, 700);
      continue;
    }
    await next.click({ timeout: 3000 }).catch(() => {});
    await pause(page, 600);
  }
  if (await start.isEnabled().catch(() => false)) {
    await start.click({ timeout: 5000 }).catch(() => {});
  } else {
    const back = page.url();
    const all = modal.getByRole("button", { name: "View all changelogs" });
    if (await all.count()) {
      await all.click({ timeout: 5000 }).catch(() => {});
      await page.waitForURL(/\/changelogs/, { timeout: 10_000 }).catch(() => {});
      await page.goto(inEnglish(back), { waitUntil: "domcontentloaded" });
      await pause(page, 2500);
    }
  }
  await modal.waitFor({ state: "detached", timeout: 8000 }).catch(() => {});
  if (await modal.count().catch(() => 0)) {
    throw new Error("Flow is showing its \"What's new\" popup and it would not close. Close it in the Flow window (page through it and press Get started), then try again.");
  }
  return true;
}

// Some of Flow's menus ignore Escape (the agent's model menu did, 2026-10-13), and the invisible backdrop behind an
// open menu ("cdk-overlay-backdrop settings-menu-backdrop") then swallows every click on the page: that is how an agent
// batch failed with "Could not switch Agent mode on". Clicking the backdrop is how such a menu closes, picking nothing.
async function clearBackdrops(page: Page): Promise<void> {
  const showing = page.locator(".cdk-overlay-backdrop.cdk-overlay-backdrop-showing");
  for (let i = 0; i < 4 && (await showing.count().catch(() => 0)); i++) {
    await showing.last().click({ force: true, timeout: 4000 }).catch(() => {});
    await pause(page, 500);
  }
}

// The agent's switch was renamed "Agent" -> "Flow Agent" (seen 2026-11-21); either name, and nothing else, is it.
const agentToggle = (page: Page) => page.getByRole("button", { name: /^(Flow )?Agent$/ });

// The agent's own image model, set to the newest Nano Banana like single images. Best effort: a batch never fails over it.
// Since 2026-11-21 it is a radio group "Model" inside the "Image defaults" sub-panel (radios "🍌 Nano Banana 2.1" ...).
async function pickAgentImageModel(page: Page, wanted?: string): Promise<void> {
  const group = page.locator("flow-agent-panel").getByRole("radiogroup", { name: "Model" });
  const radios = group.getByRole("radio");
  if (!(await radios.first().isVisible().catch(() => false))) return;
  // The radios are bare <input>s named by their <label>: no aria-label, no text of their own, so reading attributes gave
  // empty names and the agent silently stayed on its old model (found 2026-12-08 when Nano Banana 3 arrived). The
  // accessibility snapshot carries the computed names, in the same order as the radios.
  const names = [...(await group.ariaSnapshot()).matchAll(/- radio "((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\s+/g, " ").trim());
  const readable = names.length === (await radios.count());
  const wantedNorm = wanted ? normalizeModelName(wanted) : "";
  const index = !readable
    ? -1
    : wantedNorm
      ? names.findIndex((n) => normalizeModelName(n).includes(wantedNorm))
      : newestNanoBanana(names);
  if (index < 0 && wanted) throw new Error(`Model "${wanted}" not found in the agent's settings. Available here: ${names.join(", ")}`);
  if (index < 0 || (await radios.nth(index).isChecked().catch(() => true))) return;
  // A click on the <input> itself times out (its label takes the pointer); try the enclosing label or label text first.
  const radio = radios.nth(index);
  const label = radio.locator("xpath=ancestor::label[1]");
  const clicked = await label
    .click({ timeout: 3000 })
    .then(() => true)
    .catch(() => false);
  if (!clicked) {
    await group
      .getByText(names[index], { exact: true })
      .first()
      .click({ timeout: 3000 })
      .catch(() => radio.click({ timeout: 2000, force: true }).catch(() => {}));
  }
  await pause(page, 400);
}

// The agent settings panel replaces the composer, hiding the Agent button. Back leaves it; since 2026-11-21 the defaults
// sit one level deeper ("Image defaults"), so it can take two Backs. Changes there save as they are made.
// Since 2026-11-24 an agent conversation stays open as a panel docked on the right (`flow-agent-panel`, header with
// "Open session history", "Agent settings", "Close"). While it shows, the page's own prompt box, Settings trigger and
// Flow Agent switch are gone, so every job that needs the plain composer closes it first. Closing it ends nothing.
async function closeAgentPanel(page: Page): Promise<void> {
  const close = page.locator("flow-agent-panel .agent-panel-header").getByRole("button", { name: "Close", exact: true });
  if (await close.isVisible().catch(() => false)) {
    await close.click({ timeout: 5000 }).catch(() => {});
    await pause(page, 1000);
  }
}

async function closeAgentSettings(page: Page): Promise<void> {
  const back = page.locator("flow-agent-panel").getByRole("button", { name: "Back", exact: true });
  for (let i = 0; i < 3 && (await back.isVisible().catch(() => false)); i++) {
    await clearBackdrops(page);
    await back.click({ timeout: 5000 }).catch(() => {});
    await pause(page, 800);
  }
}

// The balance only shows inside the account panel. That panel also holds "Sign out": never touch anything else in it.
const readCredits = (page: Page): Promise<number | undefined> => readAccount(page).then((a) => a.credits);

// The plan is a short line of capitals in the same panel ("PRO", mapped 2026-12-12); the round button itself has no text.
async function readAccount(page: Page): Promise<{ credits?: number; plan?: string }> {
  await dismissOverlays(page);
  await scrollToTop(page);
  await page.getByRole("button", { name: "Account details" }).click({ timeout: 5000 });
  const link = page.getByRole("link", { name: /Google Flow credits/ });
  try {
    await link.waitFor({ state: "visible", timeout: 5000 });
    const n = Number((await link.innerText()).replace(/[^\d]/g, ""));
    const panel = await link.evaluate((el) => {
      let box: HTMLElement | null = el as HTMLElement;
      while (box && !/Switch account/.test(box.innerText)) box = box.parentElement;
      return box?.innerText ?? "";
    });
    const plan = panel.split("\n").map((l) => l.trim()).find((l) => /^(free|plus|pro|ultra)$/i.test(l));
    return { credits: Number.isNaN(n) ? undefined : n, plan };
  } finally {
    await dismissOverlays(page);
    await pause(page, 300);
  }
}

const settingsTrigger = (page: Page) => page.getByRole("button", { name: "Settings trigger" });

// Every finished tile carries its media id in data-media-id; some thumbnails also have it in the URL, but Flow
// serves signed /asb/ links with no uuid, so the attribute comes first and the URL is only a fallback.
// Video tiles at rest expose neither, and their signed thumbnail URL is re-signed over time - using it as a handle
// made old tiles look new. Titles are stable, so an id-less tile is identified by its title instead.
const TILE_ID_JS = `(tile) => {
  if (tile.querySelector("flow-collection-tile")) return undefined;
  const media = tile.querySelector("img[data-media-id], video[data-media-id], img[src], video[src]");
  const id = media && (media.getAttribute("data-media-id") || media.getAttribute("src")?.match(/[0-9a-f]{8}-[0-9a-f-]{27}/)?.[0]);
  if (id) return id;
  const title = tile.getAttribute("aria-label");
  return title ? "title:" + title : undefined;
}`;

// The grid is virtualised and the top bar hides once it is scrolled, so every step starts from the top,
// where new tiles appear.
async function scrollToTop(page: Page): Promise<void> {
  await page.evaluate(() => document.querySelectorAll(".page-container").forEach((e) => (e.scrollTop = 0)));
  await pause(page, 400);
}

// One screen down; false at the end of the grid.
const scrollDown = (page: Page): Promise<boolean> =>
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
const MEDIA_UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
const cssEscape = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, "\\a ");

// In Flow's recycling grid, DOM order is not screen order: the newest matching tile sits highest on screen, not
// necessarily first in the DOM. Skip 0x0 / hidden elements so collapsed nodes at (0,0) never beat visible tiles.
async function topmost(locator: Locator): Promise<Locator> {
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

const matchingTiles = (page: Page, id: string) =>
  page.locator(
    id.startsWith("title:")
      ? `flow-grid-tile-container[aria-label="${cssEscape(id.slice(6))}"]`
      : `flow-grid-tile-container:has([data-media-id="${cssEscape(id)}"]), flow-grid-tile-container:has([src*="${cssEscape(id)}"])`,
  );

const tileOf = (page: Page, asset: FlowAsset): Promise<Locator> =>
  topmost(
    asset.name && !(asset.kind === "image" && MEDIA_UUID.test(asset.id ?? ""))
      ? page.locator(`flow-grid-tile-container[aria-label="${cssEscape(asset.name)}"]`)
      : matchingTiles(page, asset.id!),
  );

const mediaTile = (page: Page, id: string) => matchingTiles(page, id).first();
const topMediaTile = (page: Page, id: string): Promise<Locator> => topmost(matchingTiles(page, id));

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

async function topTiles(page: Page): Promise<Tile[]> {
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
const marksNow = async (page: Page): Promise<string[]> => (await topTiles(page)).map(markOf);

// The tiles added above the ones there before Start was pressed, or undefined when the tiles on screen are not that
// grid (scrolled down, another view). Going by "an id not seen before" alone took old failures, clips further down the
// grid and other people's pictures for the result, and never saw a new clip that Flow gave the title of an old one. So
// the old tiles are found again as a row, in their order, and whatever sits above them is new.
// `unsure`: a tile that was above them is gone or has another name, so one of the new ones may be that one.
async function newTiles(page: Page, before: string[]): Promise<{ tiles: Tile[]; unsure: boolean } | undefined> {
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

type MediaKind = "image" | "video";

// Our own uploads (first and last frames, references) are never the result, nor is a tile of the wrong kind such as the
// still that "Save frame" makes on the way to a continuation.
const couldBe = (t: Tile, kind: MediaKind): boolean => !t.label.startsWith("fm-") && (t.kind === kind || (t.failed !== undefined && t.kind === "other"));

async function waitForNewMedia(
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
  const others = new Set<string>();
  const checked = new Set<string>();
  while (Date.now() < deadline) {
    await pause(page, 2000);
    checkTab();
    const added = await newTiles(page, before);
    const mine = (added?.tiles ?? []).filter((t) => couldBe(t, kind) && !others.has(t.id ?? ""));
    if (!added || (added.unsure && !mine.length)) {
      // Somebody scrolled the grid or picked a filter in the left-hand menu.
      await showAllMedia(page);
      await scrollToTop(page);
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
        continue;
      }
    }
    if (ready.length >= count) {
      const picked = ready.slice(0, count).map((t) => t.id!);
      // A video has no media id and is tracked by its title, which Flow may still change right after finishing: take
      // it only once the same titles show twice running, or the download looks for a name that no longer exists.
      const settled = !picked.some((id) => id.startsWith("title:")) || picked.join("|") === seen;
      if (settled) return picked;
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
      if (await retryErrorTile(page, page.locator("flow-grid-tile-container").nth(failed[0].at))) continue;
    }
    if (ready.length) return ready.map((t) => t.id!);
    if (job) job.sent = undefined;
    throw new Error(`Flow failed this generation ${failures} time(s) ("${reason || "Sorry, this image/video failed to generate"}"). Nothing was charged. Try again later or reword the prompt.`);
  }
  throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for Flow to finish.`);
}

async function clearPrompt(page: Page): Promise<void> {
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

async function pickAspect(page: Page, ratio: string, scope?: Locator): Promise<void> {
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
function newestNanoBanana(names: string[]): number {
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

async function pickModel(page: Page, model: string): Promise<void> {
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
    await pause(page, 400);
  }
  if (await popover.count()) await page.getByRole("button", { name: "Settings trigger" }).click({ timeout: 5000 }).catch(() => undefined);
}

async function applySettings(page: Page, job: Job): Promise<number> {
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

const ASSET_PREFIX = "asset:";

// Waits for THIS upload by its own name until Flow has finished processing it (its picture carries a media id), so
// a half-processed upload can never be taken for the next generation's result.
async function waitForUpload(page: Page, name: string, timeoutMs: number): Promise<void> {
  const tile = page.locator(`flow-grid-tile-container[aria-label="${name.replace(/"/g, '\\"')}"]:has([data-media-id])`);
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
        `The system will not let flow-mcp read ${file} (${code}). On a Mac, Desktop, Documents and Downloads are ` +
          `protected for each app: copy the file to a folder outside them (for example ${join(homedir(), "flow-mcp-out")}) and pass that path.`,
      );
    }
  }
}

// Uploads under a unique filename so the asset can be picked unambiguously afterwards.
// "asset:<name>" refers to something already in the Flow project (image, video, character) and skips the upload.
// The same file used by several scenes of one project is uploaded once and reused: without this every scene added
// another identical copy (fm-<job>-start.jpeg) to the project. Keyed by project and file content, not path: a second
// Claude session hands its files over under a new path each call (remote.ts handOver). In memory only: a new process
// uploads once more, then reuses that copy.
const uploaded = new Map<string, string>();

async function uploadAsset(page: Page, job: Job, file: string, label: string): Promise<string> {
  if (file.startsWith(ASSET_PREFIX)) return file.slice(ASSET_PREFIX.length).trim();
  if (!existsSync(file)) throw new Error(`File not found: ${file}`);
  const project = /\/project\/([0-9a-f-]+)/i.exec(page.url())?.[1] ?? "";
  const key = `${project}|${createHash("sha1").update(readFileSync(file)).digest("hex")}`;
  const known = project ? uploaded.get(key) : undefined;
  // If someone trashed the asset in Flow since, attaching it fails; restart the server to forget it.
  if (known) return known;
  const name = `fm-${job.id}-${label}${extname(file).toLowerCase()}`;
  const staging = mkdtempSync(join(tmpdir(), "flow-mcp-"));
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

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The option that stands for `name` in an open picker. Options read "<name> Image|Video", a bare character name, or
// "<voice> <description>"; a long title is cut with "…" (read live 2026-12-12). The whole name counts first: "Me" also
// begins "Metal bottle on a table".
async function optionByName(list: Locator, name: string): Promise<Locator | undefined> {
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
async function attachAsset(page: Page, opener: Locator, assetName: string): Promise<void> {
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
const composerBox = (page: Page) => page.locator("flow-project-page flow-prompt-box .ProseMirror").first();

async function activePromptBox(page: Page): Promise<Locator> {
  const agentBox = page.locator("flow-agent-panel .ProseMirror").first();
  if (await agentBox.isVisible().catch(() => false)) return agentBox;
  const mainBox = composerBox(page);
  if (await mainBox.isVisible().catch(() => false)) return mainBox;
  return page.locator("flow-agent-panel .ProseMirror, flow-project-page flow-prompt-box .ProseMirror").first();
}

async function typePrompt(page: Page, prompt: string): Promise<void> {
  const box = await activePromptBox(page);
  await box.click({ timeout: 15_000 });
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  // Enter submits in Flow, so the prompt goes in as a single line.
  await page.keyboard.type(prompt.replace(/\s*\n+\s*/g, " ").trim(), { delay: 8 });
  await pause(page, 500);
}

export type DownloadQuality = "original" | "upscaled";

async function downloadMedia(page: Page, mediaId: string, targetStem: string, quality: DownloadQuality = "original", job?: Job): Promise<string[]> {
  // A tile that has just finished rendering is still settling and the grid re-renders around it, so give it a moment.
  await scrollToTop(page);
  await pause(page, 2500);
  const matches = matchingTiles(page, mediaId);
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

// Playwright keeps a download in a per-connection temp file it can delete from under us; pointing Chrome itself at a
// directory we own makes the bytes ours the moment they land.
async function useOwnDownloadDir(page: Page): Promise<void> {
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
      if (e.state === "completed") arrived.set(e.guid, { name: arrived.get(e.guid)?.name ?? "", file });
    });
  }
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: DOWNLOAD_DIR, eventsEnabled: true });
}

// The downloads known before a new one is asked for.
const downloadsNow = (): Set<string> => new Set(arrived.keys());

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
async function waitForDownloadedFile(page: Page, before: Set<string>, timeoutMs: number, tile?: { name?: string; id?: string }): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await pause(page, 250);
    for (const [id, { name, file }] of arrived) if (!before.has(id) && file && existsSync(file) && (!owed || !tile || belongsTo(name, tile))) return file;
  }
  owed = true;
  throw new NoFile("Flow was asked for the download but Chrome never reported a finished file.");
}

// Flow reveals a tile's controls on a genuine pointer move, so the mouse is driven to the tile itself.
async function hoverTile(page: Page, tile: Locator, settleMs = 900): Promise<void> {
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

// Chrome's "allowAndName" writes each download under a bare id with NO extension, so there is nothing to copy from
// the filename and everything was landing as .mp4 - including stills, which arrived as clip-01.mp4. Read the first
// bytes instead and name the file after what it actually is.
function extensionOf(file: string): string {
  const head = Buffer.alloc(12);
  const fd = openSync(file, "r");
  try {
    readSync(fd, head, 0, 12, 0);
  } finally {
    closeSync(fd);
  }
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return ".jpeg";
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

// ---- Collections: the whole batch in ONE download (mapped live 2026-11-07, the user's idea) ----------------------
// Left menu "Library" -> `Create collection` adds an entry to list "Collections" with a textbox "Rename item".
// Cmd+click (Ctrl elsewhere - not checked on a PC) selects grid tiles (an inner ".selected"); dragging one of them
// with the key still held drops the whole selection on a collection entry. That MOVES the images out of All media
// into the collection, which also shows in the grid as a <flow-collection-tile>. In the collection's own view
// (/project/<id>/collection/<uuid>) the top bar's `More options` has `Download collection`: one ZIP of the originals,
// each named "<title with _>_<first 8 characters of its media id>.jpg". 1 image came down in 1.2 s.
const SELECT_KEY = process.platform === "darwin" ? "Meta" : "Control";

class CollectionError extends Error {}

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
async function collectAndDownload(page: Page, job: Job | undefined, name: string, wanted: { id: string; stem: string }[]): Promise<Map<string, string>> {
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
    // the collection page lists images moved in during this visit only after a fresh load (same cause as the ZIP)
    await page.goto(inEnglish(page.url()), { waitUntil: "domcontentloaded" });
    await page.locator("flow-grid-tile-container").first().waitFor({ state: "visible", timeout: 20_000 }).catch(() => {});
    await pause(page, 2000);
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

const MANIFESTS = join(HOME_DIR, "collections");
const manifestFile = (name: string) => join(MANIFESTS, `${safeName(name)}.json`);

function writeManifest(name: string, wanted: { id: string; stem: string }[]): void {
  mkdirSync(MANIFESTS, { recursive: true });
  const old = existsSync(manifestFile(name)) ? (JSON.parse(readFileSync(manifestFile(name), "utf8")) as { id: string; stem: string }[]) : [];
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
  const manifest = existsSync(manifestFile(name)) ? (JSON.parse(readFileSync(manifestFile(name), "utf8")) as { id: string; stem: string }[]) : undefined;
  const out = unpackCollection(zip, dir, manifest?.map((m) => ({ ...m, stem: join(dir, basename(m.stem)) })));
  await ensureProjectGrid(page).catch(() => {});
  const gone = manifest?.filter((m) => !out.saved.has(m.id)).map((m) => basename(m.stem)) ?? [];
  return { files: out.files, note: gone.length ? `Not in the collection's ZIP: ${gone.join(", ")}. Flow may still hold them outside the collection (flow_assets).` : undefined };
}

// Flow titles clips itself and happily reuses a title: two takes of the same scene both came back as "Woman climbing
// granite wall", which makes a clip impossible to identify by name and cost real time tonight. Renaming each finished
// tile to our own scene name fixes it at the source - the user's suggestion, and the right one.
async function renameTile(page: Page, tile: Locator, title: string): Promise<boolean> {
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

async function downloadTile(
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
        const wanted = quality === "upscaled" && (await upscaled.isVisible().catch(() => false)) ? upscaled : original;
        await wanted.click();
      }
      // Upscales are rendered on demand, so they can take minutes to appear.
      const file = await waitForDownloadedFile(page, before, quality === "upscaled" ? 600_000 : 180_000, which);
      const kind = extensionOf(file);
      let saved: string[];
      if (kind === ".zip") saved = unpackTakes(file, targetStem);
      else {
        saved = [keepTake(file, `${targetStem}${kind}`)];
      }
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

// The left-hand "Project navigation" (All media, Images, Videos, Characters...). Its Collapse button (a setting Flow
// keeps for every project) turns it into a strip of icons with no labels, and getByText("Characters") then found
// nothing visible. Each item's text holds its icon name and its label whether or not the label shows, so it is found by
// label in both states. (Why the menu used to vanish altogether: see leaveSideMenu.)
async function clickProjectNav(page: Page, item: string): Promise<boolean> {
  const button = page
    .getByRole("navigation", { name: "Project navigation" })
    .locator("button, a")
    .filter({ hasText: new RegExp(`${item}\\s*$`) })
    .first();
  if (!(await button.isVisible().catch(() => false))) return false;
  await button.click({ timeout: 5000 });
  await leaveSideMenu(page);
  return true;
}

// The left-hand menu is a Material drawer, and Escape shuts it whenever the keyboard focus is inside it. Clicking
// "All media" left the focus there, so the very next Escape (dismissOverlays runs before almost every step) shut the
// menu for the rest of the session: the user's menu vanished, "All media" was hidden from then on, and each later click
// on it waited out Playwright's 30 s default (traced with DEBUG=pw:api, 2026-10-13). Take the focus out first.
async function leaveSideMenu(page: Page): Promise<void> {
  await page
    .evaluate(() => {
      const focused = document.activeElement as HTMLElement | null;
      if (focused?.closest("mat-sidenav")) focused.blur();
    })
    .catch(() => {});
}
async function openProjectNav(page: Page, item: string): Promise<void> {
  if (await clickProjectNav(page, item)) return;
  // A page load shows the menu again in whatever state the user keeps it, and changes nothing about that choice.
  await page.goto(inEnglish(page.url()), { waitUntil: "domcontentloaded" });
  await pause(page, 3000);
  if (!(await clickProjectNav(page, item))) throw new Error(`Flow's left-hand menu is not showing, so "${item}" could not be opened. Show the menu in the Flow window and try again.`);
}

// All media: through the left-hand menu when it shows. When it does not (collapsed and scrolled away), the top bar's
// Filter menu does the same job: nothing ticked, newest first. `thorough` (the start of a job) checks that menu; a
// plain grid scan does not, so a hidden menu costs nothing.
async function showAllMedia(page: Page, thorough = false): Promise<void> {
  if (await clickProjectNav(page, "All media").catch(() => false)) return;
  const filter = page.getByRole("button", { name: "Filtering and sorting options" });
  if (!thorough || !(await filter.isVisible().catch(() => false))) return;
  await filter.click({ timeout: 5000 }).catch(() => {});
  await pause(page, 600);
  const menu = page.locator(".cdk-overlay-container");
  if (await menu.locator("input[type=checkbox]:checked").count().catch(() => 0)) {
    await page.getByRole("button", { name: "Clear all filters" }).click({ timeout: 4000 }).catch(() => {});
    await pause(page, 600);
  }
  // New tiles must come first: everything that finds a fresh result looks at the top of the grid.
  const newest = menu.locator("label", { hasText: /^\s*Newest\s*$/ }).locator("input[type=radio]");
  if ((await newest.count().catch(() => 0)) && !(await newest.first().isChecked().catch(() => true))) {
    await newest.first().click({ force: true, timeout: 4000 }).catch(() => {});
    await pause(page, 600);
  }
  await page.keyboard.press("Escape");
  await clearBackdrops(page);
}

async function ensureProjectGrid(page: Page): Promise<void> {
  await dismissOverlays(page);
  const root = page.url().match(/^https:\/\/[^/]+\/project\/[0-9a-f-]{36}/)?.[0];
  // Compared by path: an address ending in ?hl=en is already the grid.
  if (root && new URL(page.url()).pathname !== new URL(root).pathname) {
    await page.goto(inEnglish(root), { waitUntil: "domcontentloaded" });
    await pause(page, 2500);
  }
  await showAllMedia(page, true);
  await pause(page, 800);
  await scrollToTop(page);
}

// Drives one generation in the Flow tab and returns the downloaded file paths.
async function runGeneration(job: Job): Promise<string[]> {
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
    if (s.type === "image") recordImageUsage(s.model, saved.length);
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

// The name a finished tile gets in Flow.
const titleFor = (job: Job, label = job.params.file_stem) => `${basename(job.params.output_dir)}-${label}`;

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

// The prompt Flow keeps with a tile: "Reuse prompt" puts it in the composer.
async function promptOf(page: Page, target: string | Locator): Promise<string> {
  const el = typeof target === "string" ? await topMediaTile(page, target) : target;
  await hoverTile(page, el);
  await el.getByRole("button", { name: "Reuse prompt" }).click({ timeout: 6000 });
  await pause(page, 900);
  return composerBox(page).innerText();
}

const lettersOnly = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

// A Flow page that was opened after a generation started neither shows it rendering nor adds it when it is finished: the
// picture was there only after another load (2026-12-12, live). So whoever waits on a reopened page loads it again now
// and then, and an unchanged grid means nothing until it has been loaded for a good while.
const RELOAD_MS = 15_000;
const quietMs = (kind: MediaKind) => (kind === "image" ? 2.5 : 8) * 60_000;

async function reloadGrid(page: Page): Promise<void> {
  await page.goto(inEnglish(projectRoot(page.url())!), { waitUntil: "domcontentloaded" });
  await pause(page, 3000);
  await ensureProjectGrid(page);
}

// Finds and saves the result of a generation that was already sent to Flow, without sending it again. Other scenes may
// have been made since, so a tile counts only when it carries this scene's own name or exactly this scene's prompt.
async function collectSent(job: Job): Promise<string[]> {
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

export interface FlowAsset {
  name: string;
  // Only listAssets reports collections: everywhere else in this file a collection is not media and is passed over.
  kind: "image" | "video" | "scene" | "collection";
  id?: string;
}

// Walks the virtualised grid from the top and collects every tile it passes. Recycled tiles sometimes have no
// media id yet, so everything but a loaded image is keyed by title and the id is filled in from whichever pass saw it.
async function scanGrid(page: Page, stopAt?: (assets: FlowAsset[]) => boolean, collections?: Set<string>): Promise<FlowAsset[]> {
  await dismissOverlays(page);
  await showAllMedia(page);
  await pause(page, 600);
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

const CAST_DIR = join(process.env.FLOW_MCP_OUTPUT ?? join(homedir(), "flow-mcp-out"), "_cast");

// The newest portrait carries the character's name; the one before it, maybe of a namesake in another project, stays.
function asPortrait(made: string, name: string): string {
  const portrait = join(CAST_DIR, `${safeName(name)}${extensionOf(made)}`);
  if (made === portrait) return portrait;
  if (existsSync(portrait)) renameSync(portrait, freeName(portrait));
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
      const attemptRedraw = async (): Promise<void> => {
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
        for (;;) {
          await pause(page, 3000);
          const now = await portraitImg.getAttribute("src").catch(() => null);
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

// The item a title (or an image's id) means, left on screen: the whole title first, else the one title that starts that
// way. The newest clip that merely started the same used to win, and the wrong one was edited for credits.
async function findAsset(page: Page, name: string, kind?: FlowAsset["kind"]): Promise<FlowAsset> {
  const what = kind ?? "asset";
  const said = name.trim().toLowerCase();
  const right = (a: FlowAsset) => !kind || a.kind === kind;
  const exact = (a: FlowAsset) => right(a) && (a.id === name || a.name.toLowerCase() === said);
  const all = await scanGrid(page, (assets) => assets.some(exact));
  const found = all.find(exact);
  if (found) return found;
  const starts = all.filter((a) => right(a) && a.name.toLowerCase().startsWith(said));
  if (!starts.length) throw new Error(`No ${what} whose title starts with "${name}". Use flow_assets to list titles.`);
  if (starts.length > 1)
    throw new Error(`${starts.length} titles start with "${name}": ${starts.slice(0, 6).map((a) => `"${a.name}"`).join(", ")}. Give the whole title of the one you mean (flow_assets shows an id for images that share one).`);
  await scanGrid(page, (assets) => assets.some((a) => a.name === starts[0].name && a.id === starts[0].id));
  return starts[0];
}

export async function downloadAsset(name: string, targetStem: string, quality: DownloadQuality): Promise<string[]> {
  const page = await projectPage();
  await ensureProjectGrid(page);
  const found = await findAsset(page, name);
  if (found.kind === "scene") return downloadScene(page, found, targetStem);
  return downloadTile(page, () => tileOf(page, found), targetStem, quality, found);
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
  const same = (await scanGrid(page)).filter((a) => a.name === name);
  if (!same.length) throw new Error(`Nothing in the open project is called "${name}".`);
  const copies = await countTitled(page, name);
  if (copies > 1) throw new Error(`${copies} items are called "${name}", so it isn't clear which one to trash. Rename one in Flow first.`);
  // Scan again, stopping on the tile so it stays mounted in the virtual grid (no scrollToTop before acting on it).
  await scanGrid(page, (seen) => seen.some((a) => a.name === name));
  const tile = await tileOf(page, same[0]);
  await hoverTile(page, tile);
  await tile.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Move to trash", exact: true }).click();
  await pause(page, 2000);
  if (await tile.count()) throw new Error(`"${name}" is still in the project - Flow did not move it to Trash.`);
  await scrollToTop(page);
  return { trashed: name };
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

// The length the edit view shows ("Total duration: 00:04:00", minutes:seconds:frames), in seconds.
async function shownSeconds(page: Page): Promise<number | undefined> {
  const t = /Total duration:?\s*(\d+):(\d+):(\d+)/.exec(await page.locator("main").first().innerText())?.slice(1).map(Number);
  return t && t[0] * 60 + t[1] + (t[2] ? 1 : 0);
}

// Video-to-video edit in Flow's edit view ("make it sunset", "remove the cup"). Flow shows no quote here, so the
// cost is measured from the balance instead (a 4 s Omni clip cost 20 credits). The result is a new tile.
async function runEdit(job: Job): Promise<string[]> {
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

  await page.getByRole("button", { name: "Back button to go to previous page" }).click();
  await pause(page, 2500);
  await ensureProjectGrid(page);
  const fresh = await waitForNewMedia(page, before, 1, 90_000, "video");
  mkdirSync(s.output_dir, { recursive: true });
  const saved = await downloadMedia(page, fresh[0], join(s.output_dir, s.file_stem), s.download_quality, job);
  const after = await readCredits(page).catch(() => undefined);
  if (balance !== undefined && after !== undefined) job.credits = balance - after;
  return saved;
}

// Flow's Extend (mapped and run live 2026-11-24): in the clip's scene editor, the `Add clip` button after the timeline
// clip opens a menu with "Extend"; the prompt box becomes "What happens next?", and the `Settings trigger` opens an
// "Extend Length" slider (3-10, value = seconds) with a quote. Flow adds the new seconds to the SAME clip and the same
// grid tile (no new tile), so the finished file is that tile downloaded again: 3 s + 3 s came back as one 6.0 s clip
// with a seamless join. Escape with no menu open leaves the editor, so popovers are closed by clicking their trigger.
async function runExtend(job: Job): Promise<string[]> {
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
  return downloadTile(page, () => tileOf(page, longer), join(s.output_dir, s.file_stem), s.download_quality ?? "original", longer, job);
}

// The agent session panel hides the composer, so a toggle attempted underneath it does nothing at all. Leaving agent
// mode on then breaks the NEXT job, which expects the plain composer - a free character build failed that way. So this
// confirms the toggle actually landed rather than assuming the click worked.
async function setAgentMode(page: Page, on: boolean): Promise<void> {
  const agent = agentToggle(page);
  // Playwright says why a click did not land ("<div ...> intercepts pointer events", "element is not visible"); keep
  // that, so a failure names what was in the way instead of guessing.
  let why = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    await clearBackdrops(page);
    await closeAgentSettings(page);
    await closeAgentPanel(page);
    if (((await agent.getAttribute("aria-pressed").catch(() => null)) === "true") === on) return;
    await agent.click({ timeout: 8000 }).catch((err: Error) => {
      const lines = err.message.split("\n").map((l) => l.trim());
      why = (lines.find((l) => /intercepts pointer events|not visible|not enabled|detached|not stable/.test(l)) ?? lines[0]).slice(0, 200);
    });
    await pause(page, 1500);
  }
  if (((await agent.getAttribute("aria-pressed").catch(() => null)) === "true") !== on) {
    throw new Error(`Could not switch Agent mode ${on ? "on" : "off"}${why ? ` (${why})` : "; the click landed but the toggle did not change"}.`);
  }
}

// "Never" lets the agent generate without asking; it is switched back to "Always" as soon as the batch ends.
// While it is on "Never", a file says so: a program closed in the middle leaves Flow's agent spending without asking, and
// the next one puts it back.
const UNATTENDED = join(HOME_DIR, "agent-unattended");

async function setAgentSettings(page: Page, confirm: "Always" | "Never", imageAspect?: string, imageModel?: string): Promise<void> {
  // Scoped to the prompt box: Flow added a second "Settings" button to the top bar ("View settings", seen 2026-10-13),
  // and an unscoped lookup matched both and failed every agent batch.
  // Renamed "Settings" -> "Agent settings" on 2026-11-21; either name works.
  await clearBackdrops(page);
  await page.locator("flow-base-prompt-box").getByRole("button", { name: /^(Agent s|S)ettings$/ }).click();
  try {
    const panel = page.locator("flow-agent-panel");
    await page.getByRole("heading", { name: "Agent settings" }).waitFor({ state: "visible", timeout: 8000 });
    if (confirm === "Never") writeFileSync(UNATTENDED, projectRoot(page.url()) ?? "");
    await panel.getByRole("radio", { name: new RegExp(`^${confirm}`) }).click();
    if (imageAspect) {
      // Aspect, outputs and model now live in the "Image defaults" sub-panel, and every change saves by itself.
      const defaults = panel.getByRole("button", { name: /^Image defaults/ });
      if (await defaults.isVisible().catch(() => false)) {
        await defaults.click();
        await page.getByRole("heading", { name: "Image defaults" }).waitFor({ state: "visible", timeout: 8000 });
      }
      // Model first: on 2.1 a new shape could hide the model choice, as it does in the composer.
      await pickAgentImageModel(page, imageModel);
      await pickAspect(page, imageAspect, panel);
      await panel.getByRole("radio", { name: "x1", exact: true }).first().click();
    }
    await pause(page, 300);
    // The old panel had a Save button; the new one saves as you go.
    const save = page.getByRole("button", { name: "Save", exact: true });
    if (await save.isVisible().catch(() => false)) await save.click();
    await pause(page, 1200);
    if (confirm === "Always") rmSync(UNATTENDED, { force: true });
  } finally {
    // Saved or not, never leave the panel covering the composer: the next step needs the Agent button.
    await closeAgentSettings(page);
  }
}

// "Reuse prompt" on an agent-made tile opens the agent's session panel, which hides the normal composer.
async function closeAgentSession(page: Page): Promise<void> {
  const panel = page.getByRole("button", { name: "Start new session" });
  if (await panel.isVisible().catch(() => false)) {
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await pause(page, 1000);
  }
  await closeAgentPanel(page);
  const clear = page.getByRole("button", { name: "Clear prompt" });
  if (await clear.isVisible().catch(() => false)) await clear.click();
  else {
    await composerBox(page).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Delete");
  }
  await pause(page, 400);
}

const STOP_WORDS = new Set("the and with from into over under that this then than are was for her his its their onto next near across wide shot close scene image".split(" "));
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
// Scripts written without spaces are compared by pairs of characters.
const words = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[\p{L}\p{M}\p{N}']+/gu) ?? []).flatMap((w) =>
      UNSPACED.test(w) ? [...w].slice(1).map((c, i) => [...w][i] + c) : w.length >= 3 && !STOP_WORDS.has(w) ? [w] : [],
    ),
  );

// Returns, per scene, the indexes of the tiles that belong to it (best match first). A tile counts when at least
// half of the scene's meaningful words appear in the prompt Flow stored for that tile.
function matchScenes(scenes: string[], prompts: string[]): number[][] {
  // Words that most scenes share (a long common style paragraph) say nothing about WHICH scene a picture is, and they
  // drowned the distinctive ones: 8 scenes sharing one style text matched 1 of 7 pictures (2026-11-07). Match on what
  // is particular to each scene.
  const all = scenes.map(words);
  const count = new Map<string, number>();
  for (const ws of all) for (const w of ws) count.set(w, (count.get(w) ?? 0) + 1);
  const common = (w: string) => scenes.length > 2 && (count.get(w) ?? 0) >= Math.max(2, Math.ceil(scenes.length * 0.6));
  const sceneWords = all.map((ws) => {
    const own = new Set([...ws].filter((w) => !common(w)));
    return own.size >= 3 ? own : ws;
  });
  const pairs: { scene: number; tile: number; score: number }[] = [];
  prompts.forEach((prompt, tile) => {
    const have = words(prompt);
    sceneWords.forEach((want, scene) => {
      const hit = [...want].filter((w) => have.has(w)).length;
      pairs.push({ scene, tile, score: want.size ? hit / want.size : 0 });
    });
  });
  pairs.sort((x, y) => y.score - x.score);
  const out: number[][] = scenes.map(() => []);
  const usedTiles = new Set<number>();
  // First give every scene its single best tile, then hand leftover tiles to their best scene as extra takes.
  for (const firstPass of [true, false]) {
    for (const { scene, tile, score } of pairs) {
      // a third of a scene's own words is plenty once the shared boilerplate is gone (the agent paraphrases)
      if (score < 0.3 || usedTiles.has(tile) || (firstPass && out[scene].length)) continue;
      out[scene].push(tile);
      usedTiles.add(tile);
    }
  }
  return out;
}

interface RoundOutcome {
  produced: number;
  timedOut: boolean;
  // Why no scene could be saved.
  problem?: string;
  // The model's daily allowance ran out, before the first image or half-way through.
  limit?: boolean;
}

// The rest of this batch is drawn by Nano Banana 2.1.
function stepDown(job: Job): void {
  markNb3Exhausted();
  job.params.model = NB21_LABEL;
  job.note = [job.note, `Fell back from Nano Banana 3 to ${NB21_LABEL} (daily limit reached).`].filter(Boolean).join(" · ");
}

// Scenes per request to Flow's agent. 17 and 20 worked; 30 and 39 came back with nothing drawn (2026-11-07).
const AGENT_CHUNK = 20;

// One pass through Flow's agent for the given scene numbers: ask, wait, match the new tiles back to those scenes
// and download them. Returns how many scenes it actually delivered.
// Bulk downloads go at an even, human pace: as quick as the steps allow (about 2.5 s), then held to a random 4-4.4 s each
// (the user's call, 2026-10-19), in the spirit of the random pauses between generations. Before, each took ~5.6 s.
const downloadPace = () => 4000 + Math.random() * 400;

// Progress the panel and flow_wait show; with FLOW_MCP_DEBUG set, also a timed line on stderr to find slow steps.
const t0s = new WeakMap<Job, number>();
function step(job: Job, text: string | undefined): void {
  job.progress = text;
  if (!process.env.FLOW_MCP_DEBUG || !text) return;
  if (!t0s.has(job)) t0s.set(job, Date.now());
  console.error(`[flow-mcp ${job.id}] ${((Date.now() - t0s.get(job)!) / 1000).toFixed(1)}s ${text}`);
}

// One collection per batch, named after its folder and job, so a rerun never mixes with an older set.
const collectionFor = (job: Job) => `${basename(job.params.output_dir)}-${job.id}`;

async function agentRound(
  page: Page,
  job: Job,
  scenes: string[],
  indexes: number[],
  retry: boolean,
  files: string[],
  done: Set<number>,
): Promise<RoundOutcome> {
  const s = job.params;
  const aspect = s.aspect_ratio ?? "16:9";
  const base = Number(s.file_stem.match(/\d+/)?.[0] ?? 1);
  const numberOf = (i: number) => s.agent_numbers?.[i] ?? base + i;
  await ensureProjectGrid(page);
  const seenBefore = await scanGrid(page);
  // Ids are unique per generation; titles are not (the agent reuses wording).
  const before = new Set<string>(seenBefore.map((a) => a.id).filter((v): v is string => Boolean(v)));
  await scrollToTop(page);

  const clear = page.getByRole("button", { name: "Clear prompt" });
  if (await clear.isVisible().catch(() => false)) await clear.click();
  // Reference images ride along as ingredient chips, attached the way the + button does, once per round (the composer
  // is cleared between rounds). The script then names them, and each scene says which ones it uses.
  const refs = s.agent_refs ?? [];
  const assets = s.agent_ref_assets ?? [];
  if (refs.length) {
    for (const [k, name] of assets.entries()) {
      step(job, `attaching reference ${k + 1} of ${assets.length}`);
      await attachAsset(page, page.getByRole("button", { name: "Add ingredients to the prompt box" }), name);
      await pause(page, 700);
    }
    const attached = await page.getByRole("button", { name: "Ingredient" }).count();
    if (attached < assets.length) throw new Error(`Only ${attached} of ${assets.length} reference image(s) attached in the agent composer.`);
  }
  const usesOf = (i: number) => s.agent_scene_refs?.[i];
  const script = indexes
    .map((i) => {
      const uses = usesOf(i);
      const tag = !refs.length || !uses ? "" : uses.length ? ` (use references: ${uses.join(", ")})` : " (no reference)";
      return `Scene ${numberOf(i)}${tag}: ${scenes[i].replace(/\s*\n+\s*/g, " ").trim()}`;
    })
    .join(" ");
  const legend = refs.length
    ? ` The ${refs.length} attached image(s) are references: ${refs.map((r, k) => `${assets[k] ?? `image ${k + 1}`} is ${r.name}`).join("; ")}. ` +
      `Whenever a scene shows one of them, keep it exactly as it looks in its reference (face, hair, clothing, shape, colours), ` +
      `but stage each scene as its own description says; the references are for likeness only, never copy their pose or background.`
    : "";
  const lead = retry
    ? `${indexes.length} image(s) from the last batch failed to generate. Generate them again now, one image per scene`
    : `Generate exactly ${indexes.length} separate images, one image per scene, in scene order`;
  const ask = `${lead}. Images only, never video. ${aspect} aspect ratio. Do not ask questions, generate them now.${legend} ${script}`;
  await composerBox(page).click();
  await page.keyboard.insertText(ask);
  await pause(page, 800);
  const start = page.getByRole("button", { name: "Start generation" });
  if (!(await start.isEnabled())) throw new Error("Flow's agent did not accept the script (Start generation stayed disabled).");
  const textBefore = new Set((await page.locator("body").innerText().catch(() => "")).split("\n").map((l) => l.trim()));
  markSent(job, { before: [...before], count: indexes.length, agent: { indexes } });
  await start.click();
  return agentCollect(page, job, scenes, files, done, textBefore);
}

// The second half of a round: waits for what the agent was asked (job.sent), matches it to the scenes and downloads it.
// Also where a batch goes on after the tab or the program went away: Flow keeps drawing without them.
async function agentCollect(page: Page, job: Job, scenes: string[], files: string[], done: Set<number>, textBefore?: Set<string>): Promise<RoundOutcome> {
  const s = job.params;
  const base = Number(s.file_stem.match(/\d+/)?.[0] ?? 1);
  const numberOf = (i: number) => s.agent_numbers?.[i] ?? base + i;
  const { indexes } = job.sent!.agent!;
  const before = new Set(job.sent!.before);
  // Already matched when it was interrupted: some may be in the collection by now and no longer in the grid.
  if (job.sent!.agent!.wanted) return deliver(page, job, job.sent!.agent!.wanted, files, done, numberOf, false);
  if (!textBefore) {
    let seen = 0;
    for (let since = Date.now(); Date.now() - since < quietMs("image"); ) {
      checkTab();
      const now = (await scanGrid(page)).filter((t) => t.id && !before.has(t.id) && t.kind === "image").length;
      step(job, `looking in Flow for the images asked for before the interruption (${now} of ${indexes.length} there)`);
      if (now >= indexes.length) break;
      if (now !== seen) since = Date.now();
      seen = now;
      await pause(page, RELOAD_MS);
      checkTab();
      await reloadGrid(page);
    }
  }

  // The agent shows a Stop button while it works and "NN%" on every tile it is rendering.
  const deadline = Date.now() + (3 * 60_000 + indexes.length * 30_000);
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  let idleSince = 0;
  let timedOut = false;
  for (;;) {
    await pause(page, 3000);
    checkTab();
    const pending = (await topTiles(page)).filter((t) => t.percent);
    const working = pending.length > 0 || (await stop.isVisible().catch(() => false));
    step(job, working ? (pending.length ? `${pending.length} rendering` : "the agent is working") : "the agent has finished");
    if (working) idleSince = 0;
    else if (!idleSince) idleSince = Date.now();
    else if (Date.now() - idleSince > 8000) break;
    if (Date.now() > deadline) {
      // A tile that hangs must not sink the batch: stop the agent and keep whatever finished.
      timedOut = true;
      if (await stop.isVisible().catch(() => false)) await stop.click().catch(() => {});
      await pause(page, 2000);
      break;
    }
  }

  let fresh = (await scanGrid(page)).filter((t) => t.id && !before.has(t.id) && !t.name.startsWith("fm-") && t.kind === "image");
  const said = (await page.locator("body").innerText().catch(() => ""))
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 12 && !textBefore?.has(l) && !/^\d+%/.test(l) && !l.startsWith("Generate exactly") && !l.includes("Scene 1"))
    .join(" ");
  // Read now: the next round takes this line for old text. After an interruption (no textBefore) its age is unknown.
  const limit = fresh.length > 0 && fresh.length < indexes.length && Boolean(textBefore) && shouldFallBack(s.model, said);
  if (!fresh.length) {
    // Nothing drawn: keep what the agent wrote instead, so the reason reaches the user rather than a silent retry.
    const reply = said.slice(0, 600);
    // When Nano Banana 3 hits its daily allowance, Flow's Agent UI renders an inline "Switch to 🍌 Nano Banana 2.1" button.
    // Click it automatically so the batch continues in-place instead of failing.
    if (shouldFallBack(s.model, said)) {
      const switchBtn = page.getByRole("button", { name: /Switch to.*Nano Banana 2\.1/i }).first();
      if (await switchBtn.isVisible().catch(() => false)) {
        step(job, `switching to ${NB21_LABEL} (Nano Banana 3 daily limit reached)`);
        stepDown(job);
        await switchBtn.click({ timeout: 5000 }).catch(() => {});
        await pause(page, 3000);
        const switchDeadline = Date.now() + (3 * 60_000 + indexes.length * 30_000);
        let switchIdle = 0;
        for (;;) {
          await pause(page, 3000);
          checkTab();
          const pending = (await topTiles(page)).filter((t) => t.percent);
          const working = pending.length > 0 || (await stop.isVisible().catch(() => false));
          step(job, working ? (pending.length ? `${pending.length} rendering (${NB21_LABEL})` : `the agent is working (${NB21_LABEL})`) : "the agent has finished");
          if (working) switchIdle = 0;
          else if (!switchIdle) switchIdle = Date.now();
          else if (Date.now() - switchIdle > 8000) break;
          if (Date.now() > switchDeadline) {
            timedOut = true;
            if (await stop.isVisible().catch(() => false)) await stop.click().catch(() => {});
            await pause(page, 2000);
            break;
          }
        }
        fresh = (await scanGrid(page)).filter((t) => t.id && !before.has(t.id) && !t.name.startsWith("fm-") && t.kind === "image");
      }
    }
    if (!fresh.length) {
      await closeAgentSession(page);
      job.sent = undefined;
      // Judged on everything it said: the line about the limit can come after a long introduction.
      const limit = Boolean(textBefore) && shouldFallBack(s.model, said);
      return { produced: 0, timedOut, limit, problem: `it drew nothing${reply ? `; it said: "${reply}"` : ""}.` };
    }
  }

  // Tiles finish in any order and the agent rewords prompts, so each image is matched back to its scene by the
  // prompt Flow stored for it ("Reuse prompt" puts that text in the composer).
  const prompts: string[] = [];
  for (const [k, tile] of fresh.entries()) {
    step(job, `matching image ${k + 1} of ${fresh.length} to its scene`);
    await scanGrid(page, (seen) => seen.some((x) => x.id === tile.id));
    prompts.push(await promptOf(page, tile.id!).catch(() => ""));
  }
  await closeAgentSession(page);

  const assigned = matchScenes(
    indexes.map((i) => scenes[i]),
    prompts,
  );
  const drop = Number(process.env.FLOW_MCP_SIMULATE_MISSING ?? 0); // test hook: pretend this scene number failed
  mkdirSync(s.output_dir, { recursive: true });
  const wanted: { scene: number; id: string; stem: string }[] = [];
  for (const [n, tileIndexes] of assigned.entries()) {
    const sceneIndex = indexes[n];
    if (!tileIndexes.length || (numberOf(sceneIndex) === drop && !s.agent_numbers)) continue;
    for (const [v, tileIndex] of tileIndexes.entries())
      wanted.push({ scene: sceneIndex, id: fresh[tileIndex].id!, stem: join(s.output_dir, `scene-${String(numberOf(sceneIndex)).padStart(2, "0")}${v ? `-v${v + 1}` : ""}`) });
  }
  if (!wanted.length) {
    job.sent = undefined;
    const titles = [...new Set(fresh.map((t) => `"${t.name}"`))].slice(0, 8).join(", ");
    return { produced: 0, timedOut, problem: `it drew ${fresh.length} image(s), but their prompts match none of the scenes, so it is not clear which is which. They are in Flow (${titles}): flow_download fetches them by title.` };
  }
  job.sent!.agent!.wanted = wanted;
  saveJobs();
  return { ...(await deliver(page, job, wanted, files, done, numberOf, timedOut)), limit };
}

async function deliver(
  page: Page,
  job: Job,
  wanted: { scene: number; id: string; stem: string }[],
  files: string[],
  done: Set<number>,
  numberOf: (i: number) => number,
  timedOut: boolean,
): Promise<RoundOutcome> {
  const s = job.params;
  const had = files.length;
  let produced = 0;
  if ((s.download_quality ?? "original") === "original" && wanted.length) {
    // The user's way (2026-11-07): gather the whole batch into one collection and fetch it as ONE ZIP, instead of a
    // tile menu per image (4.2 s each). Originals only; an upscaled batch still goes tile by tile.
    const saved = await collectAndDownload(page, job, collectionFor(job), wanted);
    files.push(...saved.values());
  } else {
    for (const w of wanted) {
      const started = Date.now();
      // New tiles sit at the top of the grid, so a scan is only needed when this one has scrolled out of the page.
      if (!(await mediaTile(page, w.id).count())) await scanGrid(page, (seen) => seen.some((x) => x.id === w.id));
      step(job, `downloading scene ${numberOf(w.scene)}`);
      files.push(...(await downloadTile(page, mediaTile(page, w.id), w.stem, s.download_quality ?? "original", { id: w.id }, job)));
      await pause(page, Math.max(0, downloadPace() - (Date.now() - started)));
    }
  }
  recordImageUsage(s.model, files.length - had);
  for (const scene of new Set(wanted.map((w) => w.scene))) {
    done.add(scene);
    produced++;
  }
  job.sent = undefined;
  saveJobs();
  return { produced, timedOut };
}

// Hands a whole multi-scene script to Flow's own agent, which generates every image in parallel (seconds instead
// of one paced job per scene). Scenes the agent drops are asked for again, then re-run one by one as a last resort.
// Continues a clip from its own last frame WITH characters still attached - the combination the composer refuses.
// Flow's composer offers Frames OR Ingredients, never both, but agent mode does both, and this is the route the user
// demonstrated: save the clip's last frame, Animate that image (which switches Flow into agent mode by itself), then
// add the avatar or character as a second chip. Verified step by step against the live UI on 2026-09-20.
async function runContinue(job: Job): Promise<string[]> {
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
    const saved = await downloadMedia(page, fresh[0], join(s.output_dir, s.file_stem), s.download_quality, job);
    const after = await readCredits(page).catch(() => undefined);
    if (balance !== undefined && after !== undefined) job.credits = balance - after;
    return saved;
  } finally {
    // On a tab that is gone, or showing something else by now, there is nothing to put back; runJob does it on the new one.
    if (!tabGone()) await restoreAgent(page);
  }
}

// Leaves the composer the way the rest of the driver expects to find it. Order matters: the session panel has to go
// first and the grid has to be back, otherwise the toggles below are clicking at something that is not there.
async function restoreAgent(page: Page): Promise<void> {
  await closeAgentSession(page).catch(() => {});
  await pause(page, 1500);
  await ensureProjectGrid(page).catch(() => {});
  await setAgentMode(page, true).catch(() => {});
  await setAgentSettings(page, "Always").catch(() => {});
  await setAgentMode(page, false).catch(() => {});
  const clear = page.getByRole("button", { name: "Clear prompt" });
  if (await clear.isVisible().catch(() => false)) await clear.click().catch(() => {});
}

async function runAgentBatch(job: Job): Promise<string[]> {
  const page = await jobPage(job);
  const s = job.params;
  const scenes = s.agent_scenes!;

  await ensureProjectGrid(page);
  const balance = await readCredits(page).catch(() => undefined);

  const files: string[] = [];
  const done = new Set<number>();
  const firstNumber = Number(s.file_stem.match(/\d+/)?.[0] ?? 1);
  const numberOf = (i: number) => s.agent_numbers?.[i] ?? firstNumber + i;
  let agentTimedOut = false;
  let agentRetries = 0;
  let agentProblem = "";
  let collectionProblem = "";
  // Scene numbers are handed out once (core.ts), so a scene already on disk under its number is this batch's own.
  if (existsSync(s.output_dir)) {
    const saved = readdirSync(s.output_dir);
    for (const i of scenes.keys()) {
      const have = saved.filter((f) => new RegExp(`^scene-${String(numberOf(i)).padStart(2, "0")}(-v\\d+)?\\.`).test(f));
      if (have.length && !job.sent?.agent?.indexes.includes(i)) {
        files.push(...have.map((f) => join(s.output_dir, f)));
        done.add(i);
      }
    }
  }
  try {
    if (job.sent?.agent) {
      step(job, "looking in Flow for the images asked for before the interruption");
      await ensureProjectGrid(page);
      await agentCollect(page, job, scenes, files, done);
    }
    // References are uploaded once with readable names (the agent sees them), before Agent mode hides the upload menu.
    if (s.agent_refs?.length && !s.agent_ref_assets?.length) {
      await setAgentMode(page, false);
      const assets: string[] = [];
      for (const [k, r] of s.agent_refs.entries()) {
        step(job, `uploading reference ${k + 1} of ${s.agent_refs.length} (${r.name})`);
        const label = r.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || `ref${k + 1}`;
        assets.push(await uploadAsset(page, job, r.image, label));
      }
      s.agent_ref_assets = assets;
    }
    step(job, "switching Agent mode on");
    await setAgentMode(page, true);
    step(job, "setting the agent to generate without asking");
    await setAgentSettings(page, "Never", s.aspect_ratio ?? "16:9", s.model);
    rounds: for (let round = 0; round < 3; round++) {
      const todo = scenes.map((_, i) => i).filter((i) => !done.has(i));
      if (!todo.length) break;
      if (round) {
        agentRetries += todo.length;
        job.progress = `asking the agent again for ${todo.length} scene(s)`;
      }
      for (let c = 0; c < todo.length; c += AGENT_CHUNK) {
        const chunk = todo.slice(c, c + AGENT_CHUNK);
        if (todo.length > AGENT_CHUNK) step(job, `asking the agent for scenes ${numberOf(chunk[0])}-${numberOf(chunk[chunk.length - 1])}`);
        const asked = s.model;
        const out = await agentRound(page, job, scenes, chunk, round > 0, files, done);
        agentTimedOut ||= out.timedOut;
        if (out.limit) stepDown(job);
        // Also after the agent's own "Switch to ..." button: that one answers a single request, not the ones after it.
        if (s.model !== asked) {
          step(job, `switching agent to ${s.model} for the rest`);
          await setAgentSettings(page, "Never", s.aspect_ratio ?? "16:9", s.model);
        }
        if (!out.produced) {
          // Nano Banana 3 ran out before the first image: ask for this chunk once more, on the model just set.
          if (out.limit) {
            const retryOut = await agentRound(page, job, scenes, chunk, false, files, done);
            agentTimedOut ||= retryOut.timedOut;
            if (retryOut.produced) continue;
            if (!done.size) agentProblem = retryOut.problem!;
            break rounds;
          }
          // Nothing came of a whole request: stop asking the agent, and never quietly switch to one by one.
          if (!done.size) agentProblem = out.problem!;
          break rounds;
        }
      }
    }
  } catch (err) {
    if (tabGone()) throw err; // runJob opens the tab again and goes on
    // A download that stopped is NOT a reason to make the images again or to fetch them another way: they exist in
    // Flow. Stop, and say where they are.
    if (err instanceof CollectionError) collectionProblem = err.message;
    // Agent mode could not be used (2026-10-13: "Could not switch Agent mode on" failed a whole 11-image batch with
    // nothing made). Whatever the agent did not deliver is made one by one below instead: slower, but the batch still
    // ends with every image.
    else agentProblem = (err as Error).message;
  } finally {
    if (!tabGone()) {
      step(job, "putting the agent settings back");
      await restoreAgent(page);
    }
  }

  // Agent mode failing outright is NOT a reason to make the whole batch one image at a time (the user, 2026-11-07:
  // "I always see you creating one by one"). Stop and say why; the one-by-one route is only for the few scenes a
  // working agent dropped.
  if (agentProblem && !done.size) {
    // Each image model has its own daily allowance (2026-12-12: Nano Banana 3 ran out, 2.1 and 2 Lite were still offered).
    const spent = /\b0 images left\b/i.test(agentProblem) ? ' To go on now, call again with model "Nano Banana 2.1".' : "";
    throw new Error(`Flow's agent could not run this batch: ${agentProblem} Nothing was made one by one instead.${spent}`);
  }
  if (collectionProblem) {
    throw new Error(
      `${collectionProblem} The images are in Flow (collection "${collectionFor(job)}" if they were moved there): ` +
        `flow_download with collection "${collectionFor(job)}" fetches them as one ZIP without generating anything. ` +
        (files.length ? `Saved before it stopped: ${files.length} file(s) in ${s.output_dir}.` : "Nothing was saved yet."),
    );
  }

  // Anything the agent still has not delivered is generated one by one, which is slower but exact.
  const missing = scenes.map((_, i) => i).filter((i) => !done.has(i));
  const failed: number[] = [];
  const stillFails = Number(process.env.FLOW_MCP_SIMULATE_FAILED ?? 0); // test hook: pretend this scene failed for good
  // A scene made one by one keeps its references: the uploaded copies when there are some, else the original files.
  const refsFor = (i: number): string[] | undefined => {
    const refs = s.agent_refs ?? [];
    if (!refs.length) return undefined;
    const uses = s.agent_scene_refs?.[i];
    const picked = refs
      .map((r, k) => ({ r, k }))
      .filter(({ r }) => !uses || uses.some((u) => u.toLowerCase() === r.name.toLowerCase()))
      .slice(0, 3);
    return picked.length ? picked.map(({ r, k }) => (s.agent_ref_assets?.[k] ? `${ASSET_PREFIX}${s.agent_ref_assets[k]}` : r.image)) : undefined;
  };
  // One by one is only for the odd scene a working agent dropped. More than a few go back as "still failed", and
  // Retry asks the agent again for just those, in bulk.
  const MAX_ONE_BY_ONE = 3;
  if (missing.length > MAX_ONE_BY_ONE) {
    failed.push(...missing.map(numberOf));
    missing.length = 0;
  }
  for (const [n, i] of missing.entries()) {
    job.progress = `re-running scene ${numberOf(i)} one by one (${n + 1}/${missing.length})`;
    if (numberOf(i) === stillFails && !job.params.agent_numbers) {
      failed.push(numberOf(i));
      continue;
    }
    const single: Job = {
      ...job,
      sent: undefined,
      files: [],
      params: {
        prompt: scenes[i],
        type: "image",
        model: s.model,
        max_credits: 0,
        reference_images: refsFor(i),
        aspect_ratio: s.aspect_ratio,
        download_quality: s.download_quality,
        output_dir: s.output_dir,
        file_stem: `scene-${String(numberOf(i)).padStart(2, "0")}`,
      },
    };
    let ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
      if (attempt || n) await pause(page, 8000);
      try {
        files.push(...(await runGeneration(single)));
        ok = true;
      } catch {
        /* one more attempt, then give up on this scene */
      }
      // `single` is a copy: without this the next scene runs into the same limit, and nobody is told.
      if (single.params.model === NB21_LABEL && s.model !== NB21_LABEL) stepDown(job);
    }
    if (!ok) failed.push(numberOf(i));
  }
  job.failed_scenes = failed.length ? failed : undefined;
  step(job, "reading the credit balance");
  const left = await readCredits(page).catch(() => undefined);
  step(job, undefined);
  files.sort();
  job.note = [
    // What still needs doing first: the panel shows only the start of a long note.
    failed.length ? `still failed: scene ${failed.join(", ")} (use Retry)` : "",
    agentProblem ? `agent mode failed (${agentProblem}), so the images were made one by one` : "",
    agentTimedOut ? "the agent stalled and was stopped" : "",
    `${done.size} of ${scenes.length} scenes came from the agent`,
    s.agent_refs?.length ? `${s.agent_refs.length} reference image(s) attached` : "",
    agentRetries ? `${agentRetries} asked again` : "",
    missing.length > failed.length ? `${missing.length - failed.length} re-run one by one` : "",
    job.note, // which model drew it, when that changed on the way
  ]
    .filter(Boolean)
    .join(" · ");
  if (!files.length) throw new Error("No image could be generated for any scene. Open the Flow tab to see what Flow reported.");

  if (balance !== undefined && left !== undefined) job.credits = balance - left;
  return files;
}

// A fresh Flow project, so a film can start from scratch without anyone clicking. Mapped live (2026-10-30): Flow's home
// page has one button "New project", which opens /project/<uuid>; on the project page the name is a text box whose
// accessible name is "Editable text" (it holds Flow's default name, e.g. "Oct 29 - 22:17").
export async function createProject(title?: string): Promise<{ id: string; url: string; title: string }> {
  const page = await getFlowPage();
  await page.goto(inEnglish("https://flow.google.com/"), { waitUntil: "domcontentloaded" });
  const button = page.getByRole("button", { name: /new project/i }).first();
  await button.waitFor({ state: "visible", timeout: 30_000 }).catch(() => {
    throw new Error("Flow's home page shows no \"New project\" button. Check the Flow window is signed in.");
  });
  await button.click();
  await page.waitForURL(/\/project\/[0-9a-f-]{36}/, { timeout: 30_000 }).catch(() => {
    throw new Error("Pressed \"New project\" but Flow did not open a project within 30 s.");
  });
  const id = page.url().match(/\/project\/([0-9a-f-]{36})/)![1];
  const name = page.getByRole("textbox", { name: "Editable text" }).first();
  await name.waitFor({ state: "visible", timeout: 15_000 }).catch(() => undefined);
  if (title?.trim()) {
    await name.fill(title.trim()).catch(() => undefined);
    await name.press("Enter").catch(() => undefined);
    await page.waitForTimeout(1200);
  }
  const shown = (await name.inputValue().catch(() => "")) || title || "";
  const url = `https://flow.google.com/project/${id}`;
  rememberProject(url);
  return { id, url, title: shown };
}
