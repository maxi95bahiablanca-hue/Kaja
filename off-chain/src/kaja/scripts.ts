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
import { addressToData, type Credential, credentialToData } from "@contracts-library/meshjs";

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

// ----------------------------------------------------------------- tARS (R4)

/**
 * The test peso token, hex asset name. Same open faucet as tUSD: a safe's
 * currency is a parameter, and a peso stablecoin does not exist on Cardano yet.
 */
export const TARS_ASSET_NAME = stringToHex("tARS");

/** The most of it one transaction may mint (6 decimals: 20,000,000 tARS). */
export const TARS_MAX_MINT = 20_000_000_000_000n;

export function tarsScript(): PlutusScript {
  return {
    code: applyParamsToScript(findValidator(blueprint(), "kaja/tars.tars.mint"), []),
    version: LANGUAGE_VERSION,
  };
}

export function tarsAsset(): AssetId {
  return { policyId: scriptHashOf(tarsScript()), assetName: TARS_ASSET_NAME };
}

/** The test currencies a safe can be created in. */
export type Currency = "USD" | "ARS";

export const testToken = (currency: Currency) =>
  currency === "USD"
    ? { asset: tusdAsset(), script: tusdScript(), maxMint: TUSD_MAX_MINT, ticker: "tUSD" }
    : { asset: tarsAsset(), script: tarsScript(), maxMint: TARS_MAX_MINT, ticker: "tARS" };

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

// ------------------------------------------------------ suppliers_only (R2)

/** The most suppliers a pocket lists (the rule's `max_suppliers`). */
export const MAX_SUPPLIERS = 20;

export type SuppliersParams = { wallet: WalletRef; owner: Credential };

export function suppliersScript(p: SuppliersParams): PlutusScript {
  return parameterised("kaja/suppliers_only.suppliers_only.withdraw", [
    ...walletParams(p.wallet),
    credentialToData(p.owner),
  ]);
}

/** The rule's state: the supplier addresses (bech32), in order. */
export function suppliersToData(addresses: string[]): Data {
  if (addresses.length > MAX_SUPPLIERS) {
    throw new Error(`A pocket lists at most ${MAX_SUPPLIERS} suppliers`);
  }
  return addresses.map(addressToData);
}

// --------------------------------------------- pocket_rules (R1, R2, R3, gate)

/**
 * Every rule of a pocket in one script: the fee bound, R1, R2, R3 and the
 * subscription gate, checked in one run. Its state holds R1's count and R2's
 * list.
 */
export type PocketRulesParams = {
  wallet: WalletRef;
  asset: AssetId;
  cap: bigint;
  periodLength: number;
  periodOffset: number;
  pauseSettings: SettingsNft;
  pendingPauseTtl: number;
  safe: WalletRef;
  subscriptionHash: string;
  grace: number;
  maxFee: number;
  owner: Credential;
};

export function pocketRulesScript(p: PocketRulesParams): PlutusScript {
  return parameterised("kaja/pocket_rules.pocket_rules.withdraw", [
    ...walletParams(p.wallet),
    p.asset.policyId,
    p.asset.assetName,
    p.cap,
    p.periodLength,
    p.periodOffset,
    p.pauseSettings.policyId,
    p.pauseSettings.tokenName,
    p.pendingPauseTtl,
    p.safe.walletHash,
    p.safe.walletTokenName,
    p.subscriptionHash,
    p.grace,
    p.maxFee,
    credentialToData(p.owner),
  ]);
}

/** The combined rule's state: R1's count and R2's list. */
export const pocketStateToData = (cap: CapState, suppliers: string[]): Data =>
  mConStr0([capStateToData(cap), suppliersToData(suppliers)]);

// ------------------------------------------------- the subscription (K12)

/**
 * The protocol's prices, the value of its price Settings, in the asset's
 * smallest unit: `base` per period, and `lotPrice` for every `lotSize` the
 * safe loads into pockets in a period.
 */
export type Prices = { base: bigint; lotSize: bigint; lotPrice: bigint };

export const pricesToData = (p: Prices): Data => mConStr0([p.base, p.lotSize, p.lotPrice]);

/**
 * What a safe's `subscription` rule is fixed to when the safe is created. The
 * values come from the deployment; nothing here chooses them.
 */
export type SubscriptionTerms = {
  /** The Settings instance whose value is `Prices`. */
  priceSettings: SettingsNft;
  /** The highest base and lot price the rule accepts, and the smallest lot. */
  maxBase: bigint;
  maxLotPrice: bigint;
  minLotSize: bigint;
  /** A paid period and a volume period (ms), and where volume periods start. */
  periodLength: number;
  periodOffset: number;
  /** How long (ms) managers can still pay from pockets after "paid until". */
  grace: number;
  /** Where the subscription is paid (bech32). */
  protocolAddress: string;
};

export type SubscriptionParams = { wallet: WalletRef; asset: AssetId; terms: SubscriptionTerms };

export function subscriptionScript(p: SubscriptionParams): PlutusScript {
  return parameterised("kaja/subscription.subscription.withdraw", [
    ...walletParams(p.wallet),
    p.asset.policyId,
    p.asset.assetName,
    p.terms.priceSettings.policyId,
    p.terms.priceSettings.tokenName,
    p.terms.maxBase,
    p.terms.maxLotPrice,
    p.terms.minLotSize,
    p.terms.periodLength,
    p.terms.periodOffset,
    addressToData(p.terms.protocolAddress),
  ]);
}

export type GateParams = {
  /** The pocket. */
  wallet: WalletRef;
  safe: WalletRef;
  /** The safe's `subscription` rule. */
  subscriptionHash: string;
  grace: number;
  owner: Credential;
};

export function subscriptionGateScript(p: GateParams): PlutusScript {
  return parameterised("kaja/subscription_gate.subscription_gate.withdraw", [
    ...walletParams(p.wallet),
    p.safe.walletHash,
    p.safe.walletTokenName,
    p.subscriptionHash,
    p.grace,
    credentialToData(p.owner),
  ]);
}

export type DepositFromSafeParams = { wallet: WalletRef; safe: WalletRef; asset: AssetId };

export function depositFromSafeScript(p: DepositFromSafeParams): PlutusScript {
  return parameterised("kaja/deposit_from_safe.deposit_from_safe.withdraw", [
    ...walletParams(p.wallet),
    p.safe.walletHash,
    p.safe.walletTokenName,
    p.asset.policyId,
    p.asset.assetName,
  ]);
}

/** The safe's subscription, as its `subscription` entry holds it. */
export type SubState = { paidUntil: number; periodEnd: number; loaded: bigint; lotsPaid: bigint };

export const subStateToData = (s: SubState): Data =>
  mConStr0([s.paidUntil, s.periodEnd, s.loaded, s.lotsPaid]);

/** A new safe's subscription: free until `paidUntil`, nothing counted. */
export const initialSubState = (paidUntil: number): SubState => ({
  paidUntil,
  periodEnd: 0,
  loaded: 0n,
  lotsPaid: 0n,
});

/**
 * One spend of the safe, as the rule computes it: the transaction is valid
 * from `validFrom`, loads `loaded` into pockets, and extends "paid until" by
 * `periods` (0 or more). Returns the next state and what the spend pays the
 * protocol.
 */
export function subscriptionStep(
  current: SubState,
  prices: Prices,
  terms: Pick<SubscriptionTerms, "periodLength" | "periodOffset">,
  opts: { validFrom: number; loaded: bigint; periods: number },
): { next: SubState; due: bigint; newLots: bigint } {
  if (opts.periods < 0 || !Number.isInteger(opts.periods)) throw new Error("Periods are whole and not negative");
  if (opts.loaded < 0n) throw new Error("A load cannot be negative");
  const periodEnd = periodEndAt(opts.validFrom, terms.periodLength, terms.periodOffset);
  const same = periodEnd === current.periodEnd;
  const loaded = (same ? current.loaded : 0n) + opts.loaded;
  const lotsPaid = same ? current.lotsPaid : 0n;
  const lots = loaded / prices.lotSize;
  const newLots = lots > lotsPaid ? lots - lotsPaid : 0n;
  const start = Math.max(current.paidUntil, opts.validFrom);
  const paidUntil = opts.periods === 0 ? current.paidUntil : start + opts.periods * terms.periodLength;
  return {
    next: { paidUntil, periodEnd, loaded, lotsPaid: lotsPaid + newLots },
    due: BigInt(opts.periods) * prices.base + newLots * prices.lotPrice,
    newLots,
  };
}
