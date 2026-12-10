import { describe, expect, it } from "vitest";

import { type AppShop, shopFromJson, shopToJson } from "./store";

const shop = {
  version: 3,
  network: "preprod",
  name: "Café Central",
  safe: { seedUtxo: { txHash: "ab".repeat(32), outputIndex: 0 }, subscription: { maxBase: 10_000_000n } },
  pause: { seedUtxo: { txHash: "cd".repeat(32), outputIndex: 1 }, authKeyHash: "ef".repeat(28), applyDelay: 0 },
  managers: [{ name: "Lucía", address: "addr_test1...", pocket: { pocket: { cap: 200_000_000n } } }],
} as unknown as AppShop;

describe("the business's file", () => {
  it("keeps every amount exact through JSON", () => {
    const back = shopFromJson(shopToJson(shop));
    expect(back.managers[0].pocket.pocket.cap).toBe(200_000_000n);
    expect(back.safe.subscription.maxBase).toBe(10_000_000n);
  });

  it("refuses anything that is not a Kaja file", () => {
    expect(() => shopFromJson('{"version": 2}')).toThrow("not a Kaja file");
    expect(() => shopFromJson("{}")).toThrow();
  });
});
