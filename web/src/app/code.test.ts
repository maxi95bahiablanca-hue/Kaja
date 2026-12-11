import { describe, expect, it } from "vitest";

import { pairingCode } from "./board";

describe("the pairing code", () => {
  it("is four digits, the same on both phones, and changes with the address", async () => {
    const a = await pairingCode("abc", "addr_test1aaa");
    expect(a).toMatch(/^\d{4}$/);
    expect(await pairingCode("abc", "addr_test1aaa")).toBe(a);
    expect(await pairingCode("abc", "addr_test1bbb")).not.toBe(a);
  });
});
