import { describe, expect, it } from "vitest";

import { money, parseMoney, splitMoney, TEXT, when } from "./text";

describe("the app's words", () => {
  it("has the same keys in both languages", () => {
    const keys = (o: object, prefix = ""): string[] =>
      Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
    expect(keys(TEXT.en).sort()).toEqual(keys(TEXT.es).sort());
  });
});

describe("money", () => {
  it("reads what people type, in each language's format", () => {
    expect(parseMoney("1.234,5", "es")).toBe(1_234_500_000n);
    expect(parseMoney("1,234.5", "en")).toBe(1_234_500_000n);
    expect(parseMoney("100", "es")).toBe(100_000_000n);
    expect(parseMoney("0,000001", "es")).toBeNull();
    expect(parseMoney("abc", "es")).toBeNull();
    expect(parseMoney("1,2345678", "es")).toBeNull();
    expect(parseMoney("", "en")).toBeNull();
    // A dot groups thousands only in exact groups of three: otherwise it is the decimal point.
    expect(parseMoney("1.5", "es")).toBe(1_500_000n);
    expect(parseMoney("1.50", "es")).toBe(1_500_000n);
    expect(parseMoney("1.500", "es")).toBe(1_500_000_000n);
    expect(parseMoney("12.345.678", "es")).toBe(12_345_678_000_000n);
    expect(parseMoney("1,5", "es")).toBe(1_500_000n);
    expect(parseMoney("1.2345", "es")).toBe(1_234_500n);
    expect(parseMoney("1.5,3", "es")).toBeNull();
    expect(parseMoney("1,500", "en")).toBe(1_500_000_000n);
    expect(parseMoney("1.5", "en")).toBe(1_500_000n);
    expect(parseMoney("1,5", "en")).toBeNull();
    expect(parseMoney("0,001", "es")).toBeNull();
    expect(parseMoney("0.009", "en")).toBeNull();
    expect(parseMoney("0,01", "es")).toBe(10_000n);
    expect(parseMoney("1,50", "en")).toBeNull();
    expect(parseMoney("1,2345", "en")).toBeNull();
    expect(parseMoney("12,345,678", "en")).toBe(12_345_678_000_000n);
  });

  it("writes amounts with their sign and currency", () => {
    expect(money(1_234_500_000n, "es")).toBe("1.234,5 USD");
    expect(money(-180_000_000n, "en", { sign: true })).toBe("−180 USD");
    expect(splitMoney(12_480_000_000n, "es")).toEqual(["12.480", ",00"]);
  });

  it("shows times on a 24-hour clock", () => {
    const evening = new Date();
    evening.setHours(21, 25, 0, 0);
    expect(when(evening.getTime(), "es")).toBe("Hoy 21:25");
    expect(when(evening.getTime(), "en")).toBe("Today 21:25");
  });
});
