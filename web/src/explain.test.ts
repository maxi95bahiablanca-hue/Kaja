import { describe, expect, it } from "vitest";

import { explain, tusdText } from "./explain";
import { T } from "./i18n";

const en = (e: unknown, hashes?: Record<string, string>) => explain(e, T.en, "en", hashes);
const es = (e: unknown, hashes?: Record<string, string>) => explain(e, T.es, "es", hashes);

describe("explain", () => {
  it("says how much is left today, in both languages", () => {
    const e = Object.assign(new Error("Over today's cap"), { left: 20_000_000n, amount: 30_500_000n });
    expect(en(e).text).toBe("Over today's limit: 20 tUSD left, and this would take 30.5 tUSD.");
    expect(es(e).text).toBe("Se pasa del tope de hoy: quedan 20 tUSD y esto sería 30,5 tUSD.");
  });

  it("names the rule whose script refused the transaction, and marks it a refusal", () => {
    const hashes = { dailyCap: "e697", brake: "e051" };
    expect(en(new Error("Reward[3] failed: script: e051… budget"), hashes)).toEqual({
      text: "Refused on chain: the owner pulled the brake.",
      refused: true,
    });
    expect(es(new Error("Reward[2] failed: script: e697…"), hashes).text).toBe("La cadena lo rechazó: el encargado ya usó el tope de hoy.");
  });

  it("recognises a cancelled signature", () => {
    expect(es({ code: 2, info: "User declined to sign the transaction." }).text).toBe("Cancelaste la firma en tu billetera.");
  });

  it("explains a wallet on the wrong network", () => {
    expect(en(Object.assign(new Error("x"), { kajaCode: "wrongNetwork" })).text).toMatch(/test network/);
  });

  it("turns a provider's raw error into a sentence", () => {
    expect(en('{"data":"","headers":{},"status":404}').text).toMatch(/^The network service answered with an error/);
    expect(en('fetching the protocol parameters failed: {"code":"ERR_NETWORK","message":"Network Error"}').text).toMatch(/could not reach/);
  });

  it("keeps the first line of anything else", () => {
    expect(en(new Error("first\nsecond")).text).toBe("first");
  });

  it("writes tUSD with the language's separators", () => {
    expect(tusdText(1_000_000_000n, "en")).toBe("1,000 tUSD");
    expect(tusdText(1_000_000_000n, "es")).toBe("1.000 tUSD");
    expect(tusdText(490_000n, "es")).toBe("0,49 tUSD");
  });
});

describe("the two languages", () => {
  it("have the same texts", () => {
    const keys = (o: object, prefix = ""): string[] =>
      Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" && !Array.isArray(v) ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
    expect(keys(T.es).sort()).toEqual(keys(T.en).sort());
  });
});
