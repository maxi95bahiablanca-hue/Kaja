import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "../contract.js";
import { deploymentMismatches, feeTermsOf, type KajaDeployment } from "./deployment.js";
import { rateSettingsNft } from "./protocol.js";
import { scriptStoreAddress, scriptStoreScript } from "./references.js";
import { scriptHashOf, tusdAsset } from "./scripts.js";

describe.skipIf(!hasBundledBlueprint())("a deployment file", () => {
  const settings = {
    seedUtxo: { txHash: "ab".repeat(32), outputIndex: 0 },
    authKeyHash: "cd".repeat(28),
    applyDelay: 3_600_000,
  };
  const deployment = (): KajaDeployment => ({
    network: "preprod",
    blueprintHash: "00",
    deployedAt: "2026-12-10T00:00:00.000Z",
    operatorAddress: "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",
    feeRate: {
      settings,
      policyId: rateSettingsNft(settings).policyId,
      address: "addr_test1...",
      rate: "10000",
      noticeMs: 3_600_000,
      launchTx: "ef".repeat(32),
    },
    pocketFeeTerms: { maxRate: "20000", threshold: "400000" },
    tusd: tusdAsset(),
    scriptStore: { address: scriptStoreAddress("preprod"), scriptHash: scriptHashOf(scriptStoreScript()) },
  });

  it("matches what the bundled validators derive", () => {
    expect(deploymentMismatches(deployment())).toEqual([]);
  });

  it("names every recorded value that the validators do not derive", () => {
    const d = deployment();
    d.tusd.policyId = "00".repeat(28);
    d.feeRate.settings = { ...settings, applyDelay: 1 };
    d.scriptStore.address = scriptStoreAddress("mainnet");
    expect(deploymentMismatches(d).map((p) => p.split(":")[0])).toEqual([
      "tUSD policy id",
      "script store address",
      "fee rate Settings policy id",
    ]);
  });

  it("gives pockets the operator's address and the recorded terms", () => {
    const terms = feeTermsOf(deployment());
    expect(terms.protocolAddress).toBe(deployment().operatorAddress);
    expect([terms.maxRate, terms.threshold]).toEqual([20_000n, 400_000n]);
    expect(terms.rateSettings.policyId).toBe(rateSettingsNft(settings).policyId);
  });
});
