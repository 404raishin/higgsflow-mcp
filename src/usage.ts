import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_DIR } from "./chrome.js";

const USAGE_FILE = join(HOME_DIR, "usage.json");

export const NB3_LABEL = "Nano Banana 3";
export const NB21_LABEL = "Nano Banana 2.1";
// Upscales cost no credits either, and have a daily limit of their own.
const UPSCALES = { image: "Image upscale", video: "Video upscale" };

interface UsageStore {
  log: { at: number; model: string; images: number }[];
  /** When Flow last refused Nano Banana 3 for its limit. */
  nb3_refused_at?: number;
}

// Flow counts the images of the last 24 hours, so the allowance comes back bit by bit rather than at midnight: refused at
// 13:50, drawing again at 14:45. One more try an hour costs a single refusal.
const DAY_MS = 24 * 60 * 60_000;
const REFUSAL_LASTS_MS = 60 * 60_000;

let memoryStore: UsageStore | undefined;

// Within `span` of now, either way. Times are epoch milliseconds, so time zones and summer time do not move them; a clock
// set back (by hand, or a computer that was off for weeks) can leave a time in the future, which must not count for
// longer than the span itself - a refusal stamped tomorrow kept Nano Banana 3 "used up" for a day.
const within = (at: number, span: number) => Math.abs(Date.now() - at) < span;

function loadStore(): UsageStore {
  memoryStore ??= readStore();
  memoryStore.log = memoryStore.log.filter((e) => within(e.at, DAY_MS));
  return memoryStore;
}

// Only well-formed entries: one bad line ("log": {} or a count written as text) made every image job fail on load.
const isEntry = (e: unknown): e is UsageStore["log"][number] => {
  const x = e as UsageStore["log"][number] | null;
  return Boolean(x) && Number.isFinite(x!.at) && typeof x!.model === "string" && Number.isFinite(x!.images);
};

function readStore(): UsageStore {
  if (!existsSync(USAGE_FILE)) return { log: [] };
  try {
    const was = JSON.parse(readFileSync(USAGE_FILE, "utf8")) as Partial<UsageStore> & { models?: Record<string, number> };
    // Until 2026-12-14 the file held one count per calendar day, with no times: those count from when it was written.
    const at = statSync(USAGE_FILE).mtimeMs;
    const log = (Array.isArray(was.log) ? was.log : Object.entries(was.models ?? {}).map(([model, images]) => ({ at, model, images }))).filter(isEntry);
    return { log, nb3_refused_at: Number(was.nb3_refused_at) || undefined };
  } catch {
    return { log: [] }; // an unreadable file: start counting afresh
  }
}

function persistStore(store: UsageStore): void {
  try {
    mkdirSync(HOME_DIR, { recursive: true });
    // Written beside and swapped in, so a program closed halfway never leaves half a file (which reset the counts).
    writeFileSync(`${USAGE_FILE}.part`, JSON.stringify(store, null, 2));
    renameSync(`${USAGE_FILE}.part`, USAGE_FILE);
  } catch {
    // best-effort local telemetry
  }
}

// Strips leading/embedded emoji (e.g. "🍌 Nano Banana 2.1"), variation selectors, and extra whitespace.
export function normalizeModelName(name: string): string {
  return name
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function canonicalImageModel(name?: string): string {
  const norm = normalizeModelName(name ?? "");
  if (!norm || norm === "latest" || norm === "nano banana" || norm === "nano banana 2") return NB3_LABEL;
  if (norm.includes("2.1")) return NB21_LABEL;
  if (norm.includes("2 lite") || norm.includes("lite")) return "Nano Banana 2 Lite";
  if (norm.includes("pro")) return "Nano Banana Pro";
  if (norm.includes("3")) return NB3_LABEL;
  return name?.trim() || NB3_LABEL;
}

export function isDailyLimitError(text: string): boolean {
  return /\b0 images left\b|reached your usage limit|daily (?:image )?limit|out of (?:free )?images/i.test(text);
}

// Only Nano Banana 3 steps down to 2.1. A model the user named ("Nano Banana Pro") has an allowance of its own: swapping
// it quietly, and marking 3 as used up, would both be wrong.
export function shouldFallBack(model: string | undefined, text: string): boolean {
  return canonicalImageModel(model) === NB3_LABEL && isDailyLimitError(text);
}

export function markNb3Exhausted(): void {
  const store = loadStore();
  store.nb3_refused_at = Date.now();
  persistStore(store);
}

export function isNb3Exhausted(): boolean {
  const at = loadStore().nb3_refused_at;
  return at !== undefined && within(at, REFUSAL_LASTS_MS);
}

export function resetUsageMemoryForTest(): void {
  memoryStore = undefined;
}

export function recordImageUsage(model?: string, count = 1): void {
  if (count <= 0) return;
  const store = loadStore();
  const key = canonicalImageModel(model);
  store.log.push({ at: Date.now(), model: key, images: count });
  if (key === NB3_LABEL) store.nb3_refused_at = undefined; // it draws again
  persistStore(store);
}

export function recordUpscale(kind: keyof typeof UPSCALES, count = 1): void {
  const store = loadStore();
  store.log.push({ at: Date.now(), model: UPSCALES[kind], images: count });
  persistStore(store);
}

export function getImageUsage() {
  const store = loadStore();
  const models: Record<string, number> = {};
  const upscales = { image: 0, video: 0 };
  for (const e of store.log) {
    if (e.model === UPSCALES.image) upscales.image += e.images;
    else if (e.model === UPSCALES.video) upscales.video += e.images;
    else models[e.model] = (models[e.model] ?? 0) + e.images;
  }
  return {
    period: "last 24 hours, made with this tool only",
    models,
    upscales,
    nb3_exhausted: isNb3Exhausted(),
    limits: {
      nano_banana_3: "~150/day (1K) or ~75/day (native 2K); background removal and object extraction share this pool",
      nano_banana_2_1_pool: "~400/day (Free) or ~450-1,000/day (Pro), shared with Nano Banana 2 Lite",
    },
  };
}

const HERO_IMAGE_TECHNIQUES = new Set(["img-product-start-frame", "img-hero-shot", "img-white-bg", "img-product-retouch", "img-product-studio", "img-restore", "img-figurine"]);

// Smart image tiering: preserve Nano Banana 3's smaller daily pool for hero/product/character shots,
// while routing drafts, angle/lighting exploration, and agent batches (unless quality: "hero") to Nano Banana 2.1.
export function resolveImageModel(opts: {
  model?: string;
  quality?: "draft" | "hero";
  techniques?: string[];
  isAgentBatch?: boolean;
  isCharacter?: boolean;
}): { model?: string; note?: string } {
  const explicit = opts.model?.trim();
  const isLegacyDefault = !explicit || /^\s*(nano banana( 2)?|latest)\s*$/i.test(normalizeModelName(explicit));

  if (!isLegacyDefault) {
    return { model: explicit };
  }

  if (isNb3Exhausted()) {
    return {
      model: NB21_LABEL,
      note: `Nano Banana 3 reached its limit within the last hour; using ${NB21_LABEL}. Name model: "${NB3_LABEL}" to try it anyway.`,
    };
  }

  if (opts.quality === "draft") {
    return {
      model: NB21_LABEL,
      note: `Using ${NB21_LABEL} (draft tier) to save Nano Banana 3 daily allowance.`,
    };
  }

  if (opts.quality === "hero" || opts.isCharacter) {
    return { model: undefined }; // latest (Nano Banana 3)
  }

  const techs = opts.techniques ?? [];
  const hasHeroTech = techs.some((t) => HERO_IMAGE_TECHNIQUES.has(t));
  if (hasHeroTech) {
    return { model: undefined }; // latest (Nano Banana 3)
  }

  const isExploration = techs.length > 0 && techs.every((t) => t.startsWith("angle-") || t.startsWith("light-") || t.startsWith("look-"));
  if (opts.isAgentBatch || isExploration) {
    return {
      model: NB21_LABEL,
      note: `Using ${NB21_LABEL} (${opts.isAgentBatch ? "batch" : "exploration"} tier) to preserve Nano Banana 3 daily allowance; pass quality: "hero" or model: "${NB3_LABEL}" for max detail.`,
    };
  }

  return { model: undefined }; // latest (Nano Banana 3)
}
