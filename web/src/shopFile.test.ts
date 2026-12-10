import { describe, expect, it } from "vitest";

import { fromJson, loadShop, saveShop, type ShopFile, toJson } from "./shopFile";

const shop = {
  version: 1,
  network: "preprod",
  safe: { walletTokenName: "6b616a61", ownerKeyHash: "a0".repeat(28) },
  pocket: { walletTokenName: "706f636b6574", pocket: { cap: 50_000_000n, fee: { maxRate: 20_000n, threshold: 400_000n } } },
  pause: { seedUtxo: { txHash: "ab".repeat(32), outputIndex: 0 }, authKeyHash: "a0".repeat(28), applyDelay: 0 },
} as unknown as ShopFile;

describe("the shop file", () => {
  it("keeps bigints through JSON", () => {
    expect(fromJson(toJson(shop))).toEqual(shop);
  });

  it("refuses something that is not a shop", () => {
    expect(() => fromJson('{"version": 2}')).toThrow("not a Kaja shop file");
  });

  it("is remembered between visits, and forgotten on request", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    saveShop(shop, storage);
    expect(loadShop(storage)).toEqual(shop);
    saveShop(null, storage);
    expect(loadShop(storage)).toBeNull();
  });

  it("reads storage that throws as no shop", () => {
    expect(loadShop({ getItem: () => { throw new Error("denied"); } })).toBeNull();
  });
});
