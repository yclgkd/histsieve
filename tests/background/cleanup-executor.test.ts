import { describe, expect, it, vi } from "vitest";
import { createCleanupExecutor } from "@/background/cleanup-executor";
import { addKeyword, DEFAULT_SETTINGS, setCleanupConfig } from "@/core/settings";
import type { Settings } from "@/core/types";

const NOW = 1_700_000_000_000;
const EXPECTED = { scope: "olderThan", olderThanDays: 7 } as const;

function makeDeps(overrides: Partial<Parameters<typeof createCleanupExecutor>[0]> = {}) {
  const settings = setCleanupConfig(DEFAULT_SETTINGS, { ...EXPECTED, intervalEnabled: true });
  return {
    loadSettings: vi.fn(async () => settings),
    saveSettings: vi.fn(),
    saveLastCleanAt: vi.fn(async (_ts: number) => {}),
    deleteRange: vi.fn(async (_s: number, _e: number) => {}),
    loadSweepProgress: vi.fn(async () => null),
    saveSweepProgress: vi.fn(async () => {}),
    deleteAll: vi.fn(async () => {}),
    searchHistory: vi.fn(async () => [] as chrome.history.HistoryItem[]),
    deleteUrl: vi.fn(async (_u: string) => {}),
    now: () => NOW,
    ...overrides,
  };
}

describe("createCleanupExecutor", () => {
  it("reuses the same in-flight cleanup for concurrent calls", async () => {
    let finishDeleteRange: () => void = () => {};
    const deps = makeDeps({
      deleteRange: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishDeleteRange = resolve;
          }),
      ),
    });
    const executeCleanup = createCleanupExecutor(deps);

    const first = executeCleanup("interval");
    const second = executeCleanup("interval");

    await vi.waitFor(() => expect(deps.deleteRange).toHaveBeenCalledOnce());
    finishDeleteRange();
    await expect(first).resolves.toEqual({
      ok: true,
      cleanedAt: NOW,
      deletedByKeyword: 0,
      failedByKeyword: 0,
      sweepTruncated: false,
    });
    await expect(second).resolves.toEqual({
      ok: true,
      cleanedAt: NOW,
      deletedByKeyword: 0,
      failedByKeyword: 0,
      sweepTruncated: false,
    });
    expect(deps.saveLastCleanAt).toHaveBeenCalledOnce();
    expect(deps.saveSettings).not.toHaveBeenCalled();
  });

  it("clears the in-flight cleanup after it settles", async () => {
    const deps = makeDeps();
    const executeCleanup = createCleanupExecutor(deps);

    await executeCleanup(EXPECTED);
    await executeCleanup(EXPECTED);

    expect(deps.deleteRange).toHaveBeenCalledTimes(2);
  });

  it("shares a completed cleanup when the overlapping request is still reading settings", async () => {
    const settings = setCleanupConfig(DEFAULT_SETTINGS, EXPECTED);
    let finishLoad: (settings: Settings) => void = () => {};
    const deps = makeDeps({
      loadSettings: vi
        .fn()
        .mockResolvedValueOnce(settings)
        .mockImplementationOnce(
          () =>
            new Promise<Settings>((resolve) => {
              finishLoad = resolve;
            }),
        ),
    });
    const executeCleanup = createCleanupExecutor(deps);

    const first = executeCleanup(EXPECTED);
    const second = executeCleanup(EXPECTED);
    const result = await first;
    finishLoad(settings);

    await expect(second).resolves.toEqual(result);
    expect(deps.deleteRange).toHaveBeenCalledOnce();
    expect(deps.saveLastCleanAt).toHaveBeenCalledOnce();
  });

  it("saves lastCleanAt on top of the latest settings", async () => {
    const firstSettings = setCleanupConfig(DEFAULT_SETTINGS, {
      scope: "olderThan",
      olderThanDays: 7,
    });
    const latestSettings = { ...firstSettings, enabled: false };
    const deps = makeDeps({
      loadSettings: vi.fn().mockResolvedValue(firstSettings),
    });
    vi.mocked(deps.deleteRange).mockImplementationOnce(async () => {
      vi.mocked(deps.loadSettings).mockResolvedValue(latestSettings);
    });
    const executeCleanup = createCleanupExecutor(deps);

    await executeCleanup(EXPECTED);

    expect(deps.saveLastCleanAt).toHaveBeenCalledWith(NOW);
    expect(deps.saveSettings).not.toHaveBeenCalled();
  });

  it("preserves the last successful cleanup timestamp when a keyword deletion fails", async () => {
    const settings = addKeyword(
      setCleanupConfig({ ...DEFAULT_SETTINGS, lastCleanAt: NOW - 1000 }, EXPECTED),
      "match",
    );
    const deps = makeDeps({
      loadSettings: vi.fn(async () => settings),
      searchHistory: vi.fn(async () => [
        { id: "1", url: "https://match.example/", lastVisitTime: NOW },
      ]),
      deleteUrl: vi.fn().mockRejectedValue(new Error("delete failed")),
    });
    const executeCleanup = createCleanupExecutor(deps);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await executeCleanup(EXPECTED);
    warn.mockRestore();

    expect(deps.saveLastCleanAt).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, deletedByKeyword: 0, failedByKeyword: 1 });
  });

  it("updates only lastCleanAt so cleanup completion cannot overwrite concurrent settings writes", async () => {
    const firstSettings = setCleanupConfig(DEFAULT_SETTINGS, {
      scope: "olderThan",
      olderThanDays: 7,
    });
    const deps = makeDeps({
      loadSettings: vi.fn().mockResolvedValue(firstSettings),
    });
    const executeCleanup = createCleanupExecutor(deps);

    await executeCleanup(EXPECTED);

    expect(deps.saveLastCleanAt).toHaveBeenCalledWith(NOW);
    expect(deps.saveSettings).not.toHaveBeenCalled();
  });
});
