import { describe, expect, it } from "vitest";

import { prepStuck, STUCK_AFTER_MS } from "./prep";

describe("preparing a business", () => {
  it("is never 'a couple of minutes' for ever: past the limit with no step forward, it says so (with a retry)", () => {
    expect(prepStuck(0, STUCK_AFTER_MS - 1, false)).toBe(false);
    expect(prepStuck(0, STUCK_AFTER_MS + 1, false)).toBe(true);
    // Already failed: the failure is what is said.
    expect(prepStuck(0, STUCK_AFTER_MS + 1, true)).toBe(false);
  });
});
