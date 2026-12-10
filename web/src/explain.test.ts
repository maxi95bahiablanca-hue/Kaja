import { describe, expect, it } from "vitest";

import { explain, tusdText } from "./explain";

describe("explain", () => {
  it("says how much is left today", () => {
    const e = Object.assign(new Error("Over today's cap"), { left: 20_000_000n, amount: 30_000_000n });
    expect(explain(e)).toBe("Over today's cap: 20 tUSD left, and this would take 30 tUSD.");
  });

  it("names the rule whose script refused the transaction", () => {
    const hashes = { dailyCap: "e697", brake: "e051" };
    expect(explain(new Error("Reward[3] failed: script: e051… budget"), hashes)).toBe(
      "Refused on chain by the brake: the owner has stopped the pocket.",
    );
  });

  it("recognises a cancelled signature", () => {
    expect(explain({ code: 2, info: "User declined to sign the transaction." })).toBe("You cancelled the signature in your wallet.");
  });

  it("points to Chain access when the provider does not answer", () => {
    expect(explain('fetching the protocol parameters failed: {"code":"ERR_NETWORK","message":"Network Error"}')).toMatch(/Chain access/);
  });

  it("turns a provider's raw error into a sentence", () => {
    expect(explain('{"data":"","headers":{},"status":404}')).toMatch(/^The chain provider answered with an error \(HTTP 404\)/);
  });

  it("keeps the first line of anything else", () => {
    expect(explain(new Error("first\nsecond"))).toBe("first");
  });

  it("writes tUSD with its six decimals", () => {
    expect(tusdText(490_000n)).toBe("0.49 tUSD");
    expect(tusdText(1_000_000_000n)).toBe("1,000 tUSD");
  });
});
