// The app's link to the chain, loaded only after the visitor enters: Mesh, the
// off-chain library and the deployment. Every transaction is built by the
// off-chain library's builders; nothing here assembles one by hand.
import { isKeyAddress } from "./address";
import { askFaucet } from "./faucet";
import { readSafeState } from "./safestate";
import { afterSending, isTransient, mayRebuild, submitSurely } from "./submit";
import {
  type BuiltTx,
  deserializeAddress,
  KoiosProvider,
  MeshWallet,
  output,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  tenMinutes,
  awaitReferenceScripts,
  awaitTx,
  batches,
  launchSettingsParts,
  publishParts,
  unpublished,
  blockfrostProvider,
  cancelSchedule,
  closeWallet,
  createSchedule,
  findLegacySchedules,
  findSchedules,
  type Schedule,
  createWallet,
  DAY_UTC_MINUS_3,
  claimLink,
  depositToWallet,
  linkKeyHash,
  linkScript,
  linkUtxos,
  newLinkKey,
  reclaimLink,
  sendByLink,
  findPriceUtxo,
  findSettingsUtxo,
  findWalletUtxo,
  type KajaDeployment,
  launchSettings,
  mintTusd,
  payFromPocket,
  payFromSafe,
  paySubscription,
  periodEndAt,
  planPocket,
  type PocketPlan,
  planSafe,
  pocketLinkTo,
  pocketRuleScripts,
  pricesOf,
  ProtocolSettings,
  publishWalletScripts,
  readCapState,
  readSubState,
  rulesOutdated,
  reclaimReferenceScripts,
  remainingToday,
  scriptHashOf,
  scriptStoreAddress,
  setSuppliers,
  settingsRefFor,
  type ShopInput,
  subscriptionTermsOf,
  topUpPocket,
  TUSD_MAX_MINT,
  tusdAsset,
  unitOf,
  walletAddress,
  type WalletPlan,
  walletScripts,
} from "kaja-off-chain";

import deploymentJson from "../../../deployments/preprod.json";
import { brakeState, PROPOSE_TTL_MS } from "./brake";
import type { AppShop, ManagerEntry } from "./store";

export const NETWORK = "preprod" as const;
export const deployment = deploymentJson as unknown as KajaDeployment;
export const USD = 1_000_000n;
const UNIT = unitOf(tusdAsset());
const OWNER_KEY = "kaja.demo-owner.v1";
const DRAFT_KEY = "kaja.app.draft.v1";

type Cip30 = { enable: () => Promise<TxWallet & { getNetworkId: () => Promise<number> }> };

/**
 * The chain, read and written through the site's own server when it is built
 * with VITE_CHAIN_URL (a Blockfrost-compatible pass-through that adds the
 * provider key on the server: ../../../faucet/chain.mjs); otherwise Koios,
 * from the site's own origin when it serves one.
 */
const CHAIN_URL = (import.meta.env.VITE_CHAIN_URL ?? "").trim().replace(/\/+$/, "");
const usesBlockfrost = CHAIN_URL.length > 0;

/** At most PACE_PER_MINUTE requests a minute from this page: the next one waits its turn. */
const PACE_PER_MINUTE = 100;
const paceTimes: number[] = [];
async function pace(): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (paceTimes.length > 0 && now - paceTimes[0]! > 60_000) paceTimes.shift();
    if (paceTimes.length < PACE_PER_MINUTE) {
      paceTimes.push(now);
      return;
    }
    await pause(paceTimes[0]! + 60_000 - now + 50);
  }
}

/** A random id for this page, so the site's service budgets each page on its own. */
const PAGE_SESSION = Math.random().toString(36).slice(2, 12);

function makeProvider() {
  if (usesBlockfrost) {
    // Three retries at most on a 429 (the service says when), then an error: never a silent empty answer.
    const provider = blockfrostProvider(CHAIN_URL.startsWith("/") ? `${window.location.origin}${CHAIN_URL}` : CHAIN_URL, "", { maxRetries: 3 });
    // This page's own budget at the site's service (see faucet/server.mjs), and a pace of its own below it.
    const http = (provider as unknown as { _axiosInstance?: { defaults: { headers: { common: Record<string, string> } }; interceptors: { request: { use: (f: (c: unknown) => Promise<unknown>) => void } } } })._axiosInstance;
    if (http && CHAIN_URL.startsWith("/")) http.defaults.headers.common["x-kaja-session"] = PAGE_SESSION;
    http?.interceptors.request.use(async (config) => {
      await pace();
      return config;
    });
    return provider;
  }
  return koiosProvider();
}

function koiosProvider() {
  const configured = (import.meta.env.VITE_KOIOS_URL ?? "").trim() || (import.meta.env.DEV ? "/koios/api/v1" : "");
  const provider = configured
    ? new KoiosProvider(configured.startsWith("/") ? `${window.location.origin}${configured}` : configured)
    : new KoiosProvider(NETWORK);
  // Without a token Mesh sends "Authorization: Bearer undefined", which Koios refuses.
  const http = (provider as unknown as { _axiosInstance: { defaults: { headers: Record<string, unknown> & { common?: Record<string, unknown> } } } })._axiosInstance;
  delete http.defaults.headers.Authorization;
  delete http.defaults.headers.common?.Authorization;
  return provider;
}
type Provider = ReturnType<typeof makeProvider>;


/** A recovery phrase kept in this browser, made on first use. Test network only. */
function browserWords(key: string): string[] {
  try {
    const kept = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Array.isArray(kept) && kept.length >= 12) return kept;
  } catch {
    // Unreadable storage: make a new one.
  }
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  try {
    localStorage.setItem(key, JSON.stringify(words));
  } catch {
    // Without storage the wallet lasts for this visit only.
  }
  return words;
}

/**
 * The address of a test key kept in this browser under `key` (made on first
 * use): stand-ins for a manager or a supplier while trying the app alone.
 */
export async function browserKeyAddress(key: string, accountIndex = 0): Promise<string> {
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: browserWords(key) }, accountIndex });
  await wallet.init();
  return wallet.getChangeAddress();
}

const sum = (utxos: UTxO[], unit: string) =>
  utxos.flatMap((u) => u.output.amount).filter((a) => a.unit === unit).reduce((t, a) => t + BigInt(a.quantity), 0n);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The local clock can run ahead of the chain: validity ranges start from the chain's latest block. */

/** Where an operation is: the app shows one row per operation and updates it. */
export type Step = (phase: "signing" | "waiting" | "done", tx?: string) => void;

export type ManagerStatus = { name: string; open: boolean; balance: bigint; left: bigint; cap: bigint; suppliers: string[] };
export type AppStatus = {
  safe: bigint;
  ada: bigint;
  walletUsd: bigint;
  inPockets: bigint;
  paidUntil: number;
  loaded: bigint;
  /** When the counting period ends (the subscription counts in fixed periods, not calendar months). */
  periodEnd: number;
  lotSize: bigint;
  lotPrice: bigint;
  base: bigint;
  brake: "off" | "on" | "starting" | "releasing" | "pending";
  /** The brake's proposal not applied yet, if any (when a release binds). */
  brakePending: { paused: boolean; applyAfter: number } | null;
  managers: ManagerStatus[];
  /** The safe was made by an earlier version of the scripts: this one cannot spend it. */
  outdated: boolean;
  /** The safe is not on the chain (closed, or never made). */
  missing: boolean;
};

export class KajaApp {
  readonly address: string;
  readonly keyHash: string;
  readonly kind: "wallet" | "browser";
  private constructor(
    readonly provider: Provider,
    private readonly wallet: TxWallet,
    address: string,
    kind: "wallet" | "browser",
  ) {
    this.address = address;
    this.keyHash = deserializeAddress(address).pubKeyHash;
    this.kind = kind;
  }

  /** A browser wallet extension (Lace, Eternl…) on the test network. */
  static async connectWallet(cip30: Cip30): Promise<KajaApp> {
    const wallet = await cip30.enable();
    if ((await wallet.getNetworkId()) !== 0) throw Object.assign(new Error("Wrong network"), { kajaCode: "wrongNetwork" });
    const provider = makeProvider();
    const { changeAddress } = await new TxBuilder({ network: NETWORK, provider }).readPayer(wallet);
    return new KajaApp(provider, wallet, changeAddress, "wallet");
  }

  /** A key made and kept in this browser (test network only): no extension needed. */
  static async connectBrowser(): Promise<KajaApp> {
    const provider = makeProvider();
    const words = browserWords(OWNER_KEY);
    const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
    await wallet.init();
    const app = new KajaApp(provider, wallet, await wallet.getChangeAddress(), "browser");
    app.ownerKept = JSON.stringify(words);
    return app;
  }

  private input(wallet: TxWallet = this.wallet): ShopInput {
    return { provider: this.provider, network: NETWORK, wallet };
  }

  /** A browser wallet: its words as this browser keeps them (to tell if another tab replaced them since). */
  ownerKept?: string;

  /** What the safe started with, once openShop made it (for the first row of the money list). */
  openedWith = 0n;

  /** Told when an operation also paid the subscription that was due (the app lists it). */
  onCharge: (due: bigint) => void = () => {};

  private charged(spend: { due?: bigint } | undefined, txHash: string): string {
    if (spend?.due && spend.due > 0n) this.onCharge(spend.due);
    return txHash;
  }

  /**
   * Whether the chain shows a transaction: true, false (it answered: not
   * there), or undefined when it could not be asked (a 429, a 5xx). Only a
   * real answer decides anything.
   */
  async txSeen(txHash: string): Promise<boolean | undefined> {
    try {
      return (await this.provider.fetchUTxOs(txHash)).length > 0;
    } catch (error) {
      const status = Number(/"status":\s*(\d{3})/.exec(String((error as Error)?.message ?? error))?.[1] ?? (error as { status?: number })?.status ?? 0);
      return status === 404 ? false : undefined;
    }
  }

  async balances(): Promise<{ ada: bigint; usd: bigint }> {
    // A failed read is an error: a wallet shown empty would ask the faucet for nothing.
    const utxos = await this.provider.fetchAddressUTxOs(this.address);
    return { ada: sum(utxos, "lovelace"), usd: sum(utxos, UNIT) };
  }

  /** Test funds from the site's faucet, when the wallet has less than `minAda`; waits until they arrive. */
  async fundFromFaucet(faucetUrl: string, minAda: bigint, step: Step, opts: { topup?: boolean } = {}): Promise<boolean> {
    const before = (await this.balances()).ada;
    if (before >= minAda) return false;
    step("waiting");
    const txHash = await askFaucet((url, init) => fetch(url, init), faucetUrl, this.address, !!opts.topup);
    for (let i = 0; i < 60 && (await this.balances()).ada <= before; i++) await pause(5_000);
    step("done", txHash);
    return true;
  }

  /** The site's faucet (test network): a browser wallet tops itself up from it when an operation needs ADA. */
  faucetUrl = "";
  private lock: Promise<unknown> = Promise.resolve();

  /**
   * Run one operation at a time: two operations that spend the same coins
   * would refuse each other. Before it, a wallet made in this browser asks
   * the faucet for test ADA if it has less than the operation needs; and an
   * operation the ledger refuses (a coin spent meanwhile) is built and sent
   * once more.
   */
  private exclusive<T>(needAda: bigint, task: () => Promise<T>): Promise<T> {
    const run = this.lock.then(async () => {
      if (this.faucetUrl && this.kind === "browser" && needAda > 0n) await this.fundFromFaucet(this.faucetUrl, needAda, () => {}, { topup: true }).catch(() => false);
      for (let attempt = 1; ; attempt++) {
        try {
          return await task();
        } catch (error) {
          const text = `${String((error as Error)?.message ?? error)} ${String((error as { cause?: unknown })?.cause ?? "")}`;
          if (attempt >= 2) throw error;
          // Short of test ADA in the coins it can use: a top-up, then once more.
          if (/insufficient|not enough|are missing|no ADA-only UTxO|UTxO Balance Insufficient/i.test(text) && this.faucetUrl && this.kind === "browser") {
            const have = (await this.balances()).ada;
            if (!(await this.fundFromFaucet(this.faucetUrl, have + 1n, () => {}, { topup: true }).catch(() => false))) throw error;
            continue;
          }
          if (!mayRebuild(error)) throw error;
          await pause(12_000);
        }
      }
    });
    this.lock = run.catch(() => {});
    return run;
  }

  /** Sign, submit, and wait until the chain shows it. A failed submission is checked on chain first. */
  private async send(built: BuiltTx, step: Step, opts: { signed?: boolean } = {}): Promise<string> {
    step("signing");
    // A link's claim comes signed by the link's own key.
    if (!opts.signed) await built.sign();
    // Its hash is kept before it is sent: a page closed meanwhile can check
    // it on the chain when it comes back, instead of forgetting a payment.
    step("signing", built.txHash);
    // A public provider's submission endpoint can fail on its side (its node
    // socket, a 5xx): check whether the transaction went out, and send the
    // same signed transaction again; it is never rebuilt.
    await submitSurely({
      txHash: built.txHash,
      submit: () => built.submit(),
      seen: (ms) =>
        awaitTx(this.provider, built.txHash, { skip: [scriptStoreAddress(NETWORK)], timeoutMs: ms })
          .then(() => true)
          .catch(() => false),
      pause,
    });
    // Sent: whatever fails from here on, it went out (or may have): never built again.
    await afterSending(built.txHash, async () => {
      step("waiting", built.txHash);
      await awaitTx(this.provider, built.txHash, { skip: [scriptStoreAddress(NETWORK)] });
      // An indexer can show the new outputs a moment before it drops the spent
      // ones; the next transaction must not pick one of those (the safe's, the
      // wallet's coins): wait until they are gone.
      const spent = (built.inputs ?? []) as { txHash: string; outputIndex: number; address?: string }[];
      const at = [...new Set(spent.map((i) => i.address).filter((a): a is string => !!a && a !== scriptStoreAddress(NETWORK)))].slice(0, 3);
      for (const address of at) {
        for (let tries = 0, wait = 2_000; tries < 10; tries++, wait = Math.min(wait * 2, 8_000)) {
          const listed = await this.provider.fetchAddressUTxOs(address).catch(() => []);
          if (!listed.some((u) => spent.some((i) => i.txHash === u.input.txHash && i.outputIndex === u.input.outputIndex))) break;
          await pause(wait);
        }
      }
    });
    step("done", built.txHash);
    return built.txHash;
  }

  /** A build that can meet a provider hiccup: try a few times before giving up. */
  private async retry<T>(task: () => Promise<T>, tries = 3): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await task();
      } catch (error) {
        const text = String((error as Error)?.message ?? error);
        // A provider's 429 or 5xx, in Mesh's words ("status": 429) or the HTTP client's ("status code 429").
        const transient = isTransient(text);
        if (!transient || attempt >= tries) throw error;
        await pause(4_000 * attempt);
      }
    }
  }

  // Kaja's prices change with 30 days' notice: read once every ten minutes.
  private priceCache: { utxo: UTxO; at: number } | null = null;
  private async priceUtxo(): Promise<UTxO> {
    if (this.priceCache && Date.now() - this.priceCache.at < 600_000) return this.priceCache.utxo;
    const utxo = await findPriceUtxo(this.provider, deployment.subscription.prices.USD!.settings, NETWORK);
    if (!utxo) throw new Error("Kaja's prices could not be read from the chain");
    this.priceCache = { utxo, at: Date.now() };
    return utxo;
  }

  // ------------------------------------------------------------ creating

  private async utxos() {
    return this.provider.fetchAddressUTxOs(this.address);
  }

  private async seedLeft(plan: WalletPlan) {
    return (await this.utxos()).some((u) => u.input.txHash === plan.seedUtxo.txHash && u.input.outputIndex === plan.seedUtxo.outputIndex);
  }

  /**
   * A wallet's seed is the smallest ADA-only coin, and the transactions before
   * its creation cannot spend it: set a small one aside, so the main funds
   * stay spendable.
   */
  private async ensureSeed(step: Step) {
    const small = (u: UTxO) => u.output.amount.every((a) => a.unit === "lovelace") && BigInt(u.output.amount[0]?.quantity ?? "0") <= 50_000_000n;
    if ((await this.utxos()).some(small)) return;
    const builder = new TxBuilder({ network: NETWORK, provider: this.provider });
    const built = await builder.build(
      [output({ address: this.address, value: { lovelace: 20_000_000n } }), output({ address: this.address, value: { lovelace: 20_000_000n } }), ...tenMinutes(builder, await this.tipTime())],
      { payer: this.wallet },
    );
    await this.send(built, step);
  }

  private async fresh<P extends WalletPlan>(make: () => Promise<P>, step: Step): Promise<P> {
    for (let attempt = 1; ; attempt++) {
      await this.ensureSeed(step);
      const plan = await make().catch((error: unknown) => {
        if (/no ADA-only UTxO/.test(String((error as Error)?.message)) && attempt < 6) return null;
        throw error;
      });
      if (plan && (await this.seedLeft(plan))) return plan;
      if (attempt >= 6) throw new Error("The wallet keeps offering a spent coin");
      await pause(10_000);
    }
  }

  private async build(plan: WalletPlan, step: Step, initialDeposit = 0n) {
    if (await findWalletUtxo(this.provider, plan, NETWORK)) return;
    const input = this.input();
    for (let built = await publishWalletScripts(input, plan); built; built = await publishWalletScripts(input, plan)) {
      await this.send(built, step);
    }
    await awaitReferenceScripts(this.provider, NETWORK, walletScripts(plan), plan.ownerKeyHash);
    await this.retry(async () =>
      this.send(await createWallet(input, plan, { now: await this.tipTime(), ...(initialDeposit > 0n ? { initialDeposit } : {}) }), step),
    );
  }

  /**
   * Open the business's safe: its brake (a pause flag) and the safe, with the
   * subscription's first month free. Several transactions; an interrupted
   * opening continues where it stopped.
   */
  /**
   * Whether the safe of an opening not finished here is already on the chain
   * (its creation went in): then it holds money and the opening is resumed,
   * never left behind. Unknown (a read that failed) counts as on the chain.
   */
  async unfinishedSafeOnChain(): Promise<boolean> {
    try {
      const draft = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "{}", (_k, v) => (v && typeof v === "object" && typeof v.$bigint === "string" ? BigInt(v.$bigint) : v)) as Partial<AppShop>;
      if (!draft.safe || draft.safe.ownerKeyHash !== this.keyHash) return false;
      return !!(await findWalletUtxo(this.provider, draft.safe, NETWORK));
    } catch {
      return true;
    }
  }

  async openShop(name: string, step: Step, onStage: (stage: number) => void = () => {}): Promise<AppShop> {
    // A step refused because the reads still showed coins an earlier step spent (it went in): the
    // opening continues from the chain as it is, a little later, instead of waiting for nothing.
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.openShopOnce(name, step, onStage);
      } catch (error) {
        if (!(error as { kajaStale?: boolean })?.kajaStale || attempt >= 4) throw error;
        console.warn("kaja: a step met coins already spent; continuing from the chain");
        await pause(15_000 * attempt);
      }
    }
  }

  private async openShopOnce(name: string, step: Step, onStage: (stage: number) => void): Promise<AppShop> {
    type Draft = Partial<AppShop>;
    let draft: Draft = {};
    try {
      draft = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "{}", (_k, v) => (v && typeof v === "object" && typeof v.$bigint === "string" ? BigInt(v.$bigint) : v));
    } catch {
      draft = {};
    }
    const save = () => {
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify(draft, (_k, v) => (typeof v === "bigint" ? { $bigint: v.toString() } : v)));
      } catch {
        // Without storage an interrupted opening starts again.
      }
    };
    if (draft.safe && draft.safe.ownerKeyHash !== this.keyHash) draft = {};
    if (draft.safe && !(await findWalletUtxo(this.provider, draft.safe, NETWORK)) && !(await this.seedLeft(draft.safe))) delete draft.safe;
    const prices = pricesOf(await this.priceUtxo());
    const planIt = () => planSafe(this.input(), { floorApplyDelay: 60_000, subscription: subscriptionTermsOf(deployment, "USD", prices) });
    onStage(2);

    // The fast way, for a wallet the faucet just funded: the brake and the
    // safe's scripts go out in two transactions at the same time, from
    // separate coins, and the safe is created with its first dollars in it.
    if (!draft.pause && !draft.safe) {
      const utxos = await this.utxos();
      const key = (u: UTxO) => `${u.input.txHash}#${u.input.outputIndex}`;
      const adaOnly = (u: UTxO) => u.output.amount.every((a) => a.unit === "lovelace");
      const lovelace = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
      const safe = await planIt();
      const seed = `${safe.seedUtxo.txHash}#${safe.seedUtxo.outputIndex}`;
      const small = utxos.filter((u) => adaOnly(u) && key(u) !== seed && lovelace(u) >= 15_000_000n && lovelace(u) <= 50_000_000n);
      if (small.length >= 2) {
        draft.safe = safe;
        save();
        const forBrake = new Set(small.slice(0, 2).map(key));
        const pending = batches(await unpublished(this.provider, NETWORK, walletScripts(safe), this.keyHash));
        const { parts: brakeParts, deployment: pauseDeployment } = launchSettingsParts({ network: NETWORK, applyDelay: 0 }, toMeshUtxo(small[0]!), this.address);
        const builtA = pending[0]
          ? await new TxBuilder({ network: NETWORK, provider: this.provider }).build(publishParts(pending[0], this.keyHash, NETWORK), {
              payer: this.wallet,
              canSelect: (u) => `${u.txHash}#${u.outputIndex}` !== seed && !forBrake.has(`${u.txHash}#${u.outputIndex}`),
            })
          : null;
        const builtB = await new TxBuilder({ network: NETWORK, provider: this.provider }).build(
          [brakeParts, pending[1] ? publishParts(pending[1], this.keyHash, NETWORK) : false],
          { payer: this.wallet, canSelect: (u) => forBrake.has(`${u.txHash}#${u.outputIndex}`) },
        );
        draft.pause = pauseDeployment;
        save();
        // Both finish (or fail) before anything else is tried: one failing never leaves the other running.
        const sent = await Promise.allSettled([builtA ? this.send(builtA, step) : null, this.send(builtB, step)]);
        const failed = sent.find((r): r is PromiseRejectedResult => r.status === "rejected");
        if (failed) throw failed.reason;
      }
    }
    if (!draft.pause) {
      const flag = await launchSettings({ provider: this.provider, network: NETWORK, wallet: this.wallet, applyDelay: 0 });
      await this.send(flag.built, step);
      draft.pause = flag.deployment;
      save();
    }
    draft.safe ??= await this.fresh(planIt, step);
    save();
    onStage(3);
    // The safe starts with the test dollars the wallet holds (up to 1,000).
    const usd = (await this.balances()).usd;
    await this.build(draft.safe, step, usd > 1_000n * USD ? 1_000n * USD : usd);
    // What the safe holds now (a resumed opening may have loaded it before): the first row of the money list.
    const opened = await findWalletUtxo(this.provider, draft.safe, NETWORK).catch(() => undefined);
    this.openedWith = opened ? sum([opened], UNIT) : 0n;
    try {
      localStorage.removeItem(DRAFT_KEY);
    } catch {
      // Nothing to clean.
    }
    onStage(4);
    return { version: 3, network: NETWORK, name, safe: draft.safe, pause: draft.pause, managers: [] };
  }


  /** Give a manager a pocket: a daily budget and the suppliers they may pay. */
  /** A pocket's plan: its scripts do not name the manager (only the floor's datum does). */
  private planManagerPocket(shop: AppShop, m: { managerKeyHash: string; cap: bigint; suppliers: string[] }) {
    const pauseRef = settingsRefFor(shop.pause, 0);
    return planPocket(this.input(), {
      floorApplyDelay: 60_000,
      rules: {
        managerKeyHash: m.managerKeyHash,
        suppliers: m.suppliers,
        ...pocketLinkTo(shop.safe),
        cap: m.cap,
        ...DAY_UTC_MINUS_3,
        pauseSettings: { policyId: pauseRef.policyId, tokenName: pauseRef.tokenName },
        pendingPauseTtl: 600_000,
      },
    });
  }

  /**
   * Get a pocket ready while the invitation waits: plan it and publish its
   * scripts, which do not depend on who the manager is. When the manager
   * accepts, only the transaction that creates the pocket is left.
   */
  async preparePocket(shop: AppShop, m: { cap: bigint; suppliers: string[] }): Promise<PocketPlan> {
    return this.exclusive(80_000_000n, async () => {
      const quiet: Step = () => {};
      const pocket = await this.fresh(() => this.planManagerPocket(shop, { managerKeyHash: this.keyHash, ...m }), quiet);
      const input = this.input();
      for (let built = await publishWalletScripts(input, pocket); built; built = await publishWalletScripts(input, pocket)) await this.send(built, quiet);
      return pocket;
    });
  }

  async addManager(
    shop: AppShop,
    m: { name: string; managerAddress: string; cap: bigint; suppliers: string[] },
    step: Step,
    opts: { prepared?: PocketPlan; noAda?: boolean } = {},
  ): Promise<ManagerEntry> {
    return this.exclusive(80_000_000n, async () => {
      const managerKeyHash = deserializeAddress(m.managerAddress).pubKeyHash;
      // A pocket prepared for this invitation, if its seed is still there and its terms match.
      const ready =
        opts.prepared &&
        opts.prepared.pocket.cap === m.cap &&
        JSON.stringify(opts.prepared.pocket.suppliers) === JSON.stringify(m.suppliers) &&
        (await this.seedLeft(opts.prepared))
          ? { ...opts.prepared, pocket: { ...opts.prepared.pocket, managerKeyHash } }
          : undefined;
      const pocket = ready ?? (await this.fresh(() => this.planManagerPocket(shop, { managerKeyHash, cap: m.cap, suppliers: m.suppliers }), step));
      await this.build(pocket, step);
      // The manager pays the network's fees in ADA: give them some to start.
      // The pocket is made: from here on the manager is the business's, whatever the gift of ADA does.
      if (!opts.noAda) {
        try {
          const builder = new TxBuilder({ network: NETWORK, provider: this.provider });
          const built = await builder.build(
            [output({ address: m.managerAddress, value: { lovelace: 5_000_000n } }), output({ address: m.managerAddress, value: { lovelace: 5_000_000n } }), ...tenMinutes(builder, await this.tipTime())],
            { payer: this.wallet },
          );
          await this.send(built, step);
        } catch (error) {
          console.warn("kaja: the manager's ADA did not go", String((error as Error)?.message ?? error).slice(0, 200));
        }
      }
      return { name: m.name, address: m.managerAddress, pocket };
    });
  }

  // ------------------------------------------------------------ money

  /** Test dollars into the safe: from the wallet, minting test tUSD first if it has too few. */
  async load(shop: AppShop, amount: bigint, step: Step): Promise<string> {
    return this.exclusive(10_000_000n, async () => {
      const { usd } = await this.balances();
      for (let have = usd; have < amount; have += TUSD_MAX_MINT) {
        await this.send(await mintTusd(this.input(), TUSD_MAX_MINT), step);
      }
      return this.send(await this.retry(async () => depositToWallet(this.input(), shop.safe, amount, { now: await this.tipTime() })), step);
    });
  }

  /** Pay anyone from the safe, with an optional note on the payment. */
  async payFromSafe(shop: AppShop, to: string, amount: bigint, note: string, step: Step): Promise<string> {
    return this.exclusive(5_000_000n, async () => {
      const priceUtxo = await this.priceUtxo();
      const { built, spend } = await this.retry(async () => payFromSafe(this.input(), shop.safe, { to, amount, now: await this.tipTime(), priceUtxo, note }));
      return this.charged(spend, await this.send(built, step));
    });
  }

  /** Move money from the safe into a manager's pocket; pays the subscription if anything is due. */
  async topUp(shop: AppShop, i: number, amount: bigint, step: Step): Promise<string> {
    return this.exclusive(5_000_000n, async () => {
      const priceUtxo = await this.priceUtxo();
      const { built, spend } = await this.retry(async () => topUpPocket(this.input(), shop.safe, shop.managers[i].pocket, amount, { now: await this.tipTime(), priceUtxo }));
      return this.charged(spend, await this.send(built, step));
    });
  }

  /** Pay from a manager's pocket. The owner may pay anyone, beyond the daily budget. */
  async payFromPocket(shop: AppShop, i: number, to: string, amount: bigint, note: string, step: Step): Promise<string> {
    return this.exclusive(5_000_000n, async () => {
      const [safeUtxo, pauseSettingsUtxo] = await Promise.all([
        findWalletUtxo(this.provider, shop.safe, NETWORK),
        findSettingsUtxo(this.provider, settingsRefFor(shop.pause, 0)),
      ]);
      if (!safeUtxo || !pauseSettingsUtxo) throw new Error("The safe or the brake could not be read from the chain");
      const built = await payFromPocket(this.input(), shop.managers[i].pocket, { to, amount, now: await this.tipTime(), pauseSettingsUtxo, safeUtxo, note });
      return this.send(built, step);
    });
  }

  /** Replace a manager's supplier list. */
  async setSuppliers(shop: AppShop, i: number, suppliers: string[], step: Step): Promise<ManagerEntry> {
    return this.exclusive(5_000_000n, async () => {
      const { built, plan } = await setSuppliers(this.input(), shop.managers[i].pocket, { suppliers, now: await this.tipTime() });
      await this.send(built, step);
      return { ...shop.managers[i], pocket: plan };
    });
  }

  /** Pay the subscription months ahead. */
  async payAhead(shop: AppShop, months: number, step: Step): Promise<string> {
    return this.exclusive(5_000_000n, async () => {
      const priceUtxo = await this.priceUtxo();
      const { built } = await this.retry(async () => paySubscription(this.input(), shop.safe, { now: await this.tipTime(), priceUtxo, periods: months }));
      return this.send(built, step);
    });
  }

  private brakeSettings(shop: AppShop) {
    return new ProtocolSettings({ provider: this.provider, network: NETWORK, wallet: this.wallet, deployment: shop.pause });
  }

  /** The time of the chain's latest block: never ahead of the ledger, unlike the local clock. */
  // The chain's time, read at most every 20 seconds. Not advanced by the
  // clock in between: a transaction may not start after the ledger's last
  // block (it would be refused as outside its validity until the next one).
  private tipCache: { tip: number; at: number } | null = null;
  private async tipTime(): Promise<number> {
    if (this.tipCache && Date.now() - this.tipCache.at < 20_000) return this.tipCache.tip;
    const tip = await this.readTip();
    this.tipCache = { tip, at: Date.now() };
    return tip;
  }

  private async readTip(): Promise<number> {
    try {
      if (usesBlockfrost) {
        const block = (await this.provider.get("blocks/latest")) as { time?: number };
        if (block?.time) return Number(block.time) * 1000;
      } else {
        const tip = (await this.provider.get("tip")) as { block_time?: number }[] | { block_time?: number };
        const t = Array.isArray(tip) ? tip[0]?.block_time : tip?.block_time;
        if (t) return Number(t) * 1000;
      }
    } catch {
      // Fall back to the local clock, well behind.
    }
    return Date.now() - 90_000;
  }

  /**
   * Pull or release the brake, as one operation. A proposal binds as soon as
   * it lands (a pause stops the managers at once); the operation then applies
   * it, which the brake allows once the proposal's window has passed. A
   * proposal left pending by an interrupted operation is applied first.
   */
  async setBrake(shop: AppShop, on: boolean, step: Step): Promise<void> {
    const brake = this.brakeSettings(shop);
    // Waiting for the instant happens outside the one-at-a-time lock (other
    // operations go on meanwhile); only applying takes it.
    const applyWhenReady = async (applyAfter: number, onStep: Step) => {
      const deadline = Date.now() + 10 * 60_000;
      for (;;) {
        // Applied meanwhile (by the background apply of a pull, or elsewhere): nothing left to do.
        // A read the provider refuses (busy) is tried again later, not the end of the operation.
        let current: Awaited<ReturnType<typeof brake.read>>;
        try {
          current = await brake.read();
        } catch (error) {
          if (!isTransient(String((error as Error)?.message ?? error)) || Date.now() > deadline) throw error;
          await pause(10_000);
          continue;
        }
        if (!current.pending || current.pending.applyAfter !== applyAfter) return;
        const t = await this.tipTime().catch(() => 0);
        // A little after the instant, so the node's clock has passed it too.
        if (t >= applyAfter + 20_000) {
          try {
            await this.exclusive(0n, async () => {
              const again = await this.retry(() => brake.read(), 5);
              if (!again.pending || again.pending.applyAfter !== applyAfter) return;
              await this.send(await brake.apply(await this.tipTime()), onStep);
            });
            return;
          } catch (error) {
            if (Date.now() > deadline) throw error;
          }
        } else if (Date.now() > deadline) {
          throw new Error("The brake's proposal could not be applied in time");
        }
        await pause(10_000);
      }
    };
    let state = await this.retry(() => brake.read(), 5);
    if (state.pending) {
      await applyWhenReady(state.pending.applyAfter, step);
      for (let n = 0; n < 20 && (state = await this.retry(() => brake.read(), 5)).pending; n++) await pause(5_000);
    }
    if (state.paused === on) return;
    const proposed = await this.exclusive(5_000_000n, async () => {
      const p = await brake.proposePaused(on, await this.tipTime(), PROPOSE_TTL_MS);
      await this.send(p.built, step);
      return p;
    });
    // A proposed pause stops the managers as soon as it lands: it is applied
    // in the background. A release holds only once applied: it is waited for.
    if (on) {
      void applyWhenReady(proposed.applyAfter, () => {}).catch((e) => console.warn("kaja: brake apply", String((e as Error)?.message ?? e).slice(0, 200)));
      return;
    }
    await applyWhenReady(proposed.applyAfter, step);
  }


  /** Close a manager's pocket: everything in it comes back, and the ADA of its rules. */
  async closePocket(shop: AppShop, i: number, step: Step): Promise<void> {
    return this.exclusive(5_000_000n, async () => {
      const pocket = shop.managers[i].pocket;
      await this.send(await closeWallet(this.input(), pocket), step);
      for (let n = 0; n < 40 && (await findWalletUtxo(this.provider, pocket, NETWORK)); n++) await pause(3_000);
      const reclaim = await reclaimReferenceScripts(this.input(), pocket);
      if (reclaim) await this.send(reclaim, step);
    });
  }

  /** The address of an ADA Handle ($name), or null when there is none. */
  async resolveHandle(handle: string): Promise<string | null> {
    try {
      const address = await this.provider.fetchHandleAddress(handle.replace(/^\$/, "").toLowerCase());
      // Only a person's (a key's) address on the test network.
      return address && isKeyAddress(address) ? address : null;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------ the schedule

  /** The owner's scheduled payments, soonest first. */
  /** A transaction's network fee, in lovelace, when the provider says (null otherwise). */
  async txFee(txHash: string): Promise<bigint | null> {
    if (!usesBlockfrost) return null;
    try {
      const tx = (await this.provider.get(`txs/${txHash}`)) as { fees?: string };
      return tx?.fees ? BigInt(tx.fees) : null;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------ paying by link

  /** Send money from the safe to a new link. The key is the link's secret: it travels in the link only. */
  async newLink(): Promise<{ key: string; linkHash: string }> {
    const key = newLinkKey();
    return { key, linkHash: await linkKeyHash(key, NETWORK) };
  }

  async sendByLink(shop: AppShop, linkHash: string, amount: bigint, note: string, step: Step): Promise<string> {
    return this.exclusive(10_000_000n, async () => {
      const priceUtxo = await this.priceUtxo();
      const { built, spend } = await this.retry(async () => sendByLink(this.input(), shop.safe, { linkHash, amount, now: await this.tipTime(), priceUtxo, note }));
      return this.charged(spend, await this.send(built, step));
    });
  }

  /** What still waits at one of this owner's links: its amount, or null once it was received or taken back. */
  async linkWaiting(linkHash: string): Promise<bigint | null> {
    const utxos = await linkUtxos(this.provider, linkScript(linkHash, this.keyHash), NETWORK);
    return utxos.length === 0 ? null : sum(utxos, UNIT);
  }

  /** Take a link's money back into the safe: the link stops working. */
  async reclaimLink(shop: AppShop, linkHash: string, step: Step): Promise<string> {
    return this.exclusive(5_000_000n, async () => {
      return this.send(await this.retry(async () => reclaimLink(this.input(), shop.safe, linkHash, await this.tipTime())), step);
    });
  }

  /** What a link holds, read before entering: its amount, or null if it was already received or taken back. */
  static async linkOffer(key: string, ownerKeyHash: string): Promise<bigint | null> {
    const utxos = await linkUtxos(makeProvider(), linkScript(await linkKeyHash(key, NETWORK), ownerKeyHash), NETWORK);
    return utxos.length === 0 ? null : sum(utxos, UNIT);
  }

  /** Receive a link into this wallet. Its fee comes out of the link itself. */
  async claimLink(key: string, ownerKeyHash: string, step: Step): Promise<string> {
    const built = await this.retry(async () => claimLink({ provider: this.provider, network: NETWORK }, key, ownerKeyHash, this.address, await this.tipTime()));
    return this.send(built, step, { signed: true });
  }

  private legacyCache: Promise<{ utxo: UTxO; schedule: Schedule }[]> | null = null;

  /** The owner's scheduled payments, soonest first; those at an earlier version of the script (not executed any more) say so. */
  async schedules(): Promise<{ utxo: UTxO; schedule: Schedule; legacy?: boolean }[]> {
    // Earlier versions' schedules only change when the owner cancels one: read once per visit (and after a cancel).
    // A failed read is not kept (read again next time) and not "none": it is an error, and the last list read stays.
    this.legacyCache ??= findLegacySchedules(this.provider, NETWORK, this.address).catch((error: unknown) => {
      this.legacyCache = null;
      throw error;
    });
    const [mine, old] = await Promise.all([findSchedules(this.provider, NETWORK, this.address), this.legacyCache]);
    return [...mine, ...old.map((x) => ({ ...x, legacy: true }))].sort((a, b) => a.schedule.due - b.schedule.due);
  }

  /** Set up a payment that makes itself: `count` installments, from the safe. */
  async schedulePayment(
    shop: AppShop,
    p: { beneficiary: string; amount: bigint; firstDue: number; every: number; count: number; note: string },
    step: Step,
  ): Promise<string> {
    return this.exclusive(30_000_000n, async () => {
      const priceUtxo = await this.priceUtxo();
      const { built, spend } = await this.retry(async () => createSchedule(this.input(), shop.safe, { ...p, now: await this.tipTime(), priceUtxo }));
      return this.charged(spend, await this.send(built, step));
    });
  }

  /** Cancel a scheduled payment: what is left of it comes back to the owner's wallet. */
  async cancelScheduled(utxo: UTxO, step: Step): Promise<string> {
    return this.exclusive(5_000_000n, async () => {
      try {
        return await this.send(await cancelSchedule(this.input(), utxo, await this.tipTime()), step);
      } finally {
        // Read again after it went (or not): earlier versions' schedules may have changed.
        this.legacyCache = null;
      }
    });
  }

  // ------------------------------------------------------------ reading

  async status(shop: AppShop): Promise<AppStatus> {
    // The chain's clock, not the phone's: the day's limit renews at the chain's midnight.
    const chainNow = await this.tipTime().catch(() => Date.now());
    const [safeUtxo, brake, priceUtxo, wallet] = await Promise.all([
      findWalletUtxo(this.provider, shop.safe, NETWORK),
      // A provider's failure keeps the last status (it throws); the brake's Settings missing reads as no brake.
      this.brakeSettings(shop).read().catch((error) => {
        if (isTransient(String((error as Error)?.message ?? error))) throw error;
        return null;
      }),
      this.priceUtxo().catch(() => null),
      this.balances(),
    ]);
    const managers = await Promise.all(
      shop.managers.map(async (m) => {
        const utxo = await findWalletUtxo(this.provider, m.pocket, NETWORK); // A failed read is an error (the last status stays), never a closed pocket.
        return {
          name: m.name,
          open: utxo !== undefined,
          balance: utxo ? sum([utxo], UNIT) : 0n,
          left: utxo ? remainingToday(readCapState(utxo, m.pocket), m.pocket, chainNow) : 0n,
          cap: m.pocket.pocket.cap,
          suppliers: m.pocket.pocket.suppliers,
        };
      }),
    );
    // A safe of an earlier version may hold no state this version reads: it
    // is said outdated (with the way to open a new one), not a failed read.
    const { outdated, sub } = safeUtxo ? readSafeState(() => rulesOutdated(shop.safe, safeUtxo), () => readSubState(safeUtxo, shop.safe)) : { outdated: false, sub: null };
    const period = periodEndAt(Date.now(), shop.safe.subscription.periodLength, shop.safe.subscription.periodOffset);
    const prices = priceUtxo ? pricesOf(priceUtxo) : { base: 0n, lotSize: 1n, lotPrice: 0n };
    const pending = brake?.pending ?? null;
    return {
      safe: safeUtxo ? sum([safeUtxo], UNIT) : 0n,
      ada: wallet.ada,
      walletUsd: wallet.usd,
      inPockets: managers.reduce((t, m) => t + m.balance, 0n),
      paidUntil: sub?.paidUntil ?? 0,
      loaded: sub && sub.periodEnd === period ? sub.loaded : 0n,
      periodEnd: period,
      lotSize: prices.lotSize,
      lotPrice: prices.lotPrice,
      base: prices.base,
      brake: brakeState(brake, Date.now()),
      brakePending: brake?.pending ?? null,
      managers,
      outdated,
      missing: !safeUtxo,
    };
  }

  /** The rules of a manager's pocket by script hash, so a refusal can name its rule. */
  ruleHashes(shop: AppShop): Record<string, string> {
    return Object.fromEntries(
      shop.managers.flatMap((m) => Object.entries(pocketRuleScripts(m.pocket)).map(([name, script]) => [scriptHashOf(script), name])),
    );
  }

  safeAddress(shop: AppShop): string {
    return walletAddress(shop.safe, NETWORK);
  }

  /** A pocket's address, to see on the explorer everything paid from it. */
  pocketAddress(shop: AppShop, i: number): string {
    return walletAddress(shop.managers[i]!.pocket, NETWORK);
  }
}
