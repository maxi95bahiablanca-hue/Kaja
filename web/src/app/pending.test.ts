import { describe, expect, it } from "vitest";

import { linkGoneForSure, payingStuck, LOOK_AGAIN_FOR_MS, settle, unreportedPayments, unsettledFor, UNSURE_FOR_MS } from "./pending";
import type { Activity } from "./store";

const row = (over: Partial<Activity>): Activity => ({ id: "r", at: 0, kind: "pay", title: "x", status: "unsure", ...over });
const run = (rows: Activity[], seen: string[] = [], now = 60_000, running: string[] = [], down = false) =>
  settle(rows, { seen: async (tx) => (down ? undefined : seen.includes(tx)), now, running: new Set(running) });

describe("settling what was sent", () => {
  it("an approval whose payment shows is done, and the board is told approved", async () => {
    expect(await run([row({ tx: "aa", requestId: "q" })], ["aa"])).toEqual([{ id: "r", status: "done", answer: "approved" }]);
  });
  it("one that never showed in ten minutes did not go: the request waits again", async () => {
    expect(await run([row({ tx: "aa", requestId: "q" })], [], UNSURE_FOR_MS + 1)).toEqual([{ id: "r", status: "failed", expired: true, answer: "pending" }]);
  });
  it("in between it stays unsure: nothing is offered for that request", async () => {
    const rows = [row({ tx: "aa", requestId: "q", status: "waiting" })];
    expect(await run(rows)).toEqual([{ id: "r", status: "unsure" }]);
    expect(unsettledFor(rows, "q")).toBe(true);
    expect(unsettledFor(rows, "other")).toBe(false);
  });
  it("a payment made but not told to the board is told again", async () => {
    expect(await run([row({ tx: "aa", requestId: "q", status: "done" })])).toEqual([{ id: "r", answer: "approved" }]);
    expect(await run([row({ tx: "aa", requestId: "q", status: "done", answered: true })])).toEqual([]);
  });
  it("rows being worked on now are left alone; nothing sent did not go", async () => {
    expect(await run([row({ status: "signing", tx: "aa" })], [], 60_000, ["r"])).toEqual([]);
    expect(await run([row({ status: "signing" })])).toEqual([{ id: "r", status: "failed" }]);
  });
});

describe("only the chain's real answer decides", () => {
  it("a 429 or a 5xx (no answer) decides nothing, even after the validity", async () => {
    expect(await run([row({ tx: "aa", requestId: "q" })], [], UNSURE_FOR_MS + 1, [], true)).toEqual([]);
  });
  it("not there is decided from when it was sent, not from when the row was made", async () => {
    expect(await run([row({ tx: "aa", at: 0, sentAt: UNSURE_FOR_MS })], [], UNSURE_FOR_MS + 1)).toEqual([]);
  });
  it("a row taken as not gone that shows after all is done, and the board is told approved", async () => {
    expect(await run([row({ tx: "aa", status: "failed", expired: true, requestId: "q" })], ["aa"], 3_600_000)).toEqual([{ id: "r", status: "done", late: true, answer: "approved" }]);
    // A row that failed otherwise (an earlier step's transaction shows) stays failed.
    expect(await run([row({ tx: "aa", status: "failed", requestId: "q" })], ["aa"], 3_600_000)).toEqual([]);
  });
  it("a payment like an unsettled one is not offered again", async () => {
    const { unsettledLike } = await import("./pending");
    const rows = [row({ status: "unsure", kind: "pay", to: "addr_test1x", amount: "-5000000", tx: "aa" })];
    expect(unsettledLike(rows, "addr_test1x", 5_000_000n)).toBe(true);
    expect(unsettledLike(rows, "addr_test1x", 6_000_000n)).toBe(false);
  });
});

describe("a payment link left sending, its money not there", () => {
  const link = { at: 0 };
  it("is forgotten at once when its operation never signed anything", () => {
    expect(linkGoneForSure(row({ kind: "link", status: "failed" }), link, 61_000)).toBe(true);
  });
  it("is kept a day when its operation was sent and taken as not gone", () => {
    const r = row({ kind: "link", status: "failed", expired: true, tx: "aa", sentAt: 0 });
    expect(linkGoneForSure(r, link, 3_600_000)).toBe(false);
    expect(linkGoneForSure(r, link, LOOK_AGAIN_FOR_MS + 1)).toBe(true);
  });
  it("is kept while its operation is still being settled", () => {
    expect(linkGoneForSure(row({ kind: "link", status: "unsure", tx: "aa" }), link, 2 * LOOK_AGAIN_FOR_MS)).toBe(false);
  });
  it("with no row here (another page made it, its transaction may still go), only a day after", () => {
    expect(linkGoneForSure(undefined, link, 11 * 60_000)).toBe(false);
    expect(linkGoneForSure(undefined, link, 3 * 3_600_000)).toBe(false);
    expect(linkGoneForSure(undefined, link, LOOK_AGAIN_FOR_MS + 1)).toBe(true);
  });
});

describe("a manager's payments told to the owner", () => {
  it("only this invitation's, settled, not told yet", () => {
    const pay = (id: string, inviteId: string | undefined, over: Partial<Activity> = {}) => row({ id, kind: "pay", status: "done", tx: `t${id}`, to: "addr_test1x", amount: "-1", inviteId, ...over });
    const rows = [pay("a", "inv1"), pay("b", "inv2"), pay("c", "inv1", { status: "unsure" }), pay("d", "inv1"), pay("e", undefined)];
    expect(unreportedPayments(rows, "inv1", (tx) => tx === "td").map((r) => r.id)).toEqual(["a"]);
  });
});

describe("two devices of the owner on one request", () => {
  it("a device whose word the board refuses (taken since by another, or answered) stops telling it", async () => {
    const { settledElsewhere } = await import("./pending");
    expect(settledElsewhere(new Error("taken by another device"))).toBe(true);
    expect(settledElsewhere(new Error("already answered"))).toBe(true);
    expect(settledElsewhere(new Error("HTTP 502"))).toBe(false);
  });
  it("a request this device's settling gave up on is told back with who took it", async () => {
    const rows = [row({ tx: "aa", requestId: "q", status: "unsure", sentAt: 0 })];
    expect(await run(rows, [], UNSURE_FOR_MS + 1)).toEqual([{ id: "r", status: "failed", expired: true, answer: "pending" }]);
    // While it is unsure, the approval is not offered here again.
    expect(unsettledFor(rows, "q")).toBe(true);
  });
});

describe("a request left being paid", () => {
  it("is offered back only after 20 minutes by the board's clock (a payment is valid ten minutes from when it is built)", () => {
    expect(payingStuck({ status: "paying", payingFor: 15 * 60_000 })).toBe(false);
    expect(payingStuck({ status: "paying", payingFor: 21 * 60_000 })).toBe(true);
    // The board's clock wins over this device's.
    expect(payingStuck({ status: "paying", payingFor: 60_000, payingAt: 0 }, 3_600_000)).toBe(false);
    expect(payingStuck({ status: "pending", payingFor: 3_600_000 })).toBe(false);
  });
});
