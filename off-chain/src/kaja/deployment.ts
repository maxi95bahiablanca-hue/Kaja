// What a Kaja deployment on a public network consists of, as recorded in
// `deployments/<network>.json`: everything in it is public chain data, and
// everything else (each shop's safe and pockets) is derived from it.
// Browser-safe: the web app reads the same file.
import type { SettingsDeployment } from "../settings.js";
import { rateSettingsNft } from "./protocol.js";
import { scriptStoreAddress, scriptStoreScript } from "./references.js";
import { type FeeTerms, scriptHashOf, tusdAsset } from "./scripts.js";

export type KajaDeployment = {
  network: "preview" | "preprod" | "mainnet";
  /** Hash of the compiled validators this deployment was made from (blueprint/plutus.json). */
  blueprintHash: string;
  deployedAt: string;
  /** The protocol operator: administers the fee rate and receives the fee. */
  operatorAddress: string;
  feeRate: {
    /** Re-derives the rate Settings script. */
    settings: SettingsDeployment;
    policyId: string;
    address: string;
    /** Parts per million. */
    rate: string;
    /** The rate Settings' apply delay: the notice before a change (ms). */
    noticeMs: number;
    launchTx: string;
  };
  /** The terms every pocket installs (R5), besides the rate. */
  pocketFeeTerms: { maxRate: string; threshold: string };
  tusd: { policyId: string; assetName: string };
  scriptStore: { address: string; scriptHash: string };
};

/** The fee terms a pocket installs, from the deployment. */
export function feeTermsOf(d: KajaDeployment): FeeTerms {
  return {
    rateSettings: { policyId: d.feeRate.policyId, tokenName: rateSettingsNft(d.feeRate.settings).tokenName },
    maxRate: BigInt(d.pocketFeeTerms.maxRate),
    threshold: BigInt(d.pocketFeeTerms.threshold),
    protocolAddress: d.operatorAddress,
  };
}

/**
 * The differences between what the deployment file records and what the
 * bundled validators derive (an empty list when they agree). Chain state is
 * checked separately.
 */
export function deploymentMismatches(d: KajaDeployment): string[] {
  const problems: string[] = [];
  const expect = (what: string, recorded: string, derived: string) => {
    if (recorded !== derived) problems.push(`${what}: recorded ${recorded}, derived ${derived}`);
  };
  const tusd = tusdAsset();
  expect("tUSD policy id", d.tusd.policyId, tusd.policyId);
  expect("script store address", d.scriptStore.address, scriptStoreAddress(d.network));
  expect("script store hash", d.scriptStore.scriptHash, scriptHashOf(scriptStoreScript()));
  expect("fee rate Settings policy id", d.feeRate.policyId, rateSettingsNft(d.feeRate.settings).policyId);
  return problems;
}
