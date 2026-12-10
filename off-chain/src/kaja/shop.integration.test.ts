// Kaja on a Yaci devnet: get tUSD from the faucet, create the shop's safe and
// a manager's pocket, fund the pocket, and have the manager pay a supplier
// within the daily cap (accepted) and beyond it (rejected by the chain). Runs
// only when a devnet is up (INDEXER_URL) and the blueprint was built, like the
// gift-card test next to it; CARDANO_INIT_REQUIRE_DEVNET turns that skip into
// a failure.
import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  deserializeAddress,
  deserializeDatum,
  MeshWallet,
  YaciProvider,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { findSettingsUtxo, hasBundledBlueprint } from "../contract.js";
import { resolveNetwork, waitForTx } from "../node.js";
import { chainTime, launchSettings, settingsRefFor } from "../settings.js";
import {
  CapExceededError,
  depositToPocket,
  findWalletUtxo,
  payFromPocket,
  readCapState,
} from "./pocket.js";
import { DAY_UTC_MINUS_3, periodEndAt, scriptHashOf, TUSD_MAX_MINT, tusdAsset, unitOf } from "./scripts.js";
import {
  createWallet,
  mintTusd,
  planPocket,
  planSafe,
  pocketRuleScripts,
  publishWalletScripts,
  type ShopInput,
  type WalletPlan,
  walletScripts,
} from "./shop.js";
import { findReferenceScripts } from "./references.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const TUSD = 1_000_000n;

/** Validity window of payments on the devnet, whose short epochs limit how far ahead it looks. */
const DEVNET_TTL_MS = 120_000;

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

async function fundedWallet(provider: YaciProvider): Promise<{ wallet: MeshWallet; keyHash: string }> {
  const wallet = brewWallet(provider);
  await wallet.init();
  const address = await wallet.getChangeAddress();
  // Yaci's topup amount is in ADA. A small UTxO serves as collateral.
  await topup(provider, address, "10");
  await topup(provider, address, "1000");
  await poll(() => provider.fetchAddressUTxOs(address), (utxos) => utxos.length >= 2);
  return { wallet, keyHash: deserializeAddress(address).pubKeyHash };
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

const tusdOf = async (provider: YaciProvider, address: string) =>
  (await provider.fetchAddressUTxOs(address))
    .flatMap((u) => u.output.amount)
    .filter((a) => a.unit === unitOf(tusdAsset()))
    .reduce((sum, a) => sum + BigInt(a.quantity), 0n);

(canRun ? describe : describe.skip)("Kaja shop on a Yaci devnet", () => {
  it("creates a safe and a pocket, and holds the manager to the daily cap", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const owner = await fundedWallet(provider);
    const manager = await fundedWallet(provider);
    const supplier = brewWallet(provider);
    await supplier.init();
    const supplierAddress = await supplier.getChangeAddress();
    const network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: [],
      },
      provider,
    );
    const asOwner: ShopInput = { provider, network, wallet: owner.wallet };
    const asManager: ShopInput = { provider, network, wallet: manager.wallet };

    // Anyone can get test tUSD, up to the faucet's maximum per transaction.
    await submit(provider, await mintTusd(asManager, TUSD_MAX_MINT));
    expect(await tusdOf(provider, await manager.wallet.getChangeAddress())).toBe(TUSD_MAX_MINT);
    await expect(mintTusd(asManager, TUSD_MAX_MINT + 1n)).rejects.toThrow();
    await submit(provider, await mintTusd(asOwner, TUSD_MAX_MINT));

    // The shop's pause flag, then the safe.
    const pause = await launchSettings({ provider, network, wallet: owner.wallet, applyDelay: 0 });
    await submit(provider, pause.built);
    const pauseRef = settingsRefFor(pause.deployment, 0);

    const safe = await planSafe(asOwner, { floorApplyDelay: 60_000 });
    await create(asOwner, safe);
    expect(await findWalletUtxo(provider, safe, network), "the safe exists").toBeDefined();

    // A pocket for the manager: a daily cap of 50 tUSD, and the brake.
    const pocket = await planPocket(asOwner, {
      floorApplyDelay: 60_000,
      rules: {
        managerKeyHash: manager.keyHash,
        cap: 50n * TUSD,
        ...DAY_UTC_MINUS_3,
        pauseSettings: { policyId: pauseRef.policyId, tokenName: pauseRef.tokenName },
        pendingPauseTtl: 600_000,
      },
    });
    const ownerAddress = await owner.wallet.getChangeAddress();
    const lovelaceOf = async (address: string) =>
      (await provider.fetchAddressUTxOs(address))
        .flatMap((u) => u.output.amount)
        .filter((a) => a.unit === "lovelace")
        .reduce((sum, a) => sum + BigInt(a.quantity), 0n);
    const before = await lovelaceOf(ownerAddress);
    await create(asOwner, pocket);
    const created = await findWalletUtxo(provider, pocket, network);
    const refs = await findReferenceScripts(provider, network, walletScripts(pocket), pocket.ownerKeyHash);
    const inStore = [...refs.values()].reduce(
      (sum, u) => sum + BigInt(u.output.amount.find((a) => a.unit === "lovelace")!.quantity),
      0n,
    );
    console.log(
      "pocket creation: owner spent %s lovelace; %s of it in %d reference outputs, %s in the pocket UTxO",
      before - (await lovelaceOf(ownerAddress)),
      inStore,
      refs.size,
      created?.output.amount.find((a) => a.unit === "lovelace")?.quantity,
    );
    expect(created, "the pocket exists").toBeDefined();
    const { dailyCap, brake } = pocketRuleScripts(pocket);
    const spenders: unknown[] = [
      {
        k: { bytes: scriptHashOf(dailyCap) },
        v: { constructor: 0n, fields: [{ int: 0n }, { int: 0n }] },
      },
      { k: { bytes: scriptHashOf(brake) }, v: { int: 0n } },
    ];
    expect(deserializeDatum(created!.output.plutusData!).fields[0].map).toEqual(spenders);

    // The owner puts 100 tUSD in the pocket.
    await submit(provider, await depositToPocket(asOwner, pocket, 100n * TUSD));

    // The manager pays a supplier 30 tUSD, alone: accepted, and counted.
    const pauseSettingsUtxo = (await findSettingsUtxo(provider, pauseRef))!;
    const now = await chainTime(provider);
    const pay30 = await payFromPocket(asManager, pocket, {
      to: supplierAddress,
      amount: 30n * TUSD,
      now,
      pauseSettingsUtxo,
      ttlMs: DEVNET_TTL_MS,
    });
    console.log(
      "manager payment: %d bytes, fee %s lovelace, %s mem / %s steps",
      pay30.tx.length / 2,
      pay30.fee,
      pay30.exUnits.mem,
      pay30.exUnits.steps,
    );
    await submit(provider, pay30);
    expect(await tusdOf(provider, supplierAddress)).toBe(30n * TUSD);
    const afterPayment = (await findWalletUtxo(provider, pocket, network))!;
    expect(readCapState(afterPayment, pocket)).toEqual({
      periodEnd: periodEndAt(pay30.validity!.from!, DAY_UTC_MINUS_3.periodLength, DAY_UTC_MINUS_3.periodOffset),
      spent: 30n * TUSD,
    });

    // 30 more the same day would make 60 of a 50 cap. The library says so
    // before signing; with that check skipped, the ledger's evaluation of the
    // scripts (Ogmios) refuses it, and names the daily cap as the script that failed.
    const later = await chainTime(provider);
    await expect(
      payFromPocket(asManager, pocket, { to: supplierAddress, amount: 30n * TUSD, now: later, pauseSettingsUtxo, ttlMs: DEVNET_TTL_MS }),
    ).rejects.toBeInstanceOf(CapExceededError);
    await expect(
      payFromPocket(asManager, pocket, {
        to: supplierAddress,
        amount: 30n * TUSD,
        now: later,
        pauseSettingsUtxo,
        checkCap: false,
        ttlMs: DEVNET_TTL_MS,
      }),
    ).rejects.toThrow(scriptHashOf(dailyCap));

    // What is left today still goes through.
    const pay20 = await payFromPocket(asManager, pocket, {
      to: supplierAddress,
      amount: 20n * TUSD,
      now: later,
      pauseSettingsUtxo,
      ttlMs: DEVNET_TTL_MS,
    });
    await submit(provider, pay20);
    expect(await tusdOf(provider, supplierAddress)).toBe(50n * TUSD);
  }, 900_000);
});
