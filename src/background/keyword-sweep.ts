import { createNeedleMatcher } from "@/core/matcher";

const PAGE_SIZE = 512;
const MAX_ITEMS = 50_000;
const MAX_SEARCHES = 512;
const DELETE_CONCURRENCY = 8;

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

  // Older checkpoints can contain one pending sibling per bisection level.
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

// Keep the unvisited prefix and the next probe contiguous, including on resume.
function scheduleWindow(progress: SweepProgress, cutoff: number, end: number, width: number): void {
  const oldest = Math.max(cutoff, progress.pending[0]![0]);
  const start = Math.max(oldest, end - width);
  progress.pending = [];
  if (oldest < start) progress.pending.push([oldest, start]);
  if (start < end) progress.pending.push([start, end]);
}

function smallerWindow(items: chrome.history.HistoryItem[], start: number, end: number): number {
  // A URL's global last visit can be outside this interval. Use times only to
  // size the next probe, never to skip records or consume a partial result.
  let oldest = end;
  for (const { lastVisitTime } of items) {
    if (lastVisitTime !== undefined && lastVisitTime >= start && lastVisitTime < oldest) {
      oldest = lastVisitTime;
    }
  }
  if (oldest === end) return Math.ceil((end - start) / 2);
  // Exclude the boundary millisecond and shrink by at least a quarter.
  const width = end - Math.floor(oldest) - 1;
  return Math.max(1, Math.min(width, Math.floor(((end - start) * 3) / 4)));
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

    // One extra row distinguishes complete windows from truncated results.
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
      scheduleWindow(progress, cutoff, end, smallerWindow(items, start, end));
      continue;
    }
    // Retry this entire millisecond with a fresh budget before treating it as unenumerable.
    if (more && remaining < MAX_ITEMS) break;

    const count = Math.min(items.length, limit);
    const urls = new Set<string>();
    for (let i = 0; i < count; i++) {
      const item = items[i]!;
      if (item.url && matchesKeyword(item.url, item.title)) urls.add(item.url);
    }
    remaining -= count;
    const result = urls.size ? await deleteUrls(deps, urls) : null;
    deleted += result?.deleted ?? 0;
    failed += result?.failed ?? 0;
    // Reuse a full window's width. Expand through sparse or empty intervals.
    const growth = count === 0 ? 4 : count < PAGE_SIZE / 2 ? 2 : 1;
    scheduleWindow(progress, cutoff, start, remaining ? (end - start) * growth : start - cutoff);
    if (more || result?.failed) {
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

async function deleteUrls(deps: SweepDeps, urls: ReadonlySet<string>): Promise<DeleteResult> {
  let deleted = 0;
  let failed = 0;
  // Workers share one iterator so a slow deletion only holds its own slot.
  const queue = urls.values();
  async function worker(): Promise<void> {
    for (const url of queue) {
      try {
        await deps.deleteUrl(url);
        deleted++;
      } catch (error) {
        failed++;
        console.warn("[histsieve] sweep delete failed", error);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(DELETE_CONCURRENCY, urls.size) }, worker));
  return { deleted, failed };
}
