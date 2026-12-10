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
// The plan names only public chain data; keep it, it re-derives everything.
import {
  type BuiltTx,
  deserializeAddress,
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
} from "@meshsdk/core";
import {
  assetDepositAllowListScript,
  type Credential,
  type DelegatedScript,
  launchParts,
  SETTINGS_TOKEN_NAME,
  settingsScript,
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
  dailyCapScript,
  INITIAL_CAP_STATE,
  scriptHashOf,
  type SettingsNft,
  TUSD_ASSET_NAME,
  TUSD_MAX_MINT,
  tusdAsset,
  tusdScript,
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

/** The test token: anyone may mint up to `TUSD_MAX_MINT` per transaction, to themselves. */
export async function mintTusd(input: ShopInput, amount: bigint): Promise<BuiltTx> {
  if (amount <= 0n || amount > TUSD_MAX_MINT) {
    throw new Error(`tUSD is minted 1 to ${TUSD_MAX_MINT} units at a time (6 decimals)`);
  }
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { changeAddress } = await builder.readPayer(input.wallet);
  return builder.build(
    [
      mint.plutus({
        script: tusdScript(),
        redeemer: { data: mConStr0([]) },
        assets: { [TUSD_ASSET_NAME]: amount },
      }),
      output({ address: changeAddress, value: { [unitOf(tusdAsset())]: amount } }),
    ],
    { payer: input.wallet },
  );
}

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
  pocket?: PocketRules;
};

/** A pocket's manager and rules. */
export type PocketRules = {
  managerKeyHash: string;
  /** The most of the asset a manager may take out per period, in its smallest unit. */
  cap: bigint;
  periodLength: number;
  periodOffset: number;
  /** The shop's pause Settings, read by the brake. */
  pauseSettings: SettingsNft;
  /** How long an unapplied pause proposal holds, past its `next_apply` (ms). */
  pendingPauseTtl: number;
};

export type PocketPlan = WalletPlan & { pocket: PocketRules };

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

/** A pocket's rules, in the order they sit in its `spenders` map. */
export function pocketRuleScripts(p: PocketPlan): { dailyCap: PlutusScript; brake: PlutusScript } {
  const wallet = walletRef(p);
  return {
    dailyCap: dailyCapScript({
      wallet,
      asset: p.asset,
      cap: p.pocket.cap,
      periodLength: p.pocket.periodLength,
      periodOffset: p.pocket.periodOffset,
      owner: ownerOf(p),
    }),
    brake: brakeScript({
      wallet,
      pauseSettings: p.pocket.pauseSettings,
      pendingPauseTtl: p.pocket.pendingPauseTtl,
      owner: ownerOf(p),
    }),
  };
}

const isPocket = (w: WalletPlan): w is PocketPlan => w.pocket !== undefined;

/** The delegated scripts the wallet's datum lists. */
export function delegatedScripts(w: WalletPlan): PlutusScript[] {
  const rules = isPocket(w) ? Object.values(pocketRuleScripts(w)) : [];
  return [...rules, depositScript(w)];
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

/** The wallet's datum when it is created. */
export function initialDatum(w: WalletPlan): WalletDatum {
  const spenders = isPocket(w)
    ? (({ dailyCap, brake }) => [
        entry(dailyCap, capStateToData(INITIAL_CAP_STATE)),
        entry(brake, BRAKE_DATA),
      ])(pocketRuleScripts(w))
    : [];
  return { spenders, depositors: [entry(depositScript(w), 0)] };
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

/** Plan the safe: a smart wallet only the owner signs for. */
export function planSafe(
  input: ShopInput,
  opts: { asset?: AssetId; floorApplyDelay: number },
): Promise<WalletPlan> {
  return plan(input, "kaja-safe", opts);
}

/**
 * Plan a manager's pocket: a smart wallet the manager or the owner signs for,
 * whose every spend runs the daily cap and the brake.
 */
export async function planPocket(
  input: ShopInput,
  opts: { asset?: AssetId; floorApplyDelay: number; rules: PocketRules },
): Promise<PocketPlan> {
  return { ...(await plan(input, "kaja-pocket", opts)), pocket: opts.rules };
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

/**
 * Launch the wallet's floor Settings and mint the wallet, registering every
 * delegated script, in one transaction. The scripts must be published first.
 */
export async function createWallet(input: ShopInput, w: WalletPlan): Promise<BuiltTx> {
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
  const datum = initialDatum(w);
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
              value: { [walletHash + walletTokenName]: 1n },
              datum: { type: "inline", data: walletDatumToData(datum) },
            })
          : part,
      ),
  ];
  return builder.build(withReferenceScripts(parts, refs), { payer: input.wallet });
}
