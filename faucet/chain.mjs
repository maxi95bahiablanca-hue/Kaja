// The app's way to the chain: a pass-through to a Blockfrost-compatible API
// (Demeter) that adds the provider key on the server, so the key never
// reaches a browser or a config file. Only the endpoints the app uses pass;
// repeated reads are cached for a few seconds, so many visitors do not
// multiply the provider's quota.

const HEX = "[0-9a-f]";
const ADDR = "(?:addr_test1|stake_test1)[02-9ac-hj-np-z]{40,120}";

/** [method, path pattern, cache seconds] for every endpoint the app may call. */
const ROUTES = [
  ["GET", new RegExp(`^blocks/latest$`), 5],
  ["GET", new RegExp(`^blocks/${HEX}{64}$`), 3600],
  ["GET", new RegExp(`^scripts/datum/${HEX}{64}(?:/cbor)?$`), 3600],
  ["GET", new RegExp(`^epochs/latest/parameters$`), 300],
  ["GET", new RegExp(`^genesis$`), 3600],
  ["GET", new RegExp(`^addresses/${ADDR}/utxos(?:/${HEX}{56,120})?$`), 5],
  ["GET", new RegExp(`^addresses/${ADDR}$`), 5],
  ["GET", new RegExp(`^txs/${HEX}{64}(?:/utxos|/metadata|/cbor)?$`), 20],
  ["GET", new RegExp(`^scripts/${HEX}{56}(?:/cbor|/json)?$`), 3600],
  ["GET", new RegExp(`^assets/${HEX}{56,120}(?:/addresses)?$`), 10],
  ["GET", new RegExp(`^accounts/${ADDR}(?:/[a-z]+)?$`), 10],
  ["POST", new RegExp(`^tx/submit$`), 0],
  ["POST", new RegExp(`^utils/txs/evaluate(?:/utxos)?$`), 0],
];

/** The cache time for an allowed request (seconds; 0 for none), or null when it is not allowed. */
export function route(method, path) {
  for (const [m, pattern, ttl] of ROUTES) if (m === method && pattern.test(path)) return ttl;
  return null;
}

/** Only paging and ordering pass as query parameters. */
export function cleanQuery(search) {
  const params = new URLSearchParams(search);
  const kept = new URLSearchParams();
  for (const key of ["page", "count", "order"]) {
    const v = params.get(key);
    if (v !== null && /^[a-z0-9]{1,8}$/.test(v)) kept.set(key, v);
  }
  const text = kept.toString();
  return text ? `?${text}` : "";
}

/** A small cache of upstream answers, by URL, for a few seconds each. */
export class ShortCache {
  constructor(max = 2_000) {
    this.max = max;
    this.items = new Map();
  }
  get(key, now = Date.now()) {
    const hit = this.items.get(key);
    if (!hit) return null;
    if (hit.until < now) {
      this.items.delete(key);
      return null;
    }
    return hit;
  }
  /**
   * Forget every address list: a transaction just sent changes them (a stale
   * one would make the next transaction spend what it spent). A read that
   * started before is not kept either (`set` with the `generation` it saw).
   */
  forgetAddresses() {
    this.generation = (this.generation ?? 0) + 1;
    for (const key of [...this.items.keys()]) if (key.includes("/addresses/")) this.items.delete(key);
  }
  get seen() {
    return this.generation ?? 0;
  }
  set(key, value, seconds, now = Date.now(), seen = undefined) {
    if (seconds <= 0) return;
    if (seen !== undefined && seen !== this.seen && key.includes("/addresses/")) return;
    if (this.items.size >= this.max) this.items.delete(this.items.keys().next().value);
    this.items.set(key, { ...value, until: now + seconds * 1000 });
  }
}

/** A per-visitor budget: at most `perMinute` requests in any minute. */
export class Budget {
  constructor(perMinute) {
    this.perMinute = perMinute;
    this.seen = new Map();
  }
  allow(who, now = Date.now()) {
    const recent = (this.seen.get(who) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= this.perMinute) {
      this.seen.set(who, recent);
      return false;
    }
    recent.push(now);
    this.seen.set(who, recent);
    if (this.seen.size > 10_000) this.seen.delete(this.seen.keys().next().value);
    return true;
  }
}

/** Whether a provider's answer may be kept a while: valid JSON with something in it (not an empty or broken answer). */
export function cacheable(body) {
  try {
    const v = JSON.parse(Buffer.from(body).toString("utf-8"));
    return v !== null && typeof v === "object" && Object.keys(v).length > 0;
  } catch {
    return false;
  }
}

/**
 * Ask the provider, trying a GET again when it says it is busy (429) or fails
 * (5xx): at most `retries` more times, after its Retry-After (at most `maxWaitMs`)
 * or a short back-off with some jitter. `onBusy` is told of every 429.
 * A POST is never repeated here (a transaction is sent once).
 */
export async function askProvider(doFetch, { method = "GET", retries = 2, maxWaitMs = 4_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onBusy = () => {} } = {}) {
  for (let attempt = 0; ; attempt++) {
    const response = await doFetch();
    const busy = response.status === 429;
    if (busy) onBusy();
    if (method !== "GET" || attempt >= retries || !(busy || response.status >= 500)) return response;
    const after = Number(response.headers?.get?.("retry-after"));
    const wait = Number.isFinite(after) && after > 0 ? after * 1000 : 400 * 2 ** attempt + Math.floor(Math.random() * 200);
    // Its body is not read: drop it, then wait and ask again.
    await response.arrayBuffer?.().catch(() => {});
    await sleep(Math.min(wait, maxWaitMs));
  }
}
