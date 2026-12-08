import { getCleanupParameters, matchesCleanupParameters } from "@/core/settings";
import type { CleanupParameters, Settings } from "@/core/types";
import { type CleanerDeps, type CleanupResult, runCleanup } from "./cleaner";

export type CleanupExecutorDeps = CleanerDeps & {
  loadSettings: () => Promise<Settings>;
  saveLastCleanAt: (ts: number) => Promise<void>;
};

export type CleanupExecutionResult =
  | ({ ok: true } & CleanupResult)
  | { ok: false; error: "cleanup_disabled" | "cleanup_settings_changed" };

type CleanupRequest = "startup" | "interval" | CleanupParameters;

type CleanupRun = {
  parameters: CleanupParameters;
  result: Promise<CleanupExecutionResult>;
  finished: boolean;
};

export function createCleanupExecutor(
  deps: CleanupExecutorDeps,
): (request: CleanupRequest) => Promise<CleanupExecutionResult> {
  let latestRun: CleanupRun | null = null;

  const executeOnce = async (settings: Settings): Promise<CleanupExecutionResult> => {
    const result = await runCleanup(settings, deps);
    if (result.cleanedAt === null) return { ok: false, error: "cleanup_disabled" };
    if (result.failedByKeyword === 0 && !result.sweepTruncated) {
      await deps.saveLastCleanAt(result.cleanedAt);
    }
    return { ok: true, ...result };
  };

  return async (request) => {
    const latestAtRequest = latestRun;
    const alreadyRunning = latestAtRequest !== null && !latestAtRequest.finished;
    const settings = await deps.loadSettings();
    if (
      !settings.enabled ||
      (request === "startup" && !settings.cleanup.onStartup) ||
      (request === "interval" && !settings.cleanup.intervalEnabled)
    ) {
      return { ok: false, error: "cleanup_disabled" };
    }

    const parameters = getCleanupParameters(settings.cleanup);
    if (typeof request !== "string" && !matchesCleanupParameters(parameters, request)) {
      return { ok: false, error: "cleanup_settings_changed" };
    }

    // A run can start and finish while this request reads its settings.
    if (latestRun && (alreadyRunning || latestRun !== latestAtRequest)) {
      if (matchesCleanupParameters(parameters, latestRun.parameters)) return latestRun.result;
      return { ok: false, error: "cleanup_settings_changed" };
    }

    const run: CleanupRun = {
      parameters,
      result: executeOnce(settings).finally(() => {
        run.finished = true;
      }),
      finished: false,
    };
    latestRun = run;
    return run.result;
  };
}
