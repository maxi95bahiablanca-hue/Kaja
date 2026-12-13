// A pool of businesses already prepared on preprod, with some history, for a
// visitor who opens the app: they take one and see a full panel at once,
// instead of waiting while a safe is prepared. Kept apart from the network so
// it can be tested.
//
// An entry is what the app keeps in the browser for one business (its test
// wallet's words, the business, its activity): test keys only, handed out
// once, to one visitor, then forgotten here. Nothing of an entry is logged.
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { readJsonOr } from "./limits.mjs";

const DAY_MS = 86_400_000;

/**
 * A line for the log with no address or link in it: a payment link's address
 * holds its key, and a wallet's address says whose it is.
 */
export const redact = (text) =>
  String(text ?? "")
    .replace(/https?:\/\/\S+/g, "<url>")
    .replace(/#[a-z]+=[\w.~-]+/gi, "<hash>")
    .replace(/\b(?:addr_test1|stake_test1)[0-9a-z]+/g, "<address>");

/**
 * What to do with a failed business's wallet now: "sweep" what it holds back
 * to the faucet, "wait" (nothing there yet: a payment to it may still be on
 * its way, for half an hour), or "forget" it (nothing came).
 */
export function strayAction(lovelace, keptAt, now = Date.now()) {
  // A day of trying is enough (what it holds may not be sweepable: too little ADA for its tokens).
  if (now - keptAt > DAY_MS) return "forget";
  if (lovelace >= 2_000_000n) return "sweep";
  return now - keptAt < 30 * 60_000 ? "wait" : "forget";
}

/**
 * The pool's processes to kill after a run (or a restart): the runner (this
 * exact pool-fill.mjs, in process group `pgid`) and every process on the
 * run's own profile (its browser, which runs in a process group of its own),
 * whatever its group. Each as { pid, group }: `group` when the process leads
 * its own group (kill the whole group), else null (kill the process only).
 */
export function poolProcesses(pgid, profile, runner, proc = "/proc") {
  const out = [];
  let pids = [];
  try {
    pids = readdirSync(proc).filter((d) => /^\d+$/.test(d));
  } catch {
    return out;
  }
  for (const pid of pids) {
    try {
      const stat = readFileSync(`${proc}/${pid}/stat`, "utf-8");
      // Fields after the command's closing parenthesis: state, ppid, pgrp, ...
      const pgrp = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]);
      const argv = readFileSync(`${proc}/${pid}/cmdline`, "utf-8").split("\0");
      const isRunner = pgrp === pgid && argv[1] === runner;
      const onProfile = typeof profile === "string" && profile.length > 10 && argv.some((a) => a === profile || a === `--user-data-dir=${profile}` || a.startsWith(`${profile}/`) || a.startsWith(`--user-data-dir=${profile}/`));
      if (isRunner || onProfile) out.push({ pid: Number(pid), group: pgrp === Number(pid) ? pgrp : null });
    } catch {
      // Gone meanwhile.
    }
  }
  return out;
}

/** Kill what poolProcesses found: a group it leads, or the process alone. */
export function killPool(found, kill = process.kill.bind(process)) {
  for (const { pid, group } of found) {
    try {
      kill(group ? -group : pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

/**
 * One preparation at a time, held from before its first await: `start(release)`
 * returns true when it started something that calls `release` when it ends,
 * false when it started nothing (then the turn is free again at once).
 */
export function oneAtATime(start) {
  let busy = false;
  return {
    get busy() {
      return busy;
    },
    async run() {
      if (busy) return false;
      busy = true;
      let held = false;
      try {
        held = await start(() => {
          busy = false;
        });
      } finally {
        if (!held) busy = false;
      }
      return held;
    },
  };
}

/**
 * Whether a read of the pool's own browser waits now: visitors first. It
 * waits while the provider is busy (it answered 429), and while a visitor
 * read in the last two minutes it goes only as `allow()` lets it (a small
 * budget a minute).
 */
export function poolWaits({ now, busyUntil, lastVisitorRead, allow }) {
  if (now < busyUntil) return true;
  if (now - lastVisitorRead < 120_000) return !allow();
  return false;
}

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
    // Businesses whose preparation failed after their wallet was funded: kept
    // (on disk, for the service only) until what they hold went back to the faucet.
    this.strays = Array.isArray(saved?.strays) ? saved.strays.filter((e) => e && typeof e.id === "string" && e.storage && typeof e.storage === "object") : [];
    // A business handed out, kept in memory only (never on disk) for ten
    // minutes, for the same browser asking again (its answer was lost).
    this.recent = new Map();
  }

  #save() {
    if (!this.file) return;
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ ready: this.ready, taken: [...this.taken], strays: this.strays }), { mode: 0o600 });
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

  /**
   * A business prepared: `storage` is the browser's keys and values for it;
   * `address`, its owner's wallet (given its top-ups again when it is taken).
   */
  add(storage, address = "") {
    if (!storage || typeof storage !== "object" || !Object.keys(storage).some((k) => k === "kaja.demo-owner.v1")) throw new Error("not a prepared business");
    const id = `${this.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    this.ready.push({ id, createdAt: this.now(), storage, ...(address ? { address } : {}) });
    this.#save();
    return id;
  }

  /** A business that failed after being funded: kept until what it holds is taken back (`settled`). */
  keepStray(storage) {
    if (!storage || typeof storage !== "object" || typeof storage["kaja.demo-owner.v1"] !== "string") return null;
    const id = `${this.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    this.strays.push({ id, at: this.now(), storage });
    this.#save();
    return id;
  }

  /** What it held went back to the faucet (or it held nothing): forgotten. */
  settled(id) {
    this.strays = this.strays.filter((e) => e.id !== id);
    this.#save();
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
    if (again && again.ip === ip) return { id: again.id, storage: again.storage, address: again.address, again: true };
    const why = this.refusal(ip);
    if (why) return { refusal: why };
    const entry = this.ready.shift();
    const t = this.taken.get(ip);
    const fresh = !t || this.now() - t.first >= DAY_MS;
    this.taken.set(ip, { first: fresh ? this.now() : t.first, count: fresh ? 1 : t.count + 1 });
    this.#save();
    if (typeof claimId === "string" && claimId.length >= 16) this.recent.set(claimId, { id: entry.id, storage: entry.storage, address: entry.address, ip, at: now });
    return { id: entry.id, storage: entry.storage, address: entry.address };
  }

  #prune() {
    for (const [ip, t] of this.taken) if (this.now() - t.first >= DAY_MS) this.taken.delete(ip);
  }
}
