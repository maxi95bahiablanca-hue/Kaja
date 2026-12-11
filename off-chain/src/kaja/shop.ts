// Transactions that set up a shop: get test tUSD, create the safe, create a
// manager's pocket. Each builder returns the built, UNSIGNED transaction
// (`await built.sign()`, then `await built.submit()`). Browser-safe: no
// Node-only imports.
//
// The owner is whoever's wallet builds these transactions: their payment key
// becomes the admin of the safe and of every pocket, and the credential whose
// approval lifts the pocket rules. The manager is named by key hash and may be
// the owner's own key.
//
// Creating a wallet takes three steps, each one transaction:
//   1. `planSafe` / `planPocket` fixes everything about the wallet (no
//      transaction): it picks one of the owner's UTxOs as the wallet's seed.
//   2. `publishWalletScripts`, repeated until it returns null, publishes the
//      wallet's scripts as reference scripts (they do not fit in one
//      transaction otherwise). It never spends the seed.
//   3. `createWallet` launches the wallet's floor Settings and mints the
//      wallet, spending the seed and registering every rule.
// The safe is created first: every pocket names it. The safe carries the
// subscription (`subscription`); every pocket checks it (`subscription_gate`)
// and takes the stablecoin only out of the safe (`deposit_from_safe`).
// The plan names only public chain data; keep it, it re-derives everything.
import {
  type BuiltTx,
  deserializeAddress,
  getOutputMinLovelace,
  type IFetcher,
  type ISubmitter,
  mConStr0,
  mint,
  type NetworkInput,
  networkConfig,
  output,
  type PlutusScript,
  stringToHex,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  validity,
} from "@meshsdk/core";
import {
  assetDepositAllowListScript,
  feeCapScript,
  type Credential,
  type DelegatedScript,
  launchParts,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  slotStart,
  smartWalletScript,
  smartWalletScriptAddress,
  walletConfigToData,
  type WalletDatum,
  walletDatumToData,
  walletMintParts,
} from "@contracts-library/meshjs";

import { settingsParams, type SettingsDeployment } from "../settings.js";
import {
  batches,
  findReferenceScripts,
  flatten,
  publishParts,
  unpublished,
  withReferenceScripts,
} from "./references.js";
import {
  type AssetId,
  BRAKE_DATA,
  brakeScript,
  capStateToData,
  type Currency,
  dailyCapScript,
  depositFromSafeScript,
  INITIAL_CAP_STATE,
  initialSubState,
  pocketRulesScript,
  pocketStateToData,
  scriptHashOf,
  type SettingsNft,
  subscriptionGateScript,
  subscriptionScript,
  type SubscriptionTerms,
  subStateToData,
  suppliersScript,
  suppliersToData,
  testToken,
  tusdAsset,
  unitOf,
  type WalletRef,
} from "./scripts.js";

export type ShopInput = {
  /** Reads chain state and submits. Give the wallet this same provider object. */
  provider: IFetcher & ISubmitter;
  /** "preview", "preprod", "mainnet", or a devnet's `customNetwork(...)`. */
  network: NetworkInput;
  /** The wallet that pays and signs: the owner, except for `mintTusd`. */
  wallet: TxWallet;
};

export const networkIdOf = (network: NetworkInput): 0 | 1 =>
  networkConfig(network).networkId === 1 ? 1 : 0;

export function paymentKeyHash(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error("The wallet's change address has no payment key");
  return pubKeyHash;
}

/**
 * A test token (tUSD, or tARS with `currency: "ARS"`): anyone may mint up to
 * its maximum per transaction, to themselves.
 */
export async function mintTestToken(
  input: ShopInput,
  amount: bigint,
  currency: Currency = "USD",
): Promise<BuiltTx> {
  const token = testToken(currency);
  if (amount <= 0n || amount > token.maxMint) {
    throw new Error(`${token.ticker} is minted 1 to ${token.maxMint} units at a time (6 decimals)`);
  }
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { changeAddress } = await builder.readPayer(input.wallet);
  return builder.build(
    [
      mint.plutus({
        script: token.script,
        redeemer: { data: mConStr0([]) },
        assets: { [token.asset.assetName]: amount },
      }),
      output({ address: changeAddress, value: { [unitOf(token.asset)]: amount } }),
    ],
    { payer: input.wallet },
  );
}

/** tUSD from the faucet. */
export const mintTusd = (input: ShopInput, amount: bigint): Promise<BuiltTx> =>
  mintTestToken(input, amount, "USD");

/** A smart wallet of the shop: the safe, or a pocket when `pocket` is set. */
export type WalletPlan = {
  /** One of the owner's UTxOs: the one-shot seed of both the wallet and its floor. */
  seedUtxo: { txHash: string; outputIndex: number };
  /** Hex asset name of the wallet NFT. */
  walletTokenName: string;
  /** The owner: admin of the wallet and of its floor Settings. */
  ownerKeyHash: string;
  /** Who may sign for the wallet (its M-of-N floor) lives in this library Settings instance. */
  floor: SettingsDeployment;
  /** The stablecoin: the only token the wallet accepts in deposits. */
  asset: AssetId;
  /** For the safe: the subscription terms it is created with. */
  subscription?: SubscriptionTerms;
  pocket?: PocketRules;
};

/**
 * The most lovelace a wallet's transaction may pay as its fee (the library's
 * `fee_cap`). A technical bound, well above what Kaja's transactions pay.
 */
export const MAX_TX_FEE = 5_000_000;

/** A pocket's manager and rules. */
export type PocketRules = {
  managerKeyHash: string;
  /** The suppliers the manager may pay (bech32). */
  suppliers: string[];
  /** The shop's safe, which carries the subscription. */
  safe: WalletRef;
  /** The safe's `subscription` rule. */
  subscriptionHash: string;
  /** How long (ms) the manager can still pay after the subscription lapses. */
  grace: number;
  /** The most of the asset a manager may take out per period, in its smallest unit. */
  cap: bigint;
  periodLength: number;
  periodOffset: number;
  /** The shop's pause Settings, read by the brake. */
  pauseSettings: SettingsNft;
  /** How long an unapplied pause proposal holds, past its `next_apply` (ms). */
  pendingPauseTtl: number;
  /**
   * The rules as one script (`pocket_rules`), cheaper to run. Pockets made
   * before it existed run the five separate rules: absent means separate.
   */
  combined?: boolean;
};

export type PocketPlan = WalletPlan & { pocket: PocketRules };
export type SafePlan = WalletPlan & { subscription: SubscriptionTerms };

const ownerOf = (w: WalletPlan): Credential => ({ kind: "key", hash: w.ownerKeyHash });

/** The wallet's floor Settings script. Untyped: `WalletConfig` has two fields. */
export const floorScript = (w: WalletPlan): PlutusScript => settingsScript(settingsParams(w.floor));

export function walletScript(w: WalletPlan): PlutusScript {
  return smartWalletScript({
    seedUtxo: w.seedUtxo,
    settingsPolicy: scriptHashOf(floorScript(w)),
    settingsTokenName: SETTINGS_TOKEN_NAME,
    walletTokenName: w.walletTokenName,
    admin: ownerOf(w),
  });
}

export const walletRef = (w: WalletPlan): WalletRef => ({
  walletHash: scriptHashOf(walletScript(w)),
  walletTokenName: w.walletTokenName,
});

export const walletAddress = (w: WalletPlan, network: NetworkInput): string =>
  smartWalletScriptAddress(walletScript(w), networkIdOf(network));

/**
 * The wallet's depositor: deposits of ADA and the stablecoin only, so nobody
 * can fill it with tokens that make it too expensive to spend.
 */
export function depositScript(w: WalletPlan): PlutusScript {
  return assetDepositAllowListScript({
    wallet: { kind: "script", hash: walletRef(w).walletHash },
    walletTokenName: w.walletTokenName,
    allowed: [[w.asset.policyId, [w.asset.assetName]]],
  });
}

/** The library's `fee_cap`: no spend of the wallet pays more than `MAX_TX_FEE`. */
export function feeCap(w: WalletPlan): PlutusScript {
  return feeCapScript({
    wallet: { kind: "script", hash: walletRef(w).walletHash },
    walletTokenName: w.walletTokenName,
    maxFee: MAX_TX_FEE,
  });
}

/** The pocket's supplier list as the rule stores it. */
export const pocketSupplierList = (p: PocketPlan, suppliers = p.pocket.suppliers): string[] => [
  ...new Set(suppliers),
];

export type SeparateRuleScripts = {
  feeCap: PlutusScript;
  dailyCap: PlutusScript;
  suppliers: PlutusScript;
  brake: PlutusScript;
  gate: PlutusScript;
};

/** A pocket's rules: one combined script, or (older pockets) five separate ones. */
export type PocketRuleScripts = SeparateRuleScripts | { rules: PlutusScript };

/** Which rule a check belongs to, in a pocket's separate layout. */
export type PocketRuleName = keyof SeparateRuleScripts;

/** The script that enforces `rule` in this pocket: the combined one, or that rule's own. */
export function pocketRuleFor(p: PocketPlan, rule: PocketRuleName): PlutusScript {
  const scripts = pocketRuleScripts(p);
  return "rules" in scripts ? scripts.rules : scripts[rule];
}

/** The safe's `subscription` rule. */
export const subscriptionOf = (safe: SafePlan): PlutusScript =>
  subscriptionScript({ wallet: walletRef(safe), asset: safe.asset, terms: safe.subscription });

/** A pocket's rules that name the safe, from the safe's plan. */
export const pocketLinkTo = (safe: SafePlan): Pick<PocketRules, "safe" | "subscriptionHash" | "grace"> => ({
  safe: walletRef(safe),
  subscriptionHash: scriptHashOf(subscriptionOf(safe)),
  grace: safe.subscription.grace,
});

/** A pocket's rules, in the order they sit in its `spenders` map. */
export function pocketRuleScripts(p: PocketPlan): PocketRuleScripts {
  const wallet = walletRef(p);
  if (p.pocket.combined) {
    return {
      rules: pocketRulesScript({
        wallet,
        asset: p.asset,
        cap: p.pocket.cap,
        periodLength: p.pocket.periodLength,
        periodOffset: p.pocket.periodOffset,
        pauseSettings: p.pocket.pauseSettings,
        pendingPauseTtl: p.pocket.pendingPauseTtl,
        safe: p.pocket.safe,
        subscriptionHash: p.pocket.subscriptionHash,
        grace: p.pocket.grace,
        maxFee: MAX_TX_FEE,
        owner: ownerOf(p),
      }),
    };
  }
  return {
    feeCap: feeCap(p),
    dailyCap: dailyCapScript({
      wallet,
      asset: p.asset,
      cap: p.pocket.cap,
      periodLength: p.pocket.periodLength,
      periodOffset: p.pocket.periodOffset,
      owner: ownerOf(p),
    }),
    suppliers: suppliersScript({ wallet, owner: ownerOf(p) }),
    brake: brakeScript({
      wallet,
      pauseSettings: p.pocket.pauseSettings,
      pendingPauseTtl: p.pocket.pendingPauseTtl,
      owner: ownerOf(p),
    }),
    gate: subscriptionGateScript({
      wallet,
      safe: p.pocket.safe,
      subscriptionHash: p.pocket.subscriptionHash,
      grace: p.pocket.grace,
      owner: ownerOf(p),
    }),
  };
}

/** The pocket's second depositor: the stablecoin enters only out of the safe. */
export const depositFromSafe = (p: PocketPlan): PlutusScript =>
  depositFromSafeScript({ wallet: walletRef(p), safe: p.pocket.safe, asset: p.asset });

const isPocket = (w: WalletPlan): w is PocketPlan => w.pocket !== undefined;
export const isSafe = (w: WalletPlan): w is SafePlan => w.subscription !== undefined;

/** The delegated scripts the wallet's datum lists. */
export function spenderScripts(w: WalletPlan): PlutusScript[] {
  if (isPocket(w)) return Object.values(pocketRuleScripts(w));
  return isSafe(w) ? [feeCap(w), subscriptionOf(w)] : [feeCap(w)];
}

export function depositorScripts(w: WalletPlan): PlutusScript[] {
  return isPocket(w) ? [depositScript(w), depositFromSafe(w)] : [depositScript(w)];
}

export function delegatedScripts(w: WalletPlan): PlutusScript[] {
  return [...spenderScripts(w), ...depositorScripts(w)];
}

/** Every script a transaction of this wallet may run: the wallet, its floor and its delegated scripts. */
export const walletScripts = (w: WalletPlan): PlutusScript[] => [
  walletScript(w),
  floorScript(w),
  ...delegatedScripts(w),
];

const entry = (script: PlutusScript, data: DelegatedScript["data"]): DelegatedScript => ({
  scriptHash: scriptHashOf(script),
  data,
});

/**
 * The wallet's datum when it is created. A safe's subscription is free until
 * `paidUntil` (at most one period after the creating transaction).
 */
export function initialDatum(w: WalletPlan, paidUntil = 0): WalletDatum {
  const pocketSpenders = (p: PocketPlan) => {
    const scripts = pocketRuleScripts(p);
    if ("rules" in scripts) return [entry(scripts.rules, pocketStateToData(INITIAL_CAP_STATE, pocketSupplierList(p)))];
    const { feeCap, dailyCap, suppliers, brake, gate } = scripts;
    return [
      entry(feeCap, 0),
      entry(dailyCap, capStateToData(INITIAL_CAP_STATE)),
      entry(suppliers, suppliersToData(pocketSupplierList(p))),
      entry(brake, BRAKE_DATA),
      entry(gate, 0),
    ];
  };
  const spenders = isPocket(w)
    ? pocketSpenders(w)
    : isSafe(w)
      ? [entry(feeCap(w), 0), entry(subscriptionOf(w), subStateToData(initialSubState(paidUntil)))]
      : [entry(feeCap(w), 0)];
  return { spenders, depositors: depositorScripts(w).map((d) => entry(d, 0)) };
}

const members = (w: WalletPlan): string[] =>
  isPocket(w) ? [w.pocket.managerKeyHash, w.ownerKeyHash] : [w.ownerKeyHash];

async function plan(
  input: ShopInput,
  name: string,
  opts: { asset?: AssetId; floorApplyDelay: number },
): Promise<WalletPlan> {
  if (opts.floorApplyDelay < 0) throw new Error("The floor's apply delay cannot be negative");
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);
  // The seed must survive until `createWallet`: take the UTxO with the least
  // lovelace that has no tokens, so the publishing transactions in between do
  // not need it.
  const seed = utxos
    .filter((u) => Object.keys(u.value).every((unit) => unit === "lovelace"))
    .sort((a, b) => (a.value.lovelace < b.value.lovelace ? -1 : 1))[0];
  if (seed === undefined) throw new Error("The owner's wallet has no ADA-only UTxO: fund it first");
  const ownerKeyHash = paymentKeyHash(changeAddress);
  const seedUtxo = { txHash: seed.txHash, outputIndex: seed.outputIndex };
  return {
    seedUtxo,
    walletTokenName: stringToHex(name),
    ownerKeyHash,
    floor: { seedUtxo, authKeyHash: ownerKeyHash, applyDelay: opts.floorApplyDelay },
    asset: opts.asset ?? tusdAsset(),
  };
}

/**
 * Plan the safe: a smart wallet only the owner signs for, which carries the
 * shop's subscription on the given terms.
 */
export async function planSafe(
  input: ShopInput,
  opts: { asset?: AssetId; floorApplyDelay: number; subscription: SubscriptionTerms },
): Promise<SafePlan> {
  return { ...(await plan(input, "kaja-safe", opts)), subscription: opts.subscription };
}

/**
 * Plan a manager's pocket: a smart wallet the manager or the owner signs for,
 * whose every spend runs the daily cap and the brake.
 */
export async function planPocket(
  input: ShopInput,
  opts: { asset?: AssetId; floorApplyDelay: number; rules: PocketRules },
): Promise<PocketPlan> {
  // New pockets run their rules as one script unless asked otherwise.
  return { ...(await plan(input, "kaja-pocket", opts)), pocket: { ...opts.rules, combined: opts.rules.combined ?? true } };
}

/**
 * Publish the next batch of the wallet's scripts that are not on chain yet, or
 * null when all are. Never spends the wallet's seed.
 */
export async function publishWalletScripts(input: ShopInput, w: WalletPlan): Promise<BuiltTx | null> {
  const [next] = batches(await unpublished(input.provider, input.network, walletScripts(w), w.ownerKeyHash));
  if (next === undefined) return null;
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  return builder.build(publishParts(next, w.ownerKeyHash, input.network), {
    payer: input.wallet,
    canSelect: (utxo) =>
      !(utxo.txHash === w.seedUtxo.txHash && utxo.outputIndex === w.seedUtxo.outputIndex),
  });
}

/** The minimum ADA of the wallet's output holding its NFT, `deposit` of its asset and `datum`. */
function walletMinLovelace(w: WalletPlan, datum: WalletDatum, deposit: bigint, network: NetworkInput): bigint {
  const { walletHash, walletTokenName } = walletRef(w);
  return getOutputMinLovelace({
    address: walletAddress(w, network),
    amount: [
      { unit: walletHash + walletTokenName, quantity: "1" },
      { unit: unitOf(w.asset), quantity: deposit.toString() },
    ],
    datum: { type: "Inline", data: { type: "Mesh", content: walletDatumToData(datum) } },
  });
}

/** How long the transaction that creates a safe stays valid. */
export const CREATE_TTL_MS = 10 * 60_000;

/**
 * Launch the wallet's floor Settings and mint the wallet, registering every
 * delegated script, in one transaction. The scripts must be published first.
 *
 * A safe's creation needs `now` (the chain's time, POSIX ms): it is valid
 * from then for `ttlMs`, and the first period is free from then on.
 */
export async function createWallet(
  input: ShopInput,
  w: WalletPlan,
  opts: { now?: number; ttlMs?: number; initialDeposit?: bigint } = {},
): Promise<BuiltTx> {
  const refs = await findReferenceScripts(input.provider, input.network, walletScripts(w), w.ownerKeyHash);
  if (refs.size < walletScripts(w).length) {
    throw new Error("Publish the wallet's scripts first (publishWalletScripts)");
  }
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos } = await builder.readPayer(input.wallet);
  const found = utxos.find(
    (u) => u.txHash === w.seedUtxo.txHash && u.outputIndex === w.seedUtxo.outputIndex,
  );
  if (found === undefined) throw new Error("The wallet's seed UTxO was spent: plan the wallet again");
  const seed = toMeshUtxo(found);

  const networkId = networkIdOf(input.network);
  let window: { from: number; until: number } | undefined;
  if (isSafe(w)) {
    if (opts.now === undefined) throw new Error("Creating a safe needs the chain's time (now)");
    const from = slotStart(builder, opts.now);
    window = { from, until: from + (opts.ttlMs ?? CREATE_TTL_MS) };
  }
  // The free first period counts from the start of the transaction's window,
  // which is before its last instant: always within what the rule allows.
  const datum = initialDatum(w, window ? window.from + w.subscription!.periodLength : 0);
  const { walletHash, walletTokenName } = walletRef(w);
  const parts = [
    launchParts({
      script: floorScript(w),
      seedUtxo: seed,
      datum: {
        current: walletConfigToData({ members: members(w), threshold: 1 }),
        next: null,
        nextApply: null,
      },
      applyAuth: ownerOf(w),
      networkId,
    }),
    // Two changes to the library's mint parts. The floor's launch already
    // spends the seed, and a builder refuses an input given twice. And the
    // wallet output gets the minimum ADA its datum needs, which the library's
    // fixed 1.5 ADA falls short of once rules are listed.
    flatten(
      walletMintParts({
        script: walletScript(w),
        walletTokenName,
        seedUtxo: seed,
        datum,
        admin: ownerOf(w),
        registerScripts: delegatedScripts(w),
        networkId,
      }),
    )
      .filter((part) => part.kind !== "spend")
      .map((part) =>
        part.kind === "output"
          ? output({
              label: "wallet",
              address: walletAddress(w, input.network),
              value: opts.initialDeposit
                ? {
                    [walletHash + walletTokenName]: 1n,
                    [unitOf(w.asset)]: opts.initialDeposit,
                    // Room for the largest datum the wallet can come to hold: a
                    // spend cannot add ADA to it later.
                    lovelace: walletMinLovelace(w, datum, opts.initialDeposit, input.network) + 1_000_000n,
                  }
                : { [walletHash + walletTokenName]: 1n },
              datum: { type: "inline", data: walletDatumToData(datum) },
            })
          : part,
      ),
    window && validity(window),
  ];
  return builder.build(withReferenceScripts(parts, refs), { payer: input.wallet });
}
