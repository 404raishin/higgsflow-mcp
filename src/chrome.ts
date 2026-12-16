import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { setting } from "./names.js";

export const FLOW_URL = "https://flow.google.com/";
// Flow's buttons are found by their English names ("Start generation", "Download"...), so Flow has to show in English
// whatever language the Google account uses. `hl=en` on the address does that: `hl=es` turned every label Spanish on
// an English account (2026-10-13), the choice holds through Flow's in-app navigation, and the browser's own language
// changes nothing. It only lasts until the next full page load, so every load adds it and ensureEnglish re-checks.
export const inEnglish = (url: string): string => {
  const u = new URL(url);
  u.searchParams.set("hl", "en");
  return u.toString();
};
const FLOW_HOSTS = /^https:\/\/(flow\.google\.com|labs\.google\/fx)/;
export const HOME_DIR = setting("HOME") ?? join(homedir(), ".higgsflow-mcp");
/** Where finished films and pictures go. */
export const OUTPUT_ROOT = setting("OUTPUT") ?? join(homedir(), "higgsflow-mcp-out");
export const PROFILE_DIR = join(HOME_DIR, "chrome-profile");
const CDP_PORT = Number(setting("CDP_PORT") ?? 9333);
const CDP_URL = `http://127.0.0.1:${CDP_PORT}`;

const CHROME_PATHS = [
  setting("CHROME"),
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  // Windows also installs Chrome here: 32-bit builds, and per-user installs made without admin rights.
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  process.env.LOCALAPPDATA ? `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe` : undefined,
].filter((p): p is string => Boolean(p));

let browser: Browser | null = null;
// Set when this process started Chrome, until its window has been put away.
let justLaunched = false;

// The project last worked in. Chrome opens on it again after its window or the Flow tab was closed, and a job can go
// back to it.
const PROJECT_FILE = join(HOME_DIR, "last-project");
export const projectRoot = (url: string): string | undefined => /^https:\/\/flow\.google\.com\/project\/[0-9a-f-]{36}/.exec(url)?.[0];
export function lastProject(): string | undefined {
  return existsSync(PROJECT_FILE) ? projectRoot(readFileSync(PROJECT_FILE, "utf8").trim()) : undefined;
}
export function rememberProject(url: string): void {
  const root = projectRoot(url);
  if (!root || root === lastProject()) return;
  mkdirSync(HOME_DIR, { recursive: true });
  writeFileSync(PROJECT_FILE, root);
}
/** For a project that was deleted in Flow, so that nothing keeps going back to it. */
export function forgetProject(url: string): void {
  if (projectRoot(url) === lastProject()) rmSync(PROJECT_FILE, { force: true });
}

// ---- The window stays out of the way ----
// Flow works the same in a minimised window: Playwright tells the page it has the focus, and a whole image batch (hover
// menus, dragging into a collection, the download) ran in one on 2026-12-12. So the window goes down to the taskbar once
// Chrome is up and signed in, and comes up by itself only when the user has to sign in. Chrome ignores
// --start-minimized here, so it shows for a moment first. Nothing else moves it: a user who opens it keeps it open.
// HIGGSFLOW_MCP_WINDOW=show leaves it alone altogether.
const SIGNING_IN = join(HOME_DIR, "signing-in");
export const signedOut = (url: string): boolean => /\/about|accounts\.google\.com/.test(url);

async function setWindow(page: Page, windowState: "minimized" | "normal"): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { windowId } = await cdp.send("Browser.getWindowForTarget");
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState } });
  } finally {
    await cdp.detach().catch(() => {});
  }
}

export async function showForSignIn(page: Page): Promise<void> {
  mkdirSync(HOME_DIR, { recursive: true });
  writeFileSync(SIGNING_IN, "");
  await setWindow(page, "normal").catch(() => {});
  await page.bringToFront().catch(() => {});
}

// A minimised Chrome draws a resting page once a second, and every mouse action waits for a drawn frame: a click took
// 2 s instead of 0.04 (2026-12-12). While a page is being cast, even at 16 pixels, Chrome keeps drawing it at full speed.
const awake = new WeakSet<Page>();
async function keepDrawing(page: Page): Promise<void> {
  if (awake.has(page)) return;
  awake.add(page);
  try {
    const cdp = await page.context().newCDPSession(page);
    cdp.on("Page.screencastFrame", (e) => void cdp.send("Page.screencastFrameAck", { sessionId: e.sessionId }).catch(() => {}));
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 1, maxWidth: 16, maxHeight: 16, everyNthFrame: 1000 });
  } catch {
    awake.delete(page); // only slower without it
  }
}

async function tidyWindow(page: Page): Promise<void> {
  if (setting("WINDOW") === "show") return;
  if (signedOut(page.url())) {
    // Once per sign-in: a window that jumps up on every status check would be worse than none.
    if (!existsSync(SIGNING_IN)) await showForSignIn(page);
    justLaunched = false;
  } else if (justLaunched || existsSync(SIGNING_IN)) {
    justLaunched = false;
    rmSync(SIGNING_IN, { force: true });
    await setWindow(page, "minimized").catch(() => {});
  }
}

async function cdpUp(): Promise<boolean> {
  try {
    const res = await fetch(`${CDP_URL}/json/version`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

// Real Chrome with a dedicated profile: Google sign-in works normally and the
// session persists, while the user's everyday profile is never touched.
export function chromeExecutable(): string {
  const chromePath = CHROME_PATHS.find((p) => existsSync(p));
  if (!chromePath) throw new Error("Google Chrome not found. Set HIGGSFLOW_MCP_CHROME to the Chrome executable path.");
  return chromePath;
}

async function launchChrome(): Promise<void> {
  const chromePath = chromeExecutable();
  mkdirSync(PROFILE_DIR, { recursive: true });
  const child = spawn(
    chromePath,
    [
      `--user-data-dir=${PROFILE_DIR}`,
      `--remote-debugging-port=${CDP_PORT}`,
      "--no-first-run",
      "--no-default-browser-check",
      inEnglish(lastProject() ?? FLOW_URL),
    ],
    { detached: true, stdio: "ignore" },
  );
  child.unref();
  justLaunched = true;
  // Asks Chrome's own port every 250 ms for up to 20 s; asking changes nothing in the browser.
  for (const until = Date.now() + 20_000; Date.now() < until; ) {
    if (await cdpUp()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Chrome started but CDP port ${CDP_PORT} never came up.`);
}

async function getBrowser(): Promise<Browser> {
  if (browser?.isConnected()) return browser;
  if (!(await cdpUp())) await launchChrome();
  // Loaded on first use: playwright-core is most of the time it takes the MCP server to start.
  const { chromium } = await import("playwright-core");
  try {
    browser = await chromium.connectOverCDP(CDP_URL);
  } catch (e) {
    // On a Mac, Chrome keeps running after its last window is closed, and a new CDP connection then fails with
    // "Browser context management is not supported" (seen 2026-12-07 when the Flow window had no tabs left).
    // Opening one tab through DevTools' own endpoint brings a window back; then connect again.
    if (!/context management is not supported/i.test(String(e))) throw e;
    await fetch(`${CDP_URL}/json/new?${inEnglish(FLOW_URL)}`, { method: "PUT" }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 2500));
    browser = await chromium.connectOverCDP(CDP_URL);
  }
  return browser;
}

// One caller at a time: a status check and a job that both find the tab gone would otherwise open two.
let opening: Promise<Page> | undefined;
export function getFlowPage(): Promise<Page> {
  opening ??= findFlowPage().finally(() => (opening = undefined));
  return opening;
}

// The tab used last time, so another Flow tab opened in the same window does not take its place.
let ours: Page | undefined;

// The currently open Flow project, without launching Chrome. Returns undefined until a Flow tab is attached, so a cold
// start never pins new jobs to a stale `last-project` when the user already switched projects in Chrome.
export function openProject(): string | undefined {
  if (ours && !ours.isClosed()) return projectRoot(ours.url());
  return undefined;
}

// Behind whatever is open: an ordinary new tab brings a minimised window back up and takes over the tab being looked at.
async function openTab(b: Browser, context: BrowserContext): Promise<Page> {
  const cdp = await b.newBrowserCDPSession();
  try {
    const [page] = await Promise.all([
      context.waitForEvent("page", { timeout: 15_000 }),
      cdp.send("Target.createTarget", { url: "about:blank", background: true }),
    ]);
    return page;
  } finally {
    await cdp.detach().catch(() => {});
  }
}

// A look at something else in Flow from a tab of its own, closed afterwards: the Flow tab stays on its page, and the
// project seen here does not become the one new jobs go to.
export async function besideFlow<T>(look: (tab: Page) => Promise<T>): Promise<T> {
  const b = await getBrowser();
  const tab = await openTab(b, b.contexts()[0]);
  try {
    await keepDrawing(tab);
    return await look(tab);
  } finally {
    await tab.close().catch(() => {});
  }
}

async function findFlowPage(): Promise<Page> {
  const b = await getBrowser();
  const context = b.contexts()[0];
  if (!context) throw new Error("Chrome has no browser context; restart the Flow Chrome window.");
  // HIGGSFLOW_MCP_TAB (part of an address) makes a test copy drive its own tab and never the shared Flow window.
  const only = setting("TAB");
  const usable = (p: Page) => !p.isClosed() && FLOW_HOSTS.test(p.url()) && (!only || p.url().includes(only));
  const existing = ours && usable(ours) ? ours : context.pages().find(usable);
  if (only && !existing && !lastProject()?.includes(only)) throw new Error(`No Flow tab whose address contains "${only}" (HIGGSFLOW_MCP_TAB).`);
  // Someone in the middle of signing in: leave their page alone instead of opening another tab beside it.
  const signingIn = existing ? undefined : context.pages().find((p) => /^https:\/\/accounts\.google\.com\//.test(p.url()));
  if (signingIn) {
    await tidyWindow(signingIn);
    return signingIn;
  }
  const page = existing ?? (await openTab(b, context));
  if (!existing) await page.goto(inEnglish(lastProject() ?? FLOW_URL), { waitUntil: "domcontentloaded" });
  // A page that has just loaded may still be on its way to Flow's signed-out page.
  if (!existing || justLaunched) {
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(2500);
  }
  await ensureEnglish(page);
  ours = page;
  await keepDrawing(page);
  rememberProject(page.url());
  await tidyWindow(page);
  return page;
}

// Reloads Flow in English when it is showing in another language (a page the user opened by hand, or Flow redirecting
// to an address without hl). Sign-in pages are left alone.
async function ensureEnglish(page: Page): Promise<void> {
  if (!/^https:\/\/flow\.google\.com\//.test(page.url())) return;
  const lang = () => page.evaluate(() => document.documentElement.lang).catch(() => "");
  const now = await lang();
  if (!now || /^en\b/i.test(now)) return;
  await page.goto(inEnglish(page.url()), { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.documentElement.lang, null, { timeout: 15_000 }).catch(() => {});
  const after = await lang();
  if (after && !/^en\b/i.test(after)) {
    throw new Error(
      `Flow is showing in "${after}" and would not switch to English. higgsflow-mcp finds Flow's buttons by their English names. ` +
        `Add ?hl=en to the end of Flow's address in the Flow Chrome window, or set your Google account's language to English (myaccount.google.com/language).`,
    );
  }
}
