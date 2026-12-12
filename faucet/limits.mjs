// The faucet's rules, kept apart from the network so they can be tested:
// which addresses it pays, and how often.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

/**
 * A JSON file the service keeps, or `fallback` when there is none or it cannot
 * be read (cut short by a crash, say): the bad copy is set aside, not lost.
 */
export function readJsonOr(file, fallback) {
  if (!file || !existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf-8"));
  } catch (error) {
    try {
      renameSync(file, `${file}.bad-${Date.now()}`);
    } catch {
      // Nothing more to do: it starts empty.
    }
    console.error(`${new Date().toISOString()} ${file} could not be read (${String(error?.message ?? error).slice(0, 120)}); starting empty`);
    return fallback;
  }
}

/** A preprod (test network) base or enterprise address in bech32, nothing else. */
export function isTestAddress(address) {
  return typeof address === "string" && /^addr_test1[02-9ac-hj-np-z]{50,120}$/.test(address);
}

/**
 * At most one payment per `everyMs` to the same IP and to the same address,
 * at most `perIpPerDay` to one IP and `perDay` in all, per UTC day.
 */
export class Limits {
  /** `file`: where they are kept, so a restart does not reset them. */
  constructor({ everyMs = 10 * 60_000, perIpPerDay = 5, perDay = 100, topupsPerAddress = 3, topupEveryMs = 2 * 60_000, file = null } = {}) {
    Object.assign(this, { everyMs, perIpPerDay, perDay, topupsPerAddress, topupEveryMs, file });
    this.topups = new Map();
    // Payments under way: a second request for the same connection or address waits its turn.
    this.inFlight = new Set();
    this.lastByIp = new Map();
    this.lastByAddress = new Map();
    this.dayCount = new Map();
    this.day = "";
    this.total = 0;
    const s = readJsonOr(file, null);
    if (s) {
      this.lastByIp = new Map(s.lastByIp);
      this.lastByAddress = new Map(s.lastByAddress);
      this.dayCount = new Map(s.dayCount);
      this.day = s.day ?? "";
      this.total = s.total ?? 0;
      this.topups = new Map(s.topups ?? []);
    }
  }

  #save() {
    if (!this.file) return;
    // The limits hold in memory either way: a disk that fails costs only a restart's memory of them.
    try {
      this.#write();
    } catch (error) {
      console.error(`${new Date().toISOString()} limits not saved: ${String(error?.message ?? error).slice(0, 160)}`);
    }
  }

  #write() {
    const s = { lastByIp: [...this.lastByIp], lastByAddress: [...this.lastByAddress], dayCount: [...this.dayCount], day: this.day, total: this.total, topups: [...this.topups] };
    writeFileSync(`${this.file}.tmp`, JSON.stringify(s));
    renameSync(`${this.file}.tmp`, this.file);
  }

  /** null when a payment may go now, or the reason it may not. */
  refusal(ip, address, now = Date.now()) {
    this.#rollDay(now);
    if (this.inFlight.has(`ip:${ip}`) || this.inFlight.has(`address:${address}`)) return "a payment for you is already under way: wait a moment";
    const wait = (last) => (last !== undefined && now - last < this.everyMs ? Math.ceil((this.everyMs - (now - last)) / 60_000) : 0);
    const byIp = wait(this.lastByIp.get(ip));
    if (byIp) return `one request every ${this.everyMs / 60_000} minutes: try again in ${byIp} min`;
    const byAddress = wait(this.lastByAddress.get(address));
    if (byAddress) return `this address was funded a moment ago: try again in ${byAddress} min`;
    if ((this.dayCount.get(ip) ?? 0) >= this.perIpPerDay) return "the daily limit for this connection was reached";
    if (this.total >= this.perDay) return "the faucet's daily limit was reached";
    return null;
  }

  /**
   * A top-up: a little more test ADA for an address the faucet paid in the
   * last day, when its operations used up what it got. A few per address a
   * day, a couple of minutes apart. null when it may go now, or why not.
   */
  topupRefusal(address, now = Date.now()) {
    if (this.inFlight.has(`topup:${address}`)) return "a top-up for this address is already under way: wait a moment";
    const funded = this.lastByAddress.get(address);
    if (funded === undefined || now - funded > 86_400_000) return "only an address the faucet funded today can get a top-up";
    const t = this.topups.get(address);
    if (t && now - t.last < this.topupEveryMs) return `one top-up every ${this.topupEveryMs / 60_000} minutes: try again in ${Math.ceil((this.topupEveryMs - (now - t.last)) / 60_000)} min`;
    if (t && t.count >= this.topupsPerAddress && now - t.first < 86_400_000) return "this address got its top-ups for today";
    return null;
  }

  /**
   * Hold a turn while a payment is made: checked and taken at once, so
   * requests sent together cannot all pass the check before any is paid.
   * Returns the refusal, or null and the turn is held until `release`.
   */
  take(keys, refusal) {
    if (refusal) return refusal;
    for (const k of keys) this.inFlight.add(k);
    return null;
  }

  release(keys) {
    for (const k of keys) this.inFlight.delete(k);
  }

  /** Record a top-up made now. */
  recordTopup(address, now = Date.now()) {
    const t = this.topups.get(address);
    const fresh = !t || now - t.first >= 86_400_000;
    this.topups.set(address, { first: fresh ? now : t.first, last: now, count: fresh ? 1 : t.count + 1 });
    for (const [k, v] of this.topups) if (now - v.last > 86_400_000) this.topups.delete(k);
    this.#save();
  }

  /** Record a payment made now. */
  record(ip, address, now = Date.now()) {
    this.#rollDay(now);
    this.lastByIp.set(ip, now);
    this.lastByAddress.set(address, now);
    this.dayCount.set(ip, (this.dayCount.get(ip) ?? 0) + 1);
    this.total += 1;
    // Older than a day, an entry no longer limits anything.
    for (const map of [this.lastByIp, this.lastByAddress]) for (const [k, t] of map) if (now - t > 86_400_000) map.delete(k);
    this.#save();
  }

  #rollDay(now) {
    const day = new Date(now).toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.dayCount.clear();
      this.total = 0;
    }
  }
}

/**
 * Whether a write comes from the site's own pages (or from no browser at all):
 * a JSON body, and no browser saying it was sent from another site. A page on
 * another site can send a "simple" POST without asking; it cannot send JSON
 * without the server allowing it, and browsers say where requests come from.
 */
export function sameSiteJson(headers, allowOrigin = "") {
  const type = String(headers?.["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") return false;
  const site = String(headers?.["sec-fetch-site"] ?? "");
  if (site === "" || site === "same-origin" || site === "none") return true;
  // The one other origin the service was told to allow (FAUCET_ALLOW_ORIGIN: a dev server).
  return allowOrigin !== "" && String(headers?.origin ?? "") === allowOrigin;
}

/**
 * The visitor's IP. Behind the reverse proxy every connection comes from the
 * loopback address, and the proxy names the visitor in X-Forwarded-For: the
 * last entry is the one it added. From anywhere else the header proves
 * nothing, so the connection's own address counts.
 */
export function clientIp(headers, remoteAddress) {
  const remote = String(remoteAddress ?? "").replace(/^::ffff:/, "");
  const loopback = remote === "127.0.0.1" || remote === "::1";
  const forwarded = String(headers?.["x-forwarded-for"] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return loopback && forwarded.length > 0 ? forwarded[forwarded.length - 1] : remote || "?";
}
