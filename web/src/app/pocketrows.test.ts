import { describe, expect, it } from "vitest";

import { loadingPocket, pocketOf } from "./pocketrows";
import type { Activity } from "./store";

const row = (over: Partial<Activity>): Activity => ({ id: "r", at: 0, kind: "pay", title: "Distribuidora Sur", amount: "-50000000", status: "done", ...over });

describe("money that leaves a manager's pocket, not the safe", () => {
  it("an approval the owner paid, and a payment the manager made, are the pocket's; the owner's own payment is the safe's", () => {
    expect(pocketOf(row({ kind: "request", who: "Lucía" }), "Vos")).toBe("Lucía");
    expect(pocketOf(row({ kind: "pay", who: "Lucía" }), "Vos")).toBe("Lucía");
    expect(pocketOf(row({ kind: "pay", who: "Vos" }), "Vos")).toBe(null);
    expect(pocketOf(row({ kind: "topup", who: "Vos", title: "Lucía" }), "Vos")).toBe(null);
  });
  it("a top-up being confirmed is shown on the manager's card ('loading 100…')", () => {
    const rows = [row({ kind: "topup", title: "Lucía", amount: "-100000000", status: "waiting" }), row({ kind: "topup", title: "Pedro", amount: "-5000000", status: "done" })];
    expect(loadingPocket(rows, "Lucía")).toBe(100_000_000n);
    expect(loadingPocket(rows, "Pedro")).toBe(null);
  });
});

describe("said plainly, in both languages", () => {
  it("an approval paid from a pocket is the owner's payment, from that pocket; a safe too short says so", async () => {
    const { TEXT } = await import("./text");
    expect(TEXT.es.movement.fromPocketBy("50 USD", "Distribuidora Sur", "Lucía")).toBe("Le pagaste 50 USD a Distribuidora Sur desde el bolsillo de Lucía");
    expect(TEXT.en.movement.fromPocketBy("50 USD", "Distribuidora Sur", "Lucía")).toBe("You paid 50 USD to Distribuidora Sur from Lucía's pocket");
    expect(TEXT.es.errors.safeHolds("10 USD")).toMatch(/más de lo que tiene la caja/);
    expect(TEXT.en.team.move).toBe("Top up their pocket");
  });
});
