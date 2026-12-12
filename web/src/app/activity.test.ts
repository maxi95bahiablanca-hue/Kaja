import { describe, expect, it } from "vitest";

import { mergeActivity, type Activity } from "./store";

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
