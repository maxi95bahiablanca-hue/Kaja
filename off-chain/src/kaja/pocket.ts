// Moving money in and out of the shop's wallets: deposit into the safe, top
// up a pocket from the safe, pay the subscription, pay from a pocket, edit its
// suppliers, close a wallet, and take back the reference scripts' ADA. Each builder returns the built, UNSIGNED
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
  message,
  mConStr,
  output,
  type PartEntry,
  pubKeyAddress,
  serializeAddressObj,
  referenceInput,
  type TxPart,
  spend,
  TxBuilder,
  type UTxO,
  validity,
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
import { pricesOf } from "./protocol.js";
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
  MAX_SUPPLIERS,
  periodEndAt,
  scriptHashOf,
  type SubState,
  subscriptionStep,
  subStateToData,
  suppliersToData,
  unitOf,
} from "./scripts.js";
import {
  delegatedScripts,
  depositorScripts,
  floorScript,
  isSafe,
  networkIdOf,
  paymentKeyHash,
  type PocketPlan,
  pocketRuleScripts,
  pocketSupplierList,
  type SafePlan,
  type ShopInput,
  subscriptionOf,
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

/**
 * Whether a wallet on chain was made by an earlier version of the scripts:
 * its datum lacks a rule this version runs (a script whose code changed has
 * another hash), so this version cannot spend it.
 */
export function rulesOutdated(w: WalletPlan, walletUtxo: UTxO): boolean {
  const d = walletDatumOf(walletUtxo);
  const onChain = new Set([...d.spenders, ...d.depositors].map((e) => e.scriptHash));
  return delegatedScripts(w).some((script) => !onChain.has(scriptHashOf(script)));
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

/** The pocket's R1 count and R2 list, as Plutus JSON, in either layout. */
function pocketStateJson(pocketUtxo: UTxO, p: PocketPlan): { cap?: PlutusJson; suppliers?: PlutusJson } {
  const scripts = pocketRuleScripts(p);
  if ("rules" in scripts) {
    const [cap, suppliers] = spenderJson(pocketUtxo, scriptHashOf(scripts.rules))?.fields ?? [];
    return { cap, suppliers };
  }
  return {
    cap: spenderJson(pocketUtxo, scriptHashOf(scripts.dailyCap)),
    suppliers: spenderJson(pocketUtxo, scriptHashOf(scripts.suppliers)),
  };
}

/**
 * The same datum with the pocket's count and/or list replaced, in either
 * layout (in the combined one, the part not given stays as it is).
 */
function withPocketState(datum: WalletDatum, p: PocketPlan, change: { cap?: CapState; suppliers?: string[] }): WalletDatum {
  const scripts = pocketRuleScripts(p);
  if ("rules" in scripts) {
    const hash = scriptHashOf(scripts.rules);
    const current = datum.spenders.find((e) => e.scriptHash === hash)?.data as { fields?: Data[] } | undefined;
    const [cap, suppliers] = current?.fields ?? [];
    if (cap === undefined || suppliers === undefined) throw new Error("The pocket's datum carries no rules state");
    return withSpenderData(
      datum,
      hash,
      mConStr(0, [
        change.cap ? capStateToData(change.cap) : cap,
        change.suppliers ? suppliersToData(change.suppliers) : suppliers,
      ]),
    );
  }
  let next = datum;
  if (change.cap) next = withSpenderData(next, scriptHashOf(scripts.dailyCap), capStateToData(change.cap));
  if (change.suppliers) next = withSpenderData(next, scriptHashOf(scripts.suppliers), suppliersToData(change.suppliers));
  return next;
}

/** The daily cap's state, as recorded in the pocket's datum. */
export function readCapState(pocketUtxo: UTxO, p: PocketPlan): CapState {
  const v = pocketStateJson(pocketUtxo, p).cap;
  const [periodEnd, spent] = v?.fields ?? [];
  if (periodEnd?.int === undefined || spent?.int === undefined) {
    throw new Error("The pocket's datum carries no daily-cap state");
  }
  return { periodEnd: Number(periodEnd.int), spent: BigInt(spent.int) };
}

/** The safe's subscription, as recorded in its datum. */
export function readSubState(safeUtxo: UTxO, safe: SafePlan): SubState {
  const f = spenderJson(safeUtxo, scriptHashOf(subscriptionOf(safe)))?.fields ?? [];
  if (f.length !== 4 || f.some((x) => x.int === undefined)) {
    throw new Error("The safe's datum carries no subscription state");
  }
  return {
    paidUntil: Number(f[0]!.int),
    periodEnd: Number(f[1]!.int),
    loaded: BigInt(f[2]!.int!),
    lotsPaid: BigInt(f[3]!.int!),
  };
}

/** "Paid until", read from a pocket's view: the safe's UTxO and the safe's rule hash. */
export function paidUntilOf(safeUtxo: UTxO, p: PocketPlan): number {
  const f = spenderJson(safeUtxo, p.pocket.subscriptionHash)?.fields;
  if (f?.[0]?.int === undefined) throw new Error("The safe's datum carries no subscription state");
  return Number(f[0].int);
}

/** The addresses the pocket's supplier rule lists, as Plutus JSON (one per supplier). */
export function readSupplierCount(pocketUtxo: UTxO, p: PocketPlan): number {
  const list = pocketStateJson(pocketUtxo, p).suppliers?.list;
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

/** A base address with a stake key, as long as a supplier's address can be. */
const LONGEST_ADDRESS = serializeAddressObj(pubKeyAddress("00".repeat(28), "00".repeat(28)), 0);

/**
 * The largest datum a wallet can come to hold. A pocket: the cap's largest
 * state, and a full supplier list of the longest addresses. The safe: its
 * subscription's largest state. A spend cannot add value to a wallet, so its
 * UTxO carries enough ADA for this from the first deposit on.
 */
function largestDatum(w: WalletPlan, current: WalletDatum): WalletDatum {
  const far = 2 ** 53 - 1;
  if (isSafe(w)) {
    return withSpenderData(
      current,
      scriptHashOf(subscriptionOf(w)),
      subStateToData({ paidUntil: far, periodEnd: far, loaded: 2n ** 64n, lotsPaid: 2n ** 32n }),
    );
  }
  if (!isPocket(w)) return current;
  const longest = w.pocket.suppliers.find((a) => deserializeAddress(a).stakeCredentialHash) ?? LONGEST_ADDRESS;
  return withPocketState(current, w, {
    cap: { periodEnd: far, spent: w.pocket.cap },
    suppliers: Array(MAX_SUPPLIERS).fill(longest),
  });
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
        content: walletDatumToData(largestDatum(w, datum)),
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
    depositorScripts: depositorScripts(w),
  });
}

// ------------------------------------------------------------ deposits

/**
 * Deposit `amount` of the stablecoin into the safe. Anyone may. (A pocket
 * takes the stablecoin only out of the safe: `topUpPocket`.)
 */
/** The parts of a deposit of `amount` of the wallet's asset, its reference scripts included. */
export async function depositIntoWalletParts(input: ShopInput, w: WalletPlan, amount: bigint): Promise<PartEntry[]> {
  const walletUtxo = await requireWalletUtxo(input, w);
  const parts = depositParts(walletUtxo, w, [{ unit: unitOf(w.asset), quantity: amount.toString() }]);
  return withReferenceScripts(parts, await references(input, w));
}

/**
 * A transaction's validity, ten minutes from the chain's time `now` (when
 * given): one that does not show by then never will, so "it did not go" can
 * be said for sure.
 */
export const tenMinutes = (builder: TxBuilder, now?: number): PartEntry[] => {
  if (now === undefined) return [];
  const from = slotStart(builder, now);
  return [validity({ from, until: from + SAFE_TTL_MS })];
};

export async function depositToWallet(
  input: ShopInput,
  w: WalletPlan,
  amount: bigint,
  opts: { allowPocket?: boolean; now?: number } = {},
): Promise<BuiltTx> {
  if (amount <= 0n) throw new Error("A deposit must be of a positive amount");
  // `allowPocket` builds it anyway, so that a test sees the chain refuse it.
  if (isPocket(w) && !opts.allowPocket) throw new Error("A pocket is loaded from the safe: use topUpPocket");
  const walletUtxo = await requireWalletUtxo(input, w);
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const parts = depositParts(walletUtxo, w, [{ unit: unitOf(w.asset), quantity: amount.toString() }]);
  return builder.build([...withReferenceScripts(parts, await references(input, w)), ...tenMinutes(builder, opts.now)], { payer: input.wallet });
}

/** How long a spend of the safe stays valid by default; never past a volume period's end. */
export const SAFE_TTL_MS = 10 * 60_000;

/** A spend of the safe, on its subscription: the window, the next state and what it pays. */
export type SafeSpend = {
  validFrom: number;
  validUntil: number;
  current: SubState;
  next: SubState;
  /** What the spend pays the protocol: the base for `periods`, and any lots the load completes. */
  due: bigint;
  newLots: bigint;
  periods: number;
};

/**
 * What a spend of the safe at `now` that loads `loaded` into pockets owes,
 * paying `periods` ahead. The base is due on the first operation after "paid
 * until" (at least one period then), and whenever asked for ahead.
 */
export function planSafeSpend(
  safeUtxo: UTxO,
  safe: SafePlan,
  priceUtxo: UTxO,
  opts: { validFrom: number; loaded: bigint; periods?: number; ttlMs?: number },
): SafeSpend {
  const current = readSubState(safeUtxo, safe);
  const { periodLength, periodOffset } = safe.subscription;
  const lapsed = current.paidUntil <= opts.validFrom;
  const periods = Math.max(opts.periods ?? 0, lapsed ? 1 : 0);
  const { next, due, newLots } = subscriptionStep(current, pricesOf(priceUtxo), safe.subscription, {
    validFrom: opts.validFrom,
    loaded: opts.loaded,
    periods,
  });
  const periodEnd = periodEndAt(opts.validFrom, periodLength, periodOffset);
  const validUntil = Math.min(opts.validFrom + (opts.ttlMs ?? SAFE_TTL_MS), periodEnd);
  return { validFrom: opts.validFrom, validUntil, current, next, due, newLots, periods };
}

/** The safe's spend parts: what leaves, the subscription's next state, the protocol's payment. */
export async function safeSpendParts(
  input: ShopInput,
  safe: SafePlan,
  safeUtxo: UTxO,
  priceUtxo: UTxO,
  spend: SafeSpend,
  leaving: bigint,
  signer: string,
): Promise<PartEntry[]> {
  const unit = unitOf(safe.asset);
  const held = amountOf(safeUtxo, unit);
  if (leaving + spend.due > held) {
    throw new Error(`The safe holds ${held}, and ${leaving} plus ${spend.due} for the subscription would leave it`);
  }
  const datum = withSpenderData(
    walletDatumOf(safeUtxo),
    scriptHashOf(subscriptionOf(safe)),
    subStateToData(spend.next),
  );
  return [
    flatten(
      walletSpendParts({
        script: walletScript(safe),
        walletUtxo: safeUtxo,
        settingsUtxo: await requireFloorUtxo(input, safe),
        datum,
        payoutAddress: safe.subscription.protocolAddress,
        payoutAmount: [],
        changeAmount: withAsset(safeUtxo.output.amount, unit, held - leaving - spend.due),
        signers: [signer],
        spenderScripts: spenderScripts(safe),
        validFrom: spend.validFrom,
        validUntil: spend.validUntil,
      }),
    )
      .filter((part) => !(part.kind === "output" && part.label === undefined))
      // A pocket's deposit redeemer points at the output labelled "wallet":
      // the safe's continuation needs a label of its own.
      .map((part) => (part.kind === "output" ? ({ ...part, label: "safe" } as TxPart) : part)),
    // The payment names the safe (its script hash): it counts for this safe only.
    spend.due > 0n &&
      output({
        address: safe.subscription.protocolAddress,
        value: [{ unit, quantity: spend.due.toString() }],
        datum: { type: "inline", data: walletRef(safe).walletHash },
      }),
    referenceInput({ utxo: inlineDatumOnly(priceUtxo) }),
  ];
}

/**
 * Top up a pocket from the safe in one transaction (the owner signs): the
 * safe pays, the pocket takes the amount as a deposit, and the safe's
 * subscription counts it. The same transaction pays the protocol any lot the
 * load completes, and the base if the subscription is due. `now` is the
 * chain's time (POSIX ms).
 */
export async function topUpPocket(
  input: ShopInput,
  safe: SafePlan,
  p: PocketPlan,
  amount: bigint,
  opts: { now: number; priceUtxo: UTxO; periods?: number; ttlMs?: number },
): Promise<{ built: BuiltTx; spend: SafeSpend }> {
  if (amount <= 0n) throw new Error("A top-up must be of a positive amount");
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { changeAddress } = await builder.readPayer(input.wallet);
  const safeUtxo = await requireWalletUtxo(input, safe);
  const pocketUtxo = await requireWalletUtxo(input, p);
  const spend = planSafeSpend(safeUtxo, safe, opts.priceUtxo, {
    validFrom: slotStart(builder, opts.now),
    loaded: amount,
    periods: opts.periods,
    ttlMs: opts.ttlMs,
  });
  const fromSafe = await safeSpendParts(input, safe, safeUtxo, opts.priceUtxo, spend, amount, paymentKeyHash(changeAddress));
  const intoPocket = depositParts(pocketUtxo, p, [{ unit: unitOf(safe.asset), quantity: amount.toString() }]);
  const refs = new Map([...(await references(input, safe)), ...(await references(input, p))]);
  const built = await builder.build(withReferenceScripts([fromSafe, intoPocket], refs), { payer: input.wallet });
  return { built, spend };
}

/**
 * A payment from the safe to the protocol's own address. The subscription
 * reads every output there as the subscription's payment, which must be
 * exactly what is due, so such a payment cannot go through: refused here
 * with a clear reason.
 */
export class ProtocolAddressError extends Error {
  constructor() {
    super("That is the protocol's own address: the safe pays it only the subscription");
  }
}

/** A CIP-20 message part for an optional note, or nothing. */
/** A payment's note, trimmed to 256 characters, never in the middle of one (an emoji, an accented letter written as two). */
export const noteText = (note: string): string => Array.from(note.trim()).slice(0, 256).join("");

const noteParts = (note?: string): PartEntry => (note && note.trim() ? message({ text: noteText(note) }) : false);

/**
 * Pay `amount` of the stablecoin from the safe to any address (the owner
 * signs), with an optional note in the transaction's metadata (CIP-20). A
 * payment to a key is not loading: the subscription does not count it, but
 * the spend still pays the base if the subscription is due.
 */
export async function payFromSafe(
  input: ShopInput,
  safe: SafePlan,
  opts: { to: string; amount: bigint; now: number; priceUtxo: UTxO; note?: string; ttlMs?: number },
): Promise<{ built: BuiltTx; spend: SafeSpend }> {
  if (opts.amount <= 0n) throw new Error("A payment must be of a positive amount");
  if (opts.to === safe.subscription.protocolAddress) throw new ProtocolAddressError();
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { changeAddress } = await builder.readPayer(input.wallet);
  const safeUtxo = await requireWalletUtxo(input, safe);
  const spend = planSafeSpend(safeUtxo, safe, opts.priceUtxo, {
    validFrom: slotStart(builder, opts.now),
    loaded: 0n,
    ttlMs: opts.ttlMs,
  });
  const parts = await safeSpendParts(input, safe, safeUtxo, opts.priceUtxo, spend, opts.amount, paymentKeyHash(changeAddress));
  const built = await builder.build(
    withReferenceScripts(
      [
        parts,
        output({ address: opts.to, value: [{ unit: unitOf(safe.asset), quantity: opts.amount.toString() }] }),
        noteParts(opts.note),
      ],
      await references(input, safe),
    ),
    { payer: input.wallet },
  );
  return { built, spend };
}

/**
 * Pay the subscription from the safe (the owner signs): `periods` periods
 * ahead, from "paid until", or from now if it has lapsed.
 */
export async function paySubscription(
  input: ShopInput,
  safe: SafePlan,
  opts: { now: number; priceUtxo: UTxO; periods: number; ttlMs?: number },
): Promise<{ built: BuiltTx; spend: SafeSpend }> {
  if (opts.periods < 1) throw new Error("Pay at least one period");
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { changeAddress } = await builder.readPayer(input.wallet);
  const safeUtxo = await requireWalletUtxo(input, safe);
  const spend = planSafeSpend(safeUtxo, safe, opts.priceUtxo, {
    validFrom: slotStart(builder, opts.now),
    loaded: 0n,
    periods: opts.periods,
    ttlMs: opts.ttlMs,
  });
  const parts = await safeSpendParts(input, safe, safeUtxo, opts.priceUtxo, spend, 0n, paymentKeyHash(changeAddress));
  const built = await builder.build(withReferenceScripts(parts, await references(input, safe)), {
    payer: input.wallet,
  });
  return { built, spend };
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

/** A manager's payment after the subscription's grace period. */
export class SubscriptionLapsedError extends Error {
  constructor(readonly paidUntil: number, readonly grace: number) {
    super(`The shop's subscription lapsed (paid until ${new Date(paidUntil).toISOString()}, plus the grace period): the owner pays it from the safe`);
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
 * and is charged to that day. The shop's safe goes in as a reference input:
 * the pocket's gate reads "paid until" from it, and a manager can pay only
 * until then plus the grace period. A payment above what is left today, to an
 * address that is not a supplier, or after the grace period is refused here
 * (`CapExceededError`, `NotASupplierError`, `SubscriptionLapsedError`);
 * `checkCap`, `checkSupplier` and `checkSubscription: false` skip those
 * checks and leave the refusal to the chain. None applies when the owner pays.
 */
export async function payFromPocket(
  input: ShopInput,
  p: PocketPlan,
  opts: {
    to: string;
    amount: bigint;
    now: number;
    pauseSettingsUtxo: UTxO;
    /** The shop's safe, as it is on chain. */
    safeUtxo: UTxO;
    checkCap?: boolean;
    checkSupplier?: boolean;
    checkSubscription?: boolean;
    ttlMs?: number;
    /** Shown with the payment: a CIP-20 message in the transaction's metadata. */
    note?: string;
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
  if (opts.amount > held) throw new Error(`The pocket holds ${held} and the payment is ${opts.amount}`);

  const validFrom = slotStart(builder, opts.now);
  const periodEnd = periodEndAt(validFrom, p.pocket.periodLength, p.pocket.periodOffset);
  const validUntil = Math.min(validFrom + (opts.ttlMs ?? PAYMENT_TTL_MS), periodEnd);
  const current = readCapState(walletUtxo, p);
  const left = remainingToday(current, p, validFrom);
  const leaving = opts.amount;
  if (!byOwner && (opts.checkCap ?? true) && leaving > left) throw new CapExceededError(left, leaving);
  const paidUntil = paidUntilOf(opts.safeUtxo, p);
  // The gate compares the window's last instant with "paid until" plus grace.
  if (!byOwner && (opts.checkSubscription ?? true) && validUntil - 1 > paidUntil + p.pocket.grace) {
    throw new SubscriptionLapsedError(paidUntil, p.pocket.grace);
  }
  if (!byOwner && (opts.checkSupplier ?? true) && !p.pocket.suppliers.includes(opts.to)) {
    throw new NotASupplierError(opts.to);
  }
  // The owner's payments are exempt from the cap and leave its count alone.
  const cap: CapState = byOwner
    ? current
    : { periodEnd, spent: (periodEnd === current.periodEnd ? current.spent : 0n) + leaving };

  const datum = withPocketState(walletDatumOf(walletUtxo), p, { cap });

  const parts = [
    walletSpendParts({
      script: walletScript(p),
      walletUtxo,
      settingsUtxo: await requireFloorUtxo(input, p),
      datum,
      payoutAddress: opts.to,
      payoutAmount: [{ unit, quantity: opts.amount.toString() }],
      changeAmount: withAsset(walletUtxo.output.amount, unit, held - opts.amount),
      signers: [signer],
      spenderScripts: spenderScripts(p),
      validFrom,
      validUntil,
    }),
    referenceInput({ utxo: inlineDatumOnly(opts.pauseSettingsUtxo) }),
    referenceInput({ utxo: inlineDatumOnly(opts.safeUtxo) }),
    noteParts(opts.note),
  ];
  return builder.build(withReferenceScripts(parts, await references(input, p)), {
    payer: input.wallet,
  });
}

// ------------------------------------------------------------ the owner

/** Replace the pocket's suppliers (the owner signs). */
export async function setSuppliers(
  input: ShopInput,
  p: PocketPlan,
  opts: { suppliers: string[]; now?: number },
): Promise<{ built: BuiltTx; plan: PocketPlan }> {
  const plan: PocketPlan = { ...p, pocket: { ...p.pocket, suppliers: opts.suppliers } };
  const list = pocketSupplierList(plan);
  if (list.length > MAX_SUPPLIERS) throw new Error(`A pocket lists at most ${MAX_SUPPLIERS} suppliers`);
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { changeAddress } = await builder.readPayer(input.wallet);
  const signer = paymentKeyHash(changeAddress);
  if (signer !== p.ownerKeyHash) throw new Error("Only the owner edits the suppliers");
  const walletUtxo = await requireWalletUtxo(input, p);
  const datum = withPocketState(walletDatumOf(walletUtxo), p, { suppliers: list });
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
    [...withReferenceScripts(parts, await references(input, p)), ...tenMinutes(builder, opts.now)],
    { payer: input.wallet },
  );
  return { built, plan };
}

/**
 * Close a wallet (the owner signs): burn its NFT, unregister every rule (the
 * stake deposits come back) and take everything it holds.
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
