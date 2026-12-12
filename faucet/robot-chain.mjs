// The chain side of the faucet's test helpers: the test managers' wallets
// and payments (robot.mjs), and the test contacts every new safe starts with.
// All keys are derived from the faucet's own recovery phrase, on the server.
import { MeshWallet, output, TxBuilder } from "@meshsdk/core";
import { findSettingsUtxo, findWalletUtxo, payFromPocket, settingsRefFor, tusdAsset, unitOf } from "kaja-off-chain";

const ADA = 1_000_000n;
/** Accounts of the faucet's phrase: the test contacts, then one per test manager. */
const CONTACTS_ACCOUNT = 900;
const ROBOTS_ACCOUNT = 1_000;

/**
 * The people a new safe on the test network starts with: a supplier, the
 * landlord, a bakery and an employee. Each one's card in the app shows these.
 */
export const TEST_CONTACTS = [
  { name: "Distribuidora Sur", category: "supplier", trade: "Bebidas y almacén", alias: "distrisur", note: "Entrega martes y viernes" },
  { name: "Inmobiliaria Norte", category: "rent", trade: "Alquiler del local", alias: "inmonorte", note: "Vence el 1 de cada mes" },
  { name: "Panadería Don José", category: "supplier", trade: "Pan y facturas", alias: "donjose", note: "Pedido de todas las semanas" },
  { name: "Lucía Gómez", category: "wages", trade: "Atención al público", alias: "luciagomez", note: "Cobra cada 15 días" },
];

import { submitSurely } from "./sender.mjs";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForTx(provider, txHash, tries = 60) {
  for (let i = 0; i < tries; i++) {
    if ((await provider.fetchUTxOs(txHash).catch(() => [])).length > 0) return;
    await wait(3000);
  }
  throw new Error(`the transaction ${txHash} did not show up`);
}

async function derived(provider, words, account) {
  const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words }, accountIndex: account });
  await wallet.init();
  return { wallet, address: await wallet.getChangeAddress() };
}

/** The test contacts' addresses: wallets of the faucet's phrase, so payments to them stay on our side. */
export async function testContacts(provider, words) {
  return Promise.all(TEST_CONTACTS.map(async (c, i) => ({ ...c, address: (await derived(provider, words, CONTACTS_ACCOUNT + i)).address })));
}

/**
 * Bring back to the faucet what a wallet of its phrase holds (a test contact
 * that was paid, a test manager that finished): all its ADA and tokens, in
 * one transaction it pays for. Nothing when it holds less than `minAda`.
 */
export async function sweep({ provider, network, words, account, to, minAda = 3n * ADA }) {
  const { wallet, address } = await derived(provider, words, account);
  // A provider that fails is an error, not an empty wallet (it would be marked taken back).
  const utxos = await provider.fetchAddressUTxOs(address);
  const lovelace = utxos.flatMap((u) => u.output.amount).filter((a) => a.unit === "lovelace").reduce((t, a) => t + BigInt(a.quantity), 0n);
  if (lovelace < minAda) return null;
  const built = await new TxBuilder({ network, provider }).build([], { payer: wallet, sendAllTo: to });
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash);
  return { txHash: built.txHash, lovelace };
}

export const contactAccount = (i) => CONTACTS_ACCOUNT + i;
export const robotAccount = (index) => ROBOTS_ACCOUNT + index;

/**
 * What a test manager needs from the chain. `enqueue` runs a job that spends
 * the faucet's wallet after the previous one (the faucet's own queue).
 */
export function robotChain({ provider, network, words, faucetWallet, enqueue, tipTime, ttlMs }) {
  return {
    walletFor: (index) => derived(provider, words, ROBOTS_ACCOUNT + index),

    /** Test ADA for the network fees: two coins, one of them for collateral. */
    fund: (address) =>
      enqueue(async () => {
        const built = await new TxBuilder({ network, provider }).build(
          [output({ address, value: { lovelace: 6n * ADA } }), output({ address, value: { lovelace: 5n * ADA } })],
          { payer: faucetWallet },
        );
        await built.sign();
        await submitSurely({ txHash: built.txHash, submit: () => built.submit(), seen: (h) => provider.fetchUTxOs(h).then((u) => u.length > 0) });
        await waitForTx(provider, built.txHash);
        return built.txHash;
      }),

    async pocketBalance(view) {
      const utxo = await findWalletUtxo(provider, view.manager.pocket, network);
      return BigInt(utxo?.output.amount.find((a) => a.unit === unitOf(tusdAsset()))?.quantity ?? "0");
    },

    /** `onSent(txHash)` hears of it as soon as it is sent, before it shows on chain. */
    async pay(view, wallet, { to, amount, note }, onSent = () => {}) {
      const [safeUtxo, pauseSettingsUtxo] = await Promise.all([
        findWalletUtxo(provider, view.safe, network),
        findSettingsUtxo(provider, settingsRefFor(view.pause, 0)),
      ]);
      if (!safeUtxo || !pauseSettingsUtxo) throw new Error("the safe or the brake could not be read");
      const built = await payFromPocket({ provider, network, wallet }, view.manager.pocket, { to, amount, note, now: await tipTime(), pauseSettingsUtxo, safeUtxo, ttlMs });
      await built.sign();
      await submitSurely({ txHash: built.txHash, submit: () => built.submit(), seen: (h) => provider.fetchUTxOs(h).then((u) => u.length > 0) });
      onSent(built.txHash);
      await waitForTx(provider, built.txHash).catch(() => {});
      return built.txHash;
    },
  };
}
