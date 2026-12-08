import { describe, expect, it, vi } from "vitest";
import { handleRuntimeMessage, type MessageDeps } from "@/background/messages";

const cleanNow = {
  type: "histsieve.cleanNow",
  expected: { scope: "olderThan", olderThanDays: 7 },
};

describe("handleRuntimeMessage", () => {
  it("ignores unrelated messages", () => {
    const sendResponse = vi.fn();
    const handled = handleRuntimeMessage(
      { type: "other.message" },
      {
        executeCleanup: vi.fn<MessageDeps["executeCleanup"]>(),
      },
      sendResponse,
    );

    expect(handled).toBe(false);
    expect(sendResponse).not.toHaveBeenCalled();
  });

  it("responds with cleanup result for cleanNow", async () => {
    const sendResponse = vi.fn();
    const handled = handleRuntimeMessage(
      cleanNow,
      {
        executeCleanup: vi.fn<MessageDeps["executeCleanup"]>(async () => ({
          ok: true,
          cleanedAt: 123,
          deletedByKeyword: 2,
          failedByKeyword: 1,
          sweepTruncated: false,
        })),
      },
      sendResponse,
    );

    expect(handled).toBe(true);
    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith({
        ok: true,
        cleanedAt: 123,
        deletedByKeyword: 2,
        failedByKeyword: 1,
        sweepTruncated: false,
      }),
    );
  });

  it("responds with ok=false when cleanup is disabled and no cleanup ran", async () => {
    const sendResponse = vi.fn();
    const handled = handleRuntimeMessage(
      cleanNow,
      {
        executeCleanup: vi.fn<MessageDeps["executeCleanup"]>(async () => ({
          ok: false,
          error: "cleanup_disabled",
        })),
      },
      sendResponse,
    );

    expect(handled).toBe(true);
    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith({
        ok: false,
        error: "cleanup_disabled",
      }),
    );
  });

  it("responds with ok=false when cleanup fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const sendResponse = vi.fn();

    const handled = handleRuntimeMessage(
      cleanNow,
      {
        executeCleanup: vi.fn(async () => {
          throw new Error("boom");
        }),
      },
      sendResponse,
    );

    expect(handled).toBe(true);
    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith({
        ok: false,
        error: "cleanup_failed",
      }),
    );
    warn.mockRestore();
  });

  it.each([
    {},
    { expected: null },
    { expected: { scope: "both" } },
    { expected: { scope: "olderThan" } },
    { expected: { scope: "olderThan", olderThanDays: 0 } },
    { expected: { scope: "olderThan", olderThanDays: 3651 } },
    { expected: { scope: "olderThan", olderThanDays: 2.5 } },
    { expected: { scope: "olderThan", olderThanDays: "7" } },
  ])("rejects malformed manual cleanup parameters %j", (payload) => {
    const executeCleanup = vi.fn<MessageDeps["executeCleanup"]>();
    const sendResponse = vi.fn();

    handleRuntimeMessage(
      { type: "histsieve.cleanNow", ...payload },
      { executeCleanup },
      sendResponse,
    );

    expect(executeCleanup).not.toHaveBeenCalled();
    expect(sendResponse).toHaveBeenCalledWith({ ok: false, error: "cleanup_failed" });
  });
});
