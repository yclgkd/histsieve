import type { Settings } from "@/core/types";
import {
  clearAlarm,
  createAlarm,
  deleteAllHistory,
  deleteHistoryRange,
  deleteHistoryUrl,
  getAlarm,
  loadSettings,
  loadSweepProgress,
  onSettingsChanged,
  saveLastCleanAt,
  saveSweepProgress,
  searchHistory,
} from "@/platform/chrome";
import { createCleanupExecutor } from "./cleanup-executor";
import { handleVisit } from "./keyword-watcher";
import { handleRuntimeMessage } from "./messages";
import { ALARM_NAME, syncAlarms } from "./scheduler";

let cachedSettings: Settings | null = null;
let inFlightLoad: Promise<Settings> | null = null;
let settingsRevision = 0;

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

const executeCleanup = createCleanupExecutor({
  loadSettings,
  saveLastCleanAt,
  loadSweepProgress,
  saveSweepProgress,
  deleteAll: deleteAllHistory,
  deleteRange: deleteHistoryRange,
  deleteUrl: deleteHistoryUrl,
  searchHistory,
  now: () => Date.now(),
});

async function bootstrap(): Promise<Settings> {
  const revision = settingsRevision;
  const loaded = await loadSettings();
  // An intervening storage event supersedes the read; a visit warming the cache does not.
  const settings = revision === settingsRevision ? loaded : (cachedSettings ?? loaded);
  cachedSettings = settings;
  await syncAlarms(settings, { createAlarm, clearAlarm, getAlarm });
  return settings;
}

onSettingsChanged((next) => {
  settingsRevision++;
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
    await executeCleanup("startup");
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM_NAME) return;
  try {
    await executeCleanup("interval");
  } catch (err) {
    console.warn("[histsieve] scheduled cleanup failed", err);
  }
});

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  return handleRuntimeMessage(message, { executeCleanup }, sendResponse);
});
