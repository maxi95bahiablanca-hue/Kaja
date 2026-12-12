import { describe, expect, it } from "vitest";

import { readSafeState } from "./safestate";

describe("a safe's state", () => {
  it("an earlier version's safe is outdated, and its state is not read", () => {
    let read = 0;
    expect(readSafeState(() => true, () => (read++, 1))).toEqual({ outdated: true, sub: null });
    expect(read).toBe(0);
  });
  it("a state that cannot be read (datum carries no subscription state) is said outdated, not an error", () => {
    expect(
      readSafeState(
        () => false,
        () => {
          throw new Error("datum carries no subscription state");
        },
      ),
    ).toEqual({ outdated: true, sub: null });
  });
  it("this version's safe: its state", () => {
    expect(readSafeState(() => false, () => 7)).toEqual({ outdated: false, sub: 7 });
  });
});
