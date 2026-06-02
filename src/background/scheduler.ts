import { hoursToMinutes } from "@/core/time";
import type { Settings } from "@/core/types";

export const ALARM_NAME = "histsieve-cleanup";

export type SchedulerDeps = {
  createAlarm: (name: string, periodInMinutes: number) => Promise<void>;
  clearAlarm: (name: string) => Promise<void>;
  getAlarm: (name: string) => Promise<chrome.alarms.Alarm | undefined>;
};

export async function syncAlarms(settings: Settings, deps: SchedulerDeps): Promise<void> {
  const shouldRun = settings.enabled && settings.cleanup.intervalEnabled;
  if (!shouldRun) {
    await deps.clearAlarm(ALARM_NAME);
    return;
  }
  // Re-creating an alarm with the same name cancels and replaces it, which
  // restarts the timer. Skip when the existing alarm already matches so that
  // unrelated settings writes (keyword edits, lastCleanAt) don't delay cleanup.
  // Chrome may surface a fractional periodInMinutes, so round before comparing.
  const desiredMinutes = hoursToMinutes(settings.cleanup.intervalHours);
  const existing = await deps.getAlarm(ALARM_NAME);
  const existingMinutes =
    typeof existing?.periodInMinutes === "number" ? Math.round(existing.periodInMinutes) : null;
  if (existingMinutes === desiredMinutes) return;
  await deps.createAlarm(ALARM_NAME, desiredMinutes);
}
