import { describe, expect, it } from "vitest";

import { brakeState, brakeTarget } from "./brake";

describe("the brake, as the pockets see it", () => {
  const at = 1_000_000;
  it("is on while a pause is in force, and releasing while a release waits", () => {
    expect(brakeState({ paused: true, pending: null }, at)).toBe("on");
    expect(brakeState({ paused: true, pending: { paused: false, applyAfter: at } }, at)).toBe("releasing");
  });
  it("is on while a proposed pause holds, and only pending once its window passed", () => {
    expect(brakeState({ paused: false, pending: { paused: true, applyAfter: at } }, at + 599_999)).toBe("on");
    expect(brakeState({ paused: false, pending: { paused: true, applyAfter: at } }, at + 600_000)).toBe("pending");
  });
  it("is off otherwise", () => {
    expect(brakeState({ paused: false, pending: null }, at)).toBe("off");
    expect(brakeState(null, at)).toBe("off");
  });
});

describe("a tap on the brake", () => {
  it("pulls it when off, applies a pending pause, releases it when on or being released", () => {
    expect(brakeTarget("off")).toBe(true);
    expect(brakeTarget(undefined)).toBe(true);
    expect(brakeTarget("pending")).toBe(true);
    expect(brakeTarget("on")).toBe(false);
    expect(brakeTarget("releasing")).toBe(false);
  });
});
