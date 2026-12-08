import type { SweepProgress } from "@/background/keyword-sweep";
import { DEFAULT_SETTINGS, validateSettings } from "@/core/settings";
import type { Settings } from "@/core/types";

const SWEEP_PROGRESS_KEY = "histsieve.sweepProgress.v1";
const SETTINGS_KEY = "histsieve.settings.v1";
const LAST_CLEAN_AT_KEY = "histsieve.lastCleanAt.v1";

export type StorageArea = "sync" | "local";

const STORAGE_AREA: StorageArea = "local";

function storage() {
  return chrome.storage[STORAGE_AREA];
}

export async function loadSettings(): Promise<Settings> {
  const result = await storage().get([SETTINGS_KEY, LAST_CLEAN_AT_KEY]);
  const settings = validateSettings(result[SETTINGS_KEY]);
  const storedLastCleanAt = result[LAST_CLEAN_AT_KEY];
  if (typeof storedLastCleanAt === "number" && Number.isFinite(storedLastCleanAt)) {
    return { ...settings, lastCleanAt: storedLastCleanAt };
  }
  return settings;
}

export async function saveSettings(settings: Settings): Promise<void> {
  await storage().set({ [SETTINGS_KEY]: settings });
}

export async function loadSweepProgress(): Promise<unknown> {
  const result = await chrome.storage.local.get(SWEEP_PROGRESS_KEY);
  return result[SWEEP_PROGRESS_KEY];
}

export async function saveSweepProgress(progress: SweepProgress | null): Promise<void> {
  if (progress === null) await chrome.storage.local.remove(SWEEP_PROGRESS_KEY);
  else await chrome.storage.local.set({ [SWEEP_PROGRESS_KEY]: progress });
}

export async function saveLastCleanAt(ts: number): Promise<void> {
  await storage().set({ [LAST_CLEAN_AT_KEY]: ts });
}

export function onSettingsChanged(handler: (settings: Settings) => void): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (areaName !== STORAGE_AREA) return;
    if (!changes[SETTINGS_KEY] && !changes[LAST_CLEAN_AT_KEY]) return;
    void loadSettings()
      .then(handler)
      .catch((err) => {
        console.warn("[histsieve] failed to reload settings after storage change", err);
      });
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

export async function deleteHistoryUrl(url: string): Promise<void> {
  await chrome.history.deleteUrl({ url });
}

export async function deleteHistoryRange(startTime: number, endTime: number): Promise<void> {
  await chrome.history.deleteRange({ startTime, endTime });
}

export async function deleteAllHistory(): Promise<void> {
  await chrome.history.deleteAll();
}

export async function searchHistory(
  query: chrome.history.HistoryQuery,
): Promise<chrome.history.HistoryItem[]> {
  return chrome.history.search(query);
}

export async function createAlarm(name: string, periodInMinutes: number): Promise<void> {
  await chrome.alarms.create(name, { periodInMinutes });
}

export async function clearAlarm(name: string): Promise<void> {
  await chrome.alarms.clear(name);
}

export async function getAlarm(name: string): Promise<chrome.alarms.Alarm | undefined> {
  return chrome.alarms.get(name);
}

export { DEFAULT_SETTINGS, LAST_CLEAN_AT_KEY, SETTINGS_KEY };
