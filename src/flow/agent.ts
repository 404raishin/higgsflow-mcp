// Flow's own agent: its settings, and image batches asked of it in one request.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Page } from "playwright-core";
import { HOME_DIR, projectRoot } from "../chrome.js";
import { type Job, saveJobs } from "../queue.js";
import { NB21_LABEL, normalizeModelName, recordImageUsage, shouldFallBack } from "../usage.js";
import { collectAndDownload, CollectionError } from "./collections.js";
import { ASSET_PREFIX, attachAsset, composerBox, newestNanoBanana, noteMissingDetail, pickAspect, pickImageDetail, uploadAsset } from "./composer.js";
import { downloadTile } from "./downloads.js";
import { quietMs, RELOAD_MS, reloadGrid, runGeneration, stepDown } from "./generate.js";
import { mediaTile, promptOf, scanGrid, scrollToTop, topTiles } from "./grid.js";
import { checkTab, clearBackdrops, ensureProjectGrid, jobPage, markSent, pause, readCredits, step, tabGone } from "./page.js";
import { setting } from "../names.js";

// The agent's switch was renamed "Agent" -> "Flow Agent" (seen 2026-11-21); either name, and nothing else, is it.
const agentToggle = (page: Page) => page.getByRole("button", { name: /^(Flow )?Agent$/ });

// The agent's own image model, set to the newest Nano Banana like single images. Best effort: a batch never fails over it.
// Since 2026-11-21 it is a radio group "Model" inside the "Image defaults" sub-panel (radios "🍌 Nano Banana 2.1" ...).
// Answers with the name of the model that should now be on, or undefined when the panel shows no choice.
async function pickAgentImageModel(page: Page, wanted?: string): Promise<string | undefined> {
  const group = page.locator("flow-agent-panel").getByRole("radiogroup", { name: "Model" });
  const radios = group.getByRole("radio");
  if (!(await radios.first().isVisible().catch(() => false))) return undefined;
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
  if (index < 0 || (await radios.nth(index).isChecked().catch(() => true))) return names[index];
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
  return names[index];
}

// The agent settings panel replaces the composer, hiding the Agent button. Back leaves it; since 2026-11-21 the defaults
// sit one level deeper ("Image defaults"), so it can take two Backs. Changes there save as they are made.
// Since 2026-11-24 an agent conversation stays open as a panel docked on the right (`flow-agent-panel`, header with
// "Open session history", "Agent settings", "Close"). While it shows, the page's own prompt box, Settings trigger and
// Flow Agent switch are gone, so every job that needs the plain composer closes it first. Closing it ends nothing.
export async function closeAgentPanel(page: Page): Promise<void> {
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

// The agent session panel hides the composer, so a toggle attempted underneath it does nothing at all. Leaving agent
// mode on then breaks the NEXT job, which expects the plain composer - a free character build failed that way. So this
// confirms the toggle actually landed rather than assuming the click worked.
export async function setAgentMode(page: Page, on: boolean): Promise<void> {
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
export const UNATTENDED = join(HOME_DIR, "agent-unattended");

// Says whether Flow kept them: false when every attempt was undone.
export async function setAgentSettings(page: Page, confirm: "Always" | "Never", imageAspect?: string, imageModel?: string, job?: Job): Promise<boolean> {
  // Scoped to the prompt box: Flow added a second "Settings" button to the top bar ("View settings", seen 2026-10-13),
  // and an unscoped lookup matched both and failed every agent batch.
  // Renamed "Settings" -> "Agent settings" on 2026-11-21; either name works.
  await clearBackdrops(page);
  await page.locator("flow-base-prompt-box").getByRole("button", { name: /^(Agent s|S)ettings$/ }).click();
  try {
    const panel = page.locator("flow-agent-panel");
    await page.getByRole("heading", { name: "Agent settings" }).waitFor({ state: "visible", timeout: 8000 });
    if (confirm === "Never") writeFileSync(UNATTENDED, projectRoot(page.url()) ?? "");
    // Every change saves ALL the settings, and an earlier save that comes back late puts an old value back: on a new
    // project the model just picked was Nano Banana 3 again by the time the outputs were set (2026-12-13, a batch then
    // ran into 3's empty allowance). So what the panel shows is read again once it is quiet, and set again if needed.
    let held = false;
    for (let attempt = 0; attempt < 4 && !held; attempt++) {
      const choice = panel.getByRole("radio", { name: new RegExp(`^${confirm}`) });
      if (!(await choice.isChecked().catch(() => false))) await choice.click();
      held = !imageAspect;
      if (!imageAspect) break;
      // Aspect, outputs and model live in the "Image defaults" sub-panel, whose button sums them up.
      const defaults = panel.getByRole("button", { name: /^Image defaults/ });
      const grouped = await defaults.isVisible().catch(() => false);
      if (grouped) {
        await defaults.click();
        await page.getByRole("heading", { name: "Image defaults" }).waitFor({ state: "visible", timeout: 8000 });
      }
      // Model first: on 2.1 a new shape could hide the model choice, as it does in the composer.
      const model = await pickAgentImageModel(page, imageModel);
      await pickAspect(page, imageAspect, panel);
      // The button that sums up the defaults leaves these two out, so they only count as kept once they are found unchanged.
      const detail = job ? await pickImageDetail(page, panel, job.params, 1500) : { changed: false, missing: [] };
      if (job) noteMissingDetail(job, detail.missing);
      const single = panel.getByRole("radio", { name: "x1", exact: true }).first();
      if (!(await single.isChecked().catch(() => false))) await single.click();
      held = !grouped;
      if (!grouped) break;
      await clearBackdrops(page);
      await panel.getByRole("button", { name: "Back", exact: true }).click({ timeout: 5000 });
      await pause(page, 1500);
      const shown = normalizeModelName(await defaults.innerText().catch(() => ""));
      const kept = (!model || shown.includes(`${normalizeModelName(model)},`)) && shown.includes(`${imageAspect},`) && /\b1 output\b/.test(shown);
      held = kept && !detail.changed && (await choice.isChecked().catch(() => true));
    }
    await pause(page, 300);
    // The old panel had a Save button; the new one saves as you go.
    const save = page.getByRole("button", { name: "Save", exact: true });
    if (await save.isVisible().catch(() => false)) await save.click();
    await pause(page, 1200);
    if (confirm === "Always") rmSync(UNATTENDED, { force: true });
    return held;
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

// Also when the batch asked for 2.1 and the agent used 3 all the same: its own button and a second request both help then.
const ranOut = (model: string | undefined, said: string): boolean =>
  shouldFallBack(model, said) || (normalizeModelName(model ?? "").includes("2.1") && /nano banana 3 has 0 images left/i.test(said));

interface RoundOutcome {
  produced: number;
  timedOut: boolean;
  // Why no scene could be saved.
  problem?: string;
  // The model's daily allowance ran out, before the first image or half-way through.
  limit?: boolean;
}

// Scenes per request to Flow's agent. 17 and 20 worked; 30 and 39 came back with nothing drawn (2026-11-07).
const AGENT_CHUNK = 20;

// One pass through Flow's agent for the given scene numbers: ask, wait, match the new tiles back to those scenes
// and download them. Returns how many scenes it actually delivered.
// Bulk downloads go at an even, human pace: as quick as the steps allow (about 2.5 s), then held to a random 4-4.4 s each
// (the user's call, 2026-10-19), in the spirit of the random pauses between generations. Before, each took ~5.6 s.
const downloadPace = () => 4000 + Math.random() * 400;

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
  const limit = fresh.length > 0 && fresh.length < indexes.length && Boolean(textBefore) && ranOut(s.model, said);
  if (!fresh.length) {
    // Nothing drawn: keep what the agent wrote instead, so the reason reaches the user rather than a silent retry.
    const reply = said.slice(0, 600);
    // When Nano Banana 3 hits its daily allowance, Flow's Agent UI renders an inline "Switch to 🍌 Nano Banana 2.1" button.
    // Click it automatically so the batch continues in-place instead of failing.
    if (ranOut(s.model, said)) {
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
      const limit = Boolean(textBefore) && ranOut(s.model, said);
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
  const drop = Number(setting("SIMULATE_MISSING") ?? 0); // test hook: pretend this scene number failed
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
  recordImageUsage(s.model, files.length - had, s.image_resolution);
  for (const scene of new Set(wanted.map((w) => w.scene))) {
    done.add(scene);
    produced++;
  }
  job.sent = undefined;
  saveJobs();
  return { produced, timedOut };
}

// Leaves the composer the way the rest of the driver expects to find it. Order matters: the session panel has to go
// first and the grid has to be back, otherwise the toggles below are clicking at something that is not there.
export async function restoreAgent(page: Page): Promise<void> {
  await closeAgentSession(page).catch(() => {});
  await pause(page, 1500);
  await ensureProjectGrid(page).catch(() => {});
  await setAgentMode(page, true).catch(() => {});
  await setAgentSettings(page, "Always").catch(() => {});
  await setAgentMode(page, false).catch(() => {});
  const clear = page.getByRole("button", { name: "Clear prompt" });
  if (await clear.isVisible().catch(() => false)) await clear.click().catch(() => {});
}

export async function runAgentBatch(job: Job): Promise<string[]> {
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
  let settingsKept = true;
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
    settingsKept = await setAgentSettings(page, "Never", s.aspect_ratio ?? "16:9", s.model, job);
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
        if (s.model !== asked || out.limit) {
          step(job, `switching agent to ${s.model} for the rest`);
          settingsKept = await setAgentSettings(page, "Never", s.aspect_ratio ?? "16:9", s.model, job);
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
  const stillFails = Number(setting("SIMULATE_FAILED") ?? 0); // test hook: pretend this scene failed for good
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
    settingsKept ? "" : "Flow kept putting its own image settings back, so check the shape and model of these images",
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
