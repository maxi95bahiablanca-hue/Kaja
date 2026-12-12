// Payments that make themselves on their date (`scheduled_payment`): the owner
// sets one up from the safe; anyone may execute an installment once it is due
// (a service of ours does, on time), and it can only reach the beneficiary;
// the owner cancels whenever they want. Browser-safe: no Node-only imports.
import {
  applyParamsToScript,
  type BuiltTx,
  deserializeDatum,
  getOutputMinLovelace,
  type IFetcher,
  mConStr0,
  mConStr1,
  message,
  type NetworkInput,
  networkConfig,
  output,
  type PartEntry,
  type PlutusScript,
  serializeAddressObj,
  serializePlutusScript,
  guard,
  spend,
  TxBuilder,
  type UTxO,
  validity,
} from "@meshsdk/core";
import { addressToData, slotStart } from "@contracts-library/meshjs";

import { bundledBlueprint, findValidator, LANGUAGE_VERSION } from "../contract.js";
import { findWalletUtxo, noteText, planSafeSpend, type SafeSpend, safeSpendParts, tenMinutes } from "./pocket.js";
import { inlineDatumOnly, withReferenceScripts, findReferenceScripts } from "./references.js";
import { type AssetId, unitOf } from "./scripts.js";
import { paymentKeyHash, type SafePlan, type ShopInput, walletScripts } from "./shop.js";

export function scheduledPaymentScript(): PlutusScript {
  if (bundledBlueprint === null) throw new Error("No blueprint was bundled into this build");
  return {
    code: applyParamsToScript(findValidator(bundledBlueprint, "kaja/scheduled_payment.scheduled_payment.spend"), []),
    version: LANGUAGE_VERSION,
  };
}

export const scheduledPaymentAddress = (network: NetworkInput): string =>
  serializePlutusScript(scheduledPaymentScript(), undefined, networkConfig(network).networkId).address;

/**
 * Earlier versions of the script, still holding schedules on preprod: v0
 * (no ADA set aside per installment) and v1 (a payment did not name its
 * schedule, so two schedules of different versions could share one). Their
 * schedules are not executed any more; their owners can cancel them.
 */
const LEGACY_TITLES = ["kaja/legacy/scheduled_payment_v0.scheduled_payment_v0.spend", "kaja/legacy/scheduled_payment_v1.scheduled_payment_v1.spend"];

export function legacyScheduledPaymentScripts(): PlutusScript[] {
  if (bundledBlueprint === null) throw new Error("No blueprint was bundled into this build");
  return LEGACY_TITLES.map((t) => ({ code: applyParamsToScript(findValidator(bundledBlueprint!, t), []), version: LANGUAGE_VERSION }));
}

const legacyAddresses = (network: NetworkInput) =>
  legacyScheduledPaymentScripts().map((script) => ({ script, address: serializePlutusScript(script, undefined, networkConfig(network).networkId).address }));

/** The datum a payment out of a schedule carries: the schedule's own output, which the script checks. */
export const scheduleTag = (utxo: UTxO) => mConStr0([utxo.input.txHash, utxo.input.outputIndex]);

/** A scheduled payment, as its datum holds it. Addresses in bech32. */
export type Schedule = {
  owner: string;
  beneficiary: string;
  asset: AssetId;
  /** Each installment, in the asset's smallest unit. */
  amount: bigint;
  /** When the next installment may be paid (POSIX ms). */
  due: number;
  /** Between installments (ms). */
  every: number;
  /** Installments left, the next one included. */
  remaining: number;
  /**
   * The ADA (lovelace) each installment may take from the schedule: the
   * beneficiary's minimum ADA and the executor's fee, set aside by the owner.
   */
  adaEach: bigint;
};

/** What a new schedule sets aside per installment: the beneficiary's minimum ADA and the fee, with room. */
export const ADA_EACH = 2_200_000n;

export const scheduleToData = (s: Schedule) =>
  mConStr0([
    addressToData(s.owner),
    addressToData(s.beneficiary),
    s.asset.policyId,
    s.asset.assetName,
    s.amount,
    s.due,
    s.every,
    s.remaining,
    s.adaEach,
  ]);

type PlutusJson = { int?: number | bigint; bytes?: string; fields?: PlutusJson[]; constructor?: number };

/** The schedule an output at the script holds, or null if its datum is not one. */
export function scheduleOf(utxo: UTxO, network: NetworkInput): Schedule | null {
  try {
    const json = deserializeDatum<PlutusJson>(utxo.output.plutusData!);
    const fields = json.fields ?? [];
    // v0 schedules have no ADA set aside: 8 fields.
    const [owner, beneficiary, policy, name, amount, due, every, remaining, adaEach] = fields.length === 8 ? [...fields, { int: 0 }] : fields;
    const networkId = networkConfig(network).networkId;
    return {
      owner: serializeAddressObj(owner as never, networkId),
      beneficiary: serializeAddressObj(beneficiary as never, networkId),
      asset: { policyId: policy!.bytes!, assetName: name!.bytes! },
      amount: BigInt(amount!.int!),
      due: Number(due!.int),
      every: Number(every!.int),
      remaining: Number(remaining!.int),
      adaEach: BigInt(adaEach!.int!),
    };
  } catch {
    return null;
  }
}

/** Every scheduled payment on chain, with its output; `owner` keeps only that owner's. */
export async function findSchedules(
  fetcher: IFetcher,
  network: NetworkInput,
  owner?: string,
): Promise<{ utxo: UTxO; schedule: Schedule }[]> {
  const utxos = await fetcher.fetchAddressUTxOs(scheduledPaymentAddress(network));
  return utxos
    .filter((u) => u.output.plutusData !== undefined)
    .map((u) => ({ utxo: inlineDatumOnly(u), schedule: scheduleOf(u, network) }))
    .filter((x): x is { utxo: UTxO; schedule: Schedule } => x.schedule !== null && (owner === undefined || x.schedule.owner === owner));
}

/**
 * An owner's schedules at earlier versions of the script (they are not
 * executed any more): to cancel, and get everything back.
 */
export async function findLegacySchedules(fetcher: IFetcher, network: NetworkInput, owner: string): Promise<{ utxo: UTxO; schedule: Schedule }[]> {
  const found: { utxo: UTxO; schedule: Schedule }[] = [];
  for (const { address } of legacyAddresses(network)) {
    // A failed read is an error (not "no schedules"): the caller keeps what it had.
    const utxos = await fetcher.fetchAddressUTxOs(address);
    for (const u of utxos) {
      const schedule = u.output.plutusData !== undefined ? scheduleOf(u, network) : null;
      if (schedule && schedule.owner === owner) found.push({ utxo: inlineDatumOnly(u), schedule });
    }
  }
  return found;
}

const ADA_FOR_DATUM = (s: Schedule, network: NetworkInput, tokens: bigint) =>
  getOutputMinLovelace({
    address: scheduledPaymentAddress(network),
    amount: [{ unit: unitOf(s.asset), quantity: tokens.toString() }],
    datum: { type: "Inline", data: { type: "Mesh", content: scheduleToData(s) } },
  }) + 200_000n;

/**
 * Set up a scheduled payment from the safe (the owner signs): `count`
 * installments of `amount` to `beneficiary`, the first on `firstDue`, then
 * every `every` ms. The safe gives all of them now; they wait at the script.
 */
export async function createSchedule(
  input: ShopInput,
  safe: SafePlan,
  opts: { beneficiary: string; amount: bigint; firstDue: number; every: number; count: number; now: number; priceUtxo: UTxO; note?: string; ttlMs?: number },
): Promise<{ built: BuiltTx; schedule: Schedule; spend: SafeSpend }> {
  if (opts.amount <= 0n || opts.count < 1 || (opts.count > 1 && opts.every <= 0)) throw new Error("A schedule needs a positive amount, at least one installment, and a period");
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { changeAddress } = await builder.readPayer(input.wallet);
  const schedule: Schedule = {
    owner: changeAddress,
    beneficiary: opts.beneficiary,
    asset: safe.asset,
    amount: opts.amount,
    due: opts.firstDue,
    every: opts.count > 1 ? opts.every : Math.max(opts.every, 1),
    remaining: opts.count,
    adaEach: ADA_EACH,
  };
  const total = opts.amount * BigInt(opts.count);
  const safeUtxo = await findWalletUtxo(input.provider, safe, input.network);
  if (!safeUtxo) throw new Error("The wallet was not found on chain");
  const spendPlan = planSafeSpend(safeUtxo, safe, opts.priceUtxo, {
    validFrom: slotStart(builder, opts.now),
    loaded: total,
    ttlMs: opts.ttlMs,
  });
  const parts = await safeSpendParts(input, safe, safeUtxo, opts.priceUtxo, spendPlan, total, paymentKeyHash(changeAddress));
  const refs = await findReferenceScripts(input.provider, input.network, walletScripts(safe), safe.ownerKeyHash);
  const built = await builder.build(
    withReferenceScripts(
      [
        parts,
        output({
          address: scheduledPaymentAddress(input.network),
          value: [
            { unit: "lovelace", quantity: (ADA_FOR_DATUM(schedule, input.network, total) + schedule.adaEach * BigInt(opts.count)).toString() },
            { unit: unitOf(safe.asset), quantity: total.toString() },
          ],
          datum: { type: "inline", data: scheduleToData(schedule) },
        }),
        opts.note && opts.note.trim() ? message({ text: noteText(opts.note) }) : false,
      ],
      refs,
    ),
    { payer: input.wallet },
  );
  return { built, schedule, spend: spendPlan };
}

/**
 * Execute the installment that is due (anyone may: the wallet only pays the
 * network fee). The beneficiary gets the amount; the rest stays at the script
 * with the next date, or goes back to the owner after the last installment.
 */
export async function executeSchedule(input: ShopInput, utxo: UTxO, now: number, ttlMs = 10 * 60_000): Promise<BuiltTx> {
  const s = scheduleOf(utxo, input.network);
  if (!s) throw new Error("Not a scheduled payment");
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const from = slotStart(builder, now);
  if (from < s.due) throw new Error("The installment is not due yet");
  const unit = unitOf(s.asset);
  const held = BigInt(utxo.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
  const lovelace = BigInt(utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
  const rest = held - s.amount;
  // The installment takes its ADA from the schedule: the beneficiary's
  // minimum and the fee come out of it, not out of whoever executes.
  const left = lovelace - s.adaEach;
  const next: Schedule = { ...s, due: s.due + s.every, remaining: s.remaining - 1 };
  const parts: PartEntry[] = [
    spend.plutus({ utxo, script: scheduledPaymentScript(), redeemer: { data: mConStr0([]) } }),
    output({ address: s.beneficiary, value: [{ unit, quantity: s.amount.toString() }], datum: { type: "inline", data: scheduleTag(utxo) } }),
    s.remaining > 1
      ? output({
          address: scheduledPaymentAddress(input.network),
          value: [
            { unit: "lovelace", quantity: left.toString() },
            ...(rest > 0n ? [{ unit, quantity: rest.toString() }] : []),
          ],
          datum: { type: "inline", data: scheduleToData(next) },
        })
      : output({
          address: s.owner,
          value: [{ unit: "lovelace", quantity: left.toString() }, ...(rest > 0n ? [{ unit, quantity: rest.toString() }] : [])],
          datum: { type: "inline", data: scheduleTag(utxo) },
        }),
    validity({ from, until: from + ttlMs }),
  ];
  return builder.build(parts, { payer: input.wallet });
}

/** Cancel a scheduled payment (the owner signs): everything comes back. */
export async function cancelSchedule(input: ShopInput, utxo: UTxO, now?: number): Promise<BuiltTx> {
  const s = scheduleOf(utxo, input.network);
  if (!s) throw new Error("Not a scheduled payment");
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { changeAddress } = await builder.readPayer(input.wallet);
  const keyHash = paymentKeyHash(changeAddress);
  if (keyHash !== paymentKeyHash(s.owner)) throw new Error("Only the owner cancels");
  // This version's, or an earlier one's (by the address it waits at).
  const legacy = legacyAddresses(input.network).find((l) => l.address === utxo.output.address);
  return builder.build(
    [
      spend.plutus({ utxo, script: legacy?.script ?? scheduledPaymentScript(), redeemer: { data: mConStr1([]) } }),
      output({ address: s.owner, value: utxo.output.amount }),
      guard.pubKey({ keyHash }),
      ...tenMinutes(builder, now),
    ],
    { payer: input.wallet },
  );
}
