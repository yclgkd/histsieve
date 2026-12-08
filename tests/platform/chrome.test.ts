import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { Settings } from "@/core/types";

type AnyMock = Mock;

type ChromeMock = {
  storage: {
    local: { get: AnyMock; set: AnyMock; remove: AnyMock };
    sync: { get: AnyMock; set: AnyMock };
    onChanged: { addListener: AnyMock; removeListener: AnyMock };
  };
  history: {
    deleteUrl: AnyMock;
    deleteRange: AnyMock;
    deleteAll: AnyMock;
    search: AnyMock;
  };
  alarms: { create: AnyMock; clear: AnyMock; get: AnyMock };
};

const installChromeMock = (): ChromeMock => {
  const mock: ChromeMock = {
    storage: {
      local: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => {}),
        remove: vi.fn(async () => {}),
      },
      sync: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    history: {
      deleteUrl: vi.fn(async () => {}),
      deleteRange: vi.fn(async () => {}),
      deleteAll: vi.fn(async () => {}),
      search: vi.fn(async () => []),
    },
    alarms: {
      create: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
      get: vi.fn(async () => undefined),
    },
  };
  (globalThis as unknown as { chrome: ChromeMock }).chrome = mock;
  return mock;
};

let mock: ChromeMock;

beforeEach(async () => {
  vi.resetModules();
  mock = installChromeMock();
});

describe("platform/chrome", () => {
  it("loadSettings returns defaults on empty storage", async () => {
    const mod = await import("@/platform/chrome");
    const s = await mod.loadSettings();
    expect(s.enabled).toBe(true);
    expect(s.keywords).toEqual([]);
  });

  it("loadSettings parses stored value", async () => {
    const stored: Partial<Settings> = { enabled: false };
    mock.storage.local.get.mockResolvedValueOnce({ "histsieve.settings.v1": stored });
    const mod = await import("@/platform/chrome");
    const s = await mod.loadSettings();
    expect(s.enabled).toBe(false);
  });

  it("saveSettings writes under the namespaced key", async () => {
    const mod = await import("@/platform/chrome");
    await mod.saveSettings({
      enabled: true,
      keywords: [],
      cleanup: {
        intervalEnabled: true,
        intervalHours: 24,
        onStartup: true,
        scope: "olderThan",
        olderThanDays: 30,
      },
      lastCleanAt: null,
    });
    expect(mock.storage.local.set).toHaveBeenCalledTimes(1);
    expect(mock.storage.sync.set).not.toHaveBeenCalled();
    const arg = mock.storage.local.set.mock.calls[0]![0] as Record<string, unknown>;
    expect(Object.keys(arg)).toEqual(["histsieve.settings.v1"]);
  });

  it("loadSettings overlays the separately stored last cleanup timestamp", async () => {
    mock.storage.local.get.mockResolvedValueOnce({
      "histsieve.settings.v1": { enabled: false, lastCleanAt: 111 },
      "histsieve.lastCleanAt.v1": 222,
    });
    const mod = await import("@/platform/chrome");
    const s = await mod.loadSettings();

    expect(s.enabled).toBe(false);
    expect(s.lastCleanAt).toBe(222);
  });

  it("saveLastCleanAt writes only the timestamp key", async () => {
    const mod = await import("@/platform/chrome");
    await mod.saveLastCleanAt(123);

    expect(mock.storage.local.set).toHaveBeenCalledWith({ "histsieve.lastCleanAt.v1": 123 });
  });

  it("persists and clears sweep progress under its own local storage key", async () => {
    const mod = await import("@/platform/chrome");
    const key = "histsieve.sweepProgress.v1";
    const progress = {
      fingerprint: "rules",
      end: 100,
      pending: [[0, 100] as [number, number]],
      retry: null,
      overflow: false,
    };
    expect(await mod.loadSweepProgress()).toBeUndefined();
    await mod.saveSweepProgress(progress);
    expect(mock.storage.local.set).toHaveBeenCalledWith({ [key]: progress });
    mock.storage.local.get.mockResolvedValueOnce({ [key]: progress });
    expect(await mod.loadSweepProgress()).toEqual(progress);
    await mod.saveSweepProgress(null);
    expect(mock.storage.local.remove).toHaveBeenCalledWith(key);
  });

  it("onSettingsChanged fires with validated settings", async () => {
    const mod = await import("@/platform/chrome");
    const handler = vi.fn();
    mod.onSettingsChanged(handler);
    expect(mock.storage.onChanged.addListener).toHaveBeenCalled();
    const listener = mock.storage.onChanged.addListener.mock.calls[0]![0] as (
      changes: Record<string, { newValue: unknown }>,
      area: string,
    ) => void;

    mock.storage.local.get.mockResolvedValueOnce({
      "histsieve.settings.v1": { enabled: false },
      "histsieve.lastCleanAt.v1": 99,
    });
    listener({ "histsieve.settings.v1": { newValue: { enabled: false } } }, "local");
    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
    expect(handler.mock.calls[0]![0].enabled).toBe(false);
    expect(handler.mock.calls[0]![0].lastCleanAt).toBe(99);
  });

  it("onSettingsChanged fires when only lastCleanAt changes", async () => {
    const mod = await import("@/platform/chrome");
    const handler = vi.fn();
    mod.onSettingsChanged(handler);
    const listener = mock.storage.onChanged.addListener.mock.calls[0]![0] as (
      changes: Record<string, { newValue: unknown }>,
      area: string,
    ) => void;

    mock.storage.local.get.mockResolvedValueOnce({
      "histsieve.settings.v1": { enabled: true },
      "histsieve.lastCleanAt.v1": 456,
    });
    listener({ "histsieve.lastCleanAt.v1": { newValue: 456 } }, "local");

    await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
    expect(handler.mock.calls[0]![0].lastCleanAt).toBe(456);
  });

  it("onSettingsChanged ignores other areas and keys", async () => {
    const mod = await import("@/platform/chrome");
    const handler = vi.fn();
    mod.onSettingsChanged(handler);
    const listener = mock.storage.onChanged.addListener.mock.calls[0]![0] as (
      changes: Record<string, { newValue: unknown }>,
      area: string,
    ) => void;

    listener({ other: { newValue: 1 } }, "local");
    listener({ "histsieve.settings.v1": { newValue: {} } }, "sync");
    expect(handler).not.toHaveBeenCalled();
  });

  it("onSettingsChanged returns an unsubscribe fn", async () => {
    const mod = await import("@/platform/chrome");
    const off = mod.onSettingsChanged(() => {});
    off();
    expect(mock.storage.onChanged.removeListener).toHaveBeenCalledOnce();
  });

  it("history wrappers proxy to chrome.history", async () => {
    const mod = await import("@/platform/chrome");
    await mod.deleteHistoryUrl("https://x.com");
    expect(mock.history.deleteUrl).toHaveBeenCalledWith({ url: "https://x.com" });
    await mod.deleteHistoryRange(1, 2);
    expect(mock.history.deleteRange).toHaveBeenCalledWith({ startTime: 1, endTime: 2 });
    await mod.deleteAllHistory();
    expect(mock.history.deleteAll).toHaveBeenCalled();
    await mod.searchHistory({ text: "" });
    expect(mock.history.search).toHaveBeenCalledWith({ text: "" });
  });

  it("alarm wrappers proxy to chrome.alarms", async () => {
    const mod = await import("@/platform/chrome");
    await mod.createAlarm("a", 5);
    expect(mock.alarms.create).toHaveBeenCalledWith("a", { periodInMinutes: 5 });
    await mod.clearAlarm("a");
    expect(mock.alarms.clear).toHaveBeenCalledWith("a");
    mock.alarms.get.mockResolvedValueOnce({ name: "a", periodInMinutes: 5, scheduledTime: 0 });
    const got = await mod.getAlarm("a");
    expect(mock.alarms.get).toHaveBeenCalledWith("a");
    expect(got?.periodInMinutes).toBe(5);
  });
});
