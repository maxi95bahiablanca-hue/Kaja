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

describe("releasing the brake: when managers pay again", () => {
  it("the release proposed: its time, and the minute applying it takes", async () => {
    const { releaseReadyAt, APPLY_MS } = await import("./brake");
    expect(releaseReadyAt({ startedAt: 0, pending: { paused: false, applyAfter: 200_000 } })).toBe(200_000 + APPLY_MS);
  });
  it("still being sent: the proposal's validity, then applying it", async () => {
    const { releaseReadyAt, PROPOSE_TTL_MS, APPLY_MS } = await import("./brake");
    expect(releaseReadyAt({ startedAt: 1_000, pending: null })).toBe(1_000 + PROPOSE_TTL_MS + APPLY_MS);
  });
  it("just pulled (the pause only proposed): applied first, then the release", async () => {
    const { releaseReadyAt, PROPOSE_TTL_MS, APPLY_MS } = await import("./brake");
    expect(releaseReadyAt({ startedAt: 0, pending: { paused: true, applyAfter: 100_000 } })).toBe(100_000 + APPLY_MS + PROPOSE_TTL_MS + APPLY_MS);
  });
  it("is shown as m:ss, never negative", async () => {
    const { clock } = await import("./brake");
    expect(clock(220_000)).toBe("3:40");
    expect(clock(59_001)).toBe("1:00");
    expect(clock(-5)).toBe("0:00");
  });
  it("is said in both languages, without promising more than the chain does", async () => {
    const { TEXT } = await import("./text");
    expect(TEXT.es.home.releasingIn("3:40")).toBe("Soltando el freno · los encargados vuelven a pagar en 3:40");
    expect(TEXT.en.home.releasingIn("3:40")).toBe("Releasing the brake · managers can pay again in 3:40");
    for (const lang of ["es", "en"] as const) expect(TEXT[lang].home.brakeText.releasing).not.toMatch(/6/);
  });
});

describe("the release countdown between readings", () => {
  it("does not drop to 'a few seconds' while the release proposal is not visible yet, then follows the chain", async () => {
    const { nextReleaseEstimate, releaseReadyAt, PROPOSE_TTL_MS, APPLY_MS } = await import("./brake");
    // Just pulled: the pause is only proposed, applied first.
    let est = nextReleaseEstimate(undefined, releaseReadyAt({ startedAt: 0, pending: { paused: true, applyAfter: 100_000 } }), false);
    expect(est).toBe(100_000 + 2 * APPLY_MS + PROPOSE_TTL_MS);
    // The pause applied, the release not visible yet: computed from the tap it would be earlier; it stays.
    est = nextReleaseEstimate(est, releaseReadyAt({ startedAt: 0, pending: null }), false);
    expect(est).toBe(100_000 + 2 * APPLY_MS + PROPOSE_TTL_MS);
    // The release shows on the chain: its own time decides.
    est = nextReleaseEstimate(est, releaseReadyAt({ startedAt: 0, pending: { paused: false, applyAfter: 250_000 } }), true);
    expect(est).toBe(250_000 + APPLY_MS);
  });
});

describe("what the brake shows after a tap", () => {
  it("pulled: 'pulling' until the chain shows it on, never back to off in between", async () => {
    const { shownBrake } = await import("./brake");
    const intent = { on: true, until: 300_000 };
    expect(shownBrake({ working: true, target: true, chain: "off", intent, now: 1 })).toBe("starting");
    // The operation ended (the proposal sent), the last read still from before.
    expect(shownBrake({ working: false, target: true, chain: "off", intent, now: 40_000 })).toBe("starting");
    expect(shownBrake({ working: false, target: true, chain: "on", intent, now: 45_000 })).toBe("on");
    // An intent that never showed is not kept for ever.
    expect(shownBrake({ working: false, target: true, chain: "off", intent, now: 400_000 })).toBe("off");
  });
  it("released: 'releasing' until the chain shows it off", async () => {
    const { shownBrake } = await import("./brake");
    const intent = { on: false, until: 600_000 };
    expect(shownBrake({ working: false, target: false, chain: "on", intent, now: 1 })).toBe("releasing");
    expect(shownBrake({ working: false, target: false, chain: "releasing", intent, now: 2 })).toBe("releasing");
    expect(shownBrake({ working: false, target: false, chain: "off", intent, now: 3 })).toBe("off");
  });
});
