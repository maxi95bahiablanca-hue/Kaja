import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "../contract.js";
import {
  brakeScript,
  DAY_UTC_MINUS_3,
  dailyCapScript,
  type DailyCapParams,
  MAX_SUPPLIERS,
  periodEndAt,
  subscriptionStep,
  suppliersToData,
  scriptHashOf,
  tarsAsset,
  tusdAsset,
} from "./scripts.js";

const wallet = { walletHash: "b0".repeat(28), walletTokenName: "706f636b6574" };
const owner = { kind: "key", hash: "a0".repeat(28) } as const;
const capParams: DailyCapParams = {
  wallet,
  asset: { policyId: "e0".repeat(28), assetName: "74555344" },
  cap: 50_000_000n,
  ...DAY_UTC_MINUS_3,
  owner,
};

describe.skipIf(!hasBundledBlueprint())("Kaja scripts", () => {
  it("gives tUSD one policy id, whoever derives it", () => {
    expect(tusdAsset().policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(tusdAsset()).toEqual(tusdAsset());
  });

  it("gives tARS a policy of its own", () => {
    expect(tarsAsset().policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(tarsAsset().policyId).not.toBe(tusdAsset().policyId);
  });

  it("bakes every parameter of a rule into its hash", () => {
    const base = scriptHashOf(dailyCapScript(capParams));
    const variants = [
      { ...capParams, cap: capParams.cap + 1n },
      { ...capParams, periodOffset: 0 },
      { ...capParams, owner: { kind: "script", hash: owner.hash } as const },
      { ...capParams, wallet: { ...wallet, walletTokenName: "" } },
    ];
    for (const params of variants) expect(scriptHashOf(dailyCapScript(params))).not.toBe(base);

    const brake = { wallet, pauseSettings: { policyId: "c0".repeat(28), tokenName: "" }, owner };
    expect(scriptHashOf(brakeScript({ ...brake, pendingPauseTtl: 1 }))).not.toBe(
      scriptHashOf(brakeScript({ ...brake, pendingPauseTtl: 2 })),
    );
  });
});

describe("periodEndAt", () => {
  const { periodLength, periodOffset } = DAY_UTC_MINUS_3;
  const midnightAr = Date.UTC(2026, 11, 11, 3); // 11 Dec 2026 00:00 in UTC-3

  it("ends a day at the shop's next midnight, as the rule does", () => {
    expect(periodEndAt(midnightAr - 12 * 3_600_000, periodLength, periodOffset)).toBe(midnightAr);
    expect(periodEndAt(midnightAr - 1, periodLength, periodOffset)).toBe(midnightAr);
    expect(periodEndAt(midnightAr, periodLength, periodOffset)).toBe(midnightAr + periodLength);
  });
});

describe("browser safety", () => {
  // Everything the package root exports must bundle for a browser.
  const src = join(dirname(fileURLToPath(import.meta.url)), "..");
  const browserModules = [
    "index.ts",
    "contract.ts",
    "settings.ts",
    ...readdirSync(join(src, "kaja"))
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .map((f) => join("kaja", f)),
  ];

  it.each(browserModules)("%s imports nothing Node-only", (file) => {
    const imports = [...readFileSync(join(src, file), "utf-8").matchAll(/from "([^"]+)"/g)].map(
      (m) => m[1],
    );
    for (const name of imports) {
      expect(name).not.toMatch(/^node:|^(fs|path|os|process|child_process)$|^dotenv$|\/node\.js$/);
    }
  });
});

describe("subscriptionStep", () => {
  // Kaja's dollar prices: 10 a month, 5 per 6,000 loaded (6 decimals).
  const usd = 1_000_000n;
  const prices = { base: 10n * usd, lotSize: 6_000n * usd, lotPrice: 5n * usd };
  const terms = { periodLength: 30 * 86_400_000, periodOffset: 10_800_000 };
  const now = Date.UTC(2026, 11, 15);
  const periodEnd = periodEndAt(now, terms.periodLength, terms.periodOffset);
  const paid = now + 86_400_000;

  it("charges nothing for a load within a lot", () => {
    const current = { paidUntil: paid, periodEnd, loaded: 1_000n * usd, lotsPaid: 0n };
    const step = subscriptionStep(current, prices, terms, { validFrom: now, loaded: 4_000n * usd, periods: 0 });
    expect(step.due).toBe(0n);
    expect(step.next).toEqual({ ...current, loaded: 5_000n * usd });
  });

  it("charges the lot the load crosses, and records it", () => {
    const current = { paidUntil: paid, periodEnd, loaded: 5_900n * usd, lotsPaid: 0n };
    const step = subscriptionStep(current, prices, terms, { validFrom: now, loaded: 200n * usd, periods: 0 });
    expect(step.due).toBe(5n * usd);
    expect(step.next.lotsPaid).toBe(1n);
  });

  it("starts a new volume period from zero", () => {
    const current = { paidUntil: paid, periodEnd: periodEnd - terms.periodLength, loaded: 5_900n * usd, lotsPaid: 0n };
    const step = subscriptionStep(current, prices, terms, { validFrom: now, loaded: 200n * usd, periods: 0 });
    expect(step.due).toBe(0n);
    expect(step.next).toMatchObject({ periodEnd, loaded: 200n * usd, lotsPaid: 0n });
  });

  it("extends from paid-until, or from now once it has lapsed", () => {
    const current = { paidUntil: paid, periodEnd, loaded: 0n, lotsPaid: 0n };
    const ahead = subscriptionStep(current, prices, terms, { validFrom: now, loaded: 0n, periods: 2 });
    expect(ahead.next.paidUntil).toBe(paid + 2 * terms.periodLength);
    expect(ahead.due).toBe(20n * usd);
    const lapsed = { ...current, paidUntil: now - 1 };
    expect(subscriptionStep(lapsed, prices, terms, { validFrom: now, loaded: 0n, periods: 1 }).next.paidUntil).toBe(
      now + terms.periodLength,
    );
  });
});

describe("suppliersToData", () => {
  const address = "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";

  it("encodes up to the rule's maximum", () => {
    expect(suppliersToData(Array(MAX_SUPPLIERS).fill(address))).toHaveLength(MAX_SUPPLIERS);
  });

  it("refuses one supplier more", () => {
    expect(() => suppliersToData(Array(MAX_SUPPLIERS + 1).fill(address))).toThrow();
  });
});
