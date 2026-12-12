// A test manager for one person trying the app alone, on the test network
// only. The owner adds it from the team screen: it accepts the invitation as
// a real manager does (its 4-digit code shows on the owner's screen), and once
// it has its pocket and money in it, it pays a supplier within the day's
// budget and then asks the owner to approve one that goes over. Its keys are
// derived on the server from the faucet's own recovery phrase and never leave
// it. The chain side is injected (see robot-chain.mjs), so the steps can be
// tested without a network.
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readJsonOr, writeAtomic } from "./limits.mjs";
import { join } from "node:path";

import { BoardError } from "./board.mjs";

/** How long after its pocket has money the robot pays, and then asks. */
export const PAY_AFTER_MS = 5_000;
export const ASK_AFTER_MS = 8_000;
/** A robot that is not given its pocket within this time stops. */
const LIFETIME_MS = 3 * 3_600_000;
const MAX_ERRORS = 8;
const USD = 1_000_000n;

/** The same code the app shows (board.ts `pairingCode`). */
export function pairingCode(inviteId, address) {
  const digest = createHash("sha256").update(`kaja:${inviteId}:${address}`).digest();
  return String(digest.readUInt32BE(0) % 10_000).padStart(4, "0");
}

const reviver = (_k, v) => (v !== null && typeof v === "object" && typeof v.$bigint === "string" ? BigInt(v.$bigint) : v);

/** What the robot does with its pocket: pay part of the day's budget, then ask for more than is left. */
export function robotPlan(planText) {
  const view = JSON.parse(planText, reviver);
  const pocket = view.manager.pocket;
  const cap = BigInt(pocket.pocket.cap);
  const to = pocket.pocket.suppliers[0];
  if (!to) return null;
  const toName = (view.contacts ?? []).find((c) => c.address === to)?.name ?? "";
  // 40 % of the day's budget, in whole dollars, at least one.
  const pay = cap * 4n / 10n / USD * USD || USD;
  return { pocket, view, to, toName, pay, ask: cap };
}

export class Robots {
  /**
   * `chain`: { walletFor(index) -> {address, wallet}, fund(address), pocketBalance(view), pay(view, wallet, {to, amount, note}) -> txHash }.
   */
  constructor({ board, dir, chain, now = () => Date.now(), maxActive = 10, perIpPerDay = 3, payAfterMs = PAY_AFTER_MS, askAfterMs = ASK_AFTER_MS }) {
    Object.assign(this, { board, chain, now, maxActive, perIpPerDay, payAfterMs, askAfterMs });
    this.file = dir ? join(dir, "robots.json") : null;
    this.data = { next: 0, robots: Object.create(null) };
    const saved = readJsonOr(this.file, null);
    if (saved) {
      this.data = { next: saved.next ?? 0, robots: Object.assign(Object.create(null), saved.robots) };
    }
    if (dir) mkdirSync(dir, { recursive: true });
    this.wallets = new Map();
    this.busy = false;
  }

  #save() {
    if (!this.file) return;
    // A disk that fails costs only what a restart would forget; the service goes on.
    try {
      writeAtomic(this.file, JSON.stringify(this.data));
    } catch (error) {
      console.error(`${new Date().toISOString()} robots not saved: ${String(error?.message ?? error).slice(0, 120)}`);
    }
  }

  /** A robot takes the manager's side of an invitation the owner just made. */
  start(inviteId, managerToken, ip, lang = "es") {
    const invite = this.board.getInvite(inviteId, managerToken);
    if (invite.side !== "manager") throw new BoardError(403, "the manager's link is needed");
    if (invite.status !== "open") throw new BoardError(409, "the invitation was already answered");
    if (Object.hasOwn(this.data.robots, inviteId)) return this.status(inviteId, managerToken);
    const now = this.now();
    const all = Object.values(this.data.robots);
    if (all.filter((r) => r.state !== "done").length >= this.maxActive) throw new BoardError(429, "too many test managers at work; try again in a few minutes");
    if (all.filter((r) => r.ip === ip && now - r.createdAt < 86_400_000).length >= this.perIpPerDay) throw new BoardError(429, "the daily limit of test managers for this connection was reached");
    this.data.robots[inviteId] = { inviteId, token: managerToken, index: this.data.next++, ip, createdAt: now, state: "new", errors: 0, lang: lang === "en" ? "en" : "es" };
    this.#save();
    return this.status(inviteId, managerToken);
  }

  /** Forget test managers long finished and taken back (a week). */
  purge(now = this.now()) {
    let dropped = 0;
    for (const [id, r] of Object.entries(this.data.robots)) {
      if (r.state === "done" && (r.swept || !r.address) && now - r.createdAt > 7 * 86_400_000) {
        delete this.data.robots[id];
        dropped += 1;
      }
    }
    if (dropped) this.#save();
    return dropped;
  }

  /** Test managers that finished and still hold the faucet's ADA: their account indexes. */
  finished() {
    return Object.values(this.data.robots).filter((r) => r.state === "done" && r.address && !r.swept).map((r) => r.index);
  }

  /** The faucet took back what a finished test manager held. */
  swept(index) {
    const r = Object.values(this.data.robots).find((x) => x.index === index);
    if (r) {
      r.swept = true;
      this.#save();
    }
  }

  /** For the owner (their token) or the test manager's own. */
  status(inviteId, token) {
    const r = typeof inviteId === "string" && Object.hasOwn(this.data.robots, inviteId) ? this.data.robots[inviteId] : undefined;
    const owner = () => {
      try {
        return this.board.getInvite(inviteId, token).side === "owner";
      } catch {
        return false;
      }
    };
    if (!r || typeof token !== "string" || !token || (r.token !== token && !owner())) throw new BoardError(404, "no such test manager");
    return { state: r.state, ...(r.address ? { code: pairingCode(inviteId, r.address) } : {}) };
  }

  async #wallet(r) {
    if (!this.wallets.has(r.index)) this.wallets.set(r.index, await this.chain.walletFor(r.index));
    return this.wallets.get(r.index);
  }

  /** Move every robot one step. One tick at a time. */
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const r of Object.values(this.data.robots)) {
        if (r.state === "done") continue;
        try {
          await this.#step(r);
        } catch (error) {
          r.errors += 1;
          r.lastError = String(error?.message ?? error).slice(0, 200);
          if (r.errors >= MAX_ERRORS) r.state = "done";
        }
        this.#save();
      }
    } finally {
      this.busy = false;
    }
  }

  async #step(r) {
    const now = this.now();
    if (now - r.createdAt > LIFETIME_MS) {
      r.state = "done";
      return;
    }
    if (r.state === "new") {
      const { address } = await this.#wallet(r);
      // Funded once: the address and the payment are kept before anything
      // else can fail, so a failed accept never pays its fees again (and a
      // finished robot with an address is taken back by the faucet).
      if (!r.fundedTx) {
        r.address = address;
        r.fundedTx = await this.chain.fund(address);
        this.#save();
      }
      const invite = this.board.getInvite(r.inviteId, r.token);
      const accepted = this.board.accept(r.inviteId, r.token, { address, name: invite.name });
      // Accepting gives the manager's side a new token: the link's one is spent.
      Object.assign(r, { address, state: "accepted", token: accepted.managerToken ?? r.token });
      return;
    }
    if (r.state === "accepted") {
      const invite = this.board.getInvite(r.inviteId, r.token);
      if (invite.status === "cancelled") r.state = "done";
      else if (invite.status === "ready" && invite.plan) r.state = "ready";
      return;
    }
    const invite = this.board.getInvite(r.inviteId, r.token);
    const plan = robotPlan(invite.plan);
    if (!plan) {
      r.state = "done";
      return;
    }
    if (r.state === "ready") {
      const balance = await this.chain.pocketBalance(plan.view);
      if (balance <= 0n) return;
      r.fundedAt ??= now;
      if (now - r.fundedAt < this.payAfterMs) return;
      const amount = plan.pay < balance ? plan.pay : balance;
      const note = r.lang === "en" ? "Groceries for the shop" : "Compra de mercadería";
      const { wallet } = await this.#wallet(r);
      // Paid at most once: the transaction is kept the moment it is sent (a
      // slow indexer must not make it pay again).
      if (r.payTx) {
        Object.assign(r, { state: "paid", paidAt: now, paid: amount.toString() });
        return;
      }
      const tx = await this.chain.pay(plan.view, wallet, { to: plan.to, amount, note }, (sent) => {
        r.payTx = sent;
        this.#save();
      });
      r.payTx = tx;
      // Paid on chain: from here on it is paid, whatever happens to the note on the board.
      Object.assign(r, { state: "paid", paidAt: now, paid: amount.toString() });
      try {
        this.board.payment(r.inviteId, r.token, { to: plan.to, toName: plan.toName, amount: amount.toString(), note, tx });
      } catch (error) {
        console.error(`${new Date().toISOString()} robot ${r.index}: paid in ${tx} but the board did not take the note: ${String(error?.message ?? error).slice(0, 120)}`);
      }
      return;
    }
    if (r.state === "paid") {
      if (now - r.paidAt < this.askAfterMs) return;
      this.board.request(r.inviteId, r.token, { to: plan.to, toName: plan.toName, amount: plan.ask.toString(), note: r.lang === "en" ? "A big order: over the daily limit" : "Pedido grande: se pasa del tope del día" });
      r.state = "done";
    }
  }
}
