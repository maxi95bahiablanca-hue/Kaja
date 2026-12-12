import { describe, expect, it } from "vitest";

import { askFaucet } from "./faucet";

const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

describe("asking the faucet", () => {
  it("a visitor back on another day gets the first-visit payment when a top-up is refused", async () => {
    const urls: string[] = [];
    const tx = await askFaucet(
      async (url) => (urls.push(url), url.endsWith("/topup") ? reply(429, { error: "only an address the faucet funded today can get a top-up" }) : reply(200, { txHash: "bb" })),
      "/grifo",
      "addr_test1x",
      true,
    );
    expect(tx).toBe("bb");
    expect(urls).toEqual(["/grifo/topup", "/grifo"]);
  });

  it("other refusals are said as they are", async () => {
    const error = await askFaucet(async () => reply(429, { error: "this address got its top-ups for today" }), "/grifo", "addr_test1x", true).catch((e) => e);
    expect(error.kajaCode).toBe("faucet");
    expect(error.status).toBe(429);
  });
});
