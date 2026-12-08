import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, setCleanupConfig } from "@/core/settings";
import { hoursToMinutes } from "@/core/time";
import type { CleanupConfig, Settings } from "@/core/types";

const ALARM_NAME = "histsieve-cleanup";

type BackgroundListeners = {
  visited?: (item: chrome.history.HistoryItem) => void;
  tabUpdated?: (tabId: number, changeInfo: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) => void;
  installed?: (details: chrome.runtime.InstalledDetails) => Promise<void>;
  startup?: () => Promise<void>;
  alarm?: (alarm: chrome.alarms.Alarm) => Promise<void>;
  message?: (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ) => boolean;
};

type PlatformMocks = {
  loadSettings: ReturnType<typeof vi.fn>;
  saveSettings: ReturnType<typeof vi.fn>;
  saveLastCleanAt: ReturnType<typeof vi.fn>;
  deleteAllHistory: ReturnType<typeof vi.fn>;
  deleteHistoryRange: ReturnType<typeof vi.fn>;
  deleteHistoryUrl: ReturnType<typeof vi.fn>;
  createAlarm: ReturnType<typeof vi.fn>;
  clearAlarm: ReturnType<typeof vi.fn>;
  getAlarm: ReturnType<typeof vi.fn>;
  onSettingsChanged: ReturnType<typeof vi.fn>;
};

function installChromeListeners(listeners: BackgroundListeners): void {
  (globalThis as unknown as { chrome: unknown }).chrome = {
    history: {
      onVisited: { addListener: vi.fn((cb) => (listeners.visited = cb)) },
    },
    tabs: {
      onUpdated: { addListener: vi.fn((cb) => (listeners.tabUpdated = cb)) },
    },
    runtime: {
      onInstalled: { addListener: vi.fn((cb) => (listeners.installed = cb)) },
      onStartup: { addListener: vi.fn((cb) => (listeners.startup = cb)) },
      onMessage: { addListener: vi.fn((cb) => (listeners.message = cb)) },
      openOptionsPage: vi.fn(),
    },
    alarms: {
      onAlarm: { addListener: vi.fn((cb) => (listeners.alarm = cb)) },
    },
  };
}

function mockPlatform(settings: Settings): PlatformMocks {
  const mocks: PlatformMocks = {
    loadSettings: vi.fn(async () => settings),
    saveSettings: vi.fn(async () => {}),
    saveLastCleanAt: vi.fn(async () => {}),
    deleteAllHistory: vi.fn(async () => {}),
    deleteHistoryRange: vi.fn(async () => {}),
    deleteHistoryUrl: vi.fn(async () => {}),
    createAlarm: vi.fn(async () => {}),
    clearAlarm: vi.fn(async () => {}),
    getAlarm: vi.fn(async () => undefined),
    onSettingsChanged: vi.fn(() => vi.fn()),
  };

  vi.doMock("@/platform/chrome", () => ({
    loadSettings: mocks.loadSettings,
    loadSweepProgress: vi.fn(async () => null),
    saveSweepProgress: vi.fn(async () => {}),
    saveSettings: mocks.saveSettings,
    saveLastCleanAt: mocks.saveLastCleanAt,
    onSettingsChanged: mocks.onSettingsChanged,
    deleteAllHistory: mocks.deleteAllHistory,
    deleteHistoryRange: mocks.deleteHistoryRange,
    deleteHistoryUrl: mocks.deleteHistoryUrl,
    searchHistory: vi.fn(async () => []),
    createAlarm: mocks.createAlarm,
    clearAlarm: mocks.clearAlarm,
    getAlarm: mocks.getAlarm,
  }));

  return mocks;
}

afterEach(() => {
  vi.resetModules();
  vi.restoreAllMocks();
  vi.doUnmock("@/platform/chrome");
  delete (globalThis as unknown as { chrome?: unknown }).chrome;
});

describe("background entrypoint", () => {
  it("bootstraps alarms and runs startup cleanup when enabled", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const settings = setCleanupConfig(DEFAULT_SETTINGS, {
      intervalEnabled: true,
      onStartup: true,
      intervalHours: 12,
    });
    const platform = mockPlatform(settings);

    await import("@/background/index");
    await listeners.startup?.();

    expect(platform.loadSettings).toHaveBeenCalledTimes(2);
    expect(platform.createAlarm).toHaveBeenCalledWith(ALARM_NAME, 720);
    expect(platform.deleteHistoryRange).toHaveBeenCalledOnce();
  });

  it("ignores stale scheduled alarms when interval cleanup is disabled", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const settings = setCleanupConfig(DEFAULT_SETTINGS, { intervalEnabled: false });
    const platform = mockPlatform(settings);

    await import("@/background/index");
    await listeners.alarm?.({ name: ALARM_NAME } as chrome.alarms.Alarm);

    expect(platform.deleteHistoryRange).not.toHaveBeenCalled();
    expect(platform.deleteHistoryUrl).not.toHaveBeenCalled();
  });

  it("reloads settings before handling an alarm so stale cache cannot run disabled interval cleanup", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const enabledSettings = setCleanupConfig(DEFAULT_SETTINGS, {
      intervalEnabled: true,
      intervalHours: 24,
    });
    const disabledSettings = setCleanupConfig(DEFAULT_SETTINGS, { intervalEnabled: false });
    const platform = mockPlatform(enabledSettings);
    platform.loadSettings
      .mockResolvedValueOnce(enabledSettings)
      .mockResolvedValueOnce(disabledSettings);

    await import("@/background/index");
    await listeners.installed?.({ reason: "install" } as chrome.runtime.InstalledDetails);
    await listeners.alarm?.({ name: ALARM_NAME } as chrome.alarms.Alarm);

    expect(platform.loadSettings).toHaveBeenCalledTimes(2);
    expect(platform.deleteHistoryRange).not.toHaveBeenCalled();
    expect(platform.deleteHistoryUrl).not.toHaveBeenCalled();
  });

  it("bootstraps alarms but skips startup cleanup when onStartup is off", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const settings = setCleanupConfig(DEFAULT_SETTINGS, {
      intervalEnabled: true,
      onStartup: false,
    });
    const platform = mockPlatform(settings);

    await import("@/background/index");
    await listeners.startup?.();

    expect(platform.createAlarm).toHaveBeenCalledOnce();
    expect(platform.deleteHistoryRange).not.toHaveBeenCalled();
  });

  it("uses the persisted scope when settings change during startup alarm sync", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const initial = setCleanupConfig(DEFAULT_SETTINGS, {
      scope: "all",
      onStartup: true,
      intervalEnabled: true,
    });
    const platform = mockPlatform(initial);
    platform.getAlarm.mockImplementationOnce(async () => {
      platform.loadSettings.mockResolvedValue(setCleanupConfig(initial, { scope: "olderThan" }));
    });

    await import("@/background/index");
    await listeners.startup?.();

    expect(platform.deleteAllHistory).not.toHaveBeenCalled();
    expect(platform.deleteHistoryRange).toHaveBeenCalledOnce();
  });

  it("logs and swallows scheduled cleanup failures", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const settings = setCleanupConfig(DEFAULT_SETTINGS, { intervalEnabled: true });
    const platform = mockPlatform(settings);
    platform.deleteHistoryRange.mockRejectedValueOnce(new Error("boom"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await import("@/background/index");
    await expect(
      listeners.alarm?.({ name: ALARM_NAME } as chrome.alarms.Alarm),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith("[histsieve] scheduled cleanup failed", expect.any(Error));
    warn.mockRestore();
  });

  it("reloads persisted startup settings even if a visit warmed the worker cache", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const persisted = setCleanupConfig(DEFAULT_SETTINGS, { onStartup: true });
    const platform = mockPlatform(persisted);
    platform.loadSettings.mockResolvedValueOnce(DEFAULT_SETTINGS);
    await import("@/background/index");
    listeners.visited!({ id: "warm", url: "https://example.com/warm" });
    await vi.waitFor(() => expect(platform.loadSettings).toHaveBeenCalledOnce());
    await listeners.startup!();
    expect(platform.deleteHistoryRange).toHaveBeenCalledOnce();
  });

  it("uses the fresh bootstrap read if an older visit read finished in the meantime", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const persisted = setCleanupConfig(DEFAULT_SETTINGS, { onStartup: true });
    const platform = mockPlatform(persisted);
    let finishVisit!: (settings: Settings) => void;
    let finishBootstrap!: (settings: Settings) => void;
    platform.loadSettings
      .mockImplementationOnce(
        () =>
          new Promise<Settings>((resolve) => {
            finishVisit = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Settings>((resolve) => {
            finishBootstrap = resolve;
          }),
      );
    await import("@/background/index");
    listeners.visited!({ id: "warm", url: "https://example.com/old" });
    const startup = listeners.startup!();
    finishVisit({ ...DEFAULT_SETTINGS, keywords: [{ id: "old", value: "old", enabled: true }] });
    await vi.waitFor(() => expect(platform.deleteHistoryUrl).toHaveBeenCalledOnce());
    expect(platform.loadSettings).toHaveBeenCalledTimes(2);
    finishBootstrap(persisted);
    await startup;
    expect(platform.deleteHistoryRange).toHaveBeenCalledOnce();
  });

  it("uses new rules delivered during a cold bootstrap after the initial read completes", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const initial = { ...DEFAULT_SETTINGS, keywords: [{ id: "one", value: "old", enabled: true }] };
    const platform = mockPlatform(initial);
    let finishRead!: (settings: Settings) => void;
    platform.loadSettings.mockImplementationOnce(
      () =>
        new Promise<Settings>((resolve) => {
          finishRead = resolve;
        }),
    );
    await import("@/background/index");
    const startup = listeners.startup!();
    const onChanged = platform.onSettingsChanged.mock.calls[0]![0];
    onChanged({ ...initial, keywords: [{ id: "two", value: "new", enabled: true }] });
    finishRead(initial);
    await startup;
    listeners.visited!({ id: "v1", url: "https://example.com/old" });
    listeners.visited!({ id: "v2", url: "https://example.com/new" });
    await vi.waitFor(() => expect(platform.deleteHistoryUrl).toHaveBeenCalledOnce());
    expect(platform.deleteHistoryUrl).toHaveBeenCalledWith("https://example.com/new");
  });

  it("opens options on first install after bootstrapping alarms", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const platform = mockPlatform(DEFAULT_SETTINGS);

    await import("@/background/index");
    await listeners.installed?.({ reason: "install" } as chrome.runtime.InstalledDetails);

    expect(platform.clearAlarm).toHaveBeenCalledWith(ALARM_NAME);
    expect(platform.createAlarm).not.toHaveBeenCalled();
    expect(chrome.runtime.openOptionsPage).toHaveBeenCalledOnce();
  });

  it("bootstraps alarms without opening options on a non-install update", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const platform = mockPlatform(DEFAULT_SETTINGS);

    await import("@/background/index");
    await listeners.installed?.({ reason: "update" } as chrome.runtime.InstalledDetails);

    expect(platform.clearAlarm).toHaveBeenCalledWith(ALARM_NAME);
    expect(platform.createAlarm).not.toHaveBeenCalled();
    expect(chrome.runtime.openOptionsPage).not.toHaveBeenCalled();
  });

  it("deletes newly visited matching urls and ignores empty history urls", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      keywords: [{ id: "yt", value: "youtube", enabled: true }],
    };
    const platform = mockPlatform(settings);

    await import("@/background/index");
    listeners.visited?.({ id: "empty" } as chrome.history.HistoryItem);
    listeners.visited?.({
      id: "match",
      url: "https://youtube.com/watch",
      title: "Video",
    } as chrome.history.HistoryItem);

    await vi.waitFor(() =>
      expect(platform.deleteHistoryUrl).toHaveBeenCalledWith("https://youtube.com/watch"),
    );
    expect(platform.deleteHistoryUrl).toHaveBeenCalledOnce();
  });

  it("deletes urls when a tab title update reveals a keyword match", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      keywords: [{ id: "k", value: "secret", enabled: true }],
    };
    const platform = mockPlatform(settings);

    await import("@/background/index");
    listeners.tabUpdated?.(1, { title: "Secret Forum" }, {
      id: 1,
      url: "https://example.com/thread/42",
      title: "Secret Forum",
    } as chrome.tabs.Tab);

    await vi.waitFor(() =>
      expect(platform.deleteHistoryUrl).toHaveBeenCalledWith("https://example.com/thread/42"),
    );
    expect(platform.deleteHistoryUrl).toHaveBeenCalledOnce();
  });

  it("ignores tab updates that do not include a title change", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      keywords: [{ id: "k", value: "secret", enabled: true }],
    };
    const platform = mockPlatform(settings);

    await import("@/background/index");
    listeners.tabUpdated?.(1, { status: "complete" }, {
      id: 1,
      url: "https://example.com/secret-page",
      title: "Boring",
    } as chrome.tabs.Tab);

    await new Promise((r) => setTimeout(r, 5));
    expect(platform.deleteHistoryUrl).not.toHaveBeenCalled();
  });

  it("ignores tab title updates for non-http urls", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      keywords: [{ id: "k", value: "secret", enabled: true }],
    };
    const platform = mockPlatform(settings);

    await import("@/background/index");
    listeners.tabUpdated?.(1, { title: "secret newtab" }, {
      id: 1,
      url: "chrome://newtab/",
      title: "secret newtab",
    } as chrome.tabs.Tab);

    await new Promise((r) => setTimeout(r, 5));
    expect(platform.deleteHistoryUrl).not.toHaveBeenCalled();
  });

  it("does not reset an existing alarm when settings change but the period is unchanged", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const settings = setCleanupConfig(DEFAULT_SETTINGS, {
      intervalEnabled: true,
      intervalHours: 24,
    });
    const platform = mockPlatform(settings);
    platform.getAlarm.mockResolvedValue({
      name: ALARM_NAME,
      scheduledTime: 0,
      periodInMinutes: hoursToMinutes(24),
    });

    await import("@/background/index");
    await listeners.installed?.({ reason: "install" } as chrome.runtime.InstalledDetails);
    platform.createAlarm.mockClear();

    const onChanged = platform.onSettingsChanged.mock.calls[0]![0] as (s: Settings) => void;
    onChanged({ ...settings, keywords: [{ id: "k1", value: "secret", enabled: true }] });

    await new Promise((r) => setTimeout(r, 5));
    expect(platform.createAlarm).not.toHaveBeenCalled();
    expect(platform.clearAlarm).not.toHaveBeenCalled();
  });

  it("replaces the alarm when interval hours actually change", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const settings = setCleanupConfig(DEFAULT_SETTINGS, {
      intervalEnabled: true,
      intervalHours: 24,
    });
    const platform = mockPlatform(settings);
    platform.getAlarm.mockResolvedValue({
      name: ALARM_NAME,
      scheduledTime: 0,
      periodInMinutes: hoursToMinutes(24),
    });

    await import("@/background/index");
    await listeners.installed?.({ reason: "install" } as chrome.runtime.InstalledDetails);
    platform.createAlarm.mockClear();

    const onChanged = platform.onSettingsChanged.mock.calls[0]![0] as (s: Settings) => void;
    onChanged(setCleanupConfig(settings, { intervalHours: 6 }));

    await vi.waitFor(() =>
      expect(platform.createAlarm).toHaveBeenCalledWith(ALARM_NAME, hoursToMinutes(6)),
    );
  });

  it("routes cleanNow messages through the cleanup executor", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    mockPlatform(DEFAULT_SETTINGS);
    const sendResponse = vi.fn();

    await import("@/background/index");
    const handled = listeners.message?.(
      { type: "histsieve.cleanNow", expected: { scope: "olderThan", olderThanDays: 30 } },
      {} as chrome.runtime.MessageSender,
      sendResponse,
    );

    expect(handled).toBe(true);
    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith(
        expect.objectContaining({ ok: true, deletedByKeyword: 0 }),
      ),
    );
  });

  it("runs the age-limited cleanup when the worker cache still has the all-history scope", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const cached = setCleanupConfig(DEFAULT_SETTINGS, { scope: "all" });
    const platform = mockPlatform(DEFAULT_SETTINGS);
    platform.loadSettings.mockResolvedValueOnce(cached);

    await import("@/background/index");
    await listeners.installed?.({ reason: "update" } as chrome.runtime.InstalledDetails);
    const sendResponse = vi.fn();
    listeners.message?.(
      { type: "histsieve.cleanNow", expected: { scope: "olderThan", olderThanDays: 30 } },
      {},
      sendResponse,
    );

    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({ ok: true })),
    );
    expect(platform.deleteAllHistory).not.toHaveBeenCalled();
    expect(platform.deleteHistoryRange).toHaveBeenCalledOnce();
    expect(platform.saveLastCleanAt).toHaveBeenCalledOnce();
  });

  it.each([
    {
      cached: { scope: "olderThan" },
      saved: { scope: "all" },
      expected: { scope: "olderThan", olderThanDays: 30 },
    },
    { cached: { scope: "all" }, saved: { scope: "olderThan" }, expected: { scope: "all" } },
    {
      cached: { scope: "olderThan", olderThanDays: 30 },
      saved: { olderThanDays: 7 },
      expected: { scope: "olderThan", olderThanDays: 30 },
    },
  ] satisfies {
    cached: Partial<CleanupConfig>;
    saved: Partial<CleanupConfig>;
    expected: unknown;
  }[])("does not clean when the displayed parameters $expected differ from storage", async ({
    cached,
    saved,
    expected,
  }) => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const platform = mockPlatform(setCleanupConfig(DEFAULT_SETTINGS, saved));
    platform.loadSettings.mockResolvedValueOnce(setCleanupConfig(DEFAULT_SETTINGS, cached));

    await import("@/background/index");
    await listeners.installed?.({ reason: "update" } as chrome.runtime.InstalledDetails);
    const sendResponse = vi.fn();
    listeners.message?.({ type: "histsieve.cleanNow", expected }, {}, sendResponse);

    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith({ ok: false, error: "cleanup_settings_changed" }),
    );
    expect(platform.deleteAllHistory).not.toHaveBeenCalled();
    expect(platform.deleteHistoryRange).not.toHaveBeenCalled();
    expect(platform.deleteHistoryUrl).not.toHaveBeenCalled();
    expect(platform.saveLastCleanAt).not.toHaveBeenCalled();
  });

  it("uses the persisted enabled state for manual cleanup", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const platform = mockPlatform({ ...DEFAULT_SETTINGS, enabled: false });
    platform.loadSettings.mockResolvedValueOnce(DEFAULT_SETTINGS);

    await import("@/background/index");
    await listeners.installed?.({ reason: "update" } as chrome.runtime.InstalledDetails);
    const sendResponse = vi.fn();
    listeners.message?.(
      { type: "histsieve.cleanNow", expected: { scope: "olderThan", olderThanDays: 30 } },
      {},
      sendResponse,
    );

    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith({ ok: false, error: "cleanup_disabled" }),
    );
    expect(platform.deleteHistoryRange).not.toHaveBeenCalled();
    expect(platform.saveLastCleanAt).not.toHaveBeenCalled();
  });

  it("does not reject a confirmed all-history cleanup when only the unused age changed", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const all = setCleanupConfig(DEFAULT_SETTINGS, { scope: "all" });
    const platform = mockPlatform(setCleanupConfig(all, { olderThanDays: 7 }));
    platform.loadSettings.mockResolvedValueOnce(all);

    await import("@/background/index");
    await listeners.installed?.({ reason: "update" } as chrome.runtime.InstalledDetails);
    const sendResponse = vi.fn();
    listeners.message?.(
      { type: "histsieve.cleanNow", expected: { scope: "all" } },
      {},
      sendResponse,
    );

    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({ ok: true })),
    );
    expect(platform.deleteAllHistory).toHaveBeenCalledOnce();
    expect(platform.deleteHistoryRange).not.toHaveBeenCalled();
  });

  it("rejects manual requests that disagree with storage or an in-flight automatic cleanup", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const all = setCleanupConfig(DEFAULT_SETTINGS, { scope: "all", intervalEnabled: true });
    const platform = mockPlatform(all);
    let finishDeleteAll: () => void = () => {};
    platform.deleteAllHistory.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDeleteAll = resolve;
        }),
    );

    await import("@/background/index");
    const scheduledCleanup = listeners.alarm?.({ name: ALARM_NAME } as chrome.alarms.Alarm);
    await vi.waitFor(() => expect(platform.deleteAllHistory).toHaveBeenCalledOnce());
    platform.loadSettings.mockResolvedValue(DEFAULT_SETTINGS);
    const changedScopeResponse = vi.fn();
    const outdatedResponse = vi.fn();
    listeners.message?.(
      { type: "histsieve.cleanNow", expected: { scope: "olderThan", olderThanDays: 30 } },
      {},
      changedScopeResponse,
    );
    listeners.message?.(
      { type: "histsieve.cleanNow", expected: { scope: "all" } },
      {},
      outdatedResponse,
    );

    try {
      await vi.waitFor(() => {
        expect(changedScopeResponse).toHaveBeenCalledWith({
          ok: false,
          error: "cleanup_settings_changed",
        });
        expect(outdatedResponse).toHaveBeenCalledWith({
          ok: false,
          error: "cleanup_settings_changed",
        });
      });
    } finally {
      finishDeleteAll();
      await scheduledCleanup;
    }
    expect(platform.deleteHistoryRange).not.toHaveBeenCalled();
    expect(platform.saveLastCleanAt).toHaveBeenCalledOnce();
  });

  it("validates both manual requests before sharing cleanup for the same scope", async () => {
    const listeners: BackgroundListeners = {};
    installChromeListeners(listeners);
    const platform = mockPlatform(DEFAULT_SETTINGS);
    let finishDelete: () => void = () => {};
    platform.deleteHistoryRange.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDelete = resolve;
        }),
    );

    await import("@/background/index");
    const message = {
      type: "histsieve.cleanNow",
      expected: { scope: "olderThan", olderThanDays: 30 },
    };
    const firstResponse = vi.fn();
    const secondResponse = vi.fn();
    listeners.message?.(message, {}, firstResponse);
    await vi.waitFor(() => expect(platform.deleteHistoryRange).toHaveBeenCalledOnce());
    listeners.message?.(message, {}, secondResponse);

    try {
      expect(platform.loadSettings).toHaveBeenCalledTimes(2);
    } finally {
      finishDelete();
    }
    await vi.waitFor(() => {
      expect(firstResponse).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
      expect(secondResponse).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    });
    expect(platform.deleteHistoryRange).toHaveBeenCalledOnce();
    expect(platform.saveLastCleanAt).toHaveBeenCalledOnce();
  });
});
