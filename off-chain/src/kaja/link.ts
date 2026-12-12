// Paying by link: the owner sends money from the safe to someone who has no
// wallet yet. The money waits at a native-script address that either of two
// keys unlocks: a fresh key that travels inside the link, or the owner's.
// Whoever opens the link takes it to their own address; until then the owner
// can take it back into the safe. A native script runs no Plutus code: no
// collateral, no execution units, and the claim's fee comes out of the ADA
// that waits with the money, so the recipient needs nothing to receive it.
// Browser-safe: no Node-only imports.
import {
  type BuiltTx,
  guard,
  type IFetcher,
  message,
  MeshWallet,
  type NativeScript,
  type NetworkInput,
  networkConfig,
  output,
  serializeNativeScript,
  spend,
  TxBuilder,
  type PartEntry,
  type UTxO,
} from "@meshsdk/core";
import { slotStart } from "@contracts-library/meshjs";

import { depositIntoWalletParts, findWalletUtxo, noteText, planSafeSpend, type SafeSpend, safeSpendParts, tenMinutes } from "./pocket.js";
import { findReferenceScripts, withReferenceScripts } from "./references.js";
import { unitOf } from "./scripts.js";
import { paymentKeyHash, type SafePlan, type ShopInput, walletScripts } from "./shop.js";

/** The ADA that waits with the money: the output's minimum and the claim's fee, with room. */
export const LINK_LOVELACE = 2_000_000n;

/** A new link key: 32 random bytes, hex. It is the link's secret. */
export function newLinkKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The wallet of a link key, which signs a claim. */
export async function linkWallet(key: string, network: NetworkInput, fetcher?: IFetcher): Promise<MeshWallet> {
  const wallet = new MeshWallet({
    networkId: networkConfig(network).networkId,
    fetcher,
    key: { type: "cli", payment: `5820${key}` },
  });
  await wallet.init();
  return wallet;
}

/** The hash of a link key's verification key. */
export async function linkKeyHash(key: string, network: NetworkInput): Promise<string> {
  const wallet = await linkWallet(key, network);
  return paymentKeyHash(await wallet.getChangeAddress());
}

/** The lock: either the link's key or the owner's signs. */
export const linkScript = (linkHash: string, ownerKeyHash: string): NativeScript => ({
  type: "any",
  scripts: [
    { type: "sig", keyHash: linkHash },
    { type: "sig", keyHash: ownerKeyHash },
  ],
});

export const linkAddress = (script: NativeScript, network: NetworkInput): string =>
  serializeNativeScript(script, undefined, networkConfig(network).networkId).address;

/** What waits at a link's address (nothing once it is claimed or taken back). */
export async function linkUtxos(fetcher: IFetcher, script: NativeScript, network: NetworkInput): Promise<UTxO[]> {
  return fetcher.fetchAddressUTxOs(linkAddress(script, network));
}

/**
 * Send `amount` from the safe to a link (the owner signs). The subscription
 * counts it as money the safe moves into a script, like a scheduled payment.
 */
export async function sendByLink(
  input: ShopInput,
  safe: SafePlan,
  opts: { linkHash: string; amount: bigint; now: number; priceUtxo: UTxO; note?: string; ttlMs?: number },
): Promise<{ built: BuiltTx; address: string; spend: SafeSpend }> {
  if (opts.amount <= 0n) throw new Error("A payment must be of a positive amount");
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { changeAddress } = await builder.readPayer(input.wallet);
  const owner = paymentKeyHash(changeAddress);
  const address = linkAddress(linkScript(opts.linkHash, owner), input.network);
  const safeUtxo = await findWalletUtxo(input.provider, safe, input.network);
  if (!safeUtxo) throw new Error("The wallet was not found on chain");
  const spendPlan = planSafeSpend(safeUtxo, safe, opts.priceUtxo, {
    validFrom: slotStart(builder, opts.now),
    loaded: opts.amount,
    ttlMs: opts.ttlMs,
  });
  const parts = await safeSpendParts(input, safe, safeUtxo, opts.priceUtxo, spendPlan, opts.amount, owner);
  const refs = await findReferenceScripts(input.provider, input.network, walletScripts(safe), safe.ownerKeyHash);
  const note = opts.note?.trim();
  const built = await builder.build(
    withReferenceScripts(
      [
        parts,
        output({
          address,
          value: [
            { unit: "lovelace", quantity: LINK_LOVELACE.toString() },
            { unit: unitOf(safe.asset), quantity: opts.amount.toString() },
          ],
        }),
        note ? message({ text: noteText(note) }) : false,
      ],
      refs,
    ),
    { payer: input.wallet },
  );
  return { built, address, spend: spendPlan };
}

/**
 * Claim a link to `to`: everything at the link's address goes there, its fee
 * paid from the ADA that waited with it. Signed by the link's key only.
 */
export async function claimLink(
  input: { provider: ShopInput["provider"]; network: NetworkInput },
  key: string,
  ownerKeyHash: string,
  to: string,
  now?: number,
): Promise<BuiltTx> {
  const linkHash = await linkKeyHash(key, input.network);
  const script = linkScript(linkHash, ownerKeyHash);
  const utxos = await linkUtxos(input.provider, script, input.network);
  if (utxos.length === 0) throw new LinkGoneError();
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const built = await builder.build(
    [...utxos.map((utxo) => spend.native({ utxo, script })), guard.pubKey({ keyHash: linkHash }), ...tenMinutes(builder, now)],
    { payer: { changeAddress: to, utxos: [] } },
  );
  await built.sign({ signers: [await linkWallet(key, input.network)] });
  return built;
}

/**
 * Take a link's money back into the safe (the owner signs): the link stops
 * working. The ADA that waited with it comes back to the owner's wallet.
 */
export async function reclaimLink(input: ShopInput, safe: SafePlan, linkHash: string, now?: number): Promise<BuiltTx> {
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { changeAddress } = await builder.readPayer(input.wallet);
  const owner = paymentKeyHash(changeAddress);
  const script = linkScript(linkHash, owner);
  const utxos = await linkUtxos(input.provider, script, input.network);
  if (utxos.length === 0) throw new LinkGoneError();
  const unit = unitOf(safe.asset);
  const amount = utxos.reduce((sum, u) => sum + BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? "0"), 0n);
  const deposit: PartEntry[] = amount > 0n ? await depositIntoWalletParts(input, safe, amount) : [];
  return builder.build(
    [...utxos.map((utxo) => spend.native({ utxo, script })), guard.pubKey({ keyHash: owner }), ...deposit, ...tenMinutes(builder, now)],
    { payer: input.wallet },
  );
}

/** The link was already claimed or taken back. */
export class LinkGoneError extends Error {
  constructor() {
    super("Nothing waits at this link: it was already received or taken back");
  }
}
