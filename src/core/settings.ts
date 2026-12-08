import { normalizeKeywordValue } from "./matcher";
import type { CleanupConfig, CleanupParameters, Keyword, Settings } from "./types";

// Frozen so accidental mutation of the shared default throws at runtime.
// Cast to the mutable Settings type because every consumer copies before editing.
export const DEFAULT_SETTINGS: Settings = Object.freeze({
  enabled: true,
  keywords: Object.freeze([]),
  cleanup: Object.freeze({
    intervalEnabled: false,
    intervalHours: 24,
    onStartup: false,
    scope: "olderThan",
    olderThanDays: 30,
  }),
  lastCleanAt: null,
}) as Settings;

const MIN_INTERVAL_HOURS = 1;
const MIN_DAYS = 1;
const MAX_INTERVAL_HOURS = 720;
const MAX_DAYS = 3650;
export const MAX_KEYWORD_LENGTH = 200;

export function getCleanupParameters(cleanup: CleanupConfig): CleanupParameters {
  return cleanup.scope === "all"
    ? { scope: "all" }
    : { scope: "olderThan", olderThanDays: cleanup.olderThanDays };
}

export function isCleanupParameters(value: unknown): value is CleanupParameters {
  if (typeof value !== "object" || value === null) return false;
  const { scope, olderThanDays } = value as Partial<CleanupConfig>;
  if (scope === "all") return true;
  return (
    scope === "olderThan" &&
    typeof olderThanDays === "number" &&
    Number.isInteger(olderThanDays) &&
    olderThanDays >= MIN_DAYS &&
    olderThanDays <= MAX_DAYS
  );
}

export function matchesCleanupParameters(a: CleanupParameters, b: CleanupParameters): boolean {
  if (a.scope === "all") return b.scope === "all";
  return b.scope === "olderThan" && a.olderThanDays === b.olderThanDays;
}

function sanitizeKeywordValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_KEYWORD_LENGTH) return null;
  return trimmed;
}

export function isValidKeywordValue(raw: unknown): raw is string {
  return typeof raw === "string" && sanitizeKeywordValue(raw) !== null;
}

function clampInt(n: unknown, min: number, max: number, fallback: number): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  const r = Math.floor(n);
  return Math.min(max, r < min ? min : r);
}

function generateId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `kw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function sanitizeKeyword(input: unknown): Keyword | null {
  if (input === null || typeof input !== "object") return null;
  const k = input as Record<string, unknown>;
  if (typeof k.id !== "string" || k.id.length === 0) return null;
  if (typeof k.value !== "string") return null;
  const value = sanitizeKeywordValue(k.value);
  if (value === null) return null;
  return {
    id: k.id,
    value,
    enabled: typeof k.enabled === "boolean" ? k.enabled : true,
  };
}

function sanitizeCleanup(input: unknown): CleanupConfig {
  const def = DEFAULT_SETTINGS.cleanup;
  if (input === null || typeof input !== "object") return { ...def };
  const c = input as Partial<CleanupConfig>;
  return {
    intervalEnabled:
      typeof c.intervalEnabled === "boolean" ? c.intervalEnabled : def.intervalEnabled,
    intervalHours: clampInt(
      c.intervalHours,
      MIN_INTERVAL_HOURS,
      MAX_INTERVAL_HOURS,
      def.intervalHours,
    ),
    onStartup: typeof c.onStartup === "boolean" ? c.onStartup : def.onStartup,
    scope: c.scope === "all" || c.scope === "olderThan" ? c.scope : def.scope,
    olderThanDays: clampInt(c.olderThanDays, MIN_DAYS, MAX_DAYS, def.olderThanDays),
  };
}

export function validateSettings(input: unknown): Settings {
  if (input === null || input === undefined || typeof input !== "object") {
    return cloneDefaults();
  }
  const s = input as Partial<Settings>;
  const keywordsRaw = Array.isArray(s.keywords) ? s.keywords : [];
  const keywords = keywordsRaw.map(sanitizeKeyword).filter((k): k is Keyword => k !== null);

  return {
    enabled: typeof s.enabled === "boolean" ? s.enabled : DEFAULT_SETTINGS.enabled,
    keywords,
    cleanup: sanitizeCleanup(s.cleanup),
    lastCleanAt:
      typeof s.lastCleanAt === "number" && Number.isFinite(s.lastCleanAt) ? s.lastCleanAt : null,
  };
}

function cloneDefaults(): Settings {
  return {
    enabled: DEFAULT_SETTINGS.enabled,
    keywords: [],
    cleanup: { ...DEFAULT_SETTINGS.cleanup },
    lastCleanAt: DEFAULT_SETTINGS.lastCleanAt,
  };
}

export function addKeyword(settings: Settings, value: string): Settings {
  const trimmed = sanitizeKeywordValue(value);
  if (trimmed === null) return settings;

  const normalizedNew = normalizeKeywordValue(trimmed);
  const exists = settings.keywords.some((k) => normalizeKeywordValue(k.value) === normalizedNew);
  if (exists) return settings;

  const newKeyword: Keyword = {
    id: generateId(),
    value: trimmed,
    enabled: true,
  };
  return { ...settings, keywords: [...settings.keywords, newKeyword] };
}

export function removeKeyword(settings: Settings, id: string): Settings {
  const next = settings.keywords.filter((k) => k.id !== id);
  if (next.length === settings.keywords.length) return settings;
  return { ...settings, keywords: next };
}

export function setKeywordEnabled(settings: Settings, id: string, enabled: boolean): Settings {
  const next = settings.keywords.map((k) => (k.id === id ? { ...k, enabled } : k));
  return { ...settings, keywords: next };
}

export function updateKeywordValue(settings: Settings, id: string, value: string): Settings {
  const trimmed = sanitizeKeywordValue(value);
  if (trimmed === null) return settings;
  const normalizedNext = normalizeKeywordValue(trimmed);
  const exists = settings.keywords.some(
    (k) => k.id !== id && normalizeKeywordValue(k.value) === normalizedNext,
  );
  if (exists) return settings;
  const next = settings.keywords.map((k) => (k.id === id ? { ...k, value: trimmed } : k));
  return { ...settings, keywords: next };
}

export function setCleanupConfig(settings: Settings, patch: Partial<CleanupConfig>): Settings {
  const merged = sanitizeCleanup({ ...settings.cleanup, ...patch });
  return { ...settings, cleanup: merged };
}

export function withLastCleanAt(settings: Settings, ts: number): Settings {
  return { ...settings, lastCleanAt: ts };
}

export const KEYWORDS_EXPORT_TYPE = "histsieve.keywords";
export const KEYWORDS_EXPORT_VERSION = 1;

export type KeywordsExport = {
  type: typeof KEYWORDS_EXPORT_TYPE;
  version: typeof KEYWORDS_EXPORT_VERSION;
  exportedAt: string;
  keywords: ReadonlyArray<{ value: string; enabled: boolean }>;
};

export type MergeResult = {
  next: Settings;
  added: number;
  skipped: number;
};

export function exportKeywords(settings: Settings, now: Date = new Date()): KeywordsExport {
  return {
    type: KEYWORDS_EXPORT_TYPE,
    version: KEYWORDS_EXPORT_VERSION,
    exportedAt: now.toISOString(),
    keywords: settings.keywords.map((k) => ({ value: k.value, enabled: k.enabled })),
  };
}

function sanitizeImportedKeyword(input: unknown): Keyword | null {
  if (input === null || typeof input !== "object") return null;
  const k = input as Record<string, unknown>;
  if (typeof k.value !== "string") return null;
  const value = sanitizeKeywordValue(k.value);
  if (value === null) return null;
  return {
    id: generateId(),
    value,
    enabled: typeof k.enabled === "boolean" ? k.enabled : true,
  };
}

export function parseKeywordsExport(raw: unknown): Keyword[] {
  if (raw === null || typeof raw !== "object") {
    throw new Error("Invalid file: expected a JSON object.");
  }
  const payload = raw as Record<string, unknown>;
  if (payload.type !== KEYWORDS_EXPORT_TYPE) {
    throw new Error("Invalid file: not a HistSieve keywords export.");
  }
  if (payload.version !== KEYWORDS_EXPORT_VERSION) {
    throw new Error(`Unsupported export version: ${String(payload.version)}.`);
  }
  if (!Array.isArray(payload.keywords)) {
    throw new Error("Invalid file: missing keywords array.");
  }
  return payload.keywords.map(sanitizeImportedKeyword).filter((k): k is Keyword => k !== null);
}

export function mergeKeywords(settings: Settings, incoming: ReadonlyArray<Keyword>): MergeResult {
  const seen = new Set(settings.keywords.map((k) => normalizeKeywordValue(k.value)));
  const added: Keyword[] = [];
  let skipped = 0;

  for (const kw of incoming) {
    const norm = normalizeKeywordValue(kw.value);
    if (seen.has(norm)) {
      skipped += 1;
      continue;
    }
    seen.add(norm);
    added.push(kw);
  }

  if (added.length === 0) {
    return { next: settings, added: 0, skipped };
  }
  return {
    next: { ...settings, keywords: [...settings.keywords, ...added] },
    added: added.length,
    skipped,
  };
}

export function replaceKeywords(settings: Settings, incoming: ReadonlyArray<Keyword>): Settings {
  const seen = new Set<string>();
  const deduped: Keyword[] = [];
  for (const kw of incoming) {
    const norm = normalizeKeywordValue(kw.value);
    if (seen.has(norm)) continue;
    seen.add(norm);
    deduped.push(kw);
  }
  return { ...settings, keywords: deduped };
}
