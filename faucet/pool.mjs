// A pool of businesses already prepared on preprod, with some history, for a
// visitor who opens the app: they take one and see a full panel at once,
// instead of waiting while a safe is prepared. Kept apart from the network so
// it can be tested.
//
// An entry is what the app keeps in the browser for one business (its test
// wallet's words, the business, its activity): test keys only, handed out
// once, to one visitor, then forgotten here. Nothing of an entry is logged.
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { readJsonOr } from "./limits.mjs";

const DAY_MS = 86_400_000;

export class Pool {
  /**
   * `dir`: where it is kept (one file, readable by the service only); none
   * keeps it in memory. `size`: how many it keeps ready. `perIpPerDay`: how
   * many one connection can take a day (several browsers, each its own).
   */
  constructor({ dir = null, size = 3, perIpPerDay = 4, now = () => Date.now() } = {}) {
    Object.assign(this, { size, perIpPerDay, now });
    this.file = dir ? join(dir, "pool.json") : null;
    if (dir) mkdirSync(dir, { recursive: true });
    const saved = readJsonOr(this.file, null);
    this.ready = Array.isArray(saved?.ready) ? saved.ready.filter((e) => e && typeof e.id === "string" && e.storage && typeof e.storage === "object") : [];
    this.taken = new Map(Array.isArray(saved?.taken) ? saved.taken : []);
    // A business handed out, kept in memory only (never on disk) for ten
    // minutes, for the same browser asking again (its answer was lost).
    this.recent = new Map();
  }

  #save() {
    if (!this.file) return;
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ ready: this.ready, taken: [...this.taken] }), { mode: 0o600 });
      chmodSync(`${this.file}.tmp`, 0o600);
      renameSync(`${this.file}.tmp`, this.file);
    } catch (error) {
      console.error(`${new Date().toISOString()} pool not saved: ${String(error?.message ?? error).slice(0, 120)}`);
    }
  }

  get count() {
    return this.ready.length;
  }

  /** Whether one more should be prepared. */
  wants() {
    return this.ready.length < this.size;
  }

  /** A business prepared: `storage` is the browser's keys and values for it. */
  add(storage) {
    if (!storage || typeof storage !== "object" || !Object.keys(storage).some((k) => k === "kaja.demo-owner.v1")) throw new Error("not a prepared business");
    const id = `${this.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    this.ready.push({ id, createdAt: this.now(), storage });
    this.#save();
    return id;
  }

  /** null when this connection may take one now, or why not. */
  refusal(ip) {
    this.#prune();
    const t = this.taken.get(ip);
    if (t && t.count >= this.perIpPerDay) return "this connection took its test businesses for today";
    if (this.ready.length === 0) return "none ready";
    return null;
  }

  /**
   * Take one, for one visitor: it leaves the pool in the same step (no other
   * visitor can get it), and its keys are no longer kept here.
   */
  take(ip, claimId = "") {
    const now = this.now();
    for (const [k, v] of this.recent) if (now - v.at > 10 * 60_000) this.recent.delete(k);
    // The same browser asking again (same id, same connection): the same business, not another.
    const again = claimId ? this.recent.get(claimId) : undefined;
    if (again && again.ip === ip) return { id: again.id, storage: again.storage };
    const why = this.refusal(ip);
    if (why) return { refusal: why };
    const entry = this.ready.shift();
    const t = this.taken.get(ip);
    const fresh = !t || this.now() - t.first >= DAY_MS;
    this.taken.set(ip, { first: fresh ? this.now() : t.first, count: fresh ? 1 : t.count + 1 });
    this.#save();
    if (typeof claimId === "string" && claimId.length >= 16) this.recent.set(claimId, { id: entry.id, storage: entry.storage, ip, at: now });
    return { id: entry.id, storage: entry.storage };
  }

  #prune() {
    for (const [ip, t] of this.taken) if (this.now() - t.first >= DAY_MS) this.taken.delete(ip);
  }
}
