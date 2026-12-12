import { describe, expect, it } from "vitest";

import { settle, unsettledFor, UNSURE_FOR_MS } from "./pending";
import type { Activity } from "./store";

const row = (over: Partial<Activity>): Activity => ({ id: "r", at: 0, kind: "pay", title: "x", status: "unsure", ...over });
const run = (rows: Activity[], seen: string[] = [], now = 60_000, running: string[] = []) =>
  settle(rows, { seen: async (tx) => seen.includes(tx), now, running: new Set(running) });

describe("settling what was sent", () => {
  it("an approval whose payment shows is done, and the board is told approved", async () => {
    expect(await run([row({ tx: "aa", requestId: "q" })], ["aa"])).toEqual([{ id: "r", status: "done", answer: "approved" }]);
  });
  it("one that never showed in ten minutes did not go: the request waits again", async () => {
    expect(await run([row({ tx: "aa", requestId: "q" })], [], UNSURE_FOR_MS + 1)).toEqual([{ id: "r", status: "failed", answer: "pending" }]);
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
