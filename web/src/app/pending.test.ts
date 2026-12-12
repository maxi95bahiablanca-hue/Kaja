import { describe, expect, it } from "vitest";

import { settle, unsettledFor, UNSURE_FOR_MS } from "./pending";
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
