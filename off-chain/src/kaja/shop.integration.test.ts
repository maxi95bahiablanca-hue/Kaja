// Kaja on a Yaci devnet, end to end. First a shop: the protocol's prices, the
// shop's safe and a manager's pocket with all its rules, a top-up from the
// safe, the manager paying within the rules and being refused outside them (by
// the library first, then by the chain), the brake, the owner editing the
// suppliers, closing the pocket and taking back the ADA of its reference
// scripts. Then the subscription, with a "month" of a few minutes: a top-up
// that crosses a lot pays it, a pocket cannot be loaded from outside the safe,
// the manager is stopped after the grace period, and a top-up reactivates it.
// Scheduled payments, and paying by link. Runs only when a devnet is up (INDEXER_URL) and the
// blueprint was built, like the gift-card test next to it;
// CARDANO_INIT_REQUIRE_DEVNET turns that skip into a failure.
import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, deserializeAddress, MeshWallet, spend, TxBuilder, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { findSettingsUtxo, hasBundledBlueprint } from "../contract.js";
import { resolveNetwork, waitForTx } from "../node.js";
import { chainTime, launchSettings, ProtocolSettings, settingsRefFor } from "../settings.js";
import {
  CapExceededError,
  closeWallet,
  depositToWallet,
  findWalletUtxo,
  NotASupplierError,
  payFromPocket,
  payFromSafe,
  paySubscription,
  ProtocolAddressError,
  readCapState,
  readSubState,
  readSupplierCount,
  reclaimReferenceScripts,
  rulesOutdated,
  setSuppliers,
  SubscriptionLapsedError,
  topUpPocket,
} from "./pocket.js";
import {
  findPriceUtxo,
  GRACE_MS,
  KAJA_USD_CEILINGS,
  KAJA_USD_PRICES,
  launchPrices,
  MONTH_MS,
  priceSettingsNft,
} from "./protocol.js";
import { findReferenceScripts } from "./references.js";
import { cancelSchedule, createSchedule, executeSchedule, findSchedules, scheduledPaymentScript } from "./schedule.js";
import { claimLink, LinkGoneError, linkKeyHash, linkScript, linkUtxos, newLinkKey, reclaimLink, sendByLink } from "./link.js";
import {
  DAY_UTC_MINUS_3,
  periodEndAt,
  type Prices,
  scriptHashOf,
  type SubscriptionTerms,
  TUSD_MAX_MINT,
  tusdAsset,
  unitOf,
} from "./scripts.js";
import {
  createWallet,
  depositFromSafe,
  mintTusd,
  paymentKeyHash,
  type PocketPlan,
  pocketLinkTo,
  planPocket,
  planSafe,
  pocketRuleFor,
  type PocketRuleName,
  publishWalletScripts,
  type SafePlan,
  type ShopInput,
  type WalletPlan,
  walletScripts,
} from "./shop.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const TUSD = 1_000_000n;

/** Notice before a price change, on the devnet. */
const DEVNET_NOTICE_MS = 60_000;

/** Validity window of payments on the devnet, whose short epochs limit how far ahead it looks. */
const DEVNET_TTL_MS = 120_000;

/** Validity window of a pause or release proposal on the devnet (one-second blocks). */
const DEVNET_PROPOSE_TTL_MS = 20_000;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 60): Promise<T> {
  for (let i = 0; i < tries; i++) {
    const value = await fn();
    if (ok(value)) return value;
    await wait(1000);
  }
  throw new Error("timed out waiting for the devnet");
}

function brewWallet(provider: YaciProvider): MeshWallet {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  return new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
}

/**
 * Yaci's faucet refuses a topup while its own previous transaction is still
 * in flight ("Topup failed"), for instance right after the devnet's own
 * readiness probe. Try again for a while.
 */
async function topup(provider: YaciProvider, address: string, ada: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await provider.addressTopup(address, ada);
      return;
    } catch (error) {
      if (attempt >= 20) throw error;
      await wait(2000);
    }
  }
}

/**
 * A new wallet with `ada` from the faucet, plus 10 ADA as collateral. Take
 * only what the test needs: the gift-card test after this one asks the same
 * faucet for 20,000 ADA.
 */
async function fundedWallet(
  provider: YaciProvider,
  ada: string,
): Promise<{ wallet: MeshWallet; address: string; keyHash: string }> {
  const wallet = brewWallet(provider);
  await wallet.init();
  const address = await wallet.getChangeAddress();
  // Yaci's topup amount is in ADA. A small UTxO serves as collateral.
  await topup(provider, address, "10");
  await topup(provider, address, ada);
  await poll(() => provider.fetchAddressUTxOs(address), (utxos) => utxos.length >= 2);
  return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
}

/** Wait until the chain's time (its latest block) is past `time`. */
async function untilChainTime(provider: YaciProvider, time: number): Promise<void> {
  const ahead = Math.max(0, time - (await chainTime(provider)));
  await poll(() => chainTime(provider), (now) => now > time, Math.ceil(ahead / 1000) + 120);
}

async function submit(provider: YaciProvider, built: BuiltTx): Promise<string> {
  await built.sign();
  await built.submit().catch((error: Error & { cause?: unknown; details?: unknown }) => {
    // The ledger's own words are in the cause; Mesh's message alone does not say why.
    console.error(String(error.cause ?? ""), JSON.stringify(error.details ?? {}).slice(0, 2000));
    throw error;
  });
  await waitForTx(provider, built.txHash);
  return built.txHash;
}

/** Submit a transaction that is already signed (a link's claim, signed by the link's key). */
async function submitSigned(provider: YaciProvider, built: BuiltTx): Promise<string> {
  await built.submit().catch((error: Error & { cause?: unknown; details?: unknown }) => {
    console.error(String(error.cause ?? ""), JSON.stringify(error.details ?? {}).slice(0, 2000));
    throw error;
  });
  await waitForTx(provider, built.txHash);
  return built.txHash;
}

async function create(input: ShopInput, plan: WalletPlan): Promise<void> {
  const provider = input.provider as YaciProvider;
  for (let built = await publishWalletScripts(input, plan); built; ) {
    await submit(provider, built);
    built = await publishWalletScripts(input, plan);
  }
  const now = await chainTime(provider);
  await submit(provider, await createWallet(input, plan, { now, ttlMs: DEVNET_TTL_MS }));
}

/** Subscription terms on the devnet, from a launched price Settings. */
function termsFor(
  launched: Awaited<ReturnType<typeof launchPrices>>,
  protocolAddress: string,
  t: { periodLength: number; periodOffset: number; grace: number; ceilings: typeof KAJA_USD_CEILINGS },
): SubscriptionTerms {
  return {
    priceSettings: priceSettingsNft(launched.deployment),
    ...t.ceilings,
    periodLength: t.periodLength,
    periodOffset: t.periodOffset,
    grace: t.grace,
    protocolAddress,
  };
}

const holdings = async (provider: YaciProvider, address: string, unit: string) =>
  (await provider.fetchAddressUTxOs(address))
    .flatMap((u) => u.output.amount)
    .filter((a) => a.unit === unit)
    .reduce((sum, a) => sum + BigInt(a.quantity), 0n);

(canRun ? describe : describe.skip)("Kaja shop on a Yaci devnet", () => {
  it("runs a shop: top-up, payments within the rules, the brake, close", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const operator = await fundedWallet(provider, "20");
    const owner = await fundedWallet(provider, "400");
    // Two more ADA-only UTxOs: the seeds of the safe and the pocket.
    await topup(provider, owner.address, "20");
    await topup(provider, owner.address, "20");
    await poll(() => provider.fetchAddressUTxOs(owner.address), (utxos) => utxos.length >= 4);
    const manager = await fundedWallet(provider, "50");
    const supplier = brewWallet(provider);
    await supplier.init();
    const supplierAddress = await supplier.getChangeAddress();
    const stranger = brewWallet(provider);
    await stranger.init();
    const strangerAddress = await stranger.getChangeAddress();
    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    const asOperator: ShopInput = { provider, network, wallet: operator.wallet };
    const asOwner: ShopInput = { provider, network, wallet: owner.wallet };
    const asManager: ShopInput = { provider, network, wallet: manager.wallet };
    const tusd = unitOf(tusdAsset());

    // Anyone can get test tUSD, up to the faucet's maximum per transaction.
    await submit(provider, await mintTusd(asOwner, TUSD_MAX_MINT));
    expect(await holdings(provider, owner.address, tusd)).toBe(TUSD_MAX_MINT);
    await expect(mintTusd(asOwner, TUSD_MAX_MINT + 1n)).rejects.toThrow();

    // The protocol's prices, in a Settings instance its operator administers.
    const prices = await launchPrices(asOperator, { prices: KAJA_USD_PRICES, applyDelay: DEVNET_NOTICE_MS });
    await submit(provider, prices.built);
    const priceUtxo = (await findPriceUtxo(provider, prices.deployment, network))!;
    expect(priceUtxo, "the prices are on chain").toBeDefined();

    // The shop's pause flag, then the safe.
    const pause = await launchSettings({ provider, network, wallet: owner.wallet, applyDelay: 0 });
    await submit(provider, pause.built);
    const pauseRef = settingsRefFor(pause.deployment, 0);
    const brake = new ProtocolSettings({ provider, network, wallet: owner.wallet, deployment: pause.deployment });

    const safe = await planSafe(asOwner, {
      floorApplyDelay: 60_000,
      subscription: termsFor(prices, operator.address, {
        periodLength: MONTH_MS,
        periodOffset: DAY_UTC_MINUS_3.periodOffset,
        grace: GRACE_MS,
        ceilings: KAJA_USD_CEILINGS,
      }),
    });
    await create(asOwner, safe);
    await submit(provider, await depositToWallet(asOwner, safe, 500n * TUSD));

    // A pocket for the manager: 50 tUSD a day, one supplier, the brake, and
    // the subscription's gate.
    let pocket: PocketPlan = await planPocket(asOwner, {
      floorApplyDelay: 60_000,
      rules: {
        managerKeyHash: manager.keyHash,
        suppliers: [supplierAddress],
        ...pocketLinkTo(safe),
        cap: 50n * TUSD,
        ...DAY_UTC_MINUS_3,
        pauseSettings: { policyId: pauseRef.policyId, tokenName: pauseRef.tokenName },
        pendingPauseTtl: 600_000,
      },
    });
    const ownerAda = () => holdings(provider, owner.address, "lovelace");
    const beforePocket = await ownerAda();
    await create(asOwner, pocket);
    const refs = await findReferenceScripts(provider, network, walletScripts(pocket), pocket.ownerKeyHash);
    const inStore = [...refs.values()].reduce(
      (sum, u) => sum + BigInt(u.output.amount.find((a) => a.unit === "lovelace")!.quantity),
      0n,
    );
    console.log(
      "pocket creation: owner spent %s lovelace; %s of it in %d reference outputs",
      beforePocket - (await ownerAda()),
      inStore,
      refs.size,
    );

    // The owner tops the pocket up from the safe, in one transaction. The
    // first month is free: nothing goes to the protocol.
    const topUp = await topUpPocket(asOwner, safe, pocket, 100n * TUSD, {
      now: await chainTime(provider),
      priceUtxo,
      ttlMs: DEVNET_TTL_MS,
    });
    expect(topUp.spend.due).toBe(0n);
    await submit(provider, topUp.built);
    expect(await holdings(provider, (await findWalletUtxo(provider, pocket, network))!.output.address, tusd)).toBe(
      100n * TUSD,
    );
    expect(await holdings(provider, (await findWalletUtxo(provider, safe, network))!.output.address, tusd)).toBe(
      400n * TUSD,
    );

    expect(readSubState((await findWalletUtxo(provider, safe, network))!, safe).loaded).toBe(100n * TUSD);
    // This version's own safe and pocket are current; a safe whose rules were made
    // by other code (here: other terms, so another subscription script) is not.
    const safeNow = (await findWalletUtxo(provider, safe, network))!;
    expect(rulesOutdated(safe, safeNow)).toBe(false);
    expect(rulesOutdated(pocket, (await findWalletUtxo(provider, pocket, network))!)).toBe(false);
    expect(rulesOutdated({ ...safe, subscription: { ...safe.subscription, maxBase: safe.subscription.maxBase + 1n } }, safeNow)).toBe(true);
    expect(await holdings(provider, operator.address, tusd)).toBe(0n);

    const pauseSettingsUtxo = async () => (await findSettingsUtxo(provider, pauseRef))!;
    const pay = async (as: ShopInput, to: string, amount: bigint, extra: object = {}) =>
      payFromPocket(as, pocket, {
        to,
        amount,
        now: await chainTime(provider),
        pauseSettingsUtxo: await pauseSettingsUtxo(),
        safeUtxo: (await findWalletUtxo(provider, safe, network))!,
        ttlMs: DEVNET_TTL_MS,
        ...extra,
      });
    // New pockets run their rules as one script: every refusal below comes
    // from it.
    expect(pocket.pocket.combined).toBe(true);
    const ruleHash = (rule: PocketRuleName) => scriptHashOf(pocketRuleFor(pocket, rule));

    // The manager pays the supplier 30 tUSD, alone: accepted and counted.
    const pay30 = await pay(asManager, supplierAddress, 30n * TUSD);
    console.log(
      "manager payment: %d bytes, fee %s lovelace, %s mem / %s steps",
      pay30.tx.length / 2,
      pay30.fee,
      pay30.exUnits.mem,
      pay30.exUnits.steps,
    );
    await submit(provider, pay30);
    expect(await holdings(provider, supplierAddress, tusd)).toBe(30n * TUSD);
    let pocketUtxo = (await findWalletUtxo(provider, pocket, network))!;
    expect(readCapState(pocketUtxo, pocket)).toEqual({
      periodEnd: periodEndAt(pay30.validity!.from!, DAY_UTC_MINUS_3.periodLength, DAY_UTC_MINUS_3.periodOffset),
      spent: 30n * TUSD,
    });

    // 30 more the same day would make 60 of a 50 cap: refused by the library,
    // and by the cap's script when that check is skipped.
    await expect(pay(asManager, supplierAddress, 30n * TUSD)).rejects.toBeInstanceOf(CapExceededError);
    await expect(pay(asManager, supplierAddress, 30n * TUSD, { checkCap: false })).rejects.toThrow(
      ruleHash("dailyCap"),
    );

    // A payment to an address that is not a supplier: refused by the library,
    // and by the suppliers' script when that check is skipped.
    await expect(pay(asManager, strangerAddress, 5n * TUSD)).rejects.toBeInstanceOf(NotASupplierError);
    await expect(pay(asManager, strangerAddress, 5n * TUSD, { checkSupplier: false })).rejects.toThrow(
      ruleHash("suppliers"),
    );

    // The owner pulls the brake with one transaction: the manager is stopped
    // at once, before the pause is even applied.
    const paused = await brake.proposePaused(true, undefined, DEVNET_PROPOSE_TTL_MS);
    await submit(provider, paused.built);
    await expect(pay(asManager, supplierAddress, 19n * TUSD)).rejects.toThrow(ruleHash("brake"));
    // Applied, it holds until a release is applied: propose it, then apply it.
    await untilChainTime(provider, paused.applyAfter);
    await submit(provider, await brake.apply());
    const released = await brake.proposePaused(false, undefined, DEVNET_PROPOSE_TTL_MS);
    await submit(provider, released.built);
    await expect(pay(asManager, supplierAddress, 19n * TUSD)).rejects.toThrow(ruleHash("brake"));
    await untilChainTime(provider, released.applyAfter);
    await submit(provider, await brake.apply());

    // 19 tUSD more: 49 of the day's 50.
    await submit(provider, await pay(asManager, supplierAddress, 19n * TUSD));
    expect(await holdings(provider, supplierAddress, tusd)).toBe(49n * TUSD);
    pocketUtxo = (await findWalletUtxo(provider, pocket, network))!;
    expect(readCapState(pocketUtxo, pocket).spent).toBe(49n * TUSD);

    // The owner lists the stranger as a supplier, and pays them past the cap:
    // the owner is not bound by the cap.
    const edited = await setSuppliers(asOwner, pocket, { suppliers: [supplierAddress, strangerAddress] });
    await submit(provider, edited.built);
    pocket = edited.plan;
    pocketUtxo = (await findWalletUtxo(provider, pocket, network))!;
    expect(readSupplierCount(pocketUtxo, pocket)).toBe(2);
    await submit(provider, await pay(asOwner, strangerAddress, 10n * TUSD));
    expect(await holdings(provider, strangerAddress, tusd)).toBe(10n * TUSD);
    pocketUtxo = (await findWalletUtxo(provider, pocket, network))!;
    expect(readCapState(pocketUtxo, pocket).spent).toBe(49n * TUSD);

    // With the brake pulled, the manager is stopped and the owner is not:
    // the owner's approval releases the brake as it releases the cap and the
    // list.
    const pulled = await brake.proposePaused(true, undefined, DEVNET_PROPOSE_TTL_MS);
    await submit(provider, pulled.built);
    await expect(pay(asManager, supplierAddress, 1n * TUSD)).rejects.toThrow(ruleHash("brake"));
    await submit(provider, await pay(asOwner, strangerAddress, 5n * TUSD));
    expect(await holdings(provider, strangerAddress, tusd)).toBe(15n * TUSD);

    // The owner closes the pocket and takes what is left, then the ADA of its
    // reference scripts.
    const ownerTusd = await holdings(provider, owner.address, tusd);
    await submit(provider, await closeWallet(asOwner, pocket));
    expect(await findWalletUtxo(provider, pocket, network)).toBeUndefined();
    expect(await holdings(provider, owner.address, tusd)).toBe(ownerTusd + (100n - 49n - 10n - 5n) * TUSD);
    const beforeReclaim = await ownerAda();
    await submit(provider, (await reclaimReferenceScripts(asOwner, pocket))!);
    console.log("reference scripts reclaimed: owner got back %s lovelace", (await ownerAda()) - beforeReclaim);
    expect(await findReferenceScripts(provider, network, walletScripts(pocket), pocket.ownerKeyHash)).toEqual(new Map());
  }, 900_000);

  it("charges the subscription: a crossed lot, loading from outside, lapse and reactivation", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const operator = await fundedWallet(provider, "20");
    const owner = await fundedWallet(provider, "300");
    // Two more ADA-only UTxOs: the seeds of the safe and the pocket.
    await topup(provider, owner.address, "20");
    await topup(provider, owner.address, "20");
    await poll(() => provider.fetchAddressUTxOs(owner.address), (utxos) => utxos.length >= 4);
    const manager = await fundedWallet(provider, "30");
    const supplier = brewWallet(provider);
    await supplier.init();
    const supplierAddress = await supplier.getChangeAddress();
    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    const asOperator: ShopInput = { provider, network, wallet: operator.wallet };
    const asOwner: ShopInput = { provider, network, wallet: owner.wallet };
    const asManager: ShopInput = { provider, network, wallet: manager.wallet };
    const tusd = unitOf(tusdAsset());

    // A devnet "month" of four minutes and one minute of grace, and a lot of
    // 100 tUSD so a crossing fits the test: base 10, 5 per lot.
    const month = 240_000;
    const grace = 60_000;
    const devnetPrices: Prices = { base: 10n * TUSD, lotSize: 100n * TUSD, lotPrice: 5n * TUSD };
    const launched = await launchPrices(asOperator, { prices: devnetPrices, applyDelay: DEVNET_NOTICE_MS });
    await submit(provider, launched.built);
    const priceUtxo = (await findPriceUtxo(provider, launched.deployment, network))!;
    await submit(provider, await mintTusd(asOwner, TUSD_MAX_MINT));
    const pause = await launchSettings({ provider, network, wallet: owner.wallet, applyDelay: 0 });
    await submit(provider, pause.built);
    const pauseRef = settingsRefFor(pause.deployment, 0);

    const safe: SafePlan = await planSafe(asOwner, {
      floorApplyDelay: 60_000,
      subscription: termsFor(launched, operator.address, {
        periodLength: month,
        periodOffset: 0,
        grace,
        ceilings: { maxBase: 10n * TUSD, maxLotPrice: 5n * TUSD, minLotSize: 100n * TUSD },
      }),
    });
    await create(asOwner, safe);
    await submit(provider, await depositToWallet(asOwner, safe, 500n * TUSD));
    const pocket: PocketPlan = await planPocket(asOwner, {
      floorApplyDelay: 60_000,
      rules: {
        managerKeyHash: manager.keyHash,
        suppliers: [supplierAddress],
        ...pocketLinkTo(safe),
        cap: 200n * TUSD,
        ...DAY_UTC_MINUS_3,
        pauseSettings: { policyId: pauseRef.policyId, tokenName: pauseRef.tokenName },
        pendingPauseTtl: 600_000,
        // The older layout, five separate rules: pockets made before the
        // combined script keep working.
        combined: false,
      },
    });
    await create(asOwner, pocket);
    const safeUtxo = async () => (await findWalletUtxo(provider, safe, network))!;
    const free = readSubState(await safeUtxo(), safe).paidUntil;

    // Both top-ups below must fall in one volume period: start a fresh one if
    // less than 100 s are left of this one.
    const fresh = periodEndAt(await chainTime(provider), month, 0);
    if (fresh - (await chainTime(provider)) < 100_000) await untilChainTime(provider, fresh);
    const topUp = async (amount: bigint) =>
      topUpPocket(asOwner, safe, pocket, amount, { now: await chainTime(provider), priceUtxo, ttlMs: 60_000 });
    const first = await topUp(60n * TUSD);
    expect(first.spend.due, "60 of a 100 lot, in the free month").toBe(0n);
    await submit(provider, first.built);
    const crossing = await topUp(50n * TUSD);
    expect(crossing.spend.due, "110 crosses the 100 lot").toBe(5n * TUSD);
    await submit(provider, crossing.built);
    expect(await holdings(provider, operator.address, tusd)).toBe(5n * TUSD);
    expect(readSubState(await safeUtxo(), safe)).toMatchObject({ loaded: 110n * TUSD, lotsPaid: 1n });

    // Nobody can fill the pocket from outside the safe: it would not be counted.
    await expect(depositToWallet(asOwner, pocket, 10n * TUSD, { allowPocket: true })).rejects.toThrow(
      scriptHashOf(depositFromSafe(pocket)),
    );

    const pay = async (amount: bigint, extra: object = {}) =>
      payFromPocket(asManager, pocket, {
        to: supplierAddress,
        amount,
        now: await chainTime(provider),
        pauseSettingsUtxo: (await findSettingsUtxo(provider, pauseRef))!,
        safeUtxo: await safeUtxo(),
        ttlMs: 20_000,
        ...extra,
      });
    await submit(provider, await pay(10n * TUSD));

    // Past "paid until" and the grace period, the manager is stopped: by the
    // library, and by the gate's script when that check is skipped.
    await untilChainTime(provider, free + grace);
    await expect(pay(10n * TUSD)).rejects.toBeInstanceOf(SubscriptionLapsedError);
    await expect(pay(10n * TUSD, { checkSubscription: false })).rejects.toThrow(
      scriptHashOf(pocketRuleFor(pocket, "gate")),
    );

    // The owner's next operation pays the base and reactivates the shop for a
    // month from now.
    const before = await holdings(provider, operator.address, tusd);
    const again = await topUp(10n * TUSD);
    expect(again.spend.periods).toBe(1);
    await submit(provider, again.built);
    expect((await holdings(provider, operator.address, tusd)) - before).toBe(again.spend.due);
    expect(again.spend.due % (10n * TUSD)).toBe(0n);
    expect(readSubState(await safeUtxo(), safe).paidUntil).toBe(again.spend.validFrom + month);
    await submit(provider, await pay(10n * TUSD));
    expect(await holdings(provider, supplierAddress, tusd)).toBe(20n * TUSD);

    // And months can be paid ahead: two more, from "paid until".
    const paidUntil = readSubState(await safeUtxo(), safe).paidUntil;
    const ahead = await paySubscription(asOwner, safe, {
      now: await chainTime(provider),
      priceUtxo,
      periods: 2,
      ttlMs: 20_000,
    });
    expect(ahead.spend.due).toBe(20n * TUSD);
    await submit(provider, ahead.built);
    expect(readSubState(await safeUtxo(), safe).paidUntil).toBe(paidUntil + 2 * month);
  }, 900_000);

  it("pays scheduled installments on their date, to the beneficiary only; the owner cancels", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const operator = await fundedWallet(provider, "20");
    const owner = await fundedWallet(provider, "200");
    await topup(provider, owner.address, "20");
    await topup(provider, owner.address, "20");
    await poll(() => provider.fetchAddressUTxOs(owner.address), (utxos) => utxos.length >= 4);
    const executor = await fundedWallet(provider, "20");
    const landlord = brewWallet(provider);
    await landlord.init();
    const landlordAddress = await landlord.getChangeAddress();
    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    const asOperator: ShopInput = { provider, network, wallet: operator.wallet };
    const asOwner: ShopInput = { provider, network, wallet: owner.wallet };
    const asExecutor: ShopInput = { provider, network, wallet: executor.wallet };
    const tusd = unitOf(tusdAsset());

    const prices = await launchPrices(asOperator, { prices: KAJA_USD_PRICES, applyDelay: DEVNET_NOTICE_MS });
    await submit(provider, prices.built);
    const priceUtxo = (await findPriceUtxo(provider, prices.deployment, network))!;
    await submit(provider, await mintTusd(asOwner, TUSD_MAX_MINT));
    const safe = await planSafe(asOwner, {
      floorApplyDelay: 60_000,
      subscription: termsFor(prices, operator.address, {
        periodLength: MONTH_MS,
        periodOffset: DAY_UTC_MINUS_3.periodOffset,
        grace: GRACE_MS,
        ceilings: KAJA_USD_CEILINGS,
      }),
    });
    // The safe the app's way: created with its first dollars in it.
    for (let built = await publishWalletScripts(asOwner, safe); built; built = await publishWalletScripts(asOwner, safe)) {
      await submit(provider, built);
    }
    await submit(provider, await createWallet(asOwner, safe, { now: await chainTime(provider), ttlMs: DEVNET_TTL_MS, initialDeposit: 500n * TUSD }));
    expect(await holdings(provider, (await findWalletUtxo(provider, safe, network))!.output.address, tusd)).toBe(500n * TUSD);

    // The owner pays someone from the safe, with a note: not loading, nothing due.
    const direct = await payFromSafe(asOwner, safe, { to: landlordAddress, amount: 20n * TUSD, now: await chainTime(provider), priceUtxo, note: "Factura 1", ttlMs: DEVNET_TTL_MS });
    expect(direct.spend.due).toBe(0n);
    await submit(provider, direct.built);
    expect(await holdings(provider, landlordAddress, tusd)).toBe(20n * TUSD);
    // The protocol's own address is refused up front: the subscription would read it as its payment.
    await expect(payFromSafe(asOwner, safe, { to: operator.address, amount: 1n * TUSD, now: await chainTime(provider), priceUtxo })).rejects.toBeInstanceOf(ProtocolAddressError);

    // Rent: two installments of 120, the first due now, the next a minute later.
    const start = await chainTime(provider);
    const rent = await createSchedule(asOwner, safe, {
      beneficiary: landlordAddress,
      amount: 120n * TUSD,
      firstDue: start,
      every: 60_000,
      count: 2,
      now: start,
      priceUtxo,
      note: "Alquiler",
      ttlMs: DEVNET_TTL_MS,
    });
    console.log("scheduled payment: script %d bytes", scheduledPaymentScript().code.length / 2);
    await submit(provider, rent.built);
    let mine = await findSchedules(provider, network, owner.address);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.schedule.remaining).toBe(2);

    // Anyone executes the first installment: the landlord is paid, the rest waits.
    await submit(provider, await executeSchedule(asExecutor, mine[0]!.utxo, await chainTime(provider), DEVNET_TTL_MS));
    expect(await holdings(provider, landlordAddress, tusd)).toBe(140n * TUSD);
    mine = await findSchedules(provider, network, owner.address);
    expect(mine[0]!.schedule.remaining).toBe(1);

    // The next one is not due yet: the library refuses, and so does the script.
    await expect(executeSchedule(asExecutor, mine[0]!.utxo, await chainTime(provider))).rejects.toThrow("not due");

    // A minute later it is: the landlord gets it, and what was left goes back to the owner.
    await untilChainTime(provider, mine[0]!.schedule.due);
    const ownerAda = await holdings(provider, owner.address, "lovelace");
    await submit(provider, await executeSchedule(asExecutor, mine[0]!.utxo, await chainTime(provider), DEVNET_TTL_MS));
    expect(await holdings(provider, landlordAddress, tusd)).toBe(260n * TUSD);
    expect(await findSchedules(provider, network, owner.address)).toHaveLength(0);
    expect((await holdings(provider, owner.address, "lovelace")) > ownerAda).toBe(true);

    // Another schedule, far in the future: only the owner can cancel it, and gets everything back.
    const later = await createSchedule(asOwner, safe, {
      beneficiary: landlordAddress,
      amount: 50n * TUSD,
      firstDue: start + 30 * 86_400_000,
      every: 30 * 86_400_000,
      count: 3,
      now: await chainTime(provider),
      priceUtxo,
      ttlMs: DEVNET_TTL_MS,
    });
    await submit(provider, later.built);
    mine = await findSchedules(provider, network, owner.address);
    await expect(cancelSchedule(asExecutor, mine[0]!.utxo)).rejects.toThrow("Only the owner");
    const before = await holdings(provider, owner.address, tusd);
    await submit(provider, await cancelSchedule(asOwner, mine[0]!.utxo));
    expect(await holdings(provider, owner.address, tusd)).toBe(before + 150n * TUSD);
  }, 900_000);
  it("pays by link: whoever has the link receives it with no wallet of their own; the owner can take it back", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const operator = await fundedWallet(provider, "20");
    const owner = await fundedWallet(provider, "200");
    await topup(provider, owner.address, "20");
    await topup(provider, owner.address, "20");
    await poll(() => provider.fetchAddressUTxOs(owner.address), (utxos) => utxos.length >= 4);
    const stranger = await fundedWallet(provider, "20");
    // The recipient: a new wallet with nothing in it, not even ADA.
    const recipient = brewWallet(provider);
    await recipient.init();
    const recipientAddress = await recipient.getChangeAddress();
    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    const asOperator: ShopInput = { provider, network, wallet: operator.wallet };
    const asOwner: ShopInput = { provider, network, wallet: owner.wallet };
    const asStranger: ShopInput = { provider, network, wallet: stranger.wallet };
    const tusd = unitOf(tusdAsset());

    const prices = await launchPrices(asOperator, { prices: KAJA_USD_PRICES, applyDelay: DEVNET_NOTICE_MS });
    await submit(provider, prices.built);
    const priceUtxo = (await findPriceUtxo(provider, prices.deployment, network))!;
    await submit(provider, await mintTusd(asOwner, TUSD_MAX_MINT));
    const safe = await planSafe(asOwner, {
      floorApplyDelay: 60_000,
      subscription: termsFor(prices, operator.address, {
        periodLength: MONTH_MS,
        periodOffset: DAY_UTC_MINUS_3.periodOffset,
        grace: GRACE_MS,
        ceilings: KAJA_USD_CEILINGS,
      }),
    });
    for (let built = await publishWalletScripts(asOwner, safe); built; built = await publishWalletScripts(asOwner, safe)) {
      await submit(provider, built);
    }
    await submit(provider, await createWallet(asOwner, safe, { now: await chainTime(provider), ttlMs: DEVNET_TTL_MS, initialDeposit: 500n * TUSD }));
    const safeTusd = async () => holdings(provider, (await findWalletUtxo(provider, safe, network))!.output.address, tusd);

    // The owner sends 30 by link, with a note: it leaves the safe and waits at the link.
    const key = newLinkKey();
    const linkHash = await linkKeyHash(key, network);
    const sent = await sendByLink(asOwner, safe, { linkHash, amount: 30n * TUSD, now: await chainTime(provider), priceUtxo, note: "Alquiler diciembre", ttlMs: DEVNET_TTL_MS });
    console.log("send by link: %d bytes, fee %s lovelace", sent.built.tx.length / 2, sent.built.fee);
    await submit(provider, sent.built);
    expect(await safeTusd()).toBe(470n * TUSD);
    const script = linkScript(linkHash, paymentKeyHash(owner.address));
    expect(await linkUtxos(provider, script, network)).toHaveLength(1);
    expect(await holdings(provider, sent.address, tusd)).toBe(30n * TUSD);

    // Without the link's key, nobody else can take it: the ledger refuses a
    // spend that only a third party signs.
    const theft = await new TxBuilder({ network, provider }).build(
      [spend.native({ utxo: (await linkUtxos(provider, script, network))[0]!, script })],
      { payer: stranger.wallet },
    );
    await expect((async () => {
      await theft.sign();
      await theft.submit();
    })()).rejects.toThrow();

    // The recipient opens the link: it lands in their wallet, the fee paid
    // from the ADA that waited with it.
    const claim = await claimLink({ provider, network }, key, paymentKeyHash(owner.address), recipientAddress);
    console.log("claim a link: %d bytes, fee %s lovelace", claim.tx.length / 2, claim.fee);
    await submitSigned(provider, claim);
    expect(await holdings(provider, recipientAddress, tusd)).toBe(30n * TUSD);
    expect((await holdings(provider, recipientAddress, "lovelace")) > 0n).toBe(true);
    expect(await linkUtxos(provider, script, network)).toHaveLength(0);
    await expect(claimLink({ provider, network }, key, paymentKeyHash(owner.address), recipientAddress)).rejects.toBeInstanceOf(LinkGoneError);

    // A second link nobody opens: the owner takes it back into the safe, and
    // the link stops working.
    const unused = newLinkKey();
    const unusedHash = await linkKeyHash(unused, network);
    await submit(provider, (await sendByLink(asOwner, safe, { linkHash: unusedHash, amount: 10n * TUSD, now: await chainTime(provider), priceUtxo, ttlMs: DEVNET_TTL_MS })).built);
    expect(await safeTusd()).toBe(460n * TUSD);
    await expect(reclaimLink(asStranger, safe, unusedHash)).rejects.toBeInstanceOf(LinkGoneError);
    const back = await reclaimLink(asOwner, safe, unusedHash);
    console.log("take a link back: %d bytes, fee %s lovelace", back.tx.length / 2, back.fee);
    await submit(provider, back);
    expect(await safeTusd()).toBe(470n * TUSD);
    await expect(claimLink({ provider, network }, unused, paymentKeyHash(owner.address), recipientAddress)).rejects.toBeInstanceOf(LinkGoneError);
  }, 900_000);
});
