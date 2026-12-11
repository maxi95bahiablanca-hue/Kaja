import { describe, expect, it } from "vitest";

import { decodePayLink, encodePayLink, looksLikeBankAlias, payLinkFromHash, payLinkUrl } from "./paylink";

const link = {
  key: "ab".repeat(32),
  owner: "cd".repeat(28),
  from: "Café Central",
  to: "Inmobiliaria Norte",
  note: "Alquiler diciembre · ñ",
  amount: "30000000",
};

describe("payment links", () => {
  it("round-trips through the link, accents included", () => {
    expect(decodePayLink(encodePayLink(link))).toEqual(link);
    expect(payLinkFromHash(new URL(payLinkUrl("https://kaja.example", link)).hash)).toEqual(link);
  });

  it("refuses a link without a valid key, owner or amount", () => {
    expect(decodePayLink(encodePayLink({ ...link, key: "zz" }))).toBeNull();
    expect(decodePayLink(encodePayLink({ ...link, owner: "cd" }))).toBeNull();
    expect(decodePayLink(encodePayLink({ ...link, amount: "-1" }))).toBeNull();
    expect(decodePayLink("not-a-link")).toBeNull();
    expect(payLinkFromHash("#join=abc.def")).toBeNull();
  });
});

describe("bank aliases", () => {
  it("knows an Argentine bank alias, CBU or CVU", () => {
    expect(looksLikeBankAlias("chefboss.ar")).toBe(true);
    expect(looksLikeBankAlias("$chefboss.ar")).toBe(true);
    expect(looksLikeBankAlias("mesa.silla.lampara")).toBe(true);
    expect(looksLikeBankAlias("0000003100012345678901")).toBe(true);
    expect(looksLikeBankAlias("0000 0031 0001 2345 6789 01")).toBe(true);
  });

  it("leaves ADA Handles alone", () => {
    expect(looksLikeBankAlias("$kaja")).toBe(false);
    expect(looksLikeBankAlias("cafe_central")).toBe(false);
    expect(looksLikeBankAlias("$mi-negocio")).toBe(false);
  });
});
