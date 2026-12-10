// Kaja on a public test network (preprod by default):
//
//   npx tsx src/kaja-cli.ts deploy [--again]   launch the protocol's fee rate and
//                                              write ../deployments/<network>.json
//   npx tsx src/kaja-cli.ts verify             check that file against the bundled
//                                              validators and the chain
//   npx tsx src/kaja-cli.ts demo               run a whole shop once (safe, pocket,
//                                              payments, refusals, brake, fee, close)
//                                              and write ../deployments/<network>-demo.json
//
// Secrets come only from the environment (off-chain/.env.local, see
// .env.example) and are never printed. Node-only.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, deserializeAddress, MeshWallet, output, TxBuilder, type UTxO } from "@meshsdk/core";

import { findSettingsUtxo, hasBundledBlueprint } from "./contract.js";
import { type ChainProvider, createProvider, type Network, publicProviderConfig, waitForTx } from "./node.js";
import { chainTime, launchSettings, ProtocolSettings, settingsRefFor } from "./settings.js";
import { deploymentMismatches, feeTermsOf, type KajaDeployment } from "./kaja/deployment.js";
import {
  CapExceededError,
  closeWallet,
  depositToWallet,
  findWalletUtxo,
  NotASupplierError,
  payFromPocket,
  readFeeState,
  reclaimReferenceScripts,
  setSuppliers,
  topUpPocket,
} from "./kaja/pocket.js";
import {
  findRateUtxo,
  KAJA_FEE_RATE,
  launchFeeRate,
  rateOf,
  rateSettingsNft,
  TESTNET_EXAMPLE_TERMS,
} from "./kaja/protocol.js";
import { findReferenceScripts, scriptStoreAddress, scriptStoreScript } from "./kaja/references.js";
import { DAY_UTC_MINUS_3, scriptHashOf, TUSD_MAX_MINT, tusdAsset, unitOf } from "./kaja/scripts.js";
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
  walletAddress,
  walletScripts,
} from "./kaja/shop.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const TUSD = 1_000_000n;

/** A refusal the user can act on: printed as is, without a stack. */
class Stop extends Error {}

/** Mesh's providers throw strings (the response, as JSON) as well as Errors. */
const messageOf = (error: unknown): string =>
  typeof error === "string" ? error : String((error as Error)?.message ?? error);

const network = (process.env.KAJA_NETWORK ?? "preprod") as Network;
const deploymentFile = resolve(root, "deployments", `${network}.json`);
const demoFile = resolve(root, "deployments", `${network}-demo.json`);
const explorer = (hash: string) => `https://${network}.cardanoscan.io/transaction/${hash}`;

function loadEnvironment(): void {
  for (const path of [resolve(here, "../.env.local"), resolve(here, "../.env")]) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }
}

function blueprintHash(): string {
  const path = resolve(root, "blueprint/plutus.json");
  if (!existsSync(path) || !hasBundledBlueprint()) {
    throw new Stop("No compiled validators: run `just build` at the project root first.");
  }
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

async function connect(): Promise<ChainProvider> {
  if (network !== "preprod" && network !== "preview") {
    throw new Stop(`KAJA_NETWORK must be preprod or preview (got "${network}"): this tool only targets test networks.`);
  }
  const config = publicProviderConfig(network);
  if (config === null) {
    throw new Stop(
      `No provider key for ${network}. Set DEMETER_API_KEY (https://demeter.run) or BLOCKFROST_PROJECT_ID ` +
        `(https://blockfrost.io) in off-chain/.env.local; see off-chain/.env.example.`,
    );
  }
  const provider = createProvider(config);
  try {
    await provider.get("blocks/latest");
  } catch (error) {
    const status = Number(/"status":\s*(\d{3})/.exec(messageOf(error))?.[1] ?? 0);
    throw new Stop(
      status === 401 || status === 403
        ? `The provider refused the key (HTTP ${status}). Check that it is a ${network} key.`
        : `Cannot reach the ${network} provider (${status ? `HTTP ${status}` : "no answer"}).`,
    );
  }
  return provider;
}

function mnemonicFrom(variable: string): string[] {
  const words = (process.env[variable] ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    throw new Stop(`${variable} is not set: put a test wallet's recovery phrase in off-chain/.env.local (see .env.example).`);
  }
  if (![12, 15, 24].includes(words.length)) {
    throw new Stop(`${variable} does not look like a recovery phrase (expected 12, 15 or 24 words).`);
  }
  return words;
}

async function walletOf(provider: ChainProvider, words: string[], accountIndex = 0): Promise<MeshWallet> {
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
    accountIndex,
  });
  await wallet.init();
  return wallet;
}

async function lovelaceAt(provider: ChainProvider, address: string): Promise<bigint> {
  const utxos: UTxO[] = await provider.fetchAddressUTxOs(address).catch(() => []);
  return utxos
    .flatMap((u) => u.output.amount)
    .filter((a) => a.unit === "lovelace")
    .reduce((sum, a) => sum + BigInt(a.quantity), 0n);
}

async function requireAda(provider: ChainProvider, who: string, address: string, ada: bigint): Promise<void> {
  const held = await lovelaceAt(provider, address);
  if (held < ada * 1_000_000n) {
    throw new Stop(
      `The ${who} wallet (${address}) holds ${Number(held) / 1e6} ADA and needs at least ${ada}. ` +
        `Fund it from the ${network} faucet: https://docs.cardano.org/cardano-testnets/tools/faucet`,
    );
  }
}

/** Sign, submit and wait until the indexer shows the payer's new UTxOs. */
async function send(provider: ChainProvider, built: BuiltTx, payer: string): Promise<string> {
  await built.sign();
  try {
    await built.submit();
  } catch (error) {
    const cause = (error as { cause?: unknown }).cause;
    throw new Stop(`The ledger refused the transaction: ${messageOf(error)}${cause ? `; ${String(cause)}` : ""}`);
  }
  await waitForTx(provider, built.txHash, payer, 600_000);
  // A public indexer can confirm a transaction before every address it pays
  // lists the new outputs; the next transaction would then read a spent UTxO
  // (a wallet, a Settings). Wait for each address (not the shared script store).
  const store = scriptStoreAddress(network);
  let outputs: UTxO[] = [];
  for (let tries = 0; outputs.length === 0; tries++) {
    // A cache in front of the provider can still answer 404 for a little while.
    outputs = await provider.fetchUTxOs(built.txHash).catch(() => []);
    if (outputs.length === 0) {
      if (tries >= 60) throw new Stop(`The indexer does not show ${built.txHash}'s outputs yet; run again later.`);
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }
  const addresses = new Set(outputs.map((u) => u.output.address));
  for (const address of addresses) {
    if (address === store || address === payer) continue;
    for (let tries = 0; ; tries++) {
      const listed: UTxO[] = await provider.fetchAddressUTxOs(address).catch(() => []);
      if (listed.some((u) => u.input.txHash === built.txHash)) break;
      if (tries >= 60) throw new Stop(`The indexer does not list ${built.txHash}'s output at ${address} yet; run again later.`);
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }
  return built.txHash;
}

function readDeployment(): KajaDeployment {
  if (!existsSync(deploymentFile)) {
    throw new Stop(`No ${network} deployment: run \`just deploy-${network}\` in off-chain/ first.`);
  }
  return JSON.parse(readFileSync(deploymentFile, "utf-8")) as KajaDeployment;
}

function write(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`);
}

// ------------------------------------------------------------------ deploy

async function deploy(again: boolean): Promise<void> {
  const hash = blueprintHash();
  if (existsSync(deploymentFile) && !again) {
    throw new Stop(
      `${network} is already deployed (deployments/${network}.json). Run \`just verify-${network}\`, ` +
        "or pass --again to launch a new fee rate instance.",
    );
  }
  const provider = await connect();
  const operator = await walletOf(provider, mnemonicFrom("MNEMONIC"));
  const operatorAddress = await operator.getChangeAddress();
  await requireAda(provider, "operator", operatorAddress, 10n);

  const input: ShopInput = { provider, network, wallet: operator };
  console.log(`Launching the fee rate Settings on ${network} (rate ${KAJA_FEE_RATE} ppm) ...`);
  const launched = await launchFeeRate(input, { rate: KAJA_FEE_RATE, applyDelay: TESTNET_EXAMPLE_TERMS.noticeMs });
  const launchTx = await send(provider, launched.built, operatorAddress);
  const nft = rateSettingsNft(launched.deployment);
  const rateUtxo = await findRateUtxo(provider, launched.deployment, network);
  if (rateUtxo === undefined) throw new Stop("The fee rate Settings UTxO did not appear on chain.");

  const deployment: KajaDeployment = {
    network,
    blueprintHash: hash,
    deployedAt: new Date().toISOString(),
    operatorAddress,
    feeRate: {
      settings: launched.deployment,
      policyId: nft.policyId,
      address: rateUtxo.output.address,
      rate: KAJA_FEE_RATE.toString(),
      noticeMs: TESTNET_EXAMPLE_TERMS.noticeMs,
      launchTx,
    },
    pocketFeeTerms: {
      maxRate: TESTNET_EXAMPLE_TERMS.maxRate.toString(),
      threshold: TESTNET_EXAMPLE_TERMS.threshold.toString(),
    },
    tusd: tusdAsset(),
    scriptStore: { address: scriptStoreAddress(network), scriptHash: scriptHashOf(scriptStoreScript()) },
  };
  write(deploymentFile, deployment);
  console.log(`Wrote deployments/${network}.json. Launch: ${explorer(launchTx)}`);
}

// ------------------------------------------------------------------ verify

async function verify(): Promise<void> {
  const d = readDeployment();
  const problems = deploymentMismatches(d);
  if (d.blueprintHash !== blueprintHash()) {
    problems.push("the validators were rebuilt since the deployment (blueprint/plutus.json changed)");
  }
  const provider = await connect();
  const rateUtxo = await findRateUtxo(provider, d.feeRate.settings, network);
  if (rateUtxo === undefined) problems.push("the fee rate Settings UTxO is not on chain");
  else if (rateOf(rateUtxo).toString() !== d.feeRate.rate) {
    problems.push(`the rate in force is ${rateOf(rateUtxo)} ppm, the file says ${d.feeRate.rate}`);
  }
  if (problems.length > 0) throw new Stop(`deployments/${network}.json does not match:\n- ${problems.join("\n- ")}`);
  console.log(`deployments/${network}.json matches the bundled validators and the chain.`);
}

// ------------------------------------------------------------------ demo

type Step = { step: string; tx?: string; fee?: string; refusedBy?: string; error?: string };

async function demo(): Promise<void> {
  const d = readDeployment();
  if (deploymentMismatches(d).length > 0) throw new Stop(`deployments/${network}.json does not match the validators: run verify.`);
  const provider = await connect();
  const words = mnemonicFrom(process.env.OWNER_MNEMONIC ? "OWNER_MNEMONIC" : "MNEMONIC");
  // The manager, a supplier and a stranger are further accounts of the owner's
  // phrase, so whatever they are left with stays recoverable.
  const owner = await walletOf(provider, words, 0);
  const manager = await walletOf(provider, words, 1);
  const supplier = await (await walletOf(provider, words, 2)).getChangeAddress();
  const stranger = await (await walletOf(provider, words, 3)).getChangeAddress();
  const ownerAddress = await owner.getChangeAddress();
  const managerAddress = await manager.getChangeAddress();
  await requireAda(provider, "owner", ownerAddress, 400n);

  const asOwner: ShopInput = { provider, network, wallet: owner };
  const asManager: ShopInput = { provider, network, wallet: manager };
  const steps: Step[] = [];
  const record: Record<string, unknown> = { network, startedAt: new Date().toISOString(), steps };
  const save = () => write(demoFile, record);
  const run = async (step: string, built: BuiltTx, payer = ownerAddress) => {
    console.log(`${step} ...`);
    const tx = await send(provider, built, payer);
    steps.push({ step, tx, fee: built.fee.toString() });
    save();
    console.log(`  ${explorer(tx)}`);
    return tx;
  };
  const refused = async (step: string, attempt: Promise<unknown>, script: string, name: string) => {
    console.log(`${step} ...`);
    try {
      await attempt;
    } catch (error) {
      const message = messageOf(error);
      if (error instanceof CapExceededError || error instanceof NotASupplierError || message.includes(script)) {
        steps.push({ step, refusedBy: name, error: message.split("\n")[0] });
        save();
        console.log(`  refused: ${message.split("\n")[0]}`);
        return;
      }
      throw error;
    }
    throw new Stop(`${step}: expected a refusal by ${name}, but the transaction was built`);
  };
  const tusd = unitOf(tusdAsset());

  // A wallet's seed must be a UTxO that holds only ADA, and the owner's
  // change also carries tUSD: split one off right before planning a wallet.
  const ensureSeed = async () => {
    const utxos: UTxO[] = await provider.fetchAddressUTxOs(ownerAddress);
    if (utxos.some((u) => u.output.amount.every((a) => a.unit === "lovelace"))) return;
    await run(
      "Owner splits off ADA-only UTxOs (a wallet seed and collateral)",
      await new TxBuilder({ network, provider }).build(
        [1, 2].map(() => output({ address: ownerAddress, value: { lovelace: 20_000_000n } })),
        { payer: owner },
      ),
    );
  };

  // tUSD from the faucet, the shop's pause flag, the safe.
  await run("Owner mints 1,000 tUSD from the test faucet", await mintTusd(asOwner, TUSD_MAX_MINT));
  const pause = await launchSettings({ provider, network, wallet: owner, applyDelay: 0 });
  await run("Owner launches the shop's pause flag (library Settings)", pause.built);
  const pauseRef = settingsRefFor(pause.deployment, 0);
  const brake = new ProtocolSettings({ provider, network, wallet: owner, deployment: pause.deployment });

  const create = async (name: string, plan: WalletPlan) => {
    for (let built = await publishWalletScripts(asOwner, plan); built; built = await publishWalletScripts(asOwner, plan)) {
      await run(`Owner publishes the ${name}'s scripts as reference scripts`, built);
    }
    // A public indexer can list an address's new outputs a little later than
    // it confirms the transaction: wait until every script is there.
    const all = walletScripts(plan);
    for (let tries = 0; ; tries++) {
      const found = await findReferenceScripts(provider, network, all, plan.ownerKeyHash).catch(() => new Map());
      if (found.size === all.length) break;
      if (tries >= 30) throw new Stop(`Only ${found.size} of the ${name}'s ${all.length} reference scripts are visible on chain.`);
      await new Promise((r) => setTimeout(r, 5_000));
    }
    await run(`Owner creates the ${name} (smart wallet, signer Settings, rules registered)`, await createWallet(asOwner, plan));
  };
  await ensureSeed();
  const safe = await planSafe(asOwner, { floorApplyDelay: 60_000 });
  await create("safe", safe);
  await run("Owner deposits 500 tUSD into the safe", await depositToWallet(asOwner, safe, 500n * TUSD));

  await ensureSeed();
  let pocket: PocketPlan = await planPocket(asOwner, {
    floorApplyDelay: 60_000,
    rules: {
      managerKeyHash: deserializeAddress(managerAddress).pubKeyHash,
      suppliers: [supplier],
      fee: feeTermsOf(d),
      cap: 50n * TUSD,
      ...DAY_UTC_MINUS_3,
      pauseSettings: { policyId: pauseRef.policyId, tokenName: pauseRef.tokenName },
      pendingPauseTtl: 600_000,
    },
  });
  await create("pocket", pocket);
  record.shop = {
    ownerAddress,
    managerAddress,
    supplierAddress: supplier,
    safeAddress: walletAddress(safe, network),
    pocketAddress: walletAddress(pocket, network),
    pocketRules: Object.fromEntries(
      Object.entries(pocketRuleScripts(pocket)).map(([name, script]) => [name, scriptHashOf(script)]),
    ),
    pauseSettingsPolicyId: pauseRef.policyId,
    safePlan: safe,
    pocketPlan: pocket,
  };
  save();
  await run("Owner tops up the pocket with 100 tUSD from the safe, in one transaction", await topUpPocket(asOwner, safe, pocket, 100n * TUSD));

  // The manager needs ADA for network fees and collateral.
  if ((await lovelaceAt(provider, managerAddress)) < 15_000_000n) {
    const builder = new TxBuilder({ network, provider });
    await run(
      "Owner sends the manager 30 ADA for network fees",
      await builder.build(
        [
          output({ address: managerAddress, value: { lovelace: 10_000_000n } }),
          output({ address: managerAddress, value: { lovelace: 20_000_000n } }),
        ],
        { payer: owner },
      ),
    );
  }

  const rules = pocketRuleScripts(pocket);
  const rateSettingsUtxo = async () => (await findRateUtxo(provider, d.feeRate.settings, network))!;
  const pauseSettingsUtxo = async () => (await findSettingsUtxo(provider, pauseRef))!;
  const pay = async (as: ShopInput, to: string, amount: bigint, extra: object = {}) =>
    payFromPocket(as, pocket, {
      to,
      amount,
      now: await chainTime(provider),
      pauseSettingsUtxo: await pauseSettingsUtxo(),
      rateSettingsUtxo: await rateSettingsUtxo(),
      ...extra,
    });

  await run("Manager pays the supplier 30 tUSD (within the 50 tUSD daily cap; 1 % fee accrues)", await pay(asManager, supplier, 30n * TUSD), managerAddress);
  await refused("Manager tries 30 tUSD more the same day", pay(asManager, supplier, 30n * TUSD, { checkCap: false }), scriptHashOf(rules.dailyCap), "daily_cap_token");
  await refused("Manager tries to pay 5 tUSD to an unlisted address", pay(asManager, stranger, 5n * TUSD, { checkSupplier: false }), scriptHashOf(rules.suppliers), "suppliers_only");

  const paused = await brake.proposePaused(true);
  await run("Owner pulls the brake (pause proposed: binds at once)", paused.built);
  await refused("Manager tries to pay 19 tUSD while the pause is proposed", pay(asManager, supplier, 19n * TUSD), scriptHashOf(rules.brake), "brake");
  await untilChain(provider, paused.applyAfter);
  await run("Owner applies the pause", await brake.apply());
  const released = await brake.proposePaused(false);
  await run("Owner proposes the release", released.built);
  await refused("Manager tries to pay 19 tUSD while only the release is proposed", pay(asManager, supplier, 19n * TUSD), scriptHashOf(rules.brake), "brake");
  await untilChain(provider, released.applyAfter);
  await run("Owner applies the release", await brake.apply());

  await run("Manager pays the supplier 19 tUSD; the fee owed reaches the threshold and is settled to the protocol", await pay(asManager, supplier, 19n * TUSD), managerAddress);
  const afterFee = (await findWalletUtxo(provider, pocket, network))!;
  record.feeOwedAfterSettlement = readFeeState(afterFee, pocket).owed.toString();

  const edited = await setSuppliers(asOwner, pocket, { suppliers: [supplier, stranger], rateSettingsUtxo: await rateSettingsUtxo() });
  await run("Owner adds a supplier to the pocket's list", edited.built);
  pocket = edited.plan;
  await run("Owner pays the new supplier 10 tUSD past the day's cap (the fee still accrues)", await pay(asOwner, stranger, 10n * TUSD));
  await run("Owner closes the pocket and takes what is left", await closeWallet(asOwner, pocket));
  for (let tries = 0; (await findWalletUtxo(provider, pocket, network)) !== undefined; tries++) {
    if (tries >= 60) throw new Stop("The indexer still lists the closed pocket; run again later.");
    await new Promise((r) => setTimeout(r, 5_000));
  }
  const reclaim = await reclaimReferenceScripts(asOwner, pocket);
  if (reclaim) await run("Owner takes back the ADA of the pocket's reference scripts", reclaim);

  record.finishedAt = new Date().toISOString();
  record.protocolReceivedTusd = (
    await provider.fetchAddressUTxOs(d.operatorAddress)
  )
    .flatMap((u) => u.output.amount)
    .filter((a) => a.unit === tusd)
    .reduce((sum, a) => sum + BigInt(a.quantity), 0n)
    .toString();
  save();
  console.log(`Done. Wrote deployments/${network}-demo.json.`);
}

async function untilChain(provider: ChainProvider, time: number): Promise<void> {
  console.log(`  waiting for the chain to pass ${new Date(time).toISOString()} ...`);
  const deadline = Date.now() + 15 * 60_000;
  while ((await chainTime(provider)) <= time) {
    if (Date.now() > deadline) throw new Stop("The chain did not advance in time.");
    await new Promise((r) => setTimeout(r, 10_000));
  }
}

// ------------------------------------------------------------------ table

/** The README's tables, from the deployment files (no network access). */
function table(): void {
  const d = readDeployment();
  const addr = (a: string) => `[\`${a.slice(0, 20)}…${a.slice(-6)}\`](https://${network}.cardanoscan.io/address/${a})`;
  const tx = (h: string) => `[\`${h.slice(0, 10)}…\`](${explorer(h)})`;
  const out: string[] = [
    "| What | Address or policy id |",
    "|---|---|",
    `| tUSD test stablecoin (minting policy) | \`${d.tusd.policyId}\` |`,
    `| Reference-script store (\`script_store\`) | ${addr(d.scriptStore.address)} |`,
    `| Fee rate Settings (library \`settings\`), NFT policy | \`${d.feeRate.policyId}\` |`,
    `| Fee rate Settings UTxO | ${addr(d.feeRate.address)} (launched in ${tx(d.feeRate.launchTx)}) |`,
    `| Protocol fee address (operator) | ${addr(d.operatorAddress)} |`,
  ];
  if (existsSync(demoFile)) {
    const demo = JSON.parse(readFileSync(demoFile, "utf-8")) as {
      shop?: { safeAddress: string; pocketAddress: string; pocketRules: Record<string, string>; pauseSettingsPolicyId: string };
      steps: Step[];
    };
    if (demo.shop) {
      out.push(
        `| Demo shop: safe (library \`smart_wallet\`) | ${addr(demo.shop.safeAddress)} |`,
        `| Demo shop: pocket (library \`smart_wallet\`, closed at the end of the demo) | ${addr(demo.shop.pocketAddress)} |`,
        `| Demo shop: pause flag (library \`settings_typed\`), NFT policy | \`${demo.shop.pauseSettingsPolicyId}\` |`,
        ...Object.entries(demo.shop.pocketRules).map(([rule, hash]) => `| Demo pocket rule \`${rule}\` (stake script hash) | \`${hash}\` |`),
      );
    }
    out.push("", "| Step | Transaction |", "|---|---|");
    for (const step of demo.steps) {
      out.push(`| ${step.step} | ${step.tx ? tx(step.tx) : `refused: the \`${step.refusedBy}\` script fails, so no valid transaction exists`} |`);
    }
  }
  console.log(out.join("\n"));
}

// ------------------------------------------------------------------ main

async function main(): Promise<void> {
  loadEnvironment();
  const [command, ...args] = process.argv.slice(2);
  if (command === "deploy") return deploy(args.includes("--again"));
  if (command === "verify") return verify();
  if (command === "demo") return demo();
  if (command === "table") return table();
  throw new Stop("Usage: kaja-cli.ts deploy [--again] | verify | demo | table");
}

main().catch((error: unknown) => {
  if (error instanceof Stop) {
    console.error(`kaja: ${error.message}`);
  } else {
    // Unexpected: the message only. Error objects can carry request details.
    console.error(`kaja: unexpected error: ${messageOf(error).slice(0, 2000)}`);
  }
  process.exit(1);
});
