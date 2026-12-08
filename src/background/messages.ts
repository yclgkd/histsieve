import { isCleanupParameters } from "@/core/settings";
import type { CleanupParameters } from "@/core/types";
import type { CleanupExecutionResult } from "./cleanup-executor";

export type CleanNowResponse = CleanupExecutionResult | { ok: false; error: "cleanup_failed" };

export type MessageDeps = {
  executeCleanup: (expected: CleanupParameters) => Promise<CleanupExecutionResult>;
};

export type SendResponse = (response: CleanNowResponse) => void;

export type CleanNowRequest = {
  type: "histsieve.cleanNow";
  expected: CleanupParameters;
};

function isCleanNowMessage(
  value: unknown,
): value is { type: CleanNowRequest["type"]; expected?: unknown } {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "histsieve.cleanNow"
  );
}

export function handleRuntimeMessage(
  message: unknown,
  deps: MessageDeps,
  sendResponse: SendResponse,
): boolean {
  if (!isCleanNowMessage(message)) return false;
  if (!isCleanupParameters(message.expected)) {
    sendResponse({ ok: false, error: "cleanup_failed" });
    return false;
  }

  void deps
    .executeCleanup(message.expected)
    .then(sendResponse)
    .catch((err) => {
      console.warn("[histsieve] cleanNow failed", err);
      sendResponse({ ok: false, error: "cleanup_failed" });
    });

  return true;
}
