// Kaja on a Yaci devnet, end to end: the protocol's fee rate, the shop's
// safe and a manager's pocket with all its rules, a top-up from the safe, the
// manager paying within the rules and being refused outside them (by the
// library first, then by the chain), the brake, the fee settling itself, the
// owner editing the suppliers, closing the pocket and taking back the ADA of
// its reference scripts. Runs only when a devnet is up (INDEXER_URL) and the
// blueprint was built, like the gift-card test next to it;
// CARDANO_INIT_REQUIRE_DEVNET turns that skip into a failure.
import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, deserializeAddress, MeshWallet, YaciProvider } from "@meshsdk/core";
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
  readCapState,
  readFeeState,
  readSupplierCount,
  reclaimReferenceScripts,
  setSuppliers,
  topUpPocket,
} from "./pocket.js";
import { findRateUtxo, KAJA_FEE_RATE, launchFeeRate, rateSettingsNft } from "./protocol.js";
import { findReferenceScripts } from "./references.js";
import { DAY_UTC_MINUS_3, periodEndAt, scriptHashOf, TUSD_MAX_MINT, tusdAsset, unitOf } from "./scripts.js";
import {
  createWallet,
  mintTusd,
  type PocketPlan,
  planPocket,
  planSafe,
  pocketRuleScripts,
  publishWalletScripts,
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

/** Kaja's rate (1 %), and example values for the terms not decided yet: a 2 % maximum, settled from 0.4 tUSD. */
const TEST_RATE = KAJA_FEE_RATE;
const EXAMPLE_MAX_RATE = 20_000n;
const EXAMPLE_THRESHOLD = (TUSD * 4n) / 10n;
/** Example notice before a rate change. */
const EXAMPLE_NOTICE_MS = 60_000;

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
  await poll(() => chainTime(provider), (now) => now > time, 120);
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

async function create(input: ShopInput, plan: WalletPlan): Promise<void> {
  const provider = input.provider as YaciProvider;
  for (let built = await publishWalletScripts(input, plan); built; ) {
    await submit(provider, built);
    built = await publishWalletScripts(input, plan);
  }
  await submit(provider, await createWallet(input, plan));
}

const holdings = async (provider: YaciProvider, address: string, unit: string) =>
  (await provider.fetchAddressUTxOs(address))
    .flatMap((u) => u.output.amount)
    .filter((a) => a.unit === unit)
    .reduce((sum, a) => sum + BigInt(a.quantity), 0n);

(canRun ? describe : describe.skip)("Kaja shop on a Yaci devnet", () => {
  it("runs a shop: top-up, payments within the rules, the brake, the fee, close", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const operator = await fundedWallet(provider, "20");
    const owner = await fundedWallet(provider, "400");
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

    // The protocol's fee rate, in a Settings instance its operator administers.
    const rate = await launchFeeRate(asOperator, { rate: TEST_RATE, applyDelay: EXAMPLE_NOTICE_MS });
    await submit(provider, rate.built);
    const rateSettingsUtxo = (await findRateUtxo(provider, rate.deployment, network))!;
    expect(rateSettingsUtxo, "the rate is on chain").toBeDefined();

    // The shop's pause flag, then the safe.
    const pause = await launchSettings({ provider, network, wallet: owner.wallet, applyDelay: 0 });
    await submit(provider, pause.built);
    const pauseRef = settingsRefFor(pause.deployment, 0);
    const brake = new ProtocolSettings({ provider, network, wallet: owner.wallet, deployment: pause.deployment });

    const safe = await planSafe(asOwner, { floorApplyDelay: 60_000 });
    await create(asOwner, safe);
    await submit(provider, await depositToWallet(asOwner, safe, 500n * TUSD));

    // A pocket for the manager: 50 tUSD a day, one supplier, the brake and the fee.
    let pocket: PocketPlan = await planPocket(asOwner, {
      floorApplyDelay: 60_000,
      rules: {
        managerKeyHash: manager.keyHash,
        suppliers: [supplierAddress],
        fee: {
          rateSettings: rateSettingsNft(rate.deployment),
          maxRate: EXAMPLE_MAX_RATE,
          threshold: EXAMPLE_THRESHOLD,
          protocolAddress: operator.address,
        },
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

    // The owner tops the pocket up from the safe, in one transaction.
    await submit(provider, await topUpPocket(asOwner, safe, pocket, 100n * TUSD));
    expect(await holdings(provider, (await findWalletUtxo(provider, pocket, network))!.output.address, tusd)).toBe(
      100n * TUSD,
    );
    expect(await holdings(provider, (await findWalletUtxo(provider, safe, network))!.output.address, tusd)).toBe(
      400n * TUSD,
    );

    const pauseSettingsUtxo = async () => (await findSettingsUtxo(provider, pauseRef))!;
    const pay = async (as: ShopInput, to: string, amount: bigint, extra: object = {}) =>
      payFromPocket(as, pocket, {
        to,
        amount,
        now: await chainTime(provider),
        pauseSettingsUtxo: await pauseSettingsUtxo(),
        rateSettingsUtxo,
        ttlMs: DEVNET_TTL_MS,
        ...extra,
      });
    const rules = pocketRuleScripts(pocket);

    // The manager pays the supplier 30 tUSD, alone: accepted, counted, and 1 % owed.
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
    expect(readFeeState(pocketUtxo, pocket)).toEqual({ owed: 30n * TUSD * TEST_RATE });

    // 30 more the same day would make 60 of a 50 cap: refused by the library,
    // and by the cap's script when that check is skipped.
    await expect(pay(asManager, supplierAddress, 30n * TUSD)).rejects.toBeInstanceOf(CapExceededError);
    await expect(pay(asManager, supplierAddress, 30n * TUSD, { checkCap: false })).rejects.toThrow(
      scriptHashOf(rules.dailyCap),
    );

    // A payment to an address that is not a supplier: refused by the library,
    // and by the suppliers' script when that check is skipped.
    await expect(pay(asManager, strangerAddress, 5n * TUSD)).rejects.toBeInstanceOf(NotASupplierError);
    await expect(pay(asManager, strangerAddress, 5n * TUSD, { checkSupplier: false })).rejects.toThrow(
      scriptHashOf(rules.suppliers),
    );

    // The owner pulls the brake with one transaction: the manager is stopped
    // at once, before the pause is even applied.
    const paused = await brake.proposePaused(true, undefined, DEVNET_PROPOSE_TTL_MS);
    await submit(provider, paused.built);
    await expect(pay(asManager, supplierAddress, 19n * TUSD)).rejects.toThrow(scriptHashOf(rules.brake));
    // Applied, it holds until a release is applied: propose it, then apply it.
    await untilChainTime(provider, paused.applyAfter);
    await submit(provider, await brake.apply());
    const released = await brake.proposePaused(false, undefined, DEVNET_PROPOSE_TTL_MS);
    await submit(provider, released.built);
    await expect(pay(asManager, supplierAddress, 19n * TUSD)).rejects.toThrow(scriptHashOf(rules.brake));
    await untilChainTime(provider, released.applyAfter);
    await submit(provider, await brake.apply());

    // 19 tUSD more. The fee owed reaches 0.49 tUSD, past the threshold, so
    // this payment also settles it to the protocol; the cap counts it too
    // (30 + 19 + 0.49 of 50).
    const settled = 490_000n;
    await submit(provider, await pay(asManager, supplierAddress, 19n * TUSD));
    expect(await holdings(provider, supplierAddress, tusd)).toBe(49n * TUSD);
    expect(await holdings(provider, operator.address, tusd)).toBe(settled);
    pocketUtxo = (await findWalletUtxo(provider, pocket, network))!;
    expect(readFeeState(pocketUtxo, pocket)).toEqual({ owed: 0n });
    expect(readCapState(pocketUtxo, pocket).spent).toBe(49n * TUSD + settled);

    // The owner lists the stranger as a supplier, and pays them past the cap:
    // the owner is not bound by the cap, but pays the fee like anyone.
    const edited = await setSuppliers(asOwner, pocket, {
      suppliers: [supplierAddress, strangerAddress],
      rateSettingsUtxo,
    });
    await submit(provider, edited.built);
    pocket = edited.plan;
    pocketUtxo = (await findWalletUtxo(provider, pocket, network))!;
    expect(readSupplierCount(pocketUtxo, pocket)).toBe(3);
    await submit(provider, await pay(asOwner, strangerAddress, 10n * TUSD));
    expect(await holdings(provider, strangerAddress, tusd)).toBe(10n * TUSD);
    pocketUtxo = (await findWalletUtxo(provider, pocket, network))!;
    expect(readCapState(pocketUtxo, pocket).spent).toBe(49n * TUSD + settled);
    expect(readFeeState(pocketUtxo, pocket)).toEqual({ owed: 10n * TUSD * TEST_RATE });

    // The owner closes the pocket and takes what is left, then the ADA of its
    // reference scripts.
    const ownerTusd = await holdings(provider, owner.address, tusd);
    await submit(provider, await closeWallet(asOwner, pocket));
    expect(await findWalletUtxo(provider, pocket, network)).toBeUndefined();
    expect(await holdings(provider, owner.address, tusd)).toBe(ownerTusd + (100n - 49n - 10n) * TUSD - settled);
    const beforeReclaim = await ownerAda();
    await submit(provider, (await reclaimReferenceScripts(asOwner, pocket))!);
    console.log("reference scripts reclaimed: owner got back %s lovelace", (await ownerAda()) - beforeReclaim);
    expect(await findReferenceScripts(provider, network, walletScripts(pocket), pocket.ownerKeyHash)).toEqual(new Map());
  }, 900_000);
});
