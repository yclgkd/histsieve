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

type StoredSettings = { settings: Settings; lastCleanAt: number | null };

function readTimestamp(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

async function loadStoredSettings(): Promise<StoredSettings> {
  const result = await storage().get([SETTINGS_KEY, LAST_CLEAN_AT_KEY]);
  return {
    settings: validateSettings(result[SETTINGS_KEY]),
    lastCleanAt: readTimestamp(result[LAST_CLEAN_AT_KEY]),
  };
}

export async function loadSettings(): Promise<Settings> {
  const { settings, lastCleanAt } = await loadStoredSettings();
  return lastCleanAt === null ? settings : { ...settings, lastCleanAt };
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

function onStoredSettingsChanged(handler: (change: Partial<StoredSettings>) => void): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (areaName !== STORAGE_AREA) return;
    const config = changes[SETTINGS_KEY];
    const timestamp = changes[LAST_CLEAN_AT_KEY];
    if (!config && !timestamp) return;
    const change: Partial<StoredSettings> = {};
    if (config) change.settings = validateSettings(config.newValue);
    if (timestamp) change.lastCleanAt = readTimestamp(timestamp.newValue);
    handler(change);
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

export function onSettingsChanged(handler: (settings: Settings) => void): () => void {
  return onStoredSettingsChanged(({ settings }) => {
    if (settings) handler(settings);
  });
}

export async function observeSettings(
  onConfig: (settings: Settings) => void,
  onTimestamp: (lastCleanAt: number | null) => void,
): Promise<void> {
  let snapshot: Partial<StoredSettings> = {};
  let initialized = false;
  const update = (change: Partial<StoredSettings>) => {
    snapshot = { ...snapshot, ...change };
    if (!initialized || !snapshot.settings) return;
    if (change.settings) onConfig(change.settings);
    onTimestamp(snapshot.lastCleanAt ?? snapshot.settings.lastCleanAt);
  };
  const unsubscribe = onStoredSettingsChanged(update);
  try {
    const initial = await loadStoredSettings();
    initialized = true;
    // Notifications received during the initial read take precedence for each key.
    update({ ...initial, ...snapshot });
  } catch (err) {
    unsubscribe();
    throw err;
  }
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
