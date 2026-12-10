// Everything that touches the chain, loaded only when a visitor connects a
// wallet: Mesh, the off-chain library and the deployment. The page around it
// stays light. No transaction is built here by hand: these are calls to the
// off-chain library's builders.
import { type BuiltTx, deserializeAddress, KoiosProvider, MeshWallet, output, TxBuilder, type TxWallet, type UTxO } from "@meshsdk/core";
import {
  awaitReferenceScripts,
  awaitTx,
  blockfrostProvider,
  closeWallet,
  createWallet,
  DAY_UTC_MINUS_3,
  depositToWallet,
  findPriceUtxo,
  findSettingsUtxo,
  findWalletUtxo,
  type KajaDeployment,
  launchSettings,
  mintTusd,
  payFromPocket,
  type PocketPlan,
  planPocket,
  planSafe,
  pocketLinkTo,
  periodEndAt,
  pocketRuleScripts,
  pricesOf,
  ProtocolSettings,
  publishWalletScripts,
  readCapState,
  readSubState,
  reclaimReferenceScripts,
  remainingToday,
  scriptHashOf,
  scriptStoreAddress,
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

import deploymentJson from "../../deployments/preprod.json";
import { loadDraft, saveDraft, type ShopFile } from "./shopFile";

export const NETWORK = "preprod" as const;
export const deployment = deploymentJson as KajaDeployment;
const TUSD = 1_000_000n;
const TUSD_UNIT = unitOf(tusdAsset());
const MANAGER_KEY = "kaja.demo-manager.v1";
const OWNER_KEY = "kaja.demo-owner.v1";

/** A recovery phrase kept in this browser under `key`, made on first use. Test network only. */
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

/** Whether this browser already has a throwaway owner wallet. */
export function hasBrowserOwner(): boolean {
  try {
    return localStorage.getItem(OWNER_KEY) !== null;
  } catch {
    return false;
  }
}

/** What a step is doing: `what` is an operation's English label (the page translates it). */
export type Progress = (line: { what: string; phase: "approve" | "checking" | "waiting" | "done"; tx?: string }) => void;

/** The site's faucet for "try without a wallet": set at build time, or none. */
export const FAUCET_URL = (import.meta.env.VITE_FAUCET_URL ?? "").trim();
type Provider = ReturnType<typeof makeProvider>;
type Cip30 = { enable: () => Promise<TxWallet & { getNetworkId: () => Promise<number> }> };

/** Koios without a key; a Blockfrost project id (it starts with the network) or a Demeter key otherwise. */
function makeProvider(key: string) {
  const id = key.trim();
  if (id.startsWith(NETWORK)) return blockfrostProvider(`https://cardano-${NETWORK}.blockfrost.io/api/v0`, id);
  if (id) return blockfrostProvider(`https://cardano-${NETWORK}.blockfrost-m1.dmtr.host/api/v0`, id);
  const koios = koiosUrl();
  return koios ? koiosAt(koios) : new KoiosProvider(NETWORK);
}

/**
 * Koios at a URL: VITE_KOIOS_URL, absolute or same-origin ("/koios/api/v1"),
 * or the dev server's own proxy. Null for the public endpoint.
 */
function koiosUrl(): string | null {
  const configured = (import.meta.env.VITE_KOIOS_URL ?? "").trim() || (import.meta.env.DEV ? "/koios/api/v1" : "");
  if (!configured) return null;
  return configured.startsWith("/") ? `${window.location.origin}${configured}` : configured;
}

/**
 * Mesh's KoiosProvider, given a URL and no token, sends "Authorization:
 * Bearer undefined", which Koios answers with 403. Koios needs no token.
 */
function koiosAt(url: string): KoiosProvider {
  const provider = new KoiosProvider(url);
  const http = (provider as unknown as { _axiosInstance: { defaults: { headers: Record<string, unknown> & { common?: Record<string, unknown> } } } })._axiosInstance;
  delete http.defaults.headers.Authorization;
  delete http.defaults.headers.common?.Authorization;
  return provider;
}

const sum = (utxos: UTxO[], unit: string) =>
  utxos.flatMap((u) => u.output.amount).filter((a) => a.unit === unit).reduce((t, a) => t + BigInt(a.quantity), 0n);

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** "Now" for a validity range: behind the local clock, so it never starts ahead of the chain. */
const now = () => Date.now() - 30_000;

export type ShopStatus = {
  safeTusd: bigint;
  pocketTusd: bigint;
  pocketOpen: boolean;
  leftToday: bigint;
  cap: bigint;
  /** The subscription: paid until (POSIX ms), and what the safe loaded into pockets this month. */
  paidUntil: number;
  loaded: bigint;
  brake: "running" | "proposed" | "paused" | "release proposed";
  applyAfter?: number;
  safeAddress: string;
  pocketAddress: string;
};

export class Kaja {
  readonly provider: Provider;
  readonly address: string;
  readonly keyHash: string;
  private readonly wallet: TxWallet;
  private manager?: MeshWallet;

  private constructor(provider: Provider, wallet: TxWallet, address: string) {
    this.provider = provider;
    this.wallet = wallet;
    this.address = address;
    this.keyHash = deserializeAddress(address).pubKeyHash;
  }

  /** Connect a CIP-30 wallet; refuses one that is not on a test network. */
  static async connect(cip30: Cip30, providerKey: string): Promise<Kaja> {
    const wallet = await cip30.enable();
    if ((await wallet.getNetworkId()) !== 0) throw Object.assign(new Error("Wrong network"), { kajaCode: "wrongNetwork" });
    const provider = makeProvider(providerKey);
    const { changeAddress } = await new TxBuilder({ network: NETWORK, provider }).readPayer(wallet);
    return new Kaja(provider, wallet, changeAddress);
  }

  /**
   * "Try without a wallet": the owner is a throwaway key made and kept in this
   * browser, for the test network only (phones have no wallet that connects
   * to a website).
   */
  static async connectBrowserWallet(providerKey: string): Promise<Kaja> {
    const provider = makeProvider(providerKey);
    const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words: browserWords(OWNER_KEY) } });
    await wallet.init();
    return new Kaja(provider, wallet, await wallet.getChangeAddress());
  }

  /**
   * Ask the site's faucet for test ADA, and wait until it arrives. The
   * faucet's own refusals (how often, how much) come back as the error.
   */
  async fundFromFaucet(faucetUrl: string, progress: Progress): Promise<void> {
    const what = "Get test ADA from the faucet";
    progress({ what, phase: "checking" });
    const before = (await this.balances()).ada;
    const response = await fetch(faucetUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: this.address }),
    });
    const body = (await response.json().catch(() => ({}))) as { txHash?: string; error?: string };
    if (!response.ok || !body.txHash) throw Object.assign(new Error(body.error ?? `HTTP ${response.status}`), { kajaCode: "faucet", status: response.status });
    progress({ what, phase: "waiting", tx: body.txHash });
    for (let i = 0; i < 60 && (await this.balances()).ada <= before; i++) await pause(5_000);
    progress({ what, phase: "done", tx: body.txHash });
  }

  private input(wallet: TxWallet = this.wallet): ShopInput {
    return { provider: this.provider, network: NETWORK, wallet };
  }

  async balances(address = this.address): Promise<{ ada: bigint; tusd: bigint }> {
    const utxos = await this.provider.fetchAddressUTxOs(address).catch(() => []);
    return { ada: sum(utxos, "lovelace"), tusd: sum(utxos, TUSD_UNIT) };
  }

  /** Sign (in the connected wallet, or with the demo manager's key), submit, and wait for the chain. */
  private async send(what: string, built: BuiltTx, progress: Progress): Promise<string> {
    progress({ what, phase: "approve" });
    await built.sign();
    try {
      await built.submit();
    } catch (error) {
      // A submission can fail on the way back after the node took it.
      progress({ what, phase: "checking" });
      try {
        await awaitTx(this.provider, built.txHash, { skip: [scriptStoreAddress(NETWORK)], timeoutMs: 120_000 });
      } catch {
        throw error;
      }
    }
    progress({ what, phase: "waiting", tx: built.txHash });
    await awaitTx(this.provider, built.txHash, { skip: [scriptStoreAddress(NETWORK)] });
    progress({ what, phase: "done", tx: built.txHash });
    return built.txHash;
  }

  // ------------------------------------------------------------ demo manager

  /**
   * The tour's manager: a key made in this browser, for the test network
   * only, so one visitor can play the owner and the manager. Its supplier is
   * another address of the same key.
   */
  async demoManager(): Promise<{ wallet: MeshWallet; address: string; supplier: string }> {
    const words = browserWords(MANAGER_KEY);
    const make = async (accountIndex: number) => {
      const w = new MeshWallet({ networkId: 0, fetcher: this.provider, submitter: this.provider, key: { type: "mnemonic", words: words! }, accountIndex });
      await w.init();
      return w;
    };
    this.manager ??= await make(0);
    return { wallet: this.manager, address: await this.manager.getChangeAddress(), supplier: await (await make(1)).getChangeAddress() };
  }

  // ------------------------------------------------------------ the tour

  async getTusd(progress: Progress): Promise<void> {
    await this.send("Get 1,000 tUSD", await mintTusd(this.input(), TUSD_MAX_MINT), progress);
  }

  /**
   * Create a shop: the brake, the safe, a pocket for the demo manager (50 tUSD
   * a day, one supplier), and a first deposit. Many transactions: what is
   * done is remembered, so an interrupted creation continues where it stopped.
   */
  async createShop(progress: Progress, opts: { cap: bigint; deposit: bigint }): Promise<ShopFile> {
    const input = this.input();
    const { address: managerAddress, supplier } = await this.demoManager();
    const utxos = () => this.provider.fetchAddressUTxOs(this.address);
    const seedLeft = async (plan: WalletPlan) =>
      (await utxos()).some((u) => u.input.txHash === plan.seedUtxo.txHash && u.input.outputIndex === plan.seedUtxo.outputIndex);
    const ensureSeed = async () => {
      // The seed is the smallest ADA-only coin, and the transactions before the
      // wallet's creation cannot spend it: it must be a small one, not the
      // wallet's main funds.
      const small = (u: UTxO) =>
        u.output.amount.every((a) => a.unit === "lovelace") && BigInt(u.output.amount[0]?.quantity ?? "0") <= 50_000_000n;
      if ((await utxos()).some(small)) return;
      const built = await new TxBuilder({ network: NETWORK, provider: this.provider }).build(
        [output({ address: this.address, value: { lovelace: 20_000_000n } }), output({ address: this.address, value: { lovelace: 20_000_000n } })],
        { payer: this.wallet },
      );
      await this.send("Set aside 40 tADA for the new wallets", built, progress);
    };
    // A wallet can still list a UTxO its last transaction spent: a plan must
    // start from a seed the chain still has.
    const fresh = async <P extends WalletPlan>(make: () => Promise<P>): Promise<P> => {
      for (let attempt = 1; ; attempt++) {
        await ensureSeed();
        // Right after the coin was set aside the wallet may not list it yet.
        const plan = await make().catch((error: unknown) => {
          if (/no ADA-only UTxO/.test(String((error as Error)?.message)) && attempt < 6) return null;
          throw error;
        });
        if (plan && (await seedLeft(plan))) return plan;
        if (attempt >= 6) throw new Error("The wallet keeps offering a spent coin. Wait a minute and continue.");
        await pause(10_000);
      }
    };
    const build = async (name: string, plan: WalletPlan) => {
      if (await findWalletUtxo(this.provider, plan, NETWORK)) return;
      for (let built = await publishWalletScripts(input, plan); built; built = await publishWalletScripts(input, plan)) {
        await this.send(`Publish the ${name}'s rules`, built, progress);
      }
      await awaitReferenceScripts(this.provider, NETWORK, walletScripts(plan), plan.ownerKeyHash);
      await this.send(`Create the ${name}`, await createWallet(input, plan, { now: now() }), progress);
    };

    const draft: Partial<ShopFile> = loadDraft() ?? {};
    for (const key of ["safe", "pocket"] as const) {
      const plan = draft[key];
      if (plan && !(await findWalletUtxo(this.provider, plan, NETWORK)) && !(await seedLeft(plan))) delete draft[key];
    }
    if (!draft.pause) {
      const pauseFlag = await launchSettings({ provider: this.provider, network: NETWORK, wallet: this.wallet, applyDelay: 0 });
      await this.send("Create the shop's brake", pauseFlag.built, progress);
      draft.pause = pauseFlag.deployment;
      saveDraft(draft);
    }
    const pauseRef = settingsRefFor(draft.pause, 0);
    const prices = await this.priceUtxo();
    draft.safe ??= await fresh(() =>
      planSafe(input, { floorApplyDelay: 60_000, subscription: subscriptionTermsOf(deployment, "USD", pricesOf(prices)) }),
    );
    saveDraft(draft);
    await build("safe", draft.safe);
    draft.pocket ??= await fresh(() =>
      planPocket(input, {
        floorApplyDelay: 60_000,
        rules: {
          managerKeyHash: deserializeAddress(managerAddress).pubKeyHash,
          suppliers: [supplier],
          ...pocketLinkTo(draft.safe!),
          cap: opts.cap,
          ...DAY_UTC_MINUS_3,
          pauseSettings: { policyId: pauseRef.policyId, tokenName: pauseRef.tokenName },
          pendingPauseTtl: 600_000,
        },
      }),
    );
    saveDraft(draft);
    await build("pocket", draft.pocket);
    if (!draft.deposited) {
      await this.send("Put tUSD in the safe", await depositToWallet(input, draft.safe, opts.deposit), progress);
      draft.deposited = true;
      saveDraft(draft);
    }
    const shop: ShopFile = { version: 2, network: NETWORK, safe: draft.safe, pocket: draft.pocket, pause: draft.pause };
    saveDraft(null);
    return shop;
  }

  /** The protocol's dollar prices, which every spend of the safe reads. */
  private async priceUtxo(): Promise<UTxO> {
    const utxo = await findPriceUtxo(this.provider, deployment.subscription.prices.USD!.settings, NETWORK);
    if (!utxo) throw new Error("Kaja's prices could not be read from the chain. Try again.");
    return utxo;
  }

  /**
   * Move tUSD from the safe into the pocket (one transaction; it also pays
   * the subscription if anything is due), and give the demo manager tADA for fees.
   */
  async fundPocket(shop: ShopFile, amount: bigint, progress: Progress): Promise<void> {
    const { built } = await topUpPocket(this.input(), shop.safe, shop.pocket, amount, { now: now(), priceUtxo: await this.priceUtxo() });
    await this.send("Top up the pocket from the safe", built, progress);
    const { address } = await this.demoManager();
    if ((await this.balances(address)).ada < 8_000_000n) {
      const built = await new TxBuilder({ network: NETWORK, provider: this.provider }).build(
        [output({ address, value: { lovelace: 5_000_000n } }), output({ address, value: { lovelace: 5_000_000n } })],
        { payer: this.wallet },
      );
      await this.send("Give the manager 10 tADA for network fees", built, progress);
    }
  }

  /**
   * Pay from the pocket. As the manager (the demo manager's key, or the
   * connected wallet when it is the shop's manager) or as the owner. The
   * library's own checks are off: whatever the chain's rules refuse, the
   * visitor sees refused by the rule itself.
   */
  async pay(shop: ShopFile, as: "manager" | "owner", amount: bigint, progress: Progress, to?: string): Promise<void> {
    const signer =
      as === "owner" || this.keyHash === shop.pocket.pocket.managerKeyHash ? this.wallet : (await this.demoManager()).wallet;
    const [safeUtxo, pauseSettingsUtxo] = await Promise.all([
      findWalletUtxo(this.provider, shop.safe, NETWORK),
      findSettingsUtxo(this.provider, settingsRefFor(shop.pause, 0)),
    ]);
    if (!safeUtxo || !pauseSettingsUtxo) throw new Error("The safe or the brake could not be read from the chain. Try again.");
    const built = await payFromPocket(this.input(signer), shop.pocket, {
      to: to ?? shop.pocket.pocket.suppliers[0],
      amount,
      now: now(),
      pauseSettingsUtxo,
      safeUtxo,
      checkCap: false,
      checkSupplier: false,
      checkSubscription: false,
    });
    await this.send(as === "owner" ? "Owner pays" : "Manager pays", built, progress);
  }

  private brake(shop: ShopFile) {
    return new ProtocolSettings({ provider: this.provider, network: NETWORK, wallet: this.wallet, deployment: shop.pause });
  }

  async pullBrake(shop: ShopFile, progress: Progress): Promise<void> {
    await this.send("Pull the brake", (await this.brake(shop).proposePaused(true, now())).built, progress);
  }

  async proposeRelease(shop: ShopFile, progress: Progress): Promise<void> {
    await this.send("Propose the release", (await this.brake(shop).proposePaused(false, now())).built, progress);
  }

  async applyPending(shop: ShopFile, progress: Progress): Promise<void> {
    await this.send("Apply", await this.brake(shop).apply(now()), progress);
  }

  async closePocket(shop: ShopFile, progress: Progress): Promise<void> {
    await this.send("Close the pocket", await closeWallet(this.input(), shop.pocket), progress);
    for (let i = 0; i < 40 && (await findWalletUtxo(this.provider, shop.pocket, NETWORK)); i++) await pause(3_000);
    const reclaim = await reclaimReferenceScripts(this.input(), shop.pocket);
    if (reclaim) await this.send("Take back the ADA of the pocket's rules", reclaim, progress);
  }

  async status(shop: ShopFile): Promise<ShopStatus> {
    const [pocketUtxo, safeUtxo, brake] = await Promise.all([
      findWalletUtxo(this.provider, shop.pocket, NETWORK),
      findWalletUtxo(this.provider, shop.safe, NETWORK),
      this.brake(shop).read().catch(() => null),
    ]);
    const pending = brake?.pending ?? null;
    return {
      safeTusd: safeUtxo ? sum([safeUtxo], TUSD_UNIT) : 0n,
      pocketTusd: pocketUtxo ? sum([pocketUtxo], TUSD_UNIT) : 0n,
      pocketOpen: pocketUtxo !== undefined,
      leftToday: pocketUtxo ? remainingToday(readCapState(pocketUtxo, shop.pocket), shop.pocket, Date.now()) : 0n,
      cap: shop.pocket.pocket.cap,
      ...(safeUtxo ? subscriptionStatus(readSubState(safeUtxo, shop.safe), shop) : { paidUntil: 0, loaded: 0n }),
      brake: brake?.paused
        ? pending && !pending.paused ? "release proposed" : "paused"
        : pending?.paused ? "proposed" : "running",
      applyAfter: pending?.applyAfter,
      safeAddress: walletAddress(shop.safe, NETWORK),
      pocketAddress: walletAddress(shop.pocket, NETWORK),
    };
  }

  /** The pocket's rules by script hash, so a refusal can name the rule. */
  // (`gate` is the subscription's rule on the pocket.)
  ruleHashes(pocket: PocketPlan): Record<string, string> {
    return Object.fromEntries(Object.entries(pocketRuleScripts(pocket)).map(([name, script]) => [name, scriptHashOf(script)]));
  }
}

/** What the shop card shows of the subscription: the month's count resets with a new volume period. */
function subscriptionStatus(state: ReturnType<typeof readSubState>, shop: ShopFile) {
  const current = periodEndAt(Date.now(), shop.safe.subscription.periodLength, shop.safe.subscription.periodOffset);
  return { paidUntil: state.paidUntil, loaded: state.periodEnd === current ? state.loaded : 0n };
}

export { TUSD };
