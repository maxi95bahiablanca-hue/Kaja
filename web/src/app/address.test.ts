import { describe, expect, it } from "vitest";

import { contactName, isKeyAddress, shortAddress } from "./address";

// A base address paid to a key, an enterprise one, and script addresses (Kaja's own kinds).
const KEY = "addr_test1qq3z8c65mr63w534n6wa5ch7udp0vkekje7q8fa634le8h3pxstmsmfm6r5xvecways7k3v0y48fxq3uf2vyfeynydqqagqjhs";
const ENTERPRISE = "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";

describe("addresses", () => {
  it("a key's address is one to pay; a mistyped one is not", () => {
    expect(isKeyAddress(KEY)).toBe(true);
    expect(isKeyAddress(ENTERPRISE)).toBe(true);
    expect(isKeyAddress(KEY.slice(0, -1) + (KEY.endsWith("s") ? "q" : "s"))).toBe(false);
    expect(isKeyAddress("addr1" + KEY.slice(10))).toBe(false);
    expect(isKeyAddress("")).toBe(false);
  });

  it("a script's address is not a person's", async () => {
    const { scriptOf } = await import("./address.fixtures");
    for (const a of scriptOf) expect(isKeyAddress(a)).toBe(false);
  });

  it("shows 8 and 8, and names only from the owner's contacts", () => {
    expect(shortAddress(KEY)).toBe(`addr_test1${KEY.slice(10, 18)}…${KEY.slice(-8)}`);
    expect(contactName([{ name: "Distribuidora Sur", address: KEY }], KEY)).toBe("Distribuidora Sur");
    expect(contactName([{ name: "Distribuidora Sur", address: KEY }], ENTERPRISE)).toBeNull();
  });
});

describe("a business file's contacts", () => {
  it("says which names are new and which now point elsewhere", async () => {
    const { contactChanges } = await import("./address");
    const now = [{ name: "Distribuidora Sur", address: KEY }];
    expect(contactChanges(now, now)).toEqual({ added: [], moved: [] });
    expect(contactChanges(now, [{ name: "Distribuidora Sur", address: ENTERPRISE }, { name: "Lucía", address: "addr_test1x" }])).toEqual({ added: ["Lucía"], moved: ["Distribuidora Sur"] });
  });
});
