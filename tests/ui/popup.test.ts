// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "@/core/types";
import { LAST_CLEAN_AT_KEY, SETTINGS_KEY } from "@/platform/chrome";
import { mockSettingsStorage } from "./settings-storage";

const settings: Settings = {
  enabled: true,
  keywords: [{ id: "kw-1", value: "youtube.com", enabled: true }],
  cleanup: {
    intervalEnabled: true,
    intervalHours: 24,
    onStartup: true,
    scope: "olderThan",
    olderThanDays: 30,
  },
  lastCleanAt: null,
};

const messages: Record<string, string> = {
  btnCleanDisabled: "Enable HistSieve to clean history",
  btnCleanAll: "Delete all browser history",
  btnCleanOlder: "Delete history older than $1$ days",
  btnConfirmAll: "Click again to confirm",
  popupCleaning: "Cleaning...",
  popupCleanedOk: "Done.",
  popupCleanedPartial: "Partly cleaned.",
  popupCleanedKeywordFailures: "Some matching history could not be deleted.",
  popupCleanedFail: "Cleanup failed.",
  popupCleanupSettingsChanged: "Cleanup settings changed. Review them and try again.",
  popupNever: "Not yet",
};

function setupDom(): void {
  document.body.innerHTML = `
    <input id="enabled" type="checkbox" />
    <span id="kwCount"></span>
    <span id="lastClean"></span>
    <button id="cleanNow" type="button"></button>
    <button id="openOptions" type="button"></button>
  `;
}

function setupChrome(sendMessage = vi.fn(async () => ({ ok: true, sweepTruncated: true }))): void {
  const getMessage = vi.fn((key: string, subs?: string | string[]) => {
    const template = messages[key] ?? key;
    const values = subs === undefined ? [] : Array.isArray(subs) ? subs : [subs];
    return template.replace(/\$(\d+)\$/g, (_, index) => values[Number(index) - 1] ?? "");
  });
  (globalThis as unknown as { chrome: unknown }).chrome = {
    i18n: { getMessage, getUILanguage: vi.fn(() => "en-US") },
    runtime: { sendMessage, openOptionsPage: vi.fn() },
  };
}

async function loadPopup(initial: Settings = settings, initialTimestamp?: number) {
  const storage = await mockSettingsStorage(initial, initialTimestamp);
  await import("@/ui/popup/popup");
  await vi.waitFor(() => expect(document.querySelector("#kwCount")!.textContent).toBe("1"));
  return storage;
}

afterEach(() => {
  vi.resetModules();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  delete (globalThis as unknown as { chrome?: unknown }).chrome;
});

describe("popup page", () => {
  it("keeps settings and timestamp notifications received during the initial read", async () => {
    setupChrome();
    setupDom();
    const storage = await mockSettingsStorage(settings);
    let finishRead!: (value: Record<string, unknown>) => void;
    storage.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = resolve;
        }),
    );
    await import("@/ui/popup/popup");
    storage.publish({
      [SETTINGS_KEY]: { ...settings, enabled: false, lastCleanAt: 1000 },
      [LAST_CLEAN_AT_KEY]: 2000,
    });
    storage.publish({ [LAST_CLEAN_AT_KEY]: 3000 });
    finishRead({ [SETTINGS_KEY]: settings, [LAST_CLEAN_AT_KEY]: 500 });
    await vi.waitFor(() =>
      expect(document.querySelector("#lastClean")!.textContent).toBe(
        new Date(3000).toLocaleString("en-US"),
      ),
    );
    expect(document.querySelector<HTMLInputElement>("#enabled")!.checked).toBe(false);
    expect(storage.get).toHaveBeenCalledOnce();
  });

  it("updates timestamp and config from successive changes without rereading storage", async () => {
    setupChrome();
    setupDom();
    const storage = await loadPopup({ ...settings, lastCleanAt: 1000 }, 2000);
    const lastClean = document.querySelector("#lastClean")!;
    expect(lastClean.textContent).toBe(new Date(2000).toLocaleString("en-US"));
    storage.get.mockClear();
    storage.publish({ [LAST_CLEAN_AT_KEY]: 3000 });
    storage.publish({ [SETTINGS_KEY]: { ...settings, lastCleanAt: 4000, enabled: false } });
    await vi.waitFor(() =>
      expect(lastClean.textContent).toBe(new Date(3000).toLocaleString("en-US")),
    );
    expect(document.querySelector<HTMLInputElement>("#enabled")!.checked).toBe(false);
    storage.publish({ [LAST_CLEAN_AT_KEY]: "invalid" });
    await vi.waitFor(() =>
      expect(lastClean.textContent).toBe(new Date(4000).toLocaleString("en-US")),
    );
    expect(storage.get).not.toHaveBeenCalled();
  });

  it("passes truncated cleanup responses through to the clean button", async () => {
    const sendMessage = vi.fn(async () => ({ ok: true, sweepTruncated: true }));
    setupChrome(sendMessage);
    setupDom();
    await loadPopup();

    document.querySelector<HTMLButtonElement>("#cleanNow")!.click();

    await vi.waitFor(() =>
      expect(document.querySelector("#cleanNow")!.textContent).toBe("Partly cleaned."),
    );
    expect(sendMessage).toHaveBeenCalledWith({
      type: "histsieve.cleanNow",
      expected: { scope: "olderThan", olderThanDays: 30 },
    });
  });

  it.each([
    false,
    true,
  ])("shows the keyword deletion warning when truncated is %s", async (sweepTruncated) => {
    setupChrome();
    setupDom();
    vi.mocked(chrome.runtime.sendMessage).mockResolvedValueOnce({
      ok: true,
      cleanedAt: 123,
      deletedByKeyword: 1,
      failedByKeyword: 1,
      sweepTruncated,
    });
    await loadPopup();

    const button = document.querySelector<HTMLButtonElement>("#cleanNow")!;
    button.click();

    await vi.waitFor(() =>
      expect(button.textContent).toBe("Some matching history could not be deleted."),
    );
    expect(button.classList.contains("error")).toBe(true);
    expect(button.classList.contains("success")).toBe(false);
  });

  it("shows the settings-changed message after the worker rejects the displayed scope", async () => {
    setupChrome();
    setupDom();
    vi.mocked(chrome.runtime.sendMessage).mockResolvedValueOnce({
      ok: false,
      error: "cleanup_settings_changed",
    });
    await loadPopup();

    const button = document.querySelector<HTMLButtonElement>("#cleanNow")!;
    button.click();

    await vi.waitFor(() =>
      expect(button.textContent).toBe("Cleanup settings changed. Review them and try again."),
    );
    expect(button.classList.contains("error")).toBe(true);
  });

  it("saves enable toggle changes", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadPopup();
    const enabled = document.querySelector<HTMLInputElement>("#enabled")!;

    enabled.checked = false;
    enabled.dispatchEvent(new Event("change", { bubbles: true }));

    await vi.waitFor(() => expect(saveSettings).toHaveBeenCalledOnce());
    expect(saveSettings.mock.calls[0]![0].enabled).toBe(false);
  });

  it("rolls the enable toggle back when saving fails", async () => {
    setupChrome();
    setupDom();
    const { saveSettings } = await loadPopup();
    saveSettings.mockRejectedValueOnce(new Error("storage unavailable"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const enabled = document.querySelector<HTMLInputElement>("#enabled")!;

    enabled.checked = false;
    enabled.dispatchEvent(new Event("change", { bubbles: true }));

    await vi.waitFor(() => expect(enabled.checked).toBe(true));
    expect(warn).toHaveBeenCalledWith("[histsieve] save settings failed", expect.any(Error));
    warn.mockRestore();
  });

  it("disables manual cleanup when HistSieve is disabled", async () => {
    setupChrome();
    setupDom();
    await loadPopup({ ...settings, enabled: false });
    const cleanNow = document.querySelector<HTMLButtonElement>("#cleanNow")!;

    expect(cleanNow.disabled).toBe(true);
    expect(cleanNow.textContent).toBe("Enable HistSieve to clean history");
  });

  it("opens the options page from the settings button", async () => {
    setupChrome();
    setupDom();
    await loadPopup();

    document.querySelector<HTMLButtonElement>("#openOptions")!.click();

    expect(chrome.runtime.openOptionsPage).toHaveBeenCalledOnce();
  });

  it("rerenders when stored settings change", async () => {
    setupChrome();
    setupDom();
    const { emitStorageChange } = await loadPopup();

    emitStorageChange({ ...settings, enabled: false, keywords: [] });

    await vi.waitFor(() =>
      expect(document.querySelector<HTMLInputElement>("#enabled")!.checked).toBe(false),
    );
    expect(document.querySelector("#kwCount")!.textContent).toBe("0");
  });
});
