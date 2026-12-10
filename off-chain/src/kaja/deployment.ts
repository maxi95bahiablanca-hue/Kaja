// What a Kaja deployment on a public network consists of, as recorded in
// `deployments/<network>.json`: everything in it is public chain data, and
// everything else (each shop's safe and pockets) is derived from it.
// Browser-safe: the web app reads the same file.
import type { SettingsDeployment } from "../settings.js";
import { ceilingsFor, priceSettingsNft } from "./protocol.js";
import { scriptStoreAddress, scriptStoreScript } from "./references.js";
import { type Currency, type Prices, scriptHashOf, type SubscriptionTerms, testToken } from "./scripts.js";

/** One currency's price Settings, as launched. */
export type PriceDeployment = {
  /** Re-derives the price Settings script. */
  settings: SettingsDeployment;
  policyId: string;
  address: string;
  /** The prices at launch, in the currency's smallest unit (decimal strings). */
  prices: { base: string; lotSize: string; lotPrice: string };
  /** The price Settings' apply delay: the notice before a change (ms). */
  noticeMs: number;
  launchTx: string;
  /** Set while the owner has not fixed the prices in this currency. */
  provisional?: boolean;
};

export type KajaDeployment = {
  network: "preview" | "preprod" | "mainnet";
  /** Hash of the compiled validators this deployment was made from (blueprint/plutus.json). */
  blueprintHash: string;
  deployedAt: string;
  /** The protocol operator: administers the prices and receives the subscription. */
  operatorAddress: string;
  subscription: {
    /** A paid period and a volume period (ms), where volume periods start, the grace period. */
    periodMs: number;
    periodOffset: number;
    graceMs: number;
    /** The price Settings of each currency a safe can be created in. */
    prices: Partial<Record<Currency, PriceDeployment>>;
  };
  /** The test tokens' policies (open faucets, no value). */
  testTokens: Partial<Record<Currency, { policyId: string; assetName: string }>>;
  scriptStore: { address: string; scriptHash: string };
};

export const pricesFromRecord = (p: PriceDeployment["prices"]): Prices => ({
  base: BigInt(p.base),
  lotSize: BigInt(p.lotSize),
  lotPrice: BigInt(p.lotPrice),
});

/**
 * The subscription terms a new safe in `currency` is created with. For pesos
 * the ceilings follow the prices in force (`inForce`, read from the chain).
 */
export function subscriptionTermsOf(d: KajaDeployment, currency: Currency, inForce?: Prices): SubscriptionTerms {
  const record = d.subscription.prices[currency];
  if (record === undefined) throw new Error(`This deployment has no prices in ${currency}`);
  return {
    priceSettings: { policyId: record.policyId, tokenName: priceSettingsNft(record.settings).tokenName },
    ...ceilingsFor(currency, inForce ?? pricesFromRecord(record.prices)),
    periodLength: d.subscription.periodMs,
    periodOffset: d.subscription.periodOffset,
    grace: d.subscription.graceMs,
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
  for (const currency of ["USD", "ARS"] as const) {
    const token = d.testTokens[currency];
    if (token) expect(`t${currency} policy id`, token.policyId, testToken(currency).asset.policyId);
  }
  expect("script store address", d.scriptStore.address, scriptStoreAddress(d.network));
  expect("script store hash", d.scriptStore.scriptHash, scriptHashOf(scriptStoreScript()));
  for (const currency of ["USD", "ARS"] as const) {
    const record = d.subscription.prices[currency];
    if (record) {
      expect(`${currency} price Settings policy id`, record.policyId, priceSettingsNft(record.settings).policyId);
    }
  }
  return problems;
}
