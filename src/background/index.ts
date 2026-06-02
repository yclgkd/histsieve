import type { Settings } from "@/core/types";
import {
  clearAlarm,
  createAlarm,
  deleteAllHistory,
  deleteHistoryRange,
  deleteHistoryUrl,
  getAlarm,
  loadSettings,
  onSettingsChanged,
  saveLastCleanAt,
  saveSettings,
  searchHistory,
} from "@/platform/chrome";
import { createCleanupExecutor } from "./cleanup-executor";
import { handleVisit } from "./keyword-watcher";
import { handleRuntimeMessage } from "./messages";
import { ALARM_NAME, syncAlarms } from "./scheduler";

let cachedSettings: Settings | null = null;
let inFlightLoad: Promise<Settings> | null = null;

function logAsync(label: string, promise: Promise<unknown>): void {
  void promise.catch((err) => {
    console.warn(label, err);
  });
}

async function getSettings(): Promise<Settings> {
  if (cachedSettings) return cachedSettings;
  if (!inFlightLoad) {
    inFlightLoad = loadSettings().finally(() => {
      inFlightLoad = null;
    });
  }
  const loaded = await inFlightLoad;
  if (cachedSettings) return cachedSettings;
  cachedSettings = loaded;
  return loaded;
}

async function reloadSettings(): Promise<Settings> {
  const settings = await loadSettings();
  cachedSettings = settings;
  return settings;
}

const executeCleanup = createCleanupExecutor({
  getSettings,
  saveSettings,
  saveLastCleanAt,
  setCachedSettings: (settings) => {
    cachedSettings = settings;
  },
  deleteAll: deleteAllHistory,
  deleteRange: deleteHistoryRange,
  deleteUrl: deleteHistoryUrl,
  searchHistory,
  now: () => Date.now(),
});

async function bootstrap(): Promise<Settings> {
  const settings = await loadSettings();
  cachedSettings = settings;
  await syncAlarms(settings, { createAlarm, clearAlarm, getAlarm });
  return settings;
}

onSettingsChanged((next) => {
  cachedSettings = next;
  logAsync(
    "[histsieve] alarm sync failed",
    syncAlarms(next, { createAlarm, clearAlarm, getAlarm }),
  );
});

chrome.history.onVisited.addListener((item) => {
  if (!item.url) return;
  logAsync(
    "[histsieve] visit handling failed",
    handleVisit(
      { url: item.url, title: item.title },
      {
        getSettings,
        deleteUrl: deleteHistoryUrl,
      },
    ),
  );
});

// onVisited fires before the page loads, so title-only keyword matches are
// invisible at that point. Re-check whenever a tab's title actually changes.
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (!changeInfo.title) return;
  if (!tab.url) return;
  logAsync(
    "[histsieve] tab title handling failed",
    handleVisit(
      { url: tab.url, title: changeInfo.title },
      {
        getSettings,
        deleteUrl: deleteHistoryUrl,
      },
    ),
  );
});

chrome.runtime.onInstalled.addListener(async (details) => {
  await bootstrap();
  if (details.reason === "install") {
    void chrome.runtime.openOptionsPage();
  }
});

chrome.runtime.onStartup.addListener(async () => {
  const settings = await bootstrap();
  if (settings.cleanup.onStartup) {
    await executeCleanup();
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM_NAME) return;
  try {
    const settings = await reloadSettings();
    if (!settings.enabled || !settings.cleanup.intervalEnabled) return;
    await executeCleanup();
  } catch (err) {
    console.warn("[histsieve] scheduled cleanup failed", err);
  }
});

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  return handleRuntimeMessage(message, { executeCleanup }, sendResponse);
});
