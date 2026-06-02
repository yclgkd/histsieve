import { describe, expect, it, vi } from "vitest";
import { ALARM_NAME, syncAlarms } from "@/background/scheduler";
import { DEFAULT_SETTINGS, setCleanupConfig } from "@/core/settings";
import { hoursToMinutes } from "@/core/time";

const make = (existing: chrome.alarms.Alarm | undefined = undefined) => ({
  createAlarm: vi.fn(async (_n: string, _m: number) => {}),
  clearAlarm: vi.fn(async (_n: string) => {}),
  getAlarm: vi.fn(async (_n: string) => existing),
});

const alarm = (periodInMinutes: number): chrome.alarms.Alarm =>
  ({ name: ALARM_NAME, scheduledTime: 0, periodInMinutes }) as chrome.alarms.Alarm;

describe("syncAlarms", () => {
  it("creates alarm when interval enabled and master enabled", async () => {
    const s = setCleanupConfig(DEFAULT_SETTINGS, { intervalEnabled: true, intervalHours: 12 });
    const deps = make();
    await syncAlarms(s, deps);
    expect(deps.createAlarm).toHaveBeenCalledWith(ALARM_NAME, hoursToMinutes(12));
    expect(deps.clearAlarm).not.toHaveBeenCalled();
  });

  it("clears alarm when interval disabled", async () => {
    const s = setCleanupConfig(DEFAULT_SETTINGS, { intervalEnabled: false });
    const deps = make();
    await syncAlarms(s, deps);
    expect(deps.clearAlarm).toHaveBeenCalledWith(ALARM_NAME);
    expect(deps.createAlarm).not.toHaveBeenCalled();
  });

  it("clears alarm when master disabled (even if interval was on)", async () => {
    const s = { ...setCleanupConfig(DEFAULT_SETTINGS, { intervalEnabled: true }), enabled: false };
    const deps = make();
    await syncAlarms(s, deps);
    expect(deps.clearAlarm).toHaveBeenCalledWith(ALARM_NAME);
  });

  it("skips create when existing alarm already has the desired period", async () => {
    const s = setCleanupConfig(DEFAULT_SETTINGS, { intervalEnabled: true, intervalHours: 12 });
    const deps = make(alarm(hoursToMinutes(12)));
    await syncAlarms(s, deps);
    expect(deps.createAlarm).not.toHaveBeenCalled();
    expect(deps.clearAlarm).not.toHaveBeenCalled();
  });

  it("replaces alarm when desired period differs from existing", async () => {
    const s = setCleanupConfig(DEFAULT_SETTINGS, { intervalEnabled: true, intervalHours: 6 });
    const deps = make(alarm(hoursToMinutes(12)));
    await syncAlarms(s, deps);
    expect(deps.createAlarm).toHaveBeenCalledWith(ALARM_NAME, hoursToMinutes(6));
  });

  it("creates alarm when none exists yet", async () => {
    const s = setCleanupConfig(DEFAULT_SETTINGS, { intervalEnabled: true, intervalHours: 24 });
    const deps = make(undefined);
    await syncAlarms(s, deps);
    expect(deps.createAlarm).toHaveBeenCalledWith(ALARM_NAME, hoursToMinutes(24));
  });

  it("treats a tiny fractional drift in existing period as the same", async () => {
    const s = setCleanupConfig(DEFAULT_SETTINGS, { intervalEnabled: true, intervalHours: 12 });
    const deps = make(alarm(hoursToMinutes(12) + 0.0001));
    await syncAlarms(s, deps);
    expect(deps.createAlarm).not.toHaveBeenCalled();
  });

  it("recreates when existing alarm has no period at all", async () => {
    const s = setCleanupConfig(DEFAULT_SETTINGS, { intervalEnabled: true, intervalHours: 12 });
    const deps = make({ name: ALARM_NAME, scheduledTime: 0 } as chrome.alarms.Alarm);
    await syncAlarms(s, deps);
    expect(deps.createAlarm).toHaveBeenCalledWith(ALARM_NAME, hoursToMinutes(12));
  });
});
