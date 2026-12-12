import { createNeedleMatcher } from "@/core/matcher";

const PAGE_SIZE = 1000;
const MAX_ITEMS = 50_000;
const MAX_SEARCHES = 512;
const DELETE_CONCURRENCY = 50;

type TimeWindow = [start: number, end: number];
export type SweepProgress = {
  fingerprint: string;
  end: number;
  pending: TimeWindow[];
  retry: TimeWindow | null;
  overflow: boolean;
};

export type SweepDeps = {
  searchHistory: (query: chrome.history.HistoryQuery) => Promise<chrome.history.HistoryItem[]>;
  deleteUrl: (url: string) => Promise<void>;
  loadSweepProgress: () => Promise<unknown>;
  saveSweepProgress: (progress: SweepProgress | null) => Promise<void>;
};

type DeleteResult = { deleted: number; failed: number };

async function rulesFingerprint(needles: readonly string[], days: number): Promise<string> {
  const rules = JSON.stringify([days, [...new Set(needles)].sort()]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rules));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isWindow(value: unknown, end: number): value is TimeWindow {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every(Number.isSafeInteger) &&
    value[0] < value[1] &&
    value[1] <= end
  );
}

function canResume(
  value: unknown,
  fingerprint: string,
  cutoff: number,
  now: number,
): value is SweepProgress {
  if (typeof value !== "object" || value === null) return false;
  const p = value as Partial<SweepProgress>;
  const end = p.end;
  if (
    p.fingerprint !== fingerprint ||
    typeof end !== "number" ||
    !Number.isSafeInteger(end) ||
    end > now
  )
    return false;
  if (p.retry !== null && !isWindow(p.retry, end)) return false;
  if (typeof p.overflow !== "boolean" || (p.overflow && !p.retry)) return false;

  // Bisection keeps at most one pending sibling per level, followed by the active leaf.
  const maxDepth = Math.ceil(Math.log2(now - cutoff)) + 1;
  if (!Array.isArray(p.pending) || !p.pending.length || p.pending.length > maxDepth) return false;
  let previousEnd: number | null = null;
  for (const window of p.pending) {
    if (!isWindow(window, end)) return false;
    if (previousEnd !== null && Math.max(cutoff, previousEnd) !== Math.max(cutoff, window[0]))
      return false;
    previousEnd = window[1];
  }
  return true;
}

export async function sweepKeywords(
  deps: SweepDeps,
  needles: readonly string[],
  days: number,
  cutoff: number,
  now: number,
): Promise<DeleteResult & { truncated: boolean }> {
  const fingerprint = await rulesFingerprint(needles, days);
  const matchesKeyword = createNeedleMatcher(needles);
  const stored = await deps.loadSweepProgress();
  const progress: SweepProgress = canResume(stored, fingerprint, cutoff, now)
    ? stored
    : { fingerprint, end: now, pending: [[cutoff, now]], retry: null, overflow: false };
  if (progress.retry && progress.retry[1] <= cutoff) {
    progress.retry = null;
    progress.overflow = false;
  }
  let remaining = MAX_ITEMS;
  let searches = 0;
  let deleted = 0;
  let failed = 0;

  while (true) {
    // Finish the previous snapshot first. Catch up to this invocation's fixed end only once.
    if (progress.pending.length === 0 && progress.end < now) {
      progress.pending.push([Math.max(cutoff, progress.end), now]);
      progress.end = now;
    }
    if (progress.pending.length === 0) break;
    if (searches >= MAX_SEARCHES) break;

    const [left, end] = progress.pending.at(-1)!;
    const start = Math.max(cutoff, left);
    if (start >= end) {
      progress.pending.pop();
      continue;
    }

    if (searches > 0 && searches % 32 === 0) await deps.saveSweepProgress(progress);

    // Search limits URLs by visits in [start, end), but lastVisitTime is global to the URL.
    // Split by query bounds so revisits and ties cannot move a cursor past unseen visits.
    const indivisible = end - start === 1;
    const limit = indivisible ? remaining : Math.min(PAGE_SIZE, remaining);
    const items = await deps.searchHistory({
      text: "",
      startTime: start,
      endTime: end,
      maxResults: limit + 1,
    });
    searches++;
    const more = items.length > limit;
    if (more && remaining === 0) break;
    if (more && !indivisible) {
      const mid = start + Math.floor((end - start) / 2);
      progress.pending.pop();
      progress.pending.push([start, mid], [mid, end]);
      continue;
    }
    // Retry this entire millisecond with a fresh budget before treating it as unenumerable.
    if (more && remaining < MAX_ITEMS) break;

    const batch = items.slice(0, limit);
    const urls = new Set<string>();
    for (const item of batch) {
      if (item.url && matchesKeyword(item.url, item.title)) urls.add(item.url);
    }
    const result = await deleteUrls(deps, [...urls]);
    remaining -= batch.length;
    deleted += result.deleted;
    failed += result.failed;
    progress.pending.pop();
    if (more || result.failed > 0) {
      // One enclosing retry window keeps storage bounded even with many delete failures.
      const retry = progress.retry;
      progress.retry = retry ? [Math.min(start, retry[0]), Math.max(end, retry[1])] : [start, end];
      progress.overflow ||= more;
    }
  }

  if (progress.pending.length > 0) {
    await deps.saveSweepProgress(progress);
    return { deleted, failed, truncated: true };
  }
  if (progress.retry) {
    // Let older work finish before retrying a dense or failing window on a later run.
    await deps.saveSweepProgress({
      ...progress,
      pending: [progress.retry],
      retry: null,
      overflow: false,
    });
    // Current deletion failures are reported separately. A retry from an earlier run
    // still needs a partial result even when this invocation had no new failures.
    return { deleted, failed, truncated: progress.overflow || failed === 0 };
  }
  await deps.saveSweepProgress(null);
  return { deleted, failed, truncated: false };
}

async function deleteUrls(deps: SweepDeps, urls: ReadonlyArray<string>): Promise<DeleteResult> {
  let deleted = 0;
  let failed = 0;
  for (let i = 0; i < urls.length; i += DELETE_CONCURRENCY) {
    const chunk = urls.slice(i, i + DELETE_CONCURRENCY);
    const results = await Promise.allSettled(chunk.map((url) => deps.deleteUrl(url)));
    for (const r of results) {
      if (r.status === "fulfilled") {
        deleted += 1;
      } else {
        failed += 1;
        console.warn("[histsieve] sweep delete failed", r.reason);
      }
    }
  }
  return { deleted, failed };
}
