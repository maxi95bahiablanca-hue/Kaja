import { describe, expect, it } from "vitest";

import { keptOnEnter, mergeActivity, type Activity } from "./store";

const row = (id: string, at: number, status: Activity["status"] = "done"): Activity => ({ id, at, kind: "pay", title: id, status });

describe("two tabs of one business", () => {
  it("keep each other's rows; this tab's version of a row wins; dropped rows stay dropped", () => {
    const mine = [row("a", 3, "done"), row("b", 1)];
    const stored = [row("a", 3, "signing"), row("c", 2), row("x", 4)];
    const merged = mergeActivity(mine, stored, new Set(["x"]));
    expect(merged.map((r) => r.id)).toEqual(["a", "c", "b"]);
    expect(merged[0]!.status).toBe("done");
  });
});

describe("entering, with rows a closed page left working", () => {
  it("rows with nothing sent go, and a merge with what is stored does not bring them back", () => {
    const stored = [row("sent", 3, "waiting"), row("never", 2, "signing"), row("old", 1)];
    stored[0]!.tx = "aa";
    const { kept, dropped } = keptOnEnter(stored);
    expect(kept.map((r) => [r.id, r.status])).toEqual([["sent", "unsure"], ["old", "done"]]);
    expect(dropped).toEqual(["never"]);
    // What saveActivity does on entering: the stored list still has the dropped row.
    expect(mergeActivity(kept, stored, new Set(dropped)).map((r) => r.id)).toEqual(["sent", "old"]);
  });
});
