// The faucet's rules, kept apart from the network so they can be tested:
// which addresses it pays, and how often.
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";

/**
 * Write a file whole or not at all: to a temporary file, forced to the disk,
 * then renamed over the old one. A crash leaves the old file or the new one.
 */
export function writeAtomic(file, text, mode = 0o644) {
  const tmp = `${file}.tmp`;
  const fd = openSync(tmp, "w", mode);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

/**
 * A JSON file the service keeps, or `fallback` when there is none or it cannot
 * be read (cut short by a crash, say): the bad copy is set aside, not lost.
 */
export function readJsonOr(file, fallback) {
  if (!file || !existsSync(file)) return fallback;
  try {
    const text = readFileSync(file, "utf-8");
    if (text.trim() === "") throw new Error("empty");
    return JSON.parse(text);
  } catch (error) {
    try {
      renameSync(file, `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    } catch {
      // Nothing more to do: it starts empty.
    }
    console.error(`${new Date().toISOString()} ${file} could not be read (${String(error?.message ?? error).slice(0, 120)}); starting empty`);
    return fallback;
  }
}

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

/**
 * A preprod address someone can be paid at: a real bech32 address (its
 * checksum holds) whose payment part is a key, not a script (the app's
 * web/src/app/address.ts does the same).
 */
export function isKeyAddress(address) {
  if (typeof address !== "string" || !/^addr_test1[02-9ac-hj-np-z]{50,120}$/.test(address)) return false;
  const data = [...address.slice(10)].map((c) => CHARSET.indexOf(c));
  const prefix = "addr_test";
  const values = [...[...prefix].map((c) => c.charCodeAt(0) >> 5), 0, ...[...prefix].map((c) => c.charCodeAt(0) & 31), ...data];
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  if (chk !== 1) return false;
  const header = (data[0] << 3) | (data[1] >> 2);
  return (header & 0x0f) === 0 && [0, 2, 4, 6].includes(header >> 4);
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
  constructor({ everyMs = 10 * 60_000, ipEveryMs = 60_000, perIpPerDay = 5, perDay = 100, topupsPerAddress = 3, topupEveryMs = 2 * 60_000, file = null } = {}) {
    // One connection is often several people (an office, a jury on one wifi):
    // it waits only a minute between payments; one address waits `everyMs`.
    Object.assign(this, { everyMs, ipEveryMs, perIpPerDay, perDay, topupsPerAddress, topupEveryMs, file });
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
    writeAtomic(this.file, JSON.stringify(s));
  }

  /** null when a payment may go now, or the reason it may not. */
  refusal(ip, address, now = Date.now()) {
    this.#rollDay(now);
    if (this.inFlight.has(`ip:${ip}`) || this.inFlight.has(`address:${address}`)) return "a payment for you is already under way: wait a moment";
    const wait = (last, every) => (last !== undefined && now - last < every ? Math.ceil((every - (now - last)) / 60_000) : 0);
    const byIp = wait(this.lastByIp.get(ip), this.ipEveryMs);
    if (byIp) return `one request a minute from one connection: try again in ${byIp} min`;
    const byAddress = wait(this.lastByAddress.get(address), this.everyMs);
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
    return () => {
      if (t) this.topups.set(address, t);
      else this.topups.delete(address);
      this.#save();
    };
  }

  /**
   * A business prepared ahead (the pool) handed to a visitor now: its wallet
   * counts as funded now, with its top-ups for the day ahead, whatever its
   * preparation used and however long it waited.
   */
  handOver(address, now = Date.now()) {
    if (!isTestAddress(address)) return;
    this.lastByAddress.set(address, now);
    this.topups.delete(address);
    this.#save();
  }

  /** Record a payment made now. */
  record(ip, address, now = Date.now()) {
    this.#rollDay(now);
    // What it was, to put back if the payment turns out not to have gone out.
    const before = { ip: this.lastByIp.get(ip), address: this.lastByAddress.get(address), day: this.dayCount.get(ip), total: this.total };
    const undo = () => {
      const put = (map, k, v) => (v === undefined ? map.delete(k) : map.set(k, v));
      put(this.lastByIp, ip, before.ip);
      put(this.lastByAddress, address, before.address);
      put(this.dayCount, ip, before.day);
      this.total = before.total;
      this.#save();
    };
    this.lastByIp.set(ip, now);
    this.lastByAddress.set(address, now);
    this.dayCount.set(ip, (this.dayCount.get(ip) ?? 0) + 1);
    this.total += 1;
    // Older than a day, an entry no longer limits anything.
    for (const map of [this.lastByIp, this.lastByAddress]) for (const [k, t] of map) if (now - t > 86_400_000) map.delete(k);
    this.#save();
    return undo;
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
  const ip = loopback && forwarded.length > 0 ? forwarded[forwarded.length - 1] : remote || "?";
  return ipKey(ip);
}

/**
 * The key a visitor is counted by: the IPv4 address, or an IPv6 address's
 * first 64 bits (one connection gets a whole /64, so counting the full
 * address would let it pass any limit).
 */
export function ipKey(ip) {
  // An IPv4 address written as IPv6 ("::ffff:1.2.3.4") is that IPv4 address.
  const v4 = /^(?:0*:)*:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (v4) return v4[1];
  if (!ip.includes(":")) return ip;
  const [head, tail = ""] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}
