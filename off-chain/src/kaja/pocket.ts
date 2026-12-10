// Moving money in and out of the shop's wallets: deposit, top up a pocket from
// the safe, pay from a pocket, edit its suppliers, close it, and take back the
// reference scripts' ADA. Each builder returns the built, UNSIGNED
// transaction. Browser-safe: no Node-only imports.
import {
  type Asset,
  type BuiltTx,
  type Data,
  deserializeAddress,
  deserializeDatum,
  getOutputMinLovelace,
  guard,
  type IFetcher,
  mConStr,
  output,
  type PartEntry,
  referenceInput,
  type TxPart,
  spend,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";
import {
  SETTINGS_TOKEN_NAME,
  settingsScriptAddress,
  slotStart,
  walletCloseParts,
  type WalletDatum,
  walletDatumToData,
  walletDepositParts,
  walletSpendParts,
} from "@contracts-library/meshjs";

import { findSettingsUtxo } from "../contract.js";
import { rateOf } from "./protocol.js";
import {
  findReferenceScripts,
  flatten,
  inlineDatumOnly,
  scriptStoreAddress,
  scriptStoreScript,
  withReferenceScripts,
} from "./references.js";
import {
  type CapState,
  capStateToData,
  type FeeState,
  feeFor,
  feeStateToData,
  MAX_SUPPLIERS,
  periodEndAt,
  scriptHashOf,
  suppliersToData,
  unitOf,
} from "./scripts.js";
import {
  delegatedScripts,
  depositScript,
  floorScript,
  networkIdOf,
  paymentKeyHash,
  type PocketPlan,
  pocketRuleScripts,
  pocketSupplierList,
  type ShopInput,
  spenderScripts,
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

// ------------------------------------------------------------ reading state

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

type PlutusJson = {
  int?: number | bigint;
  bytes?: string;
  list?: PlutusJson[];
  map?: { k: PlutusJson; v: PlutusJson }[];
  constructor?: number | bigint;
  fields?: PlutusJson[];
};

/** Plutus JSON, as Mesh's `deserializeDatum` returns it, back to Mesh `Data`. */
function toMeshData(json: PlutusJson): Data {
  if (json.int !== undefined) return BigInt(json.int);
  if (json.bytes !== undefined) return json.bytes;
  if (json.list !== undefined) return json.list.map(toMeshData);
  if (json.map !== undefined) return new Map(json.map.map(({ k, v }) => [toMeshData(k), toMeshData(v)]));
  if (json.fields !== undefined) return mConStr(Number(json.constructor), json.fields.map(toMeshData));
  throw new Error("Unsupported Plutus data in a wallet datum");
}

/** The wallet's datum, as recorded on chain, every rule's data included. */
export function walletDatumOf(walletUtxo: UTxO): WalletDatum {
  const json = deserializeDatum<PlutusJson>(walletUtxo.output.plutusData!);
  const [spenders, depositors] = json.fields ?? [];
  const entries = (m: PlutusJson | undefined) =>
    (m?.map ?? []).map(({ k, v }) => ({ scriptHash: k.bytes!, data: toMeshData(v) }));
  return { spenders: entries(spenders), depositors: entries(depositors) };
}

/** The same datum with one spender's data replaced. */
function withSpenderData(datum: WalletDatum, scriptHash: string, data: Data): WalletDatum {
  if (!datum.spenders.some((e) => e.scriptHash === scriptHash)) {
    throw new Error("The wallet does not have that rule");
  }
  return {
    ...datum,
    spenders: datum.spenders.map((e) => (e.scriptHash === scriptHash ? { scriptHash, data } : e)),
  };
}

function spenderJson(walletUtxo: UTxO, scriptHash: string): PlutusJson | undefined {
  const json = deserializeDatum<PlutusJson>(walletUtxo.output.plutusData!);
  return json.fields?.[0]?.map?.find((e) => e.k.bytes === scriptHash)?.v;
}

/** The daily cap's state, as recorded in the pocket's datum. */
export function readCapState(pocketUtxo: UTxO, p: PocketPlan): CapState {
  const v = spenderJson(pocketUtxo, scriptHashOf(pocketRuleScripts(p).dailyCap));
  const [periodEnd, spent] = v?.fields ?? [];
  if (periodEnd?.int === undefined || spent?.int === undefined) {
    throw new Error("The pocket's datum carries no daily-cap state");
  }
  return { periodEnd: Number(periodEnd.int), spent: BigInt(spent.int) };
}

/** What the pocket owes the protocol, as recorded in its datum. */
export function readFeeState(pocketUtxo: UTxO, p: PocketPlan): FeeState {
  const owed = spenderJson(pocketUtxo, scriptHashOf(pocketRuleScripts(p).paymentFee))?.fields?.[0]?.int;
  if (owed === undefined) throw new Error("The pocket's datum carries no fee state");
  return { owed: BigInt(owed) };
}

/** The addresses the pocket's supplier rule lists, as Plutus JSON (one per supplier). */
export function readSupplierCount(pocketUtxo: UTxO, p: PocketPlan): number {
  const list = spenderJson(pocketUtxo, scriptHashOf(pocketRuleScripts(p).suppliers))?.list;
  if (list === undefined) throw new Error("The pocket's datum carries no supplier list");
  return list.length;
}

/** What the manager can still take out in the period that contains `time` (POSIX ms). */
export function remainingToday(state: CapState, p: PocketPlan, time: number): bigint {
  const periodEnd = periodEndAt(time, p.pocket.periodLength, p.pocket.periodOffset);
  const spent = periodEnd === state.periodEnd ? state.spent : 0n;
  return p.pocket.cap > spent ? p.pocket.cap - spent : 0n;
}

// ------------------------------------------------------------ value helpers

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

/**
 * The largest datum a pocket can come to hold: the cap's and the fee's
 * largest states, and a full supplier list of the longest addresses. A spend
 * cannot add value to a wallet, so its UTxO carries enough ADA for this from
 * the first deposit on, whatever the owner later writes in the list.
 */
function largestPocketDatum(p: PocketPlan, current: WalletDatum): WalletDatum {
  const { dailyCap, suppliers, paymentFee } = pocketRuleScripts(p);
  const longest = p.pocket.fee.protocolAddress;
  const base = deserializeAddress(longest).stakeCredentialHash
    ? longest
    : p.pocket.suppliers.find((a) => deserializeAddress(a).stakeCredentialHash) ?? longest;
  let datum = withSpenderData(
    current,
    scriptHashOf(dailyCap),
    capStateToData({ periodEnd: 2 ** 53 - 1, spent: p.pocket.cap }),
  );
  datum = withSpenderData(datum, scriptHashOf(suppliers), suppliersToData(Array(MAX_SUPPLIERS).fill(base)));
  return withSpenderData(
    datum,
    scriptHashOf(paymentFee),
    feeStateToData({ owed: p.pocket.fee.threshold * 1_000_000n }),
  );
}

const isPocket = (w: WalletPlan): w is PocketPlan => w.pocket !== undefined;

/** The deposit parts, with the ADA the wallet UTxO will need added to the deposit. */
function depositParts(walletUtxo: UTxO, w: WalletPlan, deposit: Asset[]): PartEntry[] {
  const datum = walletDatumOf(walletUtxo);
  const after = addAssets(walletUtxo.output.amount, deposit);
  const needed = getOutputMinLovelace({
    address: walletUtxo.output.address,
    amount: after,
    datum: {
      type: "Inline",
      data: {
        type: "Mesh",
        content: walletDatumToData(isPocket(w) ? largestPocketDatum(w, datum) : datum),
      },
    },
  });
  const held = amountOf(walletUtxo, "lovelace");
  const total = needed > held ? [...deposit, { unit: "lovelace", quantity: (needed - held).toString() }] : deposit;
  return walletDepositParts({
    script: walletScript(w),
    walletUtxo,
    datum,
    deposit: addAssets([], total),
    depositorScripts: [depositScript(w)],
  });
}

// ------------------------------------------------------------ deposits

/** Deposit `amount` of the stablecoin into a wallet (the safe or a pocket). Anyone may. */
export async function depositToWallet(input: ShopInput, w: WalletPlan, amount: bigint): Promise<BuiltTx> {
  if (amount <= 0n) throw new Error("A deposit must be of a positive amount");
  const walletUtxo = await requireWalletUtxo(input, w);
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const parts = depositParts(walletUtxo, w, [{ unit: unitOf(w.asset), quantity: amount.toString() }]);
  return builder.build(withReferenceScripts(parts, await references(input, w)), { payer: input.wallet });
}

/** Kept for callers of H4: a deposit into a pocket. */
export const depositToPocket = depositToWallet;

/**
 * Top up a pocket from the safe in one transaction: the safe pays (the owner
 * signs) and the pocket takes the same amount as a deposit.
 */
export async function topUpPocket(
  input: ShopInput,
  safe: WalletPlan,
  p: PocketPlan,
  amount: bigint,
): Promise<BuiltTx> {
  if (amount <= 0n) throw new Error("A top-up must be of a positive amount");
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { changeAddress } = await builder.readPayer(input.wallet);
  const safeUtxo = await requireWalletUtxo(input, safe);
  const pocketUtxo = await requireWalletUtxo(input, p);
  const unit = unitOf(safe.asset);
  const held = amountOf(safeUtxo, unit);
  if (amount > held) throw new Error(`The safe holds ${held} and the top-up is ${amount}`);

  const fromSafe = flatten(
    walletSpendParts({
      script: walletScript(safe),
      walletUtxo: safeUtxo,
      settingsUtxo: await requireFloorUtxo(input, safe),
      datum: walletDatumOf(safeUtxo),
      payoutAddress: walletAddress(p, input.network),
      payoutAmount: [],
      changeAmount: withAsset(safeUtxo.output.amount, unit, held - amount),
      signers: [paymentKeyHash(changeAddress)],
      spenderScripts: spenderScripts(safe),
    }),
  )
    .filter((part) => !(part.kind === "output" && part.label === undefined))
    // The pocket's deposit redeemer points at the output labelled "wallet":
    // the safe's continuation needs a label of its own.
    .map((part) => (part.kind === "output" ? ({ ...part, label: "safe" } as TxPart) : part));
  const intoPocket = depositParts(pocketUtxo, p, [{ unit, quantity: amount.toString() }]);
  const refs = new Map([...(await references(input, safe)), ...(await references(input, p))]);
  return builder.build(withReferenceScripts([fromSafe, intoPocket], refs), { payer: input.wallet });
}

// ------------------------------------------------------------ paying

/** A payment above what the manager has left today. */
export class CapExceededError extends Error {
  constructor(
    readonly left: bigint,
    readonly amount: bigint,
  ) {
    super(`Over today's cap: ${left} left, ${amount} would leave the pocket`);
  }
}

/** A payment to an address the pocket does not list. */
export class NotASupplierError extends Error {
  constructor(readonly address: string) {
    super(`${address} is not one of the pocket's suppliers`);
  }
}

/**
 * Pay `amount` of the stablecoin from the pocket to `to`. The paying wallet
 * signs as a member of the pocket's floor (the manager, or the owner) and
 * pays the fee and the minimum ADA of the outputs.
 *
 * The payment is valid from `now` (the chain's time, POSIX ms) until
 * `PAYMENT_TTL_MS` later or the end of the shop's day, whichever comes first,
 * and is charged to that day. The protocol's fee accrues on it; when the debt
 * reaches the threshold, the payment also settles it to the protocol's
 * address, and what it settles counts against the daily cap too. A payment above what is left today, or to an address that is not a
 * supplier, is refused here (`CapExceededError`, `NotASupplierError`);
 * `checkCap: false` and `checkSupplier: false` skip those checks and leave
 * the refusal to the chain. Neither applies when the owner pays.
 */
export async function payFromPocket(
  input: ShopInput,
  p: PocketPlan,
  opts: {
    to: string;
    amount: bigint;
    now: number;
    pauseSettingsUtxo: UTxO;
    rateSettingsUtxo: UTxO;
    checkCap?: boolean;
    checkSupplier?: boolean;
    ttlMs?: number;
  },
): Promise<BuiltTx> {
  if (opts.amount <= 0n) throw new Error("A payment must be of a positive amount");
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { changeAddress } = await builder.readPayer(input.wallet);
  const signer = paymentKeyHash(changeAddress);
  const byOwner = signer === p.ownerKeyHash;

  const walletUtxo = await requireWalletUtxo(input, p);
  const unit = unitOf(p.asset);
  const held = amountOf(walletUtxo, unit);
  const fee = feeFor(readFeeState(walletUtxo, p), opts.amount, rateOf(opts.rateSettingsUtxo), p.pocket.fee.threshold);
  if (opts.amount + fee.settle > held) {
    throw new Error(`The pocket holds ${held} and the payment is ${opts.amount} plus a fee of ${fee.settle}`);
  }

  const validFrom = slotStart(builder, opts.now);
  const periodEnd = periodEndAt(validFrom, p.pocket.periodLength, p.pocket.periodOffset);
  const validUntil = Math.min(validFrom + (opts.ttlMs ?? PAYMENT_TTL_MS), periodEnd);
  const current = readCapState(walletUtxo, p);
  const left = remainingToday(current, p, validFrom);
  // The daily cap counts everything that leaves the pocket, the fee included.
  const leaving = opts.amount + fee.settle;
  if (!byOwner && (opts.checkCap ?? true) && leaving > left) throw new CapExceededError(left, leaving);
  if (!byOwner && (opts.checkSupplier ?? true) && !p.pocket.suppliers.includes(opts.to)) {
    throw new NotASupplierError(opts.to);
  }
  // The owner's payments are exempt from the cap and leave its count alone.
  const cap: CapState = byOwner
    ? current
    : { periodEnd, spent: (periodEnd === current.periodEnd ? current.spent : 0n) + leaving };

  const { dailyCap, paymentFee } = pocketRuleScripts(p);
  let datum = walletDatumOf(walletUtxo);
  datum = withSpenderData(datum, scriptHashOf(dailyCap), capStateToData(cap));
  datum = withSpenderData(datum, scriptHashOf(paymentFee), feeStateToData({ owed: fee.owed }));

  const parts = [
    walletSpendParts({
      script: walletScript(p),
      walletUtxo,
      settingsUtxo: await requireFloorUtxo(input, p),
      datum,
      payoutAddress: opts.to,
      payoutAmount: [{ unit, quantity: opts.amount.toString() }],
      changeAmount: withAsset(walletUtxo.output.amount, unit, held - opts.amount - fee.settle),
      signers: [signer],
      spenderScripts: spenderScripts(p),
      validFrom,
      validUntil,
    }),
    fee.settle > 0n &&
      output({ address: p.pocket.fee.protocolAddress, value: [{ unit, quantity: fee.settle.toString() }] }),
    referenceInput({ utxo: inlineDatumOnly(opts.pauseSettingsUtxo) }),
    referenceInput({ utxo: inlineDatumOnly(opts.rateSettingsUtxo) }),
  ];
  return builder.build(withReferenceScripts(parts, await references(input, p)), {
    payer: input.wallet,
  });
}

// ------------------------------------------------------------ the owner

/**
 * Replace the pocket's suppliers (the owner signs). The protocol's address
 * stays first in the list the rule stores.
 */
export async function setSuppliers(
  input: ShopInput,
  p: PocketPlan,
  opts: { suppliers: string[]; rateSettingsUtxo: UTxO },
): Promise<{ built: BuiltTx; plan: PocketPlan }> {
  const plan: PocketPlan = { ...p, pocket: { ...p.pocket, suppliers: opts.suppliers } };
  const list = pocketSupplierList(plan);
  if (list.length > MAX_SUPPLIERS) throw new Error(`A pocket lists at most ${MAX_SUPPLIERS - 1} suppliers`);
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { changeAddress } = await builder.readPayer(input.wallet);
  const signer = paymentKeyHash(changeAddress);
  if (signer !== p.ownerKeyHash) throw new Error("Only the owner edits the suppliers");
  const walletUtxo = await requireWalletUtxo(input, p);
  const datum = withSpenderData(
    walletDatumOf(walletUtxo),
    scriptHashOf(pocketRuleScripts(p).suppliers),
    suppliersToData(list),
  );
  const parts = flatten(
    walletSpendParts({
      script: walletScript(p),
      walletUtxo,
      settingsUtxo: await requireFloorUtxo(input, p),
      datum,
      payoutAddress: changeAddress,
      payoutAmount: [],
      changeAmount: walletUtxo.output.amount,
      signers: [signer],
      spenderScripts: spenderScripts(p),
    }),
  ).filter((part) => !(part.kind === "output" && part.label === undefined));
  const built = await builder.build(
    withReferenceScripts([parts, referenceInput({ utxo: inlineDatumOnly(opts.rateSettingsUtxo) })], await references(input, p)),
    { payer: input.wallet },
  );
  return { built, plan };
}

/**
 * Close a wallet (the owner signs): burn its NFT, unregister every rule (the
 * stake deposits come back) and take everything it holds. A fee owed below
 * the threshold is not settled.
 */
export async function closeWallet(input: ShopInput, w: WalletPlan): Promise<BuiltTx> {
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const walletUtxo = await requireWalletUtxo(input, w);
  const parts = walletCloseParts({
    script: walletScript(w),
    walletTokenName: walletRef(w).walletTokenName,
    walletUtxo,
    admin: { kind: "key", hash: w.ownerKeyHash },
    deregisterScripts: delegatedScripts(w),
  });
  return builder.build(withReferenceScripts(parts, await references(input, w)), { payer: input.wallet });
}

/**
 * Take back the ADA held by a wallet's reference scripts (the owner signs).
 * Only once the wallet is closed: every transaction of the wallet needs them.
 */
export async function reclaimReferenceScripts(input: ShopInput, w: WalletPlan): Promise<BuiltTx | null> {
  if ((await findWalletUtxo(input.provider, w, input.network)) !== undefined) {
    throw new Error("Close the wallet first: its transactions need these scripts");
  }
  const refs = [...(await references(input, w)).values()];
  if (refs.length === 0) return null;
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const store = scriptStoreScript();
  if (refs.some((u) => u.output.address !== scriptStoreAddress(input.network))) {
    throw new Error("A reference output is not at the script store");
  }
  return builder.build(
    [
      guard.pubKey({ keyHash: w.ownerKeyHash }),
      refs.map((utxo) => spend.plutus({ utxo, script: store, redeemer: { data: 0 } })),
    ],
    { payer: input.wallet },
  );
}
