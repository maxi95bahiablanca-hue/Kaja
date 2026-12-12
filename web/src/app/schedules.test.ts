import { describe, expect, it } from "vitest";

import { scheduledPaymentAddress } from "kaja-off-chain";

import { KajaApp } from "./chain";

/** A KajaApp on a fake provider: the current schedules' address answers; the earlier versions' fail `failures` times. */
function appWith(failures: number) {
  const current = scheduledPaymentAddress("preprod");
  const asked: string[] = [];
  const provider = {
    fetchAddressUTxOs: async (address: string) => {
      asked.push(address);
      if (address !== current && failures-- > 0) throw new Error('{"status": 503}');
      return [];
    },
  };
  const app = Object.assign(Object.create(KajaApp.prototype) as KajaApp, { provider, address: "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t" });
  return { app, asked: () => asked.filter((a) => a !== current).length };
}

describe("earlier versions' schedules", () => {
  it("a failed read is an error (the last list stays), and is read again next time", async () => {
    const { app, asked } = appWith(1);
    await expect(app.schedules()).rejects.toThrow(/503/);
    await expect(app.schedules()).resolves.toEqual([]);
    const after = asked();
    // Read well once: kept for the visit.
    await app.schedules();
    expect(asked()).toBe(after);
  });
});
