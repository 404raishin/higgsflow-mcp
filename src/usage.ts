import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_DIR } from "./chrome.js";

const USAGE_FILE = join(HOME_DIR, "usage.json");

export const NB3_LABEL = "Nano Banana 3";
export const NB21_LABEL = "Nano Banana 2.1";

// What each allowance holds: Nano Banana 3 gives 150 images at 1K and half as many at 2K, so a 2K image uses two. 2.1 and
// 2 Lite share one, 450 to 1,000 on Pro; the low end is the one to plan by.
const ALLOWANCES = [
  { name: NB3_LABEL, models: [NB3_LABEL], of: 150 },
  { name: NB21_LABEL, models: [NB21_LABEL, "Nano Banana 2 Lite"], of: 450 },
];

interface UsageStore {
  log: { at: number; model: string; images: number; used: number }[];
  /** When Flow last refused Nano Banana 3 for its limit. */
  nb3_refused_at?: number;
}

// Flow counts the images of the last 24 hours, so the allowance comes back bit by bit rather than at midnight: refused at
// 13:50, drawing again at 14:45. One more try an hour costs a single refusal.
const DAY_MS = 24 * 60 * 60_000;
const REFUSAL_LASTS_MS = 60 * 60_000;

let memoryStore: UsageStore | undefined;

function loadStore(): UsageStore {
  memoryStore ??= readStore();
  memoryStore.log = memoryStore.log.filter((e) => Date.now() - e.at < DAY_MS);
  return memoryStore;
}

function readStore(): UsageStore {
  if (!existsSync(USAGE_FILE)) return { log: [] };
  try {
    const was = JSON.parse(readFileSync(USAGE_FILE, "utf8")) as Partial<UsageStore> & { models?: Record<string, number> };
    // Until 2026-12-14 the file held one count per calendar day, with no times: those count from when it was written.
    const at = statSync(USAGE_FILE).mtimeMs;
    const log = was.log ?? Object.entries(was.models ?? {}).map(([model, images]) => ({ at, model, images, used: images }));
    return { log, nb3_refused_at: Number(was.nb3_refused_at) || undefined };
  } catch {
    return { log: [] }; // an unreadable file: start counting afresh
  }
}

function persistStore(store: UsageStore): void {
  try {
    mkdirSync(HOME_DIR, { recursive: true });
    writeFileSync(USAGE_FILE, JSON.stringify(store, null, 2));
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
  return Date.now() - (loadStore().nb3_refused_at ?? 0) < REFUSAL_LASTS_MS;
}

export function resetUsageMemoryForTest(): void {
  memoryStore = undefined;
}

// Flow starts Nano Banana 3 on 2K, so an image counts as two unless 1K was asked for.
export function recordImageUsage(model?: string, count = 1, resolution?: string): void {
  if (count <= 0) return;
  const store = loadStore();
  const key = canonicalImageModel(model);
  store.log.push({ at: Date.now(), model: key, images: count, used: key === NB3_LABEL && resolution !== "1k" ? 2 * count : count });
  if (key === NB3_LABEL) store.nb3_refused_at = undefined; // it draws again
  persistStore(store);
}

export function getImageUsage() {
  const store = loadStore();
  const models: Record<string, number> = {};
  for (const e of store.log) models[e.model] = (models[e.model] ?? 0) + e.images;
  return {
    period: "last 24 hours, images made with this tool only",
    models,
    allowances: ALLOWANCES.map(({ name, models: pool, of }) => {
      const used = store.log.filter((e) => pool.includes(e.model)).reduce((sum, e) => sum + e.used, 0);
      return { name, used, of, left: Math.max(0, of - used) };
    }),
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
