import type { CleanNowRequest, CleanNowResponse } from "@/background/messages";
import { getCleanupParameters, matchesCleanupParameters } from "@/core/settings";
import type { CleanupParameters, Settings } from "@/core/types";
import { t } from "./i18n";

export function getCleanButtonText(settings: Settings): string {
  if (!settings.enabled) {
    return t("btnCleanDisabled");
  }
  if (settings.cleanup.scope === "all") {
    return t("btnCleanAll");
  }
  return t("btnCleanOlder", String(settings.cleanup.olderThanDays));
}

export type CleanButtonHandle = {
  refresh: () => void;
};

type CleanButtonResult = {
  ok: boolean;
  truncated?: boolean;
  failedByKeyword?: number;
  error?: Extract<CleanNowResponse, { ok: false }>["error"];
};

export type CleanButtonOptions = {
  button: HTMLButtonElement;
  getSettings: () => Settings;
  runCleanup: (expected: CleanupParameters) => Promise<CleanButtonResult>;
  confirmTimeoutMs?: number;
  successRevertMs?: number;
  failureRevertMs?: number;
};

export async function requestCleanup(expected: CleanupParameters): Promise<CleanButtonResult> {
  const request: CleanNowRequest = { type: "histsieve.cleanNow", expected };
  const response: CleanNowResponse | undefined = await chrome.runtime.sendMessage(request);
  if (response?.ok) {
    return {
      ok: true,
      truncated: response.sweepTruncated,
      failedByKeyword: response.failedByKeyword,
    };
  }
  return { ok: false, error: response?.error };
}

const DEFAULT_CONFIRM_TIMEOUT_MS = 4000;
const DEFAULT_SUCCESS_REVERT_MS = 1200;
const DEFAULT_FAILURE_REVERT_MS = 2000;

const STATE_CLASSES = ["confirming", "busy", "success", "error"];

export function attachCleanButton(opts: CleanButtonOptions): CleanButtonHandle {
  const { button, getSettings, runCleanup } = opts;
  const confirmTimeoutMs = opts.confirmTimeoutMs ?? DEFAULT_CONFIRM_TIMEOUT_MS;
  const successRevertMs = opts.successRevertMs ?? DEFAULT_SUCCESS_REVERT_MS;
  const failureRevertMs = opts.failureRevertMs ?? DEFAULT_FAILURE_REVERT_MS;

  let confirming = false;
  let confirmTimer: number | null = null;
  let revertTimer: number | null = null;
  let inFlight = false;
  let displayedParameters: CleanupParameters | null = null;

  const clearStateClasses = (): void => {
    for (const cls of STATE_CLASSES) button.classList.remove(cls);
  };

  const cancelConfirm = (): void => {
    confirming = false;
    if (confirmTimer !== null) {
      window.clearTimeout(confirmTimer);
      confirmTimer = null;
    }
  };

  const cancelRevert = (): void => {
    if (revertTimer !== null) {
      window.clearTimeout(revertTimer);
      revertTimer = null;
    }
  };

  const refresh = (): void => {
    if (inFlight || revertTimer !== null) return;
    const s = getSettings();
    if (confirming) {
      if (s.enabled && s.cleanup.scope === "all") return;
      cancelConfirm();
    }
    clearStateClasses();
    button.textContent = getCleanButtonText(s);
    displayedParameters = s.enabled ? getCleanupParameters(s.cleanup) : null;
    button.disabled = !s.enabled;
    button.classList.toggle("danger", s.enabled && s.cleanup.scope === "all");
  };

  const enterConfirmState = (): void => {
    confirming = true;
    clearStateClasses();
    button.classList.add("confirming", "danger");
    button.textContent = t("btnConfirmAll");
    confirmTimer = window.setTimeout(() => {
      cancelConfirm();
      refresh();
    }, confirmTimeoutMs);
  };

  const showOutcome = (className: "success" | "error", text: string, revertMs: number): void => {
    clearStateClasses();
    button.classList.add(className);
    button.textContent = text;
    revertTimer = window.setTimeout(() => {
      revertTimer = null;
      refresh();
    }, revertMs);
  };

  const showFailure = (error?: CleanButtonResult["error"]): void => {
    const key =
      error === "cleanup_settings_changed" ? "popupCleanupSettingsChanged" : "popupCleanedFail";
    showOutcome("error", t(key), failureRevertMs);
  };

  const runAndReport = async (expected: CleanupParameters): Promise<void> => {
    cancelConfirm();
    inFlight = true;
    button.disabled = true;
    clearStateClasses();
    button.classList.add("busy");
    button.textContent = t("popupCleaning");
    try {
      const response = await runCleanup(expected);
      inFlight = false;
      button.disabled = !getSettings().enabled;
      if (response.ok) {
        if ((response.failedByKeyword ?? 0) > 0) {
          showOutcome("error", t("popupCleanedKeywordFailures"), failureRevertMs);
        } else {
          const text = response.truncated ? t("popupCleanedPartial") : t("popupCleanedOk");
          showOutcome("success", text, successRevertMs);
        }
      } else {
        showFailure(response.error);
      }
    } catch {
      inFlight = false;
      button.disabled = !getSettings().enabled;
      showFailure();
    }
  };

  button.addEventListener("click", async () => {
    if (inFlight) return;
    if (revertTimer !== null) {
      cancelRevert();
      refresh();
      return;
    }
    const s = getSettings();
    if (!s.enabled) {
      refresh();
      return;
    }
    if (
      !displayedParameters ||
      !matchesCleanupParameters(getCleanupParameters(s.cleanup), displayedParameters)
    ) {
      cancelConfirm();
      showFailure("cleanup_settings_changed");
      return;
    }
    if (displayedParameters.scope === "all" && !confirming) {
      enterConfirmState();
      return;
    }
    await runAndReport(displayedParameters);
  });

  refresh();
  return { refresh };
}
