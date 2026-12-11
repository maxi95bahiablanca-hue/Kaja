// The test manager on a Yaci devnet, end to end: an owner's safe, an
// invitation the robot accepts, the pocket the owner gives it with money in
// it; the robot pays a supplier within the day's budget and asks the owner to
// approve one over it; the owner approves and pays. Runs only when a devnet is
// up (INDEXER_URL), as the off-chain integration tests do.
import assert from "node:assert/strict";
import { test } from "node:test";

import { MeshWallet, YaciProvider } from "@meshsdk/core";
import {
  chainTime,
  createWallet,
  DAY_UTC_MINUS_3,
  findPriceUtxo,
  findSettingsUtxo,
  findWalletUtxo,
  GRACE_MS,
  KAJA_USD_CEILINGS,
  KAJA_USD_PRICES,
  launchPrices,
  launchSettings,
  mintTusd,
  MONTH_MS,
  paymentKeyHash,
  payFromPocket,
  planPocket,
  planSafe,
  pocketLinkTo,
  priceSettingsNft,
  publishWalletScripts,
  settingsRefFor,
  topUpPocket,
  TUSD_MAX_MINT,
  tusdAsset,
  unitOf,
} from "kaja-off-chain";
import { resolveNetwork } from "kaja-off-chain/node";

import { Board } from "./board.mjs";
import { Robots } from "./robot.mjs";
import { contactAccount, robotAccount, robotChain, sweep, testContacts } from "./robot-chain.mjs";

const INDEXER_URL = (process.env.INDEXER_URL ?? "").trim();
const ADMIN_URL = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const USD = 1_000_000n;
const TTL = 120_000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const replacer = (_k, v) => (typeof v === "bigint" ? { $bigint: v.toString() } : v);

async function poll(fn, ok, tries = 90) {
  for (let i = 0; i < tries; i++) {
    const v = await fn();
    if (ok(v)) return v;
    await wait(1000);
  }
  throw new Error("timed out waiting for the devnet");
}

async function topup(provider, address, ada) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await provider.addressTopup(address, ada);
    } catch (error) {
      if (attempt >= 20) throw error;
      await wait(2000);
    }
  }
}

async function wallet(provider, words = MeshWallet.brew()) {
  const w = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words: Array.isArray(words) ? words : String(words).split(" ") } });
  await w.init();
  return { wallet: w, address: await w.getChangeAddress(), words };
}

/** Submit, and wait until the payer's address shows the change: the indexer then no longer lists the spent inputs. */
async function submit(provider, built, payer = submit.payer) {
  await built.sign();
  await built.submit().catch((error) => {
    // The ledger's own words are in the cause.
    console.error(String(error.cause ?? ""), JSON.stringify(error.details ?? {}).slice(0, 1500));
    throw error;
  });
  await poll(() => provider.fetchAddressUTxOs(payer).catch(() => []), (u) => u.some((x) => x.input.txHash === built.txHash), 120);
  // The wallet's own view too: a build right after must not pick a spent input.
  const spent = (u) => (built.inputs ?? []).some((i) => u.some((x) => x.input.txHash === i.txHash && x.input.outputIndex === i.outputIndex));
  if (submit.wallet) await poll(() => submit.wallet.getUtxos().catch(() => []), (u) => !spent(u), 120);
  return built.txHash;
}

const holdings = async (provider, address, unit) =>
  (await provider.fetchAddressUTxOs(address)).flatMap((u) => u.output.amount).filter((a) => a.unit === unit).reduce((t, a) => t + BigInt(a.quantity), 0n);

test("a test manager accepts, pays within its budget and asks for more; the owner approves", { skip: !INDEXER_URL && "no devnet (INDEXER_URL)", timeout: 900_000 }, async () => {
  const provider = new YaciProvider(INDEXER_URL, ADMIN_URL);
  const network = await resolveNetwork({ network: "preview", networkId: 0, provider: { kind: "yaci", url: INDEXER_URL, adminUrl: ADMIN_URL }, mnemonic: [] }, provider);
  const faucet = await wallet(provider);
  const owner = await wallet(provider);
  for (const [a, v] of [[faucet.address, "500"], [owner.address, "10"], [owner.address, "300"], [owner.address, "20"], [owner.address, "20"]]) await topup(provider, a, v);
  await poll(() => provider.fetchAddressUTxOs(owner.address), (u) => u.length >= 4);
  await poll(() => provider.fetchAddressUTxOs(faucet.address), (u) => u.length >= 1);
  const asOwner = { provider, network, wallet: owner.wallet };
  submit.payer = owner.address;
  submit.wallet = owner.wallet;
  const tusd = unitOf(tusdAsset());

  // The owner's safe, with its prices, the brake and 500 USD in it.
  const prices = await launchPrices(asOwner, { prices: KAJA_USD_PRICES, applyDelay: 60_000 });
  await submit(provider, prices.built);
  const priceUtxo = await findPriceUtxo(provider, prices.deployment, network);
  const pause = await launchSettings({ provider, network, wallet: owner.wallet, applyDelay: 0 });
  await submit(provider, pause.built);
  await submit(provider, await mintTusd(asOwner, TUSD_MAX_MINT));
  const operator = await wallet(provider);
  const safe = await planSafe(asOwner, {
    floorApplyDelay: 60_000,
    subscription: { priceSettings: priceSettingsNft(prices.deployment), ...KAJA_USD_CEILINGS, periodLength: MONTH_MS, periodOffset: DAY_UTC_MINUS_3.periodOffset, grace: GRACE_MS, protocolAddress: operator.address },
  });
  for (let b = await publishWalletScripts(asOwner, safe); b; b = await publishWalletScripts(asOwner, safe)) await submit(provider, b);
  await submit(provider, await createWallet(asOwner, safe, { now: await chainTime(provider), ttlMs: TTL, initialDeposit: 500n * USD }));

  // The test contacts and the robot, as the faucet runs them.
  const words = Array.isArray(faucet.words) ? faucet.words : String(faucet.words).split(" ");
  const [supplier] = await testContacts(provider, words);
  const board = new Board(null);
  const robots = new Robots({
    board,
    chain: robotChain({ provider, network, words, faucetWallet: faucet.wallet, enqueue: (task) => task(), tipTime: () => chainTime(provider), ttlMs: TTL }),
    payAfterMs: 0,
    askAfterMs: 0,
  });

  // The owner invites a test manager; it accepts with its own address.
  const invite = board.createInvite({ shop: "Café", name: "Encargado de prueba" });
  robots.start(invite.id, invite.managerToken, "127.0.0.1");
  await robots.tick();
  const accepted = board.getInvite(invite.id, invite.ownerToken);
  assert.equal(accepted.status, "accepted");
  assert.match(robots.status(invite.id, invite.managerToken).code, /^\d{4}$/);

  // The code matches: the owner gives it a pocket of 50 a day for the supplier, and 100 in it.
  const pauseRef = settingsRefFor(pause.deployment, 0);
  const pocket = await planPocket(asOwner, {
    floorApplyDelay: 60_000,
    rules: {
      managerKeyHash: paymentKeyHash(accepted.address),
      suppliers: [supplier.address],
      ...pocketLinkTo(safe),
      cap: 50n * USD,
      ...DAY_UTC_MINUS_3,
      pauseSettings: { policyId: pauseRef.policyId, tokenName: pauseRef.tokenName },
      pendingPauseTtl: 600_000,
    },
  });
  for (let b = await publishWalletScripts(asOwner, pocket); b; b = await publishWalletScripts(asOwner, pocket)) await submit(provider, b);
  await submit(provider, await createWallet(asOwner, pocket, { now: await chainTime(provider), ttlMs: TTL }));
  const view = { version: 1, shopName: "Café", safe, pause: pause.deployment, manager: { name: "Encargado de prueba", address: accepted.address, pocket }, contacts: [supplier] };
  board.setPocket(invite.id, invite.ownerToken, JSON.stringify(view, replacer));
  await submit(provider, (await topUpPocket(asOwner, safe, pocket, 100n * USD, { now: await chainTime(provider), priceUtxo, ttlMs: TTL })).built);

  // The robot pays 40 % of its budget to the supplier, reports it, then asks for the whole budget.
  for (let i = 0; i < 6 && robots.status(invite.id, invite.managerToken).state !== "done"; i++) await robots.tick();
  assert.equal(robots.status(invite.id, invite.managerToken).state, "done");
  assert.equal(await holdings(provider, supplier.address, tusd), 20n * USD);
  const list = board.requests(invite.id, invite.ownerToken);
  const paid = list.find((r) => r.status === "paid");
  const pending = list.find((r) => r.status === "pending");
  assert.equal(paid.amount, String(20n * USD));
  assert.equal(paid.toName, "Distribuidora Sur");
  assert.equal(pending.amount, String(50n * USD));

  // The owner approves: pays it from the pocket, past what is left of the budget.
  const [safeUtxo, pauseSettingsUtxo] = await Promise.all([findWalletUtxo(provider, safe, network), findSettingsUtxo(provider, pauseRef)]);
  const approved = await payFromPocket(asOwner, pocket, { to: pending.to, amount: BigInt(pending.amount), now: await chainTime(provider), pauseSettingsUtxo, safeUtxo, ttlMs: TTL });
  board.answer(pending.id, invite.ownerToken, { status: "approved", tx: await submit(provider, approved) });
  assert.equal(await holdings(provider, supplier.address, tusd), 70n * USD);

  // The faucet takes back what its test contact was paid and what the
  // finished test manager still holds.
  assert.deepEqual(robots.finished(), [0]);
  const before = await holdings(provider, faucet.address, "lovelace");
  const fromSupplier = await sweep({ provider, network, words, account: contactAccount(0), to: faucet.address, minAda: 1_000_000n });
  const fromRobot = await sweep({ provider, network, words, account: robotAccount(0), to: faucet.address });
  robots.swept(0);
  assert.ok(fromSupplier && fromRobot);
  assert.equal(await holdings(provider, supplier.address, tusd), 0n);
  assert.equal(await holdings(provider, faucet.address, tusd), 70n * USD);
  assert.ok((await holdings(provider, faucet.address, "lovelace")) > before + 5_000_000n);
  assert.deepEqual(robots.finished(), []);
  // Nothing left to take: no transaction.
  assert.equal(await sweep({ provider, network, words, account: contactAccount(0), to: faucet.address, minAda: 1_000_000n }), null);
});
