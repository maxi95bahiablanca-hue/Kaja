import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "../contract.js";
import { deploymentMismatches, type KajaDeployment, subscriptionTermsOf } from "./deployment.js";
import { ARS_LOT_SIZE, KAJA_USD_CEILINGS, priceSettingsNft } from "./protocol.js";
import { scriptStoreAddress, scriptStoreScript } from "./references.js";
import { scriptHashOf, tarsAsset, tusdAsset } from "./scripts.js";

describe.skipIf(!hasBundledBlueprint())("a deployment file", () => {
  const settings = {
    seedUtxo: { txHash: "ab".repeat(32), outputIndex: 0 },
    authKeyHash: "cd".repeat(28),
    applyDelay: 2_592_000_000,
  };
  const ars = { ...settings, seedUtxo: { ...settings.seedUtxo, outputIndex: 1 } };
  const deployment = (): KajaDeployment => ({
    network: "preprod",
    blueprintHash: "00",
    deployedAt: "2026-12-10T00:00:00.000Z",
    operatorAddress: "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",
    subscription: {
      periodMs: 2_592_000_000,
      periodOffset: 10_800_000,
      graceMs: 604_800_000,
      prices: {
        USD: {
          settings,
          policyId: priceSettingsNft(settings).policyId,
          address: "addr_test1...",
          prices: { base: "10000000", lotSize: "6000000000", lotPrice: "5000000" },
          noticeMs: 2_592_000_000,
          launchTx: "ef".repeat(32),
        },
        ARS: {
          settings: ars,
          policyId: priceSettingsNft(ars).policyId,
          address: "addr_test1...",
          prices: { base: "1000", lotSize: ARS_LOT_SIZE.toString(), lotPrice: "500" },
          noticeMs: 2_592_000_000,
          launchTx: "ef".repeat(32),
          provisional: true,
        },
      },
    },
    testTokens: { USD: tusdAsset(), ARS: tarsAsset() },
    scriptStore: { address: scriptStoreAddress("preprod"), scriptHash: scriptHashOf(scriptStoreScript()) },
  });

  it("matches what the bundled validators derive", () => {
    expect(deploymentMismatches(deployment())).toEqual([]);
  });

  it("names every recorded value that the validators do not derive", () => {
    const d = deployment();
    d.testTokens.USD = { ...tusdAsset(), policyId: "00".repeat(28) };
    d.subscription.prices.USD!.settings = { ...settings, applyDelay: 1 };
    d.scriptStore.address = scriptStoreAddress("mainnet");
    expect(deploymentMismatches(d).map((p) => p.split(":")[0])).toEqual([
      "tUSD policy id",
      "script store address",
      "USD price Settings policy id",
    ]);
  });

  it("gives a dollar safe the operator's address, the fixed ceilings and the recorded periods", () => {
    const terms = subscriptionTermsOf(deployment(), "USD");
    expect(terms.protocolAddress).toBe(deployment().operatorAddress);
    expect([terms.maxBase, terms.maxLotPrice, terms.minLotSize]).toEqual([
      KAJA_USD_CEILINGS.maxBase,
      KAJA_USD_CEILINGS.maxLotPrice,
      KAJA_USD_CEILINGS.minLotSize,
    ]);
    expect([terms.periodLength, terms.grace]).toEqual([2_592_000_000, 604_800_000]);
    expect(terms.priceSettings.policyId).toBe(priceSettingsNft(settings).policyId);
  });

  it("gives a peso safe ceilings three times the prices in force and the fixed 10 M ARS lot", () => {
    const terms = subscriptionTermsOf(deployment(), "ARS", { base: 7n, lotSize: ARS_LOT_SIZE, lotPrice: 4n });
    expect([terms.maxBase, terms.maxLotPrice, terms.minLotSize]).toEqual([21n, 12n, ARS_LOT_SIZE]);
  });
});
