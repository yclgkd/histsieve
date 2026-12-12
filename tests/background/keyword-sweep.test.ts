import { describe, expect, it, vi } from "vitest";
import { type CleanupExecutorDeps, createCleanupExecutor } from "@/background/cleanup-executor";
import * as matcher from "@/core/matcher";
import {
  addKeyword,
  DEFAULT_SETTINGS,
  getCleanupParameters,
  setCleanupConfig,
} from "@/core/settings";
import { daysToMs } from "@/core/time";

const NOW = 1_700_000_000_000;
const CUTOFF = NOW - daysToMs(1);
const settings = addKeyword(setCleanupConfig(DEFAULT_SETTINGS, { olderThanDays: 1 }), "target");
type Visit = { time: number; id: string };

function visits(count: number): Visit[] {
  return Array.from({ length: count }, (_, i) => ({
    time: NOW - 1 - i,
    id: i === count - 1 ? "target-oldest" : String(i),
  }));
}

// Chrome filters visits by [start, end), then returns URL records with their global last visit.
function fixture(history: Visit[]) {
  history.sort((a, b) => b.time - a.time);
  const lastVisit = new Map(
    history
      .slice()
      .reverse()
      .map((visit) => [visit.id, visit.time]),
  );
  const removed = new Set<string>();
  let progress: unknown = null;
  const deps = {
    loadSettings: vi.fn(async () => settings),
    saveLastCleanAt: vi.fn(async (_ts: number) => {}),
    loadSweepProgress: vi.fn(async () => structuredClone(progress)),
    saveSweepProgress: vi.fn(async (next: unknown) => {
      progress = structuredClone(next);
    }),
    deleteAll: vi.fn(async () => {}),
    deleteRange: vi.fn(async (_start: number, _end: number) => {}),
    now: vi.fn(() => NOW),
    deleteUrl: vi.fn(async (url: string) => {
      removed.add(url);
    }),
    searchHistory: vi.fn(
      async ({ startTime, endTime, maxResults }: chrome.history.HistoryQuery) => {
        const seen = new Set<string>();
        const items: chrome.history.HistoryItem[] = [];
        for (const { id, time } of history) {
          if (time < startTime! || time >= endTime! || seen.has(id)) continue;
          const url = `https://example.test/${id}`;
          if (removed.has(url)) continue;
          seen.add(id);
          items.push({ id, url, lastVisitTime: lastVisit.get(id)! });
          if (items.length === maxResults) break;
        }
        return items;
      },
    ),
  } satisfies CleanupExecutorDeps;
  return { deps, removed, progress: () => progress };
}

async function manual(f: ReturnType<typeof fixture>) {
  const execute = createCleanupExecutor(f.deps);
  return execute(getCleanupParameters((await f.deps.loadSettings()).cleanup));
}

describe("keyword sweep pagination", () => {
  it("reuses a single matcher across all search windows", async () => {
    const compile = vi.spyOn(matcher, "createNeedleMatcher");
    const f = fixture(visits(3000));
    expect(await manual(f)).toMatchObject({ deletedByKeyword: 1, sweepTruncated: false });
    expect(f.deps.searchHistory.mock.calls.length).toBeGreaterThan(1);
    expect(compile).toHaveBeenCalledOnce();
    compile.mockRestore();
  });

  it.each([1000, 1001, 50_000])("finishes a complete %i-entry window", async (count) => {
    const f = fixture(visits(count));
    expect(await manual(f)).toMatchObject({ ok: true, sweepTruncated: false, deletedByKeyword: 1 });
    expect(f.removed.has("https://example.test/target-oldest")).toBe(true);
    expect(f.deps.saveLastCleanAt).toHaveBeenCalledOnce();
  });

  it("covers cutoff, split boundaries and tied visits even when URLs have newer visits", async () => {
    const middle = CUTOFF + daysToMs(1) / 2;
    const older = visits(1100).map((v) => ({ ...v, time: middle }));
    const f = fixture([
      ...older,
      { time: CUTOFF, id: "target-cutoff" },
      { time: middle - 0.001, id: "target-before" },
      ...older.map((v) => ({ ...v, time: NOW - 1 })),
    ]);
    expect(await manual(f)).toMatchObject({ ok: true, sweepTruncated: false, deletedByKeyword: 3 });
  });

  it("resumes a capped sweep after recreating the executor and catches up new visits", async () => {
    const f = fixture([...visits(50_001), { time: NOW + 1, id: "target-later" }]);
    expect(await manual(f)).toMatchObject({ ok: true, sweepTruncated: true, deletedByKeyword: 0 });
    expect(f.deps.saveLastCleanAt).not.toHaveBeenCalled();
    expect(JSON.stringify(f.progress())).not.toMatch(/example\.test|target/);
    f.deps.now.mockReturnValue(NOW + 5);
    expect(await manual(f)).toMatchObject({ ok: true, sweepTruncated: false, deletedByKeyword: 2 });
    expect(f.progress()).toBeNull();
  });

  it("resumes from the last checkpoint after an interrupted search", async () => {
    const f = fixture(visits(40_000));
    const search = f.deps.searchHistory.getMockImplementation()!;
    f.deps.searchHistory.mockImplementation(async (query) => {
      if (f.deps.searchHistory.mock.calls.length === 33) throw new Error("worker stopped");
      return search(query);
    });
    await expect(manual(f)).rejects.toThrow("worker stopped");
    const interrupted = f.deps.searchHistory.mock.calls.at(-1)![0];
    expect(f.progress()).toBeTruthy();
    f.deps.searchHistory.mockClear().mockImplementation(search);
    expect(await manual(f)).toMatchObject({ sweepTruncated: false, deletedByKeyword: 1 });
    expect(f.deps.searchHistory.mock.calls[0]![0]).toEqual(interrupted);
  });

  it("bounds search probes for sparse clusters and resumes the remaining windows", async () => {
    const history = Array.from({ length: 24 }, (_, cluster) =>
      visits(1001).map((v) => ({
        time: CUTOFF + cluster * 1_000_000,
        id: `${cluster}-${v.id}`,
      })),
    ).flat();
    const f = fixture(history);
    expect(await manual(f)).toMatchObject({ sweepTruncated: true });
    expect(f.deps.searchHistory.mock.calls).toHaveLength(512);
    expect(f.deps.saveLastCleanAt).not.toHaveBeenCalled();
    for (let run = 0; run < 3 && f.progress(); run++) {
      f.deps.searchHistory.mockClear();
      await manual(f);
      expect(f.deps.searchHistory.mock.calls.length).toBeLessThanOrEqual(512);
    }
    expect(f.progress()).toBeNull();
    expect(f.removed.size).toBe(24);
  });

  it("keeps an overfull millisecond incomplete while reaching older work", async () => {
    const tied = visits(50_001).map((v) => ({ ...v, time: NOW - 2 }));
    tied[0]!.id = "target-visible";
    const f = fixture([...tied, { id: "target-before", time: NOW - 5 }]);
    expect(await manual(f)).toMatchObject({ sweepTruncated: true });
    expect(await manual(f)).toMatchObject({ sweepTruncated: true });
    expect(f.removed.has("https://example.test/target-before")).toBe(true);
    expect(f.deps.saveLastCleanAt).not.toHaveBeenCalled();
    expect(await manual(f)).toMatchObject({ sweepTruncated: false });
  });

  it.each(["keywords", "retention"])("restarts after a change to %s", async (change) => {
    const f = fixture(visits(50_001));
    await manual(f);
    const next =
      change === "keywords"
        ? addKeyword(settings, "/0")
        : setCleanupConfig(settings, { olderThanDays: 2 });
    f.deps.loadSettings.mockResolvedValue(next);
    f.deps.searchHistory.mockClear();
    expect(await manual(f)).toMatchObject({ sweepTruncated: true });
    expect(f.deps.searchHistory.mock.calls[0]![0].startTime).toBe(
      NOW - daysToMs(next.cleanup.olderThanDays),
    );
    if (change === "keywords") expect(f.removed.has("https://example.test/0")).toBe(true);
  });

  it("restarts safely when the stored stack could not result from bisection", async () => {
    const f = fixture(visits(50_001));
    await manual(f);
    const progress = f.progress() as Record<string, unknown>;
    f.deps.loadSweepProgress.mockResolvedValueOnce({
      ...progress,
      pending: Array.from({ length: 100 }, () => [NOW - 1, NOW]),
    });
    f.deps.searchHistory.mockClear();
    expect(await manual(f)).toMatchObject({ sweepTruncated: true });
    expect(f.deps.searchHistory.mock.calls[0]![0]).toMatchObject({
      startTime: CUTOFF,
      endTime: NOW,
    });
  });

  it("discards expired windows after the retention cutoff moves", async () => {
    const f = fixture(visits(50_001));
    await manual(f);
    f.deps.now.mockReturnValue(NOW + daysToMs(2));
    f.deps.searchHistory.mockClear();
    expect(await manual(f)).toMatchObject({ sweepTruncated: false, deletedByKeyword: 0 });
    expect(f.deps.searchHistory.mock.calls.every(([q]) => q.startTime! >= NOW + daysToMs(1))).toBe(
      true,
    );
  });

  it.each(["all", "no keywords"])("clears pending work for %s", async (change) => {
    const f = fixture(visits(50_001));
    await manual(f);
    expect(f.progress()).toBeTruthy();
    f.deps.loadSettings.mockResolvedValue(
      change === "all"
        ? setCleanupConfig(settings, { scope: "all" })
        : { ...settings, keywords: [] },
    );
    expect(await manual(f)).toMatchObject({ sweepTruncated: false });
    expect(f.progress()).toBeNull();
  });

  it("retries failed deletions without discarding older work", async () => {
    const f = fixture([...visits(50_001), { id: "target-fail", time: NOW - 0.5 }]);
    f.deps.deleteUrl.mockRejectedValueOnce(new Error("delete failed"));
    try {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(await manual(f)).toMatchObject({ sweepTruncated: true, failedByKeyword: 1 });
      expect(await manual(f)).toMatchObject({ sweepTruncated: true });
      expect(f.removed.has("https://example.test/target-oldest")).toBe(true);
      expect(f.deps.saveLastCleanAt).not.toHaveBeenCalled();
      expect(await manual(f)).toMatchObject({ sweepTruncated: false, failedByKeyword: 0 });
      expect(f.removed.has("https://example.test/target-fail")).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
