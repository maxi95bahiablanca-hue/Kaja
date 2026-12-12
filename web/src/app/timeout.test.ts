import { afterEach, describe, expect, it, vi } from "vitest";

import { timeoutSignal } from "./timeout";

describe("a request's time limit", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("works where AbortSignal.timeout does not exist (Safari before 16)", async () => {
    const original = AbortSignal.timeout;
    vi.useFakeTimers();
    try {
      (AbortSignal as unknown as { timeout?: unknown }).timeout = undefined;
      const signal = timeoutSignal(1_000);
      expect(signal.aborted).toBe(false);
      vi.advanceTimersByTime(1_001);
      expect(signal.aborted).toBe(true);
    } finally {
      (AbortSignal as unknown as { timeout: unknown }).timeout = original;
      vi.useRealTimers();
    }
  });
});
