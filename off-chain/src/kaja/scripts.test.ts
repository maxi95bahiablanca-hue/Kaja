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
  periodEndAt,
  scriptHashOf,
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
