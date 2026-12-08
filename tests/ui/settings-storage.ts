import { vi } from "vitest";
import type { Settings } from "@/core/types";

export async function mockSettingsStorage(initial: Settings, initialTimestamp?: number) {
  const platform = await import("@/platform/chrome");
  const settingsKey = platform.SETTINGS_KEY;
  const timestampKey = platform.LAST_CLEAN_AT_KEY;
  const data: Record<string, unknown> = {
    [settingsKey]: initial,
    [timestampKey]: initialTimestamp,
  };
  let listener: Parameters<typeof chrome.storage.onChanged.addListener>[0];
  const publish = (entries: Record<string, unknown>) => {
    const changes = Object.fromEntries(
      Object.entries(entries).map(([key, newValue]) => [key, { oldValue: data[key], newValue }]),
    );
    Object.assign(data, entries);
    listener?.(changes, "local");
  };
  const get = vi.fn(async () => ({ ...data }));
  Object.assign(chrome, {
    storage: {
      local: { get, set: vi.fn(async (entries) => publish(entries)) },
      onChanged: {
        addListener: (cb: typeof listener) => {
          listener = cb;
        },
      },
    },
  });
  return {
    get,
    publish,
    emitStorageChange: (next: Settings) => publish({ [settingsKey]: next }),
    saveSettings: vi.spyOn(platform, "saveSettings"),
  };
}
