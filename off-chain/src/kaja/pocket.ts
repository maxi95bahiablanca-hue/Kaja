// Moving money in and out of a pocket: deposit, and pay. Each builder returns
// the built, UNSIGNED transaction. Browser-safe: no Node-only imports.
import {
  type Asset,
  type BuiltTx,
  deserializeDatum,
  getOutputMinLovelace,
  type IFetcher,
  referenceInput,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";
import {
  SETTINGS_TOKEN_NAME,
  settingsScriptAddress,
  slotStart,
  type WalletDatum,
  walletDatumToData,
  walletDepositParts,
  walletSpendParts,
} from "@contracts-library/meshjs";

import { findSettingsUtxo } from "../contract.js";
import { findReferenceScripts, inlineDatumOnly, withReferenceScripts } from "./references.js";
import { type CapState, capStateToData, periodEndAt, scriptHashOf, unitOf, BRAKE_DATA } from "./scripts.js";
import {
  depositScript,
  floorScript,
  networkIdOf,
  paymentKeyHash,
  type PocketPlan,
  pocketRuleScripts,
  type ShopInput,
  walletAddress,
  type WalletPlan,
  walletRef,
  walletScript,
  walletScripts,
} from "./shop.js";

/**
 * How long a manager's payment stays valid by default; never past the shop's
 * midnight. A local devnet, whose short epochs keep the ledger from converting
 * slots far ahead, needs a shorter one.
 */
export const PAYMENT_TTL_MS = 10 * 60_000;

/** The wallet's UTxO: the one at its address carrying its NFT. */
export async function findWalletUtxo(
  fetcher: IFetcher,
  w: WalletPlan,
  network: ShopInput["network"],
): Promise<UTxO | undefined> {
  const { walletHash, walletTokenName } = walletRef(w);
  const utxos = await fetcher.fetchAddressUTxOs(walletAddress(w, network), walletHash + walletTokenName);
  const utxo = utxos.find((u) => u.output.plutusData !== undefined);
  return utxo && inlineDatumOnly(utxo);
}

async function requireWalletUtxo(input: ShopInput, w: WalletPlan): Promise<UTxO> {
  const utxo = await findWalletUtxo(input.provider, w, input.network);
  if (utxo === undefined) throw new Error("The wallet was not found on chain");
  return utxo;
}

async function requireFloorUtxo(input: ShopInput, w: WalletPlan): Promise<UTxO> {
  const script = floorScript(w);
  const utxo = await findSettingsUtxo(input.provider, {
    policyId: scriptHashOf(script),
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(script, networkIdOf(input.network)),
  });
  if (utxo === undefined) throw new Error("The wallet's signer settings were not found on chain");
  return inlineDatumOnly(utxo);
}

type PlutusJson = { int?: number | bigint; fields?: PlutusJson[] };

/** The daily cap's state, as recorded in the pocket's datum. */
export function readCapState(pocketUtxo: UTxO, p: PocketPlan): CapState {
  const capHash = scriptHashOf(pocketRuleScripts(p).dailyCap);
  const datum = deserializeDatum(pocketUtxo.output.plutusData!);
  const entries: { k: { bytes: string }; v: PlutusJson }[] = datum.fields[0].map;
  const [periodEnd, spent] = entries.find((e) => e.k.bytes === capHash)?.v.fields ?? [];
  if (periodEnd?.int === undefined || spent?.int === undefined) {
    throw new Error("The pocket's datum carries no daily-cap state");
  }
  return { periodEnd: Number(periodEnd.int), spent: BigInt(spent.int) };
}

/** What the manager can still take out in the period that contains `time` (POSIX ms). */
export function remainingToday(state: CapState, p: PocketPlan, time: number): bigint {
  const periodEnd = periodEndAt(time, p.pocket.periodLength, p.pocket.periodOffset);
  const spent = periodEnd === state.periodEnd ? state.spent : 0n;
  return p.pocket.cap > spent ? p.pocket.cap - spent : 0n;
}

function pocketDatum(p: PocketPlan, cap: CapState): WalletDatum {
  const { dailyCap, brake } = pocketRuleScripts(p);
  return {
    spenders: [
      { scriptHash: scriptHashOf(dailyCap), data: capStateToData(cap) },
      { scriptHash: scriptHashOf(brake), data: BRAKE_DATA },
    ],
    depositors: [{ scriptHash: scriptHashOf(depositScript(p)), data: 0 }],
  };
}

const LARGEST_CAP_STATE = (p: PocketPlan): CapState => ({
  periodEnd: 2 ** 53 - 1,
  spent: p.pocket.cap,
});

function addAssets(amount: Asset[], more: Asset[]): Asset[] {
  const total = new Map(amount.map((a) => [a.unit, BigInt(a.quantity)]));
  for (const a of more) total.set(a.unit, (total.get(a.unit) ?? 0n) + BigInt(a.quantity));
  return [...total].map(([unit, quantity]) => ({ unit, quantity: quantity.toString() }));
}

const amountOf = (utxo: UTxO, unit: string): bigint =>
  BigInt(utxo.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");

function withAsset(amount: Asset[], unit: string, quantity: bigint): Asset[] {
  const rest = amount.filter((a) => a.unit !== unit);
  return quantity === 0n ? rest : [...rest, { unit, quantity: quantity.toString() }];
}

async function references(input: ShopInput, w: WalletPlan) {
  return findReferenceScripts(input.provider, input.network, walletScripts(w), w.ownerKeyHash);
}

/** Deposit `amount` of the stablecoin into a pocket. Anyone may. */
export async function depositToPocket(input: ShopInput, p: PocketPlan, amount: bigint): Promise<BuiltTx> {
  if (amount <= 0n) throw new Error("A deposit must be of a positive amount");
  const walletUtxo = await requireWalletUtxo(input, p);
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const deposit: Asset[] = [{ unit: unitOf(p.asset), quantity: amount.toString() }];
  // A spend can only take value out of the pocket, so the ADA its UTxO will
  // ever need goes in now: enough for the new tokens and for the largest
  // state the daily cap can record.
  const after = addAssets(walletUtxo.output.amount, deposit);
  const needed = getOutputMinLovelace({
    address: walletUtxo.output.address,
    amount: after,
    datum: {
      type: "Inline",
      data: { type: "Mesh", content: walletDatumToData(pocketDatum(p, LARGEST_CAP_STATE(p))) },
    },
  });
  const held = amountOf(walletUtxo, "lovelace");
  if (needed > held) deposit.push({ unit: "lovelace", quantity: (needed - held).toString() });
  const parts = walletDepositParts({
    script: walletScript(p),
    walletUtxo,
    datum: pocketDatum(p, readCapState(walletUtxo, p)),
    deposit,
    depositorScripts: [depositScript(p)],
  });
  return builder.build(withReferenceScripts(parts, await references(input, p)), {
    payer: input.wallet,
  });
}

/** A payment above what the manager has left today. */
export class CapExceededError extends Error {
  constructor(
    readonly left: bigint,
    readonly amount: bigint,
  ) {
    super(`Over today's cap: ${left} left, payment of ${amount}`);
  }
}

/**
 * Pay `amount` of the stablecoin from the pocket to `to`. The paying wallet
 * signs as a member of the pocket's floor (the manager, or the owner) and
 * pays the fee and the payment output's minimum ADA.
 *
 * The payment is valid from `now` (the chain's time, POSIX ms) until
 * `PAYMENT_TTL_MS` later or the end of the shop's day, whichever comes first,
 * and is charged to that day. A payment above what is left today is refused
 * here with a `CapExceededError`; `checkCap: false` skips that check and
 * leaves the refusal to the chain.
 */
export async function payFromPocket(
  input: ShopInput,
  p: PocketPlan,
  opts: {
    to: string;
    amount: bigint;
    now: number;
    pauseSettingsUtxo: UTxO;
    checkCap?: boolean;
    ttlMs?: number;
  },
): Promise<BuiltTx> {
  if (opts.amount <= 0n) throw new Error("A payment must be of a positive amount");
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { changeAddress } = await builder.readPayer(input.wallet);

  const walletUtxo = await requireWalletUtxo(input, p);
  const unit = unitOf(p.asset);
  const held = amountOf(walletUtxo, unit);
  if (opts.amount > held) throw new Error(`The pocket holds ${held} and the payment is ${opts.amount}`);

  const validFrom = slotStart(builder, opts.now);
  const periodEnd = periodEndAt(validFrom, p.pocket.periodLength, p.pocket.periodOffset);
  const validUntil = Math.min(validFrom + (opts.ttlMs ?? PAYMENT_TTL_MS), periodEnd);
  const current = readCapState(walletUtxo, p);
  const left = remainingToday(current, p, validFrom);
  if ((opts.checkCap ?? true) && opts.amount > left) throw new CapExceededError(left, opts.amount);
  const spent = (periodEnd === current.periodEnd ? current.spent : 0n) + opts.amount;

  const parts = [
    walletSpendParts({
      script: walletScript(p),
      walletUtxo,
      settingsUtxo: await requireFloorUtxo(input, p),
      datum: pocketDatum(p, { periodEnd, spent }),
      payoutAddress: opts.to,
      payoutAmount: [{ unit, quantity: opts.amount.toString() }],
      changeAmount: withAsset(walletUtxo.output.amount, unit, held - opts.amount),
      signers: [paymentKeyHash(changeAddress)],
      spenderScripts: Object.values(pocketRuleScripts(p)),
      validFrom,
      validUntil,
    }),
    referenceInput({ utxo: inlineDatumOnly(opts.pauseSettingsUtxo) }),
  ];
  return builder.build(withReferenceScripts(parts, await references(input, p)), {
    payer: input.wallet,
  });
}
