// Kaja's own validators, parameterised from the bundled blueprint, and the
// data their entries in a wallet's `spenders` map hold. Browser-safe: no
// Node-only imports.
import {
  applyParamsToScript,
  type Data,
  mConStr0,
  type PlutusScript,
  resolveScriptHash,
  stringToHex,
} from "@meshsdk/core";
import { type Credential, credentialToData } from "@contracts-library/meshjs";

import { type Blueprint, bundledBlueprint, findValidator, LANGUAGE_VERSION } from "../contract.js";

/** A native asset: policy id and asset name, both hex. */
export type AssetId = { policyId: string; assetName: string };

/** The unit Mesh uses for an asset: policy id followed by the hex asset name. */
export const unitOf = (asset: AssetId): string => asset.policyId + asset.assetName;

/** A Settings instance's NFT, which is how a rule finds the UTxO it reads. */
export type SettingsNft = { policyId: string; tokenName: string };

/** The wallet a delegated rule guards: its script hash and NFT asset name (hex). */
export type WalletRef = { walletHash: string; walletTokenName: string };

function blueprint(): Blueprint {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build: run `just build` at the project root.",
    );
  }
  return bundledBlueprint;
}

export const scriptHashOf = (script: PlutusScript): string =>
  resolveScriptHash(script.code, script.version);

function parameterised(validator: string, params: Data[]): PlutusScript {
  return {
    code: applyParamsToScript(findValidator(blueprint(), validator), params, "Mesh"),
    version: LANGUAGE_VERSION,
  };
}

const walletParams = (wallet: WalletRef): Data[] => [
  credentialToData({ kind: "script", hash: wallet.walletHash }),
  wallet.walletTokenName,
];

// ----------------------------------------------------------------- tUSD (R4)

/** The asset name of the test stablecoin, hex. */
export const TUSD_ASSET_NAME = stringToHex("tUSD");

/** The most of it one transaction may mint (6 decimals: 1,000 tUSD). */
export const TUSD_MAX_MINT = 1_000_000_000n;

/** The tUSD faucet policy. It has no parameters, so it is one policy everywhere. */
export function tusdScript(): PlutusScript {
  return {
    code: applyParamsToScript(findValidator(blueprint(), "kaja/tusd.tusd.mint"), []),
    version: LANGUAGE_VERSION,
  };
}

export function tusdAsset(): AssetId {
  return { policyId: scriptHashOf(tusdScript()), assetName: TUSD_ASSET_NAME };
}

// ---------------------------------------------------------------- brake (R3)

export type BrakeParams = {
  wallet: WalletRef;
  pauseSettings: SettingsNft;
  /** How long (ms) an unapplied pause proposal keeps holding past `next_apply`. */
  pendingPauseTtl: number;
  owner: Credential;
};

export function brakeScript(p: BrakeParams): PlutusScript {
  return parameterised("kaja/brake.brake.withdraw", [
    ...walletParams(p.wallet),
    p.pauseSettings.policyId,
    p.pauseSettings.tokenName,
    p.pendingPauseTtl,
    credentialToData(p.owner),
  ]);
}

/** The brake is stateless: its entry holds this marker, always. */
export const BRAKE_DATA: Data = 0;

// ------------------------------------------------------ daily_cap_token (R1)

/** A day cut at midnight in UTC-3 (Argentina). */
export const DAY_UTC_MINUS_3 = { periodLength: 86_400_000, periodOffset: 10_800_000 };

export type DailyCapParams = {
  wallet: WalletRef;
  asset: AssetId;
  /** The most of `asset` (in its smallest unit) a manager may take out per period. */
  cap: bigint;
  periodLength: number;
  periodOffset: number;
  owner: Credential;
};

export function dailyCapScript(p: DailyCapParams): PlutusScript {
  return parameterised("kaja/daily_cap_token.daily_cap_token.withdraw", [
    ...walletParams(p.wallet),
    p.asset.policyId,
    p.asset.assetName,
    p.cap,
    p.periodLength,
    p.periodOffset,
    credentialToData(p.owner),
  ]);
}

/** The cap's state: the end of the period being counted, and what left in it. */
export type CapState = { periodEnd: number; spent: bigint };

export const capStateToData = (s: CapState): Data => mConStr0([s.periodEnd, s.spent]);

/** The state a newly installed cap must start from. */
export const INITIAL_CAP_STATE: CapState = { periodEnd: 0, spent: 0n };

/**
 * The end of the period that contains `time`, as the rule computes it: the
 * first period boundary strictly after it.
 */
export function periodEndAt(time: number, periodLength: number, periodOffset: number): number {
  return (Math.floor((time - periodOffset) / periodLength) + 1) * periodLength + periodOffset;
}
