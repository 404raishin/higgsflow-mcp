// The Flow tab itself: finding and opening the project, overlays that cover it, the side menu and the account panel.
import { basename } from "node:path";
import type { Page } from "playwright-core";
import { besideFlow, FLOW_URL, forgetProject, getFlowPage, inEnglish, lastProject, projectRoot, rememberProject, signedOut } from "../chrome.js";
import { type Job, saveJobs, type Sent } from "../queue.js";
import { settingsTrigger } from "./composer.js";
import { scrollToTop } from "./grid.js";
import { setting } from "../names.js";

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

export const pause = (page: Page, ms: number) => page.waitForTimeout(ms);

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
  if (signedIn && detailed) {
    const account = inProject ? await readAccount(page).catch(() => undefined) : await accountFromOutside();
    state.plan = account?.plan;
    state.credits_remaining = account?.credits;
  }
  if (inProject && detailed) {
    state.composer = await settingsTrigger(page).innerText().then((t) => t.replace(/\s+/g, " ").trim(), () => undefined);
  }
  return state;
}

// The Flow tab on a project: the one open in the window, the one a job belongs to (`want`), or the last one used.
export async function projectPage(want?: string): Promise<Page> {
  const page = await getFlowPage();
  if (signedOut(page.url())) throw new Error((await getFlowState()).hint);
  const open = projectRoot(page.url());
  const go = want ?? open ?? lastProject();
  if (!go) throw new Error((await getFlowState()).hint);
  if (go !== open) {
    await page.goto(inEnglish(go), { waitUntil: "domcontentloaded" });
    await pause(page, 3000);
    if (projectRoot(page.url()) !== go) {
      // Flow's own answer for a project that is gone. A page that merely failed to load says nothing about the project.
      if (new URL(page.url()).pathname === "/404") forgetProject(go);
      throw new Error(`Flow would not open the project ${go}. It may have been deleted: open or create another one (flow_new_project).`);
    }
  }
  rememberProject(go);
  return page;
}

// ---- When the Flow tab goes away in the middle of a job --------------------------------------------------------
// The Flow window looks like any other Chrome window, so people use it: they close it, or type another address into the
// tab. Every step after that failed on a timeout, with a clip perhaps already paid for.
let working: { page: Page; root: string; away?: RegExp } | undefined;
export const forgetTab = (): void => {
  working = undefined;
};

export async function jobPage(job: Job): Promise<Page> {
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
export const tabGone = (): boolean =>
  !!working &&
  (working.page.isClosed() ||
    projectRoot(working.page.url()) !== working.root ||
    !!working.away?.test(new URL(working.page.url()).pathname));

// For the long waits: a page that is no longer Flow's shows no progress and no result, which looks like "not yet".
export function checkTab(): void {
  if (tabGone()) throw new Error("The Flow tab was closed or taken to another address.");
}

// Writes down that Flow is about to be asked, before the button is pressed.
export function markSent(job: Job, sent: Sent): void {
  job.sent = sent;
  job.submitted = true;
  saveJobs();
}

// Menus close on Escape; the account panel does not and needs its own close button.
export async function dismissOverlays(page: Page): Promise<void> {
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
  if (setting("DEBUG")) console.error("[higgsflow-mcp] closing Flow's What's new popup");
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
export async function clearBackdrops(page: Page): Promise<void> {
  // A notice with a Dismiss button ("Frame saved") stays until it is pressed, on top of the Back button of the agent's
  // settings: every click there waited out its time and the continuation failed (2026-12-13).
  const notice = page.locator("mat-snack-bar-container").getByRole("button", { name: "Dismiss", exact: true });
  for (let i = 0; i < 3 && (await notice.first().isVisible().catch(() => false)); i++) {
    await notice.first().click({ timeout: 3000 }).catch(() => {});
    await pause(page, 400);
  }
  const showing = page.locator(".cdk-overlay-backdrop.cdk-overlay-backdrop-showing");
  for (let i = 0; i < 4 && (await showing.count().catch(() => 0)); i++) {
    await showing.last().click({ force: true, timeout: 4000 }).catch(() => {});
    await pause(page, 500);
  }
}

// The balance only shows inside the account panel. That panel also holds "Sign out": never touch anything else in it.
export const readCredits = (page: Page): Promise<number | undefined> => readAccount(page).then((a) => a.credits);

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

// Flow shows the balance inside a project only, not on its home page or on "Project not found" (mapped 2026-12-14). With
// none open, the first project on the home page is opened beside the Flow tab, read and closed. That takes some seconds,
// so the answer stands for five minutes, also when there is no project to read it from. A failed look is tried again.
let outside: { at: number; account?: { credits?: number; plan?: string } } | undefined;
async function accountFromOutside(): Promise<{ credits?: number; plan?: string } | undefined> {
  if (outside && Date.now() - outside.at < 5 * 60_000) return outside.account;
  outside = await besideFlow(async (tab) => {
    await tab.goto(inEnglish(FLOW_URL), { waitUntil: "domcontentloaded" });
    const href = await tab.getByRole("link", { name: "Open project" }).first().getAttribute("href", { timeout: 10_000 }).catch(() => null);
    const project = projectRoot(new URL(href ?? "", tab.url()).href);
    if (!project) return undefined;
    await tab.goto(inEnglish(project), { waitUntil: "domcontentloaded" });
    await tab.getByRole("button", { name: "Account details" }).waitFor({ timeout: 20_000 });
    await pause(tab, 1500);
    return readAccount(tab);
  }).then((account) => ({ at: Date.now(), account }), () => undefined);
  return outside?.account;
}

export const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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
export async function leaveSideMenu(page: Page): Promise<void> {
  await page
    .evaluate(() => {
      const focused = document.activeElement as HTMLElement | null;
      if (focused?.closest("mat-sidenav")) focused.blur();
    })
    .catch(() => {});
}
export async function openProjectNav(page: Page, item: string): Promise<void> {
  if (await clickProjectNav(page, item)) return;
  // A page load shows the menu again in whatever state the user keeps it, and changes nothing about that choice.
  await page.goto(inEnglish(page.url()), { waitUntil: "domcontentloaded" });
  await pause(page, 3000);
  if (!(await clickProjectNav(page, item))) throw new Error(`Flow's left-hand menu is not showing, so "${item}" could not be opened. Show the menu in the Flow window and try again.`);
}

// All media: through the left-hand menu when it shows. When it does not (collapsed and scrolled away), the top bar's
// Filter menu does the same job: nothing ticked, newest first. `thorough` (the start of a job) checks that menu; a
// plain grid scan does not, so a hidden menu costs nothing.
export async function showAllMedia(page: Page, thorough = false): Promise<void> {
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

export async function ensureProjectGrid(page: Page): Promise<void> {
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

// The name a finished tile gets in Flow.
export const titleFor = (job: Job, label = job.params.file_stem) => `${basename(job.params.output_dir)}-${label}`;

// Progress the panel and flow_wait show; with HIGGSFLOW_MCP_DEBUG set, also a timed line on stderr to find slow steps.
const t0s = new WeakMap<Job, number>();
export function step(job: Job, text: string | undefined): void {
  job.progress = text;
  if (!setting("DEBUG") || !text) return;
  if (!t0s.has(job)) t0s.set(job, Date.now());
  console.error(`[higgsflow-mcp ${job.id}] ${((Date.now() - t0s.get(job)!) / 1000).toFixed(1)}s ${text}`);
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
