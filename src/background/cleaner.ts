import { compileKeywords } from "@/core/matcher";
import { ageCutoff } from "@/core/time";
import type { Settings } from "@/core/types";

import { type SweepDeps, sweepKeywords } from "./keyword-sweep";

export type CleanerDeps = SweepDeps & {
  deleteAll: () => Promise<void>;
  deleteRange: (startTime: number, endTime: number) => Promise<void>;
  now: () => number;
};

export type CleanupResult = {
  cleanedAt: number | null;
  deletedByKeyword: number;
  failedByKeyword: number;
  // True when retained history still needs scanning.
  sweepTruncated: boolean;
};

export async function runCleanup(settings: Settings, deps: CleanerDeps): Promise<CleanupResult> {
  if (!settings.enabled) {
    return { cleanedAt: null, deletedByKeyword: 0, failedByKeyword: 0, sweepTruncated: false };
  }

  const now = deps.now();

  if (settings.cleanup.scope === "all") {
    await deps.deleteAll();
    await deps.saveSweepProgress(null);
    return { cleanedAt: now, deletedByKeyword: 0, failedByKeyword: 0, sweepTruncated: false };
  }

  const cutoff = ageCutoff(now, settings.cleanup.olderThanDays);
  await deps.deleteRange(0, cutoff);

  const needles = compileKeywords(settings.keywords);
  if (needles.length === 0) {
    await deps.saveSweepProgress(null);
    return { cleanedAt: now, deletedByKeyword: 0, failedByKeyword: 0, sweepTruncated: false };
  }
  const sweep = await sweepKeywords(deps, needles, settings.cleanup.olderThanDays, cutoff, now);

  return {
    cleanedAt: now,
    deletedByKeyword: sweep.deleted,
    failedByKeyword: sweep.failed,
    sweepTruncated: sweep.truncated,
  };
}
