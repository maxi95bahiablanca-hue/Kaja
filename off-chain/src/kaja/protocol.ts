// The protocol operator's side of Kaja: the Settings instance that holds the
// subscription's prices, which every safe's `subscription` rule reads.
// Changing the prices goes through the library's propose and apply, so every
// shop sees a change for the whole apply delay (the notice) before it applies.
// Browser-safe: no Node-only imports.
import {
  type BuiltTx,
  deserializeDatum,
  type IFetcher,
  type NetworkInput,
  toMeshUtxo,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";
import {
  launchParts,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  settingsScriptAddress,
} from "@contracts-library/meshjs";

import { findSettingsUtxo } from "../contract.js";
import { settingsParams, type SettingsDeployment } from "../settings.js";
import { inlineDatumOnly } from "./references.js";
import { type Prices, pricesToData, scriptHashOf, type SettingsNft } from "./scripts.js";
import { networkIdOf, paymentKeyHash, type ShopInput } from "./shop.js";

const DAY_MS = 86_400_000;

/**
 * Kaja's subscription for a safe in dollars, as the owner set it: 10 USD a
 * month, the first month free, and 5 USD more for every 6,000 USD the safe
 * loads into pockets in a month (6 decimals).
 */
export const KAJA_USD_PRICES: Prices = {
  base: 10_000_000n,
  lotSize: 6_000_000_000n,
  lotPrice: 5_000_000n,
};

/** The ceilings a dollar safe's rule is fixed to: base 10, lot price 5, lots of 6,000 or more. */
export const KAJA_USD_CEILINGS = {
  maxBase: 10_000_000n,
  maxLotPrice: 5_000_000n,
  minLotSize: 6_000_000_000n,
};

/**
 * For a safe in pesos: the lot is fixed at 10,000,000 ARS. The prices in
 * pesos are published by the operator (provisional until the owner sets
 * them), and a peso safe's ceilings are `PESO_CEILING_MULTIPLE` times the
 * prices in force when it is created.
 */
export const ARS_LOT_SIZE = 10_000_000_000_000n;
export const PESO_CEILING_MULTIPLE = 3n;

/** The ceilings a safe is fixed to, for its currency and the prices in force. */
export function ceilingsFor(currency: "USD" | "ARS", prices: Prices) {
  return currency === "USD"
    ? KAJA_USD_CEILINGS
    : {
        maxBase: prices.base * PESO_CEILING_MULTIPLE,
        maxLotPrice: prices.lotPrice * PESO_CEILING_MULTIPLE,
        minLotSize: ARS_LOT_SIZE,
      };
}

/** A month, the paid period; the grace period; the notice before a price change. */
export const MONTH_MS = 30 * DAY_MS;
export const GRACE_MS = 7 * DAY_MS;
export const PRICE_NOTICE_MS = 30 * DAY_MS;

/** The price Settings script. Untyped: its value is `Prices`. */
export const priceSettingsScript = (deployment: SettingsDeployment) =>
  settingsScript(settingsParams(deployment));

export const priceSettingsNft = (deployment: SettingsDeployment): SettingsNft => ({
  policyId: scriptHashOf(priceSettingsScript(deployment)),
  tokenName: SETTINGS_TOKEN_NAME,
});

/**
 * Launch a price Settings, administered by the building wallet's key, with
 * `prices` in force. `applyDelay` (ms) is the notice every later change gives.
 */
export async function launchPrices(
  input: ShopInput,
  opts: { prices: Prices; applyDelay: number },
): Promise<{ built: BuiltTx; deployment: SettingsDeployment }> {
  const { base, lotSize, lotPrice } = opts.prices;
  if (base < 0n || lotPrice < 0n || lotSize <= 0n) throw new Error("Prices are not negative and a lot is not empty");
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);
  const seed = utxos[0];
  if (seed === undefined) throw new Error("The wallet has no UTxO to launch from");
  const authKeyHash = paymentKeyHash(changeAddress);
  const deployment: SettingsDeployment = {
    seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    authKeyHash,
    applyDelay: opts.applyDelay,
  };
  const built = await builder.build(
    launchParts({
      script: priceSettingsScript(deployment),
      seedUtxo: toMeshUtxo(seed),
      datum: { current: pricesToData(opts.prices), next: null, nextApply: null },
      applyAuth: { kind: "key", hash: authKeyHash },
      networkId: networkIdOf(input.network),
    }),
    { payer: input.wallet },
  );
  return { built, deployment };
}

/** The price Settings UTxO, which every spend of a safe reads. */
export async function findPriceUtxo(
  fetcher: IFetcher,
  deployment: SettingsDeployment,
  network: NetworkInput,
): Promise<UTxO | undefined> {
  const script = priceSettingsScript(deployment);
  const utxo = await findSettingsUtxo(fetcher, {
    ...priceSettingsNft(deployment),
    address: settingsScriptAddress(script, networkIdOf(network)),
  });
  return utxo && inlineDatumOnly(utxo);
}

/** The prices in force, read from the price Settings UTxO. */
export function pricesOf(priceUtxo: UTxO): Prices {
  const datum = deserializeDatum(priceUtxo.output.plutusData!);
  const [base, lotSize, lotPrice] = datum.fields?.[0]?.fields ?? [];
  if (base?.int === undefined || lotSize?.int === undefined || lotPrice?.int === undefined) {
    throw new Error("The price Settings value is not Kaja's prices");
  }
  return { base: BigInt(base.int), lotSize: BigInt(lotSize.int), lotPrice: BigInt(lotPrice.int) };
}
