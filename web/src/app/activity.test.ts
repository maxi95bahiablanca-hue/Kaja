import { describe, expect, it, vi } from "vitest";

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
  it("old rows with nothing sent go, and a merge with what is stored does not bring them back", () => {
    const now = 3_600_000;
    const stored = [row("sent", 3, "waiting"), row("never", 2, "signing"), row("old", 1)];
    stored[0]!.tx = "aa";
    const { kept, dropped } = keptOnEnter(stored, now);
    expect(kept.map((r) => [r.id, r.status])).toEqual([["sent", "unsure"], ["old", "done"]]);
    expect(dropped).toEqual(["never"]);
    expect(mergeActivity(kept, stored, new Set(dropped)).map((r) => r.id)).toEqual(["sent", "old"]);
  });
});

describe("two tabs of one business on one browser's storage", () => {
  it("a payment another tab is signing as this one enters is kept once it is sent", async () => {
    const m = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    });
    const now = Date.now();
    vi.resetModules();
    const a = await import("./store");
    vi.resetModules();
    const b = await import("./store");
    // Tab A starts a payment: signing, nothing sent yet.
    const signing: Activity = { id: "p", at: now, kind: "pay", title: "p", status: "signing" };
    a.saveActivity("o", [signing]);
    // Tab B enters now, and keeps what it keeps.
    const entered = b.keptOnEnter(b.loadActivity("o"), now);
    for (const id of entered.dropped) b.dropActivity(id);
    b.saveActivity("o", entered.kept);
    // Tab A sends it (it may go through): unsure, with its transaction.
    a.saveActivity("o", [{ ...signing, status: "unsure", tx: "aa" }]);
    // B saves again (any change of its own): the payment stays.
    b.saveActivity("o", entered.kept);
    expect(b.loadActivity("o").map((r) => [r.id, r.status, r.tx])).toEqual([["p", "unsure", "aa"]]);
    // A long-dead row with nothing sent is dropped for good.
    const dead: Activity = { id: "d", at: now - 3_600_000, kind: "pay", title: "d", status: "signing" };
    a.saveActivity("o", [{ ...signing, status: "unsure", tx: "aa" }, dead]);
    const again = b.keptOnEnter(b.loadActivity("o"), now);
    expect(again.dropped).toEqual(["d"]);
    for (const id of again.dropped) b.dropActivity(id);
    b.saveActivity("o", again.kept);
    expect(b.loadActivity("o").map((r) => r.id)).toEqual(["p"]);
    vi.unstubAllGlobals();
  });

  it("a row this page dropped on purpose (quiet work that failed) does not come back, even with a transaction", async () => {
    const m = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    vi.resetModules();
    const a = await import("./store");
    a.saveActivity("o", [{ id: "q", at: Date.now(), kind: "schedule", title: "q", status: "waiting", tx: "aa" }]);
    a.dropActivity("q", true);
    a.saveActivity("o", []);
    expect(a.loadActivity("o")).toEqual([]);
    vi.unstubAllGlobals();
  });
});
