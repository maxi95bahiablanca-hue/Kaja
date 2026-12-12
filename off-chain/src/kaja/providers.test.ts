import { describe, expect, it } from "vitest";

import { blockfrostProvider } from "./providers.js";

const withGet = (get: (url: string) => Promise<unknown>) => {
  const provider = blockfrostProvider("http://127.0.0.1:1/chain", undefined, { maxRetries: 0 });
  (provider as unknown as { _axiosInstance: { get: typeof get } })._axiosInstance.get = get;
  return provider;
};

describe("reading an address", () => {
  it("a provider that fails is an error, not an empty address (a safe would look gone)", async () => {
    const provider = withGet(async () => {
      throw Object.assign(new Error("Too Many Requests"), { response: { status: 429 } });
    });
    await expect(provider.fetchAddressUTxOs("addr_test1x")).rejects.toThrow(/Too Many Requests/);
  });

  it("an address never paid (404) is empty", async () => {
    const provider = withGet(async () => {
      throw Object.assign(new Error("Not Found"), { response: { status: 404 } });
    });
    expect(await provider.fetchAddressUTxOs("addr_test1x")).toEqual([]);
  });

  it("a short page is the last one: no extra empty page is asked for", async () => {
    const asked: string[] = [];
    const provider = withGet(async (url) => (asked.push(url), { status: 200, data: [] }));
    expect(await provider.fetchAddressUTxOs("addr_test1x")).toEqual([]);
    expect(asked).toEqual(["addresses/addr_test1x/utxos?page=1"]);
  });
});
