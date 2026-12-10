// The protocol operator's side of Kaja: the Settings instance that holds the
// fee rate every pocket reads (R5). Changing the rate goes through the
// library's propose and apply, so every shop sees a change for the whole apply
// delay before it applies. Browser-safe: no Node-only imports.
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
import { PER_MILLION, scriptHashOf, type SettingsNft } from "./scripts.js";
import { networkIdOf, paymentKeyHash, type ShopInput } from "./shop.js";

/**
 * Kaja's fee rate: 1 % of what leaves a pocket in a payment, in parts per
 * million. The maximum a pocket's rule accepts, the notice period (the rate
 * Settings' apply delay) and the settlement threshold are not decided yet:
 * they stay parameters.
 */
export const KAJA_FEE_RATE = 10_000n;

/**
 * Example values for the terms not decided yet, used on test networks only:
 * a 2 % maximum, settlement once 0.4 tUSD is owed, and one hour's notice
 * before a rate change.
 */
export const TESTNET_EXAMPLE_TERMS = {
  maxRate: 20_000n,
  threshold: 400_000n,
  noticeMs: 3_600_000,
} as const;

/** The rate Settings script. Untyped: its value is a bare integer. */
export const rateSettingsScript = (deployment: SettingsDeployment) =>
  settingsScript(settingsParams(deployment));

export const rateSettingsNft = (deployment: SettingsDeployment): SettingsNft => ({
  policyId: scriptHashOf(rateSettingsScript(deployment)),
  tokenName: SETTINGS_TOKEN_NAME,
});

/**
 * Launch the rate Settings, administered by the building wallet's key, with
 * `rate` parts per million in force. `applyDelay` (ms) is the notice every
 * later change gives.
 */
export async function launchFeeRate(
  input: ShopInput,
  opts: { rate: bigint; applyDelay: number },
): Promise<{ built: BuiltTx; deployment: SettingsDeployment }> {
  if (opts.rate < 0n || opts.rate > PER_MILLION) throw new Error("A rate is 0 to 1,000,000 ppm");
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
      script: rateSettingsScript(deployment),
      seedUtxo: toMeshUtxo(seed),
      datum: { current: opts.rate, next: null, nextApply: null },
      applyAuth: { kind: "key", hash: authKeyHash },
      networkId: networkIdOf(input.network),
    }),
    { payer: input.wallet },
  );
  return { built, deployment };
}

/** The rate Settings UTxO, which every pocket payment reads. */
export async function findRateUtxo(
  fetcher: IFetcher,
  deployment: SettingsDeployment,
  network: NetworkInput,
): Promise<UTxO | undefined> {
  const script = rateSettingsScript(deployment);
  const utxo = await findSettingsUtxo(fetcher, {
    ...rateSettingsNft(deployment),
    address: settingsScriptAddress(script, networkIdOf(network)),
  });
  return utxo && inlineDatumOnly(utxo);
}

/** The rate in force, in parts per million, read from the rate Settings UTxO. */
export function rateOf(rateUtxo: UTxO): bigint {
  const datum = deserializeDatum(rateUtxo.output.plutusData!);
  const rate = datum.fields?.[0]?.int;
  if (rate === undefined) throw new Error("The rate Settings value is not a number");
  return BigInt(rate);
}
