// The app's shared board: what an owner and a manager need to hand each other
// and no chain can carry. Invitations (a manager's address goes to the owner;
// the pocket's public plan goes back), and approval requests (a manager asks
// the owner to make a payment the rules do not allow). Only public data: no
// key, no recovery phrase, no signature. Each invitation has two random
// tokens, one for each side; only a token's holder can write that side.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MAX_INVITES = 5_000;
const MAX_REQUESTS = 20_000;
const MAX_PLAN = 20_000;
/** An invitation can be accepted for a day after it is made, and only once. */
const INVITE_TTL_MS = 24 * 3_600_000;
const token = () => randomBytes(18).toString("base64url");
const id = () => randomBytes(9).toString("base64url");
const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const isTestAddress = (a) => typeof a === "string" && /^addr_test1[02-9ac-hj-np-z]{50,120}$/.test(a);

export class BoardError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export class Board {
  /** `dir`: where the board is kept (one JSON file); none keeps it in memory. */
  constructor(dir) {
    this.file = dir ? join(dir, "board.json") : null;
    this.data = { invites: {}, requests: {} };
    if (this.file && existsSync(this.file)) this.data = JSON.parse(readFileSync(this.file, "utf-8"));
    if (dir) mkdirSync(dir, { recursive: true });
  }

  #save() {
    if (!this.file) return;
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data));
    renameSync(`${this.file}.tmp`, this.file);
  }

  #invite(inviteId, tokenValue) {
    const invite = this.data.invites[inviteId];
    if (!invite) throw new BoardError(404, "no such invitation");
    const side = tokenValue === invite.ownerToken ? "owner" : tokenValue === invite.managerToken ? "manager" : null;
    if (!side) throw new BoardError(403, "wrong token");
    return { invite, side };
  }

  /** What either side may see of an invitation. */
  #view(invite) {
    const { ownerToken, managerToken, ...rest } = invite;
    return rest;
  }

  /** The owner invites a manager: returns the invitation's id and both tokens. */
  createInvite({ shop, name }, now = Date.now()) {
    if (Object.keys(this.data.invites).length >= MAX_INVITES) throw new BoardError(507, "the board is full");
    const invite = { id: id(), shop: text(shop, 60), name: text(name, 40), createdAt: now, status: "open", ownerToken: token(), managerToken: token() };
    this.data.invites[invite.id] = invite;
    this.#save();
    return { id: invite.id, ownerToken: invite.ownerToken, managerToken: invite.managerToken };
  }

  getInvite(inviteId, tokenValue) {
    const { invite, side } = this.#invite(inviteId, tokenValue);
    return { ...this.#view(invite), side };
  }

  /** The manager accepts, with the address their payments will be signed from. */
  accept(inviteId, tokenValue, { address, name }, now = Date.now()) {
    const { invite, side } = this.#invite(inviteId, tokenValue);
    if (side !== "manager") throw new BoardError(403, "only the invited manager accepts");
    if (invite.status === "cancelled") throw new BoardError(410, "the invitation was cancelled");
    if (invite.status === "open" && now - invite.createdAt > INVITE_TTL_MS) throw new BoardError(410, "the invitation expired");
    if (!isTestAddress(address)) throw new BoardError(400, "a preprod address is needed");
    if (invite.status !== "open" && invite.address !== address) throw new BoardError(409, "already accepted");
    Object.assign(invite, { address, managerName: text(name, 40) || invite.name, status: invite.status === "open" ? "accepted" : invite.status });
    this.#save();
    return this.#view(invite);
  }

  /** The owner cancels an invitation (the code did not match, or a change of mind). */
  cancel(inviteId, tokenValue) {
    const { invite, side } = this.#invite(inviteId, tokenValue);
    if (side !== "owner") throw new BoardError(403, "only the owner cancels");
    if (invite.status === "ready") throw new BoardError(409, "the pocket was already given");
    invite.status = "cancelled";
    this.#save();
    return this.#view(invite);
  }

  /** The owner hands the manager the pocket's public plan (JSON text, as the app keeps it). */
  setPocket(inviteId, tokenValue, plan) {
    const { invite, side } = this.#invite(inviteId, tokenValue);
    if (side !== "owner") throw new BoardError(403, "only the owner gives the pocket");
    if (invite.status !== "accepted") throw new BoardError(409, "the invitation was not accepted");
    if (typeof plan !== "string" || plan.length > MAX_PLAN) throw new BoardError(400, "the plan is missing or too large");
    JSON.parse(plan);
    Object.assign(invite, { plan, status: "ready" });
    this.#save();
    return this.#view(invite);
  }

  /** The manager asks the owner to make a payment. */
  request(inviteId, tokenValue, { to, toName, amount, note }, now = Date.now()) {
    const { invite, side } = this.#invite(inviteId, tokenValue);
    if (side !== "manager") throw new BoardError(403, "only the manager asks");
    if (!isTestAddress(to)) throw new BoardError(400, "a preprod address is needed");
    if (typeof amount !== "string" || !/^\d{1,18}$/.test(amount) || amount === "0") throw new BoardError(400, "an amount in units is needed");
    if (Object.keys(this.data.requests).length >= MAX_REQUESTS) throw new BoardError(507, "the board is full");
    const open = Object.values(this.data.requests).filter((r) => r.invite === invite.id && r.status === "pending").length;
    if (open >= 20) throw new BoardError(429, "too many pending requests");
    const r = { id: id(), invite: invite.id, to, toName: text(toName, 40), amount, note: text(note, 120), createdAt: now, status: "pending" };
    this.data.requests[r.id] = r;
    this.#save();
    return r;
  }

  /**
   * The manager reports a payment made from the pocket within the rules, so
   * the owner's app lists it: kept as a request already "paid", with its
   * transaction (the chain is the proof; this is only the name and the note).
   */
  payment(inviteId, tokenValue, { to, toName, amount, note, tx }, now = Date.now()) {
    const { invite, side } = this.#invite(inviteId, tokenValue);
    if (side !== "manager") throw new BoardError(403, "only the manager reports");
    if (!isTestAddress(to)) throw new BoardError(400, "a preprod address is needed");
    if (typeof amount !== "string" || !/^\d{1,18}$/.test(amount) || amount === "0") throw new BoardError(400, "an amount in units is needed");
    if (typeof tx !== "string" || !/^[0-9a-f]{64}$/.test(tx)) throw new BoardError(400, "the payment's transaction is needed");
    if (Object.keys(this.data.requests).length >= MAX_REQUESTS) throw new BoardError(507, "the board is full");
    const r = { id: id(), invite: invite.id, to, toName: text(toName, 40), amount, note: text(note, 120), createdAt: now, status: "paid", tx };
    this.data.requests[r.id] = r;
    this.#save();
    return r;
  }

  /** Either side lists an invitation's requests, newest first. */
  requests(inviteId, tokenValue) {
    const { invite } = this.#invite(inviteId, tokenValue);
    return Object.values(this.data.requests)
      .filter((r) => r.invite === invite.id)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 50);
  }

  /** The owner answers: approved (with the payment's transaction) or rejected. */
  answer(requestId, tokenValue, { status, tx }, now = Date.now()) {
    const r = this.data.requests[requestId];
    if (!r) throw new BoardError(404, "no such request");
    const { side } = this.#invite(r.invite, tokenValue);
    if (side !== "owner") throw new BoardError(403, "only the owner answers");
    if (status !== "approved" && status !== "rejected") throw new BoardError(400, "approved or rejected");
    if (r.status !== "pending") throw new BoardError(409, "already answered");
    Object.assign(r, { status, answeredAt: now, ...(typeof tx === "string" && /^[0-9a-f]{64}$/.test(tx) ? { tx } : {}) });
    this.#save();
    return r;
  }
}
