import { compileKeywords, matchesAnyNeedle } from "@/core/matcher";
import type { Keyword, Settings } from "@/core/types";

export type VisitItem = {
  url: string;
  title?: string | null;
};

export type KeywordWatcherDeps = {
  getSettings: () => Settings | Promise<Settings>;
  deleteUrl: (url: string) => Promise<void>;
};

// Validated settings and edits replace the keyword array when rules change.
const compiledRules = new WeakMap<ReadonlyArray<Keyword>, string[]>();

function isHttpUrl(url: string): boolean {
  return url.startsWith("http://") || url.startsWith("https://");
}

export async function handleVisit(visit: VisitItem, deps: KeywordWatcherDeps): Promise<void> {
  if (!isHttpUrl(visit.url)) return;

  const settings = await deps.getSettings();
  if (!settings.enabled) return;
  let needles = compiledRules.get(settings.keywords);
  if (!needles) {
    needles = compileKeywords(settings.keywords);
    compiledRules.set(settings.keywords, needles);
  }
  if (!matchesAnyNeedle(visit.url, visit.title, needles)) return;

  try {
    await deps.deleteUrl(visit.url);
  } catch (err) {
    console.warn("[histsieve] failed to delete history url", visit.url, err);
  }
}
