// Kaja's test-ADA faucet, for the web's "try without a wallet" mode: a small
// HTTP service that sends test ADA on preprod from a wallet dedicated to it.
//
//   POST /grifo  {"address": "addr_test1..."}  ->  {"txHash": "..."}
//   GET  /grifo/health                         ->  {"ok": true, "balanceAda": 1234, "visitorsLeft": 4, "low": true}
//   GET  /grifo/contacts                       ->  the test contacts a new safe starts with
//   POST /grifo/robots {"invite", "token"}     ->  a test manager takes the invitation
//
// It also keeps the app's shared board (board.mjs): invitations from an
// owner to a manager, and a manager's approval requests. Public data only.
//
// Preprod only. The wallet's recovery phrase is read from a file outside the
// repository (FAUCET_WALLET_FILE, a JSON file {"mnemonic": "..."}, mode 600)
// and never printed. Chain access is Koios, which needs no key. See README.md.
import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { join } from "node:path";

import { BlockfrostProvider, KoiosProvider, mConStr0, MeshWallet, mint, output, TxBuilder } from "@meshsdk/core";

import { Board, BoardError, httpStatus } from "./board.mjs";
import { askProvider, Budget, cacheable, cleanQuery, route, ShortCache } from "./chain.mjs";
import { clientIp, isTestAddress, Limits, readJsonOr, sameSiteJson, writeAtomic } from "./limits.mjs";
import { paysForItself, soundSchedule } from "./keeper.mjs";
import { killPool, oneAtATime, Pool, poolProcesses, poolWaits, redact, strayAction } from "./pool.mjs";
import { Robots } from "./robot.mjs";
import { SendQueue, settledAt, submitSurely } from "./sender.mjs";
import { contactAccount, robotAccount, robotChain, sweep, TEST_CONTACTS, testContacts } from "./robot-chain.mjs";

const env = (name, fallback) => (process.env[name] ?? "").trim() || fallback;
const PORT = Number(env("FAUCET_PORT", "3071"));
const HOST = env("FAUCET_HOST", "127.0.0.1");
// Measured on preprod (11 December): the whole trial (the safe, the sample
// schedule, a test manager's pocket, a payment and a link) uses 234 tADA,
// most of it set aside in the wallets' reference scripts and deposits.
const AMOUNT_ADA = BigInt(env("FAUCET_AMOUNT_ADA", "260"));
const MIN_BALANCE_ADA = BigInt(env("FAUCET_MIN_BALANCE_ADA", "200"));
/** Test dollars minted for each visitor (6 decimals; the tUSD policy allows up to 1,000 a transaction). */
const USD_AMOUNT = BigInt(env("FAUCET_USD", "1000")) * 1_000_000n;
const WALLET_FILE = env("FAUCET_WALLET_FILE", "");
/** Only for a local web dev server on another origin; behind Caddy the web is same-origin. */
const ALLOW_ORIGIN = env("FAUCET_ALLOW_ORIGIN", "");
const ADA = 1_000_000n;
/** Where the shared board is kept (invitations and requests: public data only). */
const DATA_DIR = env("FAUCET_DATA_DIR", new URL("./data", import.meta.url).pathname);
const board = new Board(DATA_DIR);

function loadWords() {
  if (!WALLET_FILE) throw new Error("FAUCET_WALLET_FILE is not set");
  if ((statSync(WALLET_FILE).mode & 0o077) !== 0) throw new Error("FAUCET_WALLET_FILE must be readable by its owner only (chmod 600)");
  const words = String(JSON.parse(readFileSync(WALLET_FILE, "utf-8")).mnemonic ?? "").trim().split(/\s+/);
  if (![12, 15, 24].includes(words.length)) throw new Error("FAUCET_WALLET_FILE has no recovery phrase");
  return words;
}

/**
 * The provider key for the chain pass-through (/grifo/chain/*), from the
 * environment only. Without it, the pass-through is off and the faucet reads
 * the chain through Koios.
 */
// The same key the off-chain tools read (DEMETER_API_KEY) works here too.
const CHAIN_KEY = (env("DEMETER_PROJECT_ID", "") || env("DEMETER_API_KEY", "")).replace(/^dmtr_/, "");
const CHAIN_BASE = env("CHAIN_UPSTREAM", "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0").replace(/\/+$/, "");
const chainCache = new ShortCache();
/** Until when the provider is taken as busy (it answered 429): the pool's browser waits meanwhile. */
let providerBusyUntil = 0;
/** When a visitor's page last read the chain; the pool's reads allowed a minute meanwhile. */
let lastVisitorRead = 0;
let lastBudgetLog = 0;
const poolReads = new Budget(Number(env("FAUCET_POOL_READS_WHILE_VISITORS", "40")));

// Per page (the app sends a random id per tab, x-kaja-session), so an owner
// and a manager on one wifi do not share one budget; and per connection, a
// larger one, so new ids buy nothing.
const chainBudget = new Budget(Number(env("CHAIN_PER_MINUTE", "600")));
const chainBudgetIp = new Budget(Number(env("CHAIN_PER_MINUTE_IP", "1500")));
const sessionOf = (req) => String(req.headers["x-kaja-session"] ?? "").replace(/[^\w-]/g, "").slice(0, 40);
/** Transactions sent or evaluated, per visitor: a few a minute is a busy person. */
const submitBudget = new Budget(Number(env("CHAIN_SUBMITS_PER_MINUTE", "30")));
/** And for everyone together: the provider's own limit is not ours to spend in one minute. */
const chainBudgetAll = new Budget(Number(env("CHAIN_PER_MINUTE_ALL", "6000")));

/** The faucet's own provider: the same upstream as the pass-through when the key is set. */
function provider0() {
  if (!CHAIN_KEY) return koios();
  const provider = new BlockfrostProvider(CHAIN_BASE);
  provider._axiosInstance.defaults.headers.common.project_id = CHAIN_KEY;
  return provider;
}

/** Mesh's KoiosProvider sends "Authorization: Bearer undefined" without a token, which Koios refuses. */
function koios() {
  const provider = new KoiosProvider("preprod");
  const http = provider._axiosInstance;
  delete http.defaults.headers.Authorization;
  delete http.defaults.headers.common?.Authorization;
  return provider;
}

const provider = provider0();
// Every transaction the service sends itself (payments, test managers, the
// executor) changes address lists: the pass-through's cache forgets them.
{
  const submitTx = provider.submitTx.bind(provider);
  provider.submitTx = (tx) => submitTx(tx).finally(() => chainCache.forgetAddresses());
}
const words = loadWords();
const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
await wallet.init();
const faucetAddress = await wallet.getChangeAddress();
const limits = new Limits({
  everyMs: Number(env("FAUCET_EVERY_MINUTES", "10")) * 60_000,
  perIpPerDay: Number(env("FAUCET_PER_IP_PER_DAY", "5")),
  perDay: Number(env("FAUCET_PER_DAY", "25")),
  topupsPerAddress: Number(env("FAUCET_TOPUPS_PER_ADDRESS", "3")),
  file: join(DATA_DIR, "limits.json"),
});
/** A top-up for an address it already funded: test ADA only, for when its operations used up what it got. */
const TOPUP_ADA = BigInt(env("FAUCET_TOPUP_ADA", "60"));
/** Visitors' worth of ADA it keeps back: below this it says it is busy, so the last ones are not given away. */
const RESERVE_VISITORS = BigInt(env("FAUCET_RESERVE_VISITORS", "2"));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The faucet's ADA. A provider that fails is an error, never a balance of 0
 * (which would say the faucet is empty): with the provider key it asks the
 * address itself, where "not found" is an address never paid.
 */
async function balance() {
  if (CHAIN_KEY) {
    const r = await fetch(`${CHAIN_BASE}/addresses/${faucetAddress}`, { headers: { project_id: CHAIN_KEY }, signal: AbortSignal.timeout(20_000) });
    if (r.status === 404) return 0n;
    if (!r.ok) throw Object.assign(new Error(`the provider answered ${r.status}`), { status: 503 });
    const body = await r.json();
    return BigInt(body.amount?.find((a) => a.unit === "lovelace")?.quantity ?? "0");
  }
  const utxos = await provider.fetchAddressUTxOs(faucetAddress);
  return utxos.flatMap((u) => u.output.amount).filter((a) => a.unit === "lovelace").reduce((t, a) => t + BigInt(a.quantity), 0n);
}

/** Whether the chain shows a transaction (an error when the provider cannot say). */
async function seen(txHash) {
  return (await provider.fetchUTxOs(txHash)).length > 0;
}

/**
 * Sign and send one of the faucet's transactions, sure of the answer
 * (sender.mjs): a lost or late answer is checked on the chain first. Returns
 * what the queue needs to wait until it settled.
 */
async function sendBuilt(built) {
  await built.sign();
  // Failing from here on, it may still go in later: the visitor's turn is not given back.
  const txHash = await submitSurely({ txHash: built.txHash, submit: () => built.submit(), seen }).catch((error) => {
    // The ledger's own refusal: it surely did not go (the visitor's turn is given back).
    const text = `${error?.message ?? error} ${error?.cause ?? ""}`;
    const refused = /BadInputs|ValueNotConserved|OutsideValidity|ScriptFailure|FeeTooSmall|ConwayUtxowFailure|MissingVKey/.test(text);
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), { maybeSent: !refused });
  });
  return { txHash, inputs: (built.inputs ?? []).map((i) => ({ txHash: i.txHash, outputIndex: i.outputIndex })) };
}

// One payment at a time: each spends the faucet's own outputs, so the next
// waits until the chain shows the last one and no longer lists the coins it
// spent; nothing can hold the queue for good (sender.mjs).
const queue = new SendQueue({ settle: (r) => settledAt({ ...r, seen, listed: () => provider.fetchAddressUTxOs(faucetAddress) }) });

function pay(address, { topup = false } = {}) {
  return queue.run(async () => {
    // A visitor's payment keeps the reserve back; a top-up only the reserve itself.
    if ((await balance()) < (MIN_BALANCE_ADA + (topup ? TOPUP_ADA + AMOUNT_ADA * RESERVE_VISITORS : AMOUNT_ADA * (1n + RESERVE_VISITORS))) * ADA) throw Object.assign(new Error("the test network is in high demand; try again in a few minutes"), { status: 503 });
    const builder = new TxBuilder({ network: "preprod", provider });
    if (topup) {
      // Two coins when it is enough for two (operations that run together spend one each).
      const coins = TOPUP_ADA >= 40n ? [TOPUP_ADA - 20n, 20n] : [TOPUP_ADA];
      return sendBuilt(await builder.build(coins.map((ada) => output({ address, value: { lovelace: ada * ADA } })), { payer: wallet }));
    }
    // Everything a new business needs, in one transaction: its test ADA, split
    // so that its first transactions can go out at the same time (two coins
    // of 20 for the wallet seeds and the brake, one of 10 for collateral), and
    // test dollars from the open tUSD faucet policy.
    const { TUSD_ASSET_NAME, tusdAsset, tusdScript, unitOf } = await import("kaja-off-chain");
    const built = await builder.build(
      [
        output({ address, value: { lovelace: (AMOUNT_ADA - 50n) * ADA, [unitOf(tusdAsset())]: USD_AMOUNT } }),
        output({ address, value: { lovelace: 20n * ADA } }),
        output({ address, value: { lovelace: 20n * ADA } }),
        output({ address, value: { lovelace: 10n * ADA } }),
        USD_AMOUNT > 0n && mint.plutus({ script: tusdScript(), redeemer: { data: mConStr0([]) }, assets: { [TUSD_ASSET_NAME]: USD_AMOUNT } }),
      ],
      { payer: wallet },
    );
    return sendBuilt(built);
  }).then((r) => r.txHash);
}

function send(res, status, body, origin) {
  const headers = { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" };
  // A refusal for going too fast says when to come back (the app waits that long).
  if (status === 429) headers["retry-after"] = "5";
  if (ALLOW_ORIGIN && origin === ALLOW_ORIGIN) Object.assign(headers, { "access-control-allow-origin": origin, "access-control-allow-headers": "content-type" });
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

/** A board token on a read: in a header, so it stays out of any address log (the query still works, for pages not yet reloaded). */
const tokenOf = (req, url) => String(req.headers["x-kaja-token"] ?? "") || (url.searchParams.get("token") ?? "");
// The pool's own browser (pool-fill.mjs) marks its requests with a secret made
// at start and known to this process and its child only: they count as one
// visitor of their own per business prepared, not as the server's address.
const POOL_SECRET = randomBytes(24).toString("hex");
let poolRun = randomBytes(6).toString("hex");
const fromPool = (req) => {
  const given = Buffer.from(String(req.headers["x-kaja-pool"] ?? ""));
  const secret = Buffer.from(POOL_SECRET);
  return given.length === secret.length && timingSafeEqual(given, secret);
};
const ipOf = (req) => (fromPool(req) ? `pool:${poolRun}` : clientIp(req.headers, req.socket.remoteAddress));

/** A small budget for board writes: 60 a minute per visitor. */
const writes = new Map();
function writeAllowed(ip, now = Date.now()) {
  const recent = (writes.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 60) return false;
  recent.push(now);
  writes.set(ip, recent);
  return true;
}

/** Forward one allowed request to the upstream API, with the key; cache what may be. */
async function passThrough(req, res, path, search, origin) {
  const ttl = route(req.method, path);
  if (ttl === null) return send(res, 404, { error: "not available" }, origin);
  const url = `${CHAIN_BASE}/${path}${cleanQuery(search)}`;
  // Address lists forgotten while this read was out (a transaction was sent) are not kept from it.
  const seen = chainCache.seen;
  if (req.method === "GET") {
    const hit = chainCache.get(url);
    if (hit) return reply(res, hit.status, hit.type, hit.body);
  }
  // Only what reaches the provider counts against a visitor's budget.
  const refusedBy = !chainBudget.allow(`${ipOf(req)}|${sessionOf(req)}`) ? "page" : !chainBudgetIp.allow(ipOf(req)) ? "connection" : !chainBudgetAll.allow("all") ? "all visitors" : null;
  if (refusedBy) {
    // Which budget said no, once in a while (no address, no page id): to tell a page reading too much from a crowd on one wifi.
    if (Date.now() - lastBudgetLog > 10_000) {
      lastBudgetLog = Date.now();
      console.error(`${new Date().toISOString()} chain: a read refused by the ${refusedBy} budget (${path.split("/")[0]})`);
    }
    return send(res, 429, { error: "too many requests; slow down" }, origin);
  }
  if (req.method === "POST" && !submitBudget.allow(ipOf(req))) return send(res, 429, { error: "too many transactions; slow down" }, origin);
  let payload;
  if (req.method === "POST") {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 64_000) return send(res, 413, { error: "request too large" }, origin);
      chunks.push(chunk);
    }
    payload = Buffer.concat(chunks);
  }
  // Visitors first: the pool's own browser waits while the provider is busy,
  // and goes slowly (POOL_READS_WHILE_VISITORS a minute) while visitors use it.
  if (fromPool(req)) {
    while (poolWaits({ now: Date.now(), busyUntil: providerBusyUntil, lastVisitorRead, allow: () => poolReads.allow("pool") })) await new Promise((r) => setTimeout(r, 2_000));
  } else lastVisitorRead = Date.now();
  const upstream = await askProvider(
    () =>
      fetch(url, {
        method: req.method,
        headers: { project_id: CHAIN_KEY, ...(payload ? { "content-type": req.headers["content-type"] ?? "application/cbor" } : {}) },
        body: payload,
        signal: AbortSignal.timeout(30_000),
      }),
    { method: req.method, onBusy: () => (providerBusyUntil = Date.now() + 60_000) },
  );
  const body = Buffer.from(await upstream.arrayBuffer());
  const type = upstream.headers.get("content-type") ?? "application/json";
  // Kept only when it is a real answer: valid JSON with something in it.
  // Kept: real answers for their time; an empty list for a few seconds.
  // A transaction sent: every address list is read again.
  if (req.method === "POST" && path === "tx/submit" && upstream.status < 300) chainCache.forgetAddresses();
  if (req.method === "GET" && upstream.status === 200) {
    if (cacheable(body)) chainCache.set(url, { status: 200, type, body }, ttl, Date.now(), seen);
    else if (body.toString("utf-8").trim() === "[]") chainCache.set(url, { status: 200, type, body }, Math.min(ttl, 4), Date.now(), seen);
  }
  // "Not there yet" is a normal answer while waiting for a transaction, or for
  // an empty address: say it as an empty list, not as a failed request in the
  // visitor's console (the app reads both the same way).
  if (req.method === "GET" && upstream.status === 404) {
    const tx = /^txs\/([0-9a-f]{64})\/utxos$/.exec(path);
    if (tx) return reply(res, 200, "application/json", Buffer.from(JSON.stringify({ hash: tx[1], inputs: [], outputs: [] })));
    if (/^addresses\/[a-z0-9_]+\/utxos(\/[a-z0-9]+)?$/.test(path)) return reply(res, 200, "application/json", Buffer.from("[]"));
    // A handle ($name) nobody holds: no holders, not an error.
    if (/^assets\/[0-9a-f]{56,120}\/addresses$/.test(path)) return reply(res, 200, "application/json", Buffer.from("[]"));
  }
  if (upstream.status >= 400 && upstream.status !== 404) console.error(`${new Date().toISOString()} chain ${req.method} ${path.slice(0, 60)} -> ${upstream.status} ${body.toString("utf-8").slice(0, 1500)}`);
  return reply(res, upstream.status, type, body);
}

function reply(res, status, type, body) {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(body);
}

async function body(req, limit) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > limit) throw new BoardError(413, "request too large");
  }
  try {
    return JSON.parse(raw || "{}");
  } catch {
    throw new BoardError(400, "send JSON");
  }
}

/** Run a job that spends the faucet's wallet after the one before it. */
/** Other jobs on the faucet's wallet (test managers' fees, taking back), in the same queue. */
const enqueue = (task) => queue.run(task, "a job");

// The test helpers for one person trying everything alone: test contacts,
// and test managers (robot.mjs). Test network only, like the faucet.
const contacts = testContacts(provider, words);
const robots = new Robots({
  board,
  dir: DATA_DIR,
  chain: robotChain({ provider, network: "preprod", words, faucetWallet: wallet, enqueue, tipTime: () => tipTime() }),
  maxActive: Number(env("ROBOTS_ACTIVE", "10")),
  perIpPerDay: Number(env("ROBOTS_PER_IP_PER_DAY", "3")),
});
const robotTick = () => robots.tick().catch((error) => console.error(`${new Date().toISOString()} robots: ${String(error?.message ?? error).slice(0, 200)}`)).finally(() => setTimeout(robotTick, 5_000));
setTimeout(robotTick, 5_000);

// The pool of businesses already prepared (pool.mjs): taken by visitors who
// open the app, made again in the background, one at a time, by a headless
// browser on the app's own page (FAUCET_POOL_APP_URL). It fills only while the
// faucet keeps, after one more business, its reserve for visitors.
const POOL_APP_URL = env("FAUCET_POOL_APP_URL", "");
const pool = new Pool({ dir: DATA_DIR, size: Number(env("FAUCET_POOL_SIZE", "3")), perIpPerDay: Number(env("FAUCET_POOL_PER_IP_PER_DAY", "4")) });
let nextFillAt = 0;
/** Failures in a row: after FAUCET_POOL_MAX_FAILURES (3) the pool stops filling (each one may cost a visitor's worth of ADA) until a restart. */
let failuresInARow = 0;
const MAX_FAILURES = Number(env("FAUCET_POOL_MAX_FAILURES", "3"));
/** The pool's browser of a run before a restart (its process group and profile): gone at start. */
const FILL_PID_FILE = join(DATA_DIR, "pool-fill.pid.json");
const POOL_FILL = new URL("./pool-fill.mjs", import.meta.url).pathname;
{
  const last = readJsonOr(FILL_PID_FILE, null);
  // Only the processes of that group that are still the pool's (a pid is
  // reused: never another program's): its runner, or a browser on its profile.
  if (last?.pgid > 1) killPool(poolProcesses(last.pgid, last.profile, POOL_FILL));
  if (typeof last?.profile === "string" && last.profile.startsWith(join(tmpdir(), "kaja-pool-"))) rmSync(last.profile, { recursive: true, force: true });
  if (typeof last?.out === "string" && last.out.startsWith(join(DATA_DIR, "pool-fill-"))) {
    // A business cut short by the restart: its words (kept by the browser as soon as it had them) go to the strays, so its ADA comes back.
    const kept = readJsonOr(`${last.out}.failed`, null);
    if (kept) pool.keepStray(kept);
    rmSync(last.out, { force: true });
    rmSync(`${last.out}.failed`, { force: true });
  }
  rmSync(FILL_PID_FILE, { force: true });
}

/** The owner's wallet of a business, from the words the app keeps for it. */
async function ownerWallet(storage) {
  const words = JSON.parse(storage["kaja.demo-owner.v1"] ?? "[]");
  if (!Array.isArray(words) || words.length < 12) return null;
  const from = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
  await from.init();
  return { wallet: from, address: await from.getChangeAddress() };
}

/**
 * What a business that failed halfway holds in its own wallet comes back to
 * the faucet (what it set aside in its safe, scripts or pockets does not).
 * Read inside the faucet's queue, after any payment to it queued before.
 * True when that is done (or there was nothing to take back).
 */
async function takeBack(storage, keptAt) {
  const owner = await ownerWallet(storage);
  if (!owner) return true;
  return queue.run(async () => {
    // A provider that fails is an error (it is tried again), not an empty wallet.
    const utxos = await provider.fetchAddressUTxOs(owner.address);
    const lovelace = utxos.flatMap((u) => u.output.amount).filter((a) => a.unit === "lovelace").reduce((t, a) => t + BigInt(a.quantity), 0n);
    const action = strayAction(lovelace, keptAt);
    if (action === "wait") throw Object.assign(new Error("nothing there yet"), { quiet: true });
    if (action === "forget") return { txHash: null, inputs: [] };
    const r = await sendBuilt(await new TxBuilder({ network: "preprod", provider }).build([], { payer: owner.wallet, sendAllTo: faucetAddress }));
    console.log(`${new Date().toISOString()} pool: took back ${lovelace / ADA} tADA a failed business's wallet held, in ${r.txHash}`);
    return r;
  }, "taking back").then(() => true);
}

/** The strays' ADA back to the faucet, one at a time; kept (and tried again later) while it fails. */
let settling = false;
const strayNext = new Map();
async function settleStrays() {
  if (settling) return;
  settling = true;
  try {
    for (const stray of [...pool.strays]) {
      if ((strayNext.get(stray.id) ?? 0) > Date.now()) continue;
      try {
        if (await takeBack(stray.storage, stray.at)) pool.settled(stray.id);
      } catch (error) {
        // Tried again in ten minutes (forgotten a day after it was kept: strayAction).
        strayNext.set(stray.id, Date.now() + 10 * 60_000);
        if (!error?.quiet) console.error(`${new Date().toISOString()} pool: taking back failed, tried again later: ${redact(String(error?.message ?? error)).slice(0, 160)}`);
      }
    }
  } finally {
    settling = false;
  }
}

// Taken before anything is awaited: two callers at once (the minute's tick
// and a visitor's claim) never start two preparations.
const filler = oneAtATime((release) => startFill(release));
const fillPool = () => filler.run();

/** Start one preparation; true when its child runs (it calls `release` when it ends). */
async function startFill(release) {
  if (!POOL_APP_URL || !pool.wants() || Date.now() < nextFillAt || failuresInARow >= MAX_FAILURES || Date.now() < providerBusyUntil) return false;
  // A business costs a visitor's payment, its top-ups and a test manager's
  // fees: filled only when, after that, the reserve for visitors is still
  // there (FAUCET_POOL_MIN_ADA can only ask for more).
  const boxCost = AMOUNT_ADA + 3n * TOPUP_ADA + 15n;
  const reserve = MIN_BALANCE_ADA + AMOUNT_ADA * (1n + RESERVE_VISITORS) + boxCost;
  const minAda = Number(env("FAUCET_POOL_MIN_ADA", "0"));
  const asked = Number.isFinite(minAda) && minAda > 0 ? BigInt(Math.ceil(minAda)) : 0n;
  if ((await balance()) < (asked > reserve ? asked : reserve) * ADA) return false;
  try {
    poolRun = randomBytes(6).toString("hex");
    const out = join(DATA_DIR, `pool-fill-${poolRun}.json`);
    // Its browser's profile is made here, so it is removed here whatever happens to the child.
    const profile = mkdtempSync(join(tmpdir(), "kaja-pool-"));
    const started = Date.now();
    // Its own process group: the browser it starts goes with it. Only what it
    // needs from the environment (no provider key, no wallet file).
    const keep = ["PATH", "HOME", "LANG", "TZ", "TMPDIR", "XDG_RUNTIME_DIR"];
    const child = spawn(process.execPath, [POOL_FILL], {
      env: {
        ...Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]])),
        POOL_APP_URL,
        POOL_SECRET,
        POOL_OUT: out,
        POOL_PROFILE: profile,
        POOL_SHOT: join(DATA_DIR, "pool-fill-last-failure.png"),
        POOL_CHROME: env("FAUCET_POOL_CHROME", "/usr/bin/google-chrome"),
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    try {
      writeAtomic(FILL_PID_FILE, JSON.stringify({ pgid: child.pid, profile, out }), 0o600);
    } catch {
      // Without it, a restart in the middle leaves the browser to the timer below.
    }
    // The runner's group, and its browser (in a group of its own) found by its profile.
    const killGroup = () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
      killPool(poolProcesses(child.pid, profile, POOL_FILL));
    };
    // Whole lines only (a chunk can cut a link in two), each with no link or address in it (a payment link's holds its key).
    const byLine = (each) => {
      let rest = "";
      return (chunk) => {
        const lines = (rest + String(chunk)).split("\n");
        rest = lines.pop().slice(-4_000);
        for (const line of lines) if (line.trim()) each(redact(line));
      };
    };
    child.stdout.on("data", byLine((line) => line.startsWith("pool-fill ") && console.log(`${new Date().toISOString()} ${line.slice(0, 160)}`)));
    let errorLines = 0;
    child.stderr.on("data", byLine((line) => errorLines++ < 20 && console.error(`${new Date().toISOString()} pool-fill: ${line.slice(0, 300)}`)));
    const timer = setTimeout(killGroup, 35 * 60_000);
    // Once, whether it exits or could not start at all.
    let finished = false;
    const finish = (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      killGroup();
      rmSync(profile, { recursive: true, force: true });
      rmSync(FILL_PID_FILE, { force: true });
      void (async () => {
        try {
          if (code !== 0) throw new Error(`exited with ${code}`);
          const storage = JSON.parse(readFileSync(out, "utf-8"));
          const owner = await ownerWallet(storage).catch(() => null);
          pool.add(storage, owner?.address ?? "");
          failuresInARow = 0;
          console.log(`${new Date().toISOString()} pool: a business is ready in ${Math.round((Date.now() - started) / 1000)} s (${pool.count} ready)`);
        } catch (error) {
          failuresInARow += 1;
          nextFillAt = Date.now() + 15 * 60_000;
          console.error(`${new Date().toISOString()} pool: preparing failed (${redact(String(error?.message ?? error)).slice(0, 120)}); ${failuresInARow >= MAX_FAILURES ? `${failuresInARow} in a row: the pool stops until a restart` : "again in 15 min"}`);
          // What it was given comes back: its words are kept (on disk, for the service only) until it did.
          const failed = readJsonOr(`${out}.failed`, null);
          if (failed) pool.keepStray(failed);
          void settleStrays();
        } finally {
          rmSync(out, { force: true });
          rmSync(`${out}.failed`, { force: true });
          release();
        }
      })();
    };
    child.on("exit", (code) => finish(code ?? 1));
    child.on("error", (error) => {
      console.error(`${new Date().toISOString()} pool-fill: could not start (${redact(String(error?.message ?? error)).slice(0, 120)})`);
      finish(1);
    });
    return true;
  } catch (error) {
    // It could not even start (a full disk, say): counted as a failure, and the pool is free to try later.
    failuresInARow += 1;
    nextFillAt = Date.now() + 15 * 60_000;
    console.error(`${new Date().toISOString()} pool: preparing could not start (${redact(String(error?.message ?? error)).slice(0, 120)})`);
    return false;
  }
}
const poolTick = () => settleStrays().then(fillPool).catch((error) => console.error(`${new Date().toISOString()} pool: ${String(error?.message ?? error).slice(0, 160)}`)).finally(() => setTimeout(poolTick, 60_000));
setTimeout(poolTick, 20_000);

/** What /health says, kept for 15 s: it reads the chain. */
let healthCache = { at: 0, value: null };
async function health() {
  if (healthCache.value && Date.now() - healthCache.at < 15_000) return healthCache.value;
  const ada = (await balance()) / ADA;
  // How many more visitors it can fund now (the reserve kept back); `low` when only a few.
  const spare = ada - MIN_BALANCE_ADA - AMOUNT_ADA * RESERVE_VISITORS;
  const visitorsLeft = spare > 0n ? Number(spare / AMOUNT_ADA) : 0;
  const value = { ok: true, balanceAda: Number(ada), amountAda: Number(AMOUNT_ADA), visitorsLeft, low: visitorsLeft < LOW_VISITORS, ready: pool.count };
  healthCache = { at: Date.now(), value };
  return value;
}

const server = createServer(async (req, res) => {
  const origin = req.headers.origin;
  const url = new URL(req.url ?? "/", "http://local");
  // Served under /grifo behind the proxy, or at the root when run alone.
  const route = url.pathname.replace(/\/+$/, "").replace(/^\/grifo/, "");
  const parts = route.split("/").filter(Boolean);
  const ip = ipOf(req);
  try {
    if (req.method === "OPTIONS") return send(res, 204, {}, origin);
    // Writes only from the site's own pages, as JSON (see sameSiteJson).
    if (req.method === "POST" && parts[0] !== "chain" && !sameSiteJson(req.headers, ALLOW_ORIGIN)) throw new BoardError(415, "send JSON from the site");
    if (req.method === "GET" && route === "/health") {
      // Not known is said as such, and not kept: the next look asks again.
      const h = await health().catch((error) => ({ ok: false, error: `the balance could not be read (${String(error?.message ?? error).slice(0, 80)})` }));
      return send(res, h.ok ? 200 : 503, h, origin);
    }

    if (req.method === "GET" && route === "/contacts") return send(res, 200, await contacts, origin);
    if (parts[0] === "robots") {
      if (req.method === "GET" && parts.length === 2) return send(res, 200, robots.status(parts[1], tokenOf(req, url)), origin);
      if (req.method !== "POST" || parts.length !== 1) throw new BoardError(405, "not allowed");
      if (!writeAllowed(ip)) throw new BoardError(429, "too many requests; try again in a minute");
      const b = await body(req, 2_000);
      return send(res, 200, robots.start(String(b.invite ?? ""), String(b.token ?? ""), ip, String(b.lang ?? "es")), origin);
    }

    // The chain, for the app: an allow-listed pass-through with the key added here.
    if (parts[0] === "chain") {
      if (!CHAIN_KEY) return send(res, 404, { error: "not available" }, origin);
      return await passThrough(req, res, parts.slice(1).join("/"), url.search, origin);
    }

    // The shared board: invitations and approval requests.
    if (parts[0] === "invites" || parts[0] === "requests") {
      const token = tokenOf(req, url);
      if (req.method === "GET" && parts[0] === "invites" && parts.length === 2) return send(res, 200, board.getInvite(parts[1], token), origin);
      if (req.method === "GET" && parts[0] === "invites" && parts[2] === "requests") return send(res, 200, board.requests(parts[1], token), origin);
      if (req.method !== "POST") throw new BoardError(405, "not allowed");
      if (!writeAllowed(ip)) throw new BoardError(429, "too many requests; try again in a minute");
      const b = await body(req, 24_000);
      if (parts[0] === "invites" && parts.length === 1) return send(res, 200, board.createInvite(b, Date.now(), ip), origin);
      if (parts[0] === "invites" && parts[2] === "accept") return send(res, 200, board.accept(parts[1], b.token, b), origin);
      if (parts[0] === "invites" && parts[2] === "pocket") return send(res, 200, board.setPocket(parts[1], b.token, b.plan), origin);
      if (parts[0] === "invites" && parts[2] === "cancel") return send(res, 200, board.cancel(parts[1], b.token), origin);
      if (parts[0] === "invites" && parts[2] === "shop") return send(res, 200, board.renameShop(parts[1], b.token, b.shop), origin);
      if (parts[0] === "invites" && parts[2] === "requests") return send(res, 200, board.request(parts[1], b.token, b), origin);
      if (parts[0] === "invites" && parts[2] === "payments") return send(res, 200, board.payment(parts[1], b.token, b), origin);
      if (parts[0] === "requests" && parts.length === 2) return send(res, 200, board.answer(parts[1], b.token, b), origin);
      throw new BoardError(404, "not found");
    }

    // A business already prepared, for a visitor who opens the app: once, to one visitor.
    if (parts[0] === "pool" && parts[1] === "claim" && parts.length === 2 && req.method === "POST") {
      const { claimId } = await body(req, 2_000).catch(() => ({}));
      const taken = pool.take(ip, typeof claimId === "string" ? claimId.slice(0, 64) : "");
      if (taken.refusal) return send(res, taken.refusal === "none ready" ? 404 : 429, { error: taken.refusal }, origin);
      // Its wallet counts as funded now: its top-ups are there for the visitor.
      if (!taken.again && taken.address) limits.handOver(taken.address);
      console.log(`${new Date().toISOString()} pool: a business went to a visitor (${pool.count} ready)`);
      void fillPool().catch(() => {});
      return send(res, 200, { storage: taken.storage }, origin);
    }

    // A top-up for an address it funded today.
    if (parts[0] === "topup" && parts.length === 1 && req.method === "POST") {
      const { address } = await body(req, 2_000);
      if (!isTestAddress(address)) return send(res, 400, { error: "send a preprod address (addr_test1...)" }, origin);
      const keys = [`topup:${address}`];
      const refusal = limits.take(keys, limits.topupRefusal(address));
      if (refusal) return send(res, 429, { error: refusal }, origin);
      let txHash;
      const undo = limits.recordTopup(address);
      try {
        txHash = await pay(address, { topup: true });
      } catch (error) {
        if (!error?.timedOut && !error?.maybeSent) undo();
        throw error;
      } finally {
        limits.release(keys);
      }
      console.log(`${new Date().toISOString()} topped up ${TOPUP_ADA} tADA to ${address.slice(0, 20)}… in ${txHash}`);
      return send(res, 200, { txHash, amountAda: Number(TOPUP_ADA) }, origin);
    }

    // The faucet.
    if (req.method !== "POST" || parts.length > 0) return send(res, 405, { error: "POST an address" }, origin);
    const { address } = await body(req, 2_000);
    if (!isTestAddress(address)) return send(res, 400, { error: "send a preprod address (addr_test1...)" }, origin);
    const keys = [`ip:${ip}`, `address:${address}`];
    const refusal = limits.take(keys, limits.refusal(ip, address));
    if (refusal) return send(res, 429, { error: refusal }, origin);
    let txHash;
    // Counted before paying, so a crash after the payment cannot pay twice;
    // given back when the payment surely did not go out (not when it is unsure).
    const undo = limits.record(ip, address);
    try {
      txHash = await pay(address);
    } catch (error) {
      if (!error?.timedOut && !error?.maybeSent) undo();
      throw error;
    } finally {
      limits.release(keys);
    }
    console.log(`${new Date().toISOString()} paid ${AMOUNT_ADA} tADA to ${address.slice(0, 20)}… in ${txHash}`);
    return send(res, 200, { txHash, amountAda: Number(AMOUNT_ADA), usd: String(USD_AMOUNT) }, origin);
  } catch (error) {
    if (error instanceof BoardError) return send(res, error.status, { error: error.message }, origin);
    console.error(`${new Date().toISOString()} ${String(error?.message ?? error).slice(0, 300)}`);
    const status = httpStatus(error);
    return send(res, status, { error: status !== 502 ? String(error.message) : "the faucet could not send right now; try again in a minute" }, origin);
  }
});

// The executor of scheduled payments: every minute, each installment that is
// due is executed, paid from this wallet's ADA for the network fee only. The
// script lets the money reach the beneficiary and nowhere else.
const KEEPER = env("KEEPER", CHAIN_KEY ? "on" : "off") === "on";
/** Below this many visitors left, the faucet says it is low (/health) and the app warns. */
const LOW_VISITORS = Number(env("FAUCET_LOW_VISITORS", "5"));
const KEEPER_MIN_ADA_EACH = 2_000_000n;
/** Scheduled outputs the executor will not try again (refused, or not worth it), by out-ref. */
// Installments the executor leaves alone for a day: the script would not take
// them, or they do not pay for themselves. Kept on disk across restarts. A
// network error or a coin spent meanwhile is tried again the next minute.
const SKIPPED_FILE = join(DATA_DIR, "keeper-skipped.json");
const skipped = new Map(readJsonOr(SKIPPED_FILE, []));
const saveSkipped = () => {
  try {
    writeAtomic(SKIPPED_FILE, JSON.stringify([...skipped]));
  } catch (error) {
    console.error(`${new Date().toISOString()} keeper: skipped list not saved: ${String(error?.message ?? error).slice(0, 120)}`);
  }
};
/** At most this many installments a minute, so visitors are not kept waiting behind them. */
const KEEPER_PER_TICK = Number(env("KEEPER_PER_TICK", "3"));
const retryAt = new Map();
async function keep() {
  const { executeSchedule, findSchedules, scheduledPaymentAddress, tusdAsset, unitOf } = await import("kaja-off-chain");
  const tip = await tipTime();
  const facts = { now: tip, scriptAddress: scheduledPaymentAddress("preprod"), unit: unitOf(tusdAsset()), minAdaEach: KEEPER_MIN_ADA_EACH };
  for (const [ref, at] of skipped) if (Date.now() - at > 86_400_000) skipped.delete(ref);
  const all = await findSchedules(provider, "preprod");
  let sent = 0;
  let tried = 0;
  for (const item of all) {
    // At most three sent, and at most six tried, a minute.
    if (sent >= KEEPER_PER_TICK || tried >= 2 * KEEPER_PER_TICK) break;
    const ref = `${item.utxo.input.txHash}#${item.utxo.input.outputIndex}`;
    if (skipped.has(ref)) continue;
    // One that just failed for the network waits five minutes, so it cannot hold back the others.
    if ((retryAt.get(ref) ?? 0) > Date.now()) continue;
    // Only what the script would accept, in the test dollar, carrying the ADA it needs.
    const why = soundSchedule(item, facts);
    if (why === "not due") continue;
    if (why) {
      skipped.set(ref, Date.now());
      saveSkipped();
      console.error(`${new Date().toISOString()} keeper: ${ref.slice(0, 20)}… skipped: ${why}`);
      continue;
    }
    // Built and sent in turn with the faucet's other payments; only the ones that went count for the minute.
    tried += 1;
    const txHash = await queue
      .run(async () => {
        const built = await executeSchedule({ provider, network: "preprod", wallet }, item.utxo, await tipTime());
        if (!paysForItself(built, item.schedule)) throw Object.assign(new Error("its fee and ADA exceed what it carries"), { skip: true });
        return sendBuilt(built);
      }, "an installment")
      .then((r) => r.txHash)
      .catch((error) => {
        const text = String(error?.message ?? error);
        // Left alone for a day only when it would never go: the script refuses it, or it does not pay for itself.
        const never = error?.skip || /ScriptFailure|validation failed|failed script|PlutusFailure/i.test(text);
        if (never) {
          skipped.set(ref, Date.now());
          saveSkipped();
        }
        if (!never) retryAt.set(ref, Date.now() + 5 * 60_000);
        console.error(`${new Date().toISOString()} keeper: ${ref.slice(0, 20)}… ${never ? "skipped" : "not sent, again in five minutes"}: ${text.slice(0, 160)}`);
        return null;
      });
    if (txHash) sent += 1;
    if (txHash) console.log(`${new Date().toISOString()} executed an installment of ${item.schedule.amount} to ${item.schedule.beneficiary.slice(0, 20)}… in ${txHash}`);
  }
}
async function tipTime() {
  if (CHAIN_KEY) return Number((await provider.get("blocks/latest")).time) * 1000;
  const tip = await provider.get("tip");
  return Number((Array.isArray(tip) ? tip[0] : tip).block_time) * 1000;
}
// What comes back: every 10 minutes the faucet takes back what its own test
// contacts were paid and what finished test managers still hold, so the
// helpers for one person alone cost it only network fees.
async function recycle() {
  const accounts = [...TEST_CONTACTS.map((_, i) => ({ account: contactAccount(i) })), ...robots.finished().map((index) => ({ account: robotAccount(index), index }))];
  for (const { account, index } of accounts) {
    const job = enqueue(() => sweep({ provider, network: "preprod", words, account, to: faucetAddress }));
    const done = await job.catch((error) => console.error(`${new Date().toISOString()} recycle: ${String(error?.message ?? error).slice(0, 200)}`));
    if (index !== undefined && done !== undefined) robots.swept(index);
    if (done) console.log(`${new Date().toISOString()} took back ${Number(done.lovelace) / 1e6} tADA from account ${account} in ${done.txHash}`);
  }
}
if (env("RECYCLE", "on") === "on") {
  const tick = () =>
    recycle()
      .then(() => robots.purge())
      .catch((error) => console.error(`${new Date().toISOString()} recycle: ${String(error?.message ?? error).slice(0, 200)}`))
      .finally(() => setTimeout(tick, 10 * 60_000));
  setTimeout(tick, 60_000);
}

if (KEEPER) {
  const tick = () => keep().catch((error) => console.error(`${new Date().toISOString()} keeper: ${String(error?.message ?? error).slice(0, 200)}`)).finally(() => setTimeout(tick, 60_000));
  setTimeout(tick, 10_000);
}

server.listen(PORT, HOST, () =>
  console.log(`Kaja faucet on http://${HOST}:${PORT} (preprod), paying from ${faucetAddress}${KEEPER ? "; executing scheduled payments" : ""}`),
);
