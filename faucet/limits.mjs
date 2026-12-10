// The faucet's rules, kept apart from the network so they can be tested:
// which addresses it pays, and how often.

/** A preprod (test network) base or enterprise address in bech32, nothing else. */
export function isTestAddress(address) {
  return typeof address === "string" && /^addr_test1[02-9ac-hj-np-z]{50,120}$/.test(address);
}

/**
 * At most one payment per `everyMs` to the same IP and to the same address,
 * at most `perIpPerDay` to one IP and `perDay` in all, per UTC day.
 */
export class Limits {
  constructor({ everyMs = 10 * 60_000, perIpPerDay = 5, perDay = 100 } = {}) {
    Object.assign(this, { everyMs, perIpPerDay, perDay });
    this.lastByIp = new Map();
    this.lastByAddress = new Map();
    this.dayCount = new Map();
    this.day = "";
    this.total = 0;
  }

  /** null when a payment may go now, or the reason it may not. */
  refusal(ip, address, now = Date.now()) {
    this.#rollDay(now);
    const wait = (last) => (last !== undefined && now - last < this.everyMs ? Math.ceil((this.everyMs - (now - last)) / 60_000) : 0);
    const byIp = wait(this.lastByIp.get(ip));
    if (byIp) return `one request every ${this.everyMs / 60_000} minutes: try again in ${byIp} min`;
    const byAddress = wait(this.lastByAddress.get(address));
    if (byAddress) return `this address was funded a moment ago: try again in ${byAddress} min`;
    if ((this.dayCount.get(ip) ?? 0) >= this.perIpPerDay) return "the daily limit for this connection was reached";
    if (this.total >= this.perDay) return "the faucet's daily limit was reached";
    return null;
  }

  /** Record a payment made now. */
  record(ip, address, now = Date.now()) {
    this.#rollDay(now);
    this.lastByIp.set(ip, now);
    this.lastByAddress.set(address, now);
    this.dayCount.set(ip, (this.dayCount.get(ip) ?? 0) + 1);
    this.total += 1;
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
