// The app's shared board: what an owner and a manager need to hand each other
// and no chain can carry. Invitations (a manager's address goes to the owner;
// the pocket's public plan goes back), and approval requests (a manager asks
// the owner to make a payment the rules do not allow). Only public data: no
// key, no recovery phrase, no signature. Each invitation has two random
// tokens, one for each side; only a token's holder can write that side.
import { createHash, randomBytes } from "node:crypto";

const secretHash = (s) => (typeof s === "string" && s.length >= 16 ? createHash("sha256").update(s).digest("hex") : null);
import { mkdirSync } from "node:fs";
import { isKeyAddress, readJsonOr, writeAtomic } from "./limits.mjs";
import { join } from "node:path";

const MAX_INVITES = 5_000;
const MAX_REQUESTS = 20_000;
/** Records one invitation may hold (requests and reported payments). */
const MAX_PER_INVITE = 200;
/** Invitations one connection may create in a day. */
const INVITES_PER_IP_PER_DAY = 30;
/** An open or cancelled invitation is dropped this long after it was made. */
const PURGE_AFTER_MS = 48 * 3_600_000;
const MAX_PLAN = 8_000;
/** Writes in all, a day: the board is for trying the app, not for storage. */
const WRITES_PER_DAY = 20_000;
/** An accepted invitation whose pocket was never given is dropped after this; a given one after this without any record. */
const ACCEPTED_IDLE_MS = 48 * 3_600_000;
const READY_IDLE_MS = 30 * 86_400_000;
/** An invitation can be accepted for a day after it is made, and only once. */
const INVITE_TTL_MS = 24 * 3_600_000;
const token = () => randomBytes(18).toString("base64url");
const id = () => randomBytes(9).toString("base64url");
const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
// Who is paid, and who accepts, are people: a key's address, not a script's.
const isTestAddress = (a) => isKeyAddress(a);

export class BoardError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** An HTTP status for an error: its own when it is one (400 to 599), else 502. */
export function httpStatus(error) {
  const status = error?.status;
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
}

/** A map with no prototype, so no key ("__proto__", "constructor") reaches Object's. */
const table = (from = {}) => Object.assign(Object.create(null), from);
const own = (map, key) => typeof key === "string" && Object.hasOwn(map, key) ? map[key] : undefined;

export class Board {
  /** `dir`: where the board is kept (one JSON file); none keeps it in memory. */
  constructor(dir) {
    this.file = dir ? join(dir, "board.json") : null;
    let data = { invites: {}, requests: {} };
    data = readJsonOr(this.file, data);
    this.data = { invites: table(data.invites), requests: table(data.requests) };
    this.created = new Map();
    this.writes = { day: "", count: 0 };
    if (dir) mkdirSync(dir, { recursive: true });
  }

  /** Every write counts against the day's total. */
  #write(now = Date.now()) {
    const day = new Date(now).toISOString().slice(0, 10);
    if (this.writes.day !== day) this.writes = { day, count: 0 };
    if (this.writes.count >= WRITES_PER_DAY) throw new BoardError(429, "the board takes no more today; try again tomorrow");
    this.writes.count += 1;
  }

  #save() {
    if (!this.file) return;
    // A disk that fails costs only what a restart would forget: the answer
    // stays true (an invitation made is made), and the service goes on.
    try {
      writeAtomic(this.file, JSON.stringify(this.data));
    } catch (error) {
      console.error(`${new Date().toISOString()} board not saved: ${String(error?.message ?? error).slice(0, 120)}`);
    }
  }

  #invite(inviteId, tokenValue, { linkOk = false } = {}) {
    const invite = own(this.data.invites, inviteId);
    if (!invite) throw new BoardError(404, "no such invitation");
    if (typeof tokenValue !== "string" || tokenValue.length === 0) throw new BoardError(403, "wrong token");
    const side =
      tokenValue === invite.ownerToken ? "owner" : tokenValue === invite.managerToken ? "manager" : linkOk && invite.linkToken && tokenValue === invite.linkToken ? "link" : null;
    if (!side) throw new BoardError(403, "wrong token");
    return { invite, side };
  }

  /** What either side may see of an invitation. */
  #view(invite) {
    const { ownerToken, managerToken, linkToken, secretHash: _secret, ...rest } = invite;
    return rest;
  }

  /** The owner invites a manager: returns the invitation's id and both tokens. */
  createInvite({ shop, name }, now = Date.now(), ip = "?") {
    this.purge(now);
    const day = new Date(now).toISOString().slice(0, 10);
    const key = `${day}|${ip}`;
    if ((this.created.get(key) ?? 0) >= INVITES_PER_IP_PER_DAY) throw new BoardError(429, "too many invitations today; try again tomorrow");
    this.#write(now);
    this.created.set(key, (this.created.get(key) ?? 0) + 1);
    if (this.created.size > 10_000) this.created.delete(this.created.keys().next().value);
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
  accept(inviteId, tokenValue, { address, name, secret }, now = Date.now()) {
    const { invite, side } = this.#invite(inviteId, tokenValue, { linkOk: true });
    // The answer to accepting was lost: the same phone (same address), with the
    // link, within ten minutes, gets the same token again. Anyone else, nothing.
    // Proof that it is the same phone: the secret it made before accepting
    // (its hash kept here), not just the address, which others may learn.
    if (side === "link") {
      if (invite.address === address && invite.secretHash && secretHash(secret) === invite.secretHash && now - (invite.acceptedAt ?? 0) < 10 * 60_000) return { ...this.#view(invite), managerToken: invite.managerToken };
      throw new BoardError(403, "wrong token");
    }
    if (side !== "manager") throw new BoardError(403, "only the invited manager accepts");
    if (invite.status === "cancelled") throw new BoardError(410, "the invitation was cancelled");
    if (invite.status === "open" && now - invite.createdAt > INVITE_TTL_MS) throw new BoardError(410, "the invitation expired");
    if (!isTestAddress(address)) throw new BoardError(400, "a preprod address is needed");
    // Once: the link's token is spent here, and the manager gets a new one
    // (only in this answer). Whoever else holds the link can do nothing more.
    if (invite.status !== "open") throw new BoardError(409, "already accepted");
    this.#write(now);
    const managerToken = token();
    Object.assign(invite, { address, managerName: text(name, 40) || invite.name, status: "accepted", linkToken: invite.managerToken, managerToken, acceptedAt: now, ...(typeof secret === "string" && secret.length >= 16 ? { secretHash: secretHash(secret) } : {}) });
    this.#save();
    return { ...this.#view(invite), managerToken };
  }

  /** The owner cancels an invitation (the code did not match, or a change of mind). */
  cancel(inviteId, tokenValue) {
    const { invite, side } = this.#invite(inviteId, tokenValue);
    if (side !== "owner") throw new BoardError(403, "only the owner cancels");
    if (invite.status === "ready") throw new BoardError(409, "the pocket was already given");
    this.#write();
    invite.status = "cancelled";
    this.#save();
    return this.#view(invite);
  }

  /** The owner renames the business: the manager's screen shows the new name. */
  renameShop(inviteId, tokenValue, shop) {
    const { invite, side } = this.#invite(inviteId, tokenValue);
    if (side !== "owner") throw new BoardError(403, "only the owner renames");
    const name = text(shop, 60);
    if (!name) throw new BoardError(400, "a name is needed");
    this.#write();
    invite.shop = name;
    this.#save();
    return this.#view(invite);
  }

  /** The owner hands the manager the pocket's public plan (JSON text, as the app keeps it). */
  setPocket(inviteId, tokenValue, plan) {
    const { invite, side } = this.#invite(inviteId, tokenValue);
    if (side !== "owner") throw new BoardError(403, "only the owner gives the pocket");
    // Given once accepted, and given again when it changes (new suppliers).
    if (invite.status !== "accepted" && invite.status !== "ready") throw new BoardError(409, "the invitation was not accepted");
    if (typeof plan !== "string" || plan.length > MAX_PLAN) throw new BoardError(400, "the plan is missing or too large");
    JSON.parse(plan);
    this.#write();
    Object.assign(invite, { plan, status: "ready", lastAt: Date.now() });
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
    this.#roomFor(invite);
    const open = Object.values(this.data.requests).filter((r) => r.invite === invite.id && r.status === "pending").length;
    if (open >= 20) throw new BoardError(429, "too many pending requests");
    this.#write(now);
    invite.lastAt = now;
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
    // Told again (a retry after a lost answer): the same record, not a second one.
    const known = Object.values(this.data.requests).find((r) => r.invite === invite.id && r.tx === tx);
    if (known) return known;
    if (Object.keys(this.data.requests).length >= MAX_REQUESTS) throw new BoardError(507, "the board is full");
    this.#roomFor(invite);
    this.#write(now);
    invite.lastAt = now;
    const r = { id: id(), invite: invite.id, to, toName: text(toName, 40), amount, note: text(note, 120), createdAt: now, status: "paid", tx };
    this.data.requests[r.id] = r;
    this.#save();
    return r;
  }

  /** An invitation holds at most `MAX_PER_INVITE` requests and reported payments. */
  #roomFor(invite) {
    const held = Object.values(this.data.requests).filter((r) => r.invite === invite.id).length;
    if (held >= MAX_PER_INVITE) throw new BoardError(429, "this invitation holds too many records");
  }

  /**
   * Drop invitations nobody will use: open (they expire after a day) or
   * cancelled, made more than `PURGE_AFTER_MS` ago, with their requests.
   */
  purge(now = Date.now()) {
    let dropped = 0;
    for (const [key, invite] of Object.entries(this.data.invites)) {
      const idle = now - (invite.lastAt ?? invite.acceptedAt ?? invite.createdAt);
      const unused = (invite.status === "open" || invite.status === "cancelled") && now - invite.createdAt > PURGE_AFTER_MS;
      if (unused || (invite.status === "accepted" && idle > ACCEPTED_IDLE_MS) || (invite.status === "ready" && idle > READY_IDLE_MS)) {
        delete this.data.invites[key];
        dropped += 1;
      }
    }
    if (dropped === 0) return 0;
    for (const [key, r] of Object.entries(this.data.requests)) if (!Object.hasOwn(this.data.invites, r.invite)) delete this.data.requests[key];
    this.#save();
    return dropped;
  }

  /**
   * Either side lists an invitation's requests, newest first. A request being
   * paid says for how long, by this server's clock (`payingFor`, ms); who took
   * it (`takeId`) is not listed.
   */
  requests(inviteId, tokenValue, now = Date.now()) {
    const { invite } = this.#invite(inviteId, tokenValue);
    return Object.values(this.data.requests)
      .filter((r) => r.invite === invite.id)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 50)
      .map(({ takeId: _take, ...r }) => (r.status === "paying" ? { ...r, payingFor: Math.max(0, now - (r.payingAt ?? r.answeredAt ?? 0)) } : r));
  }

  /**
   * The owner answers: "paying" first (taken before paying, so a second tab
   * or a second tap cannot pay it again), then approved (with the payment's
   * transaction), or back to pending if the payment did not go; or rejected.
   */
  answer(requestId, tokenValue, { status, tx, take }, now = Date.now()) {
    const r = own(this.data.requests, requestId);
    if (!r) throw new BoardError(404, "no such request");
    const { side } = this.#invite(r.invite, tokenValue);
    if (side !== "owner") throw new BoardError(403, "only the owner answers");
    const allowed = { pending: ["paying", "approved", "rejected"], paying: ["approved", "pending", "rejected"] }[r.status] ?? [];
    if (!["paying", "approved", "rejected", "pending"].includes(status)) throw new BoardError(400, "paying, approved, pending or rejected");
    if (!allowed.includes(status)) throw new BoardError(409, r.status === "paying" ? "it is being paid" : "already answered");
    // A device that took it to pay says so (`take`): if another device has
    // taken it since, its "it did not go" no longer counts (it would free a
    // payment under way). Without one (the owner's own "it did not go"), it
    // does. A payment that went (approved, with its transaction) is a fact of
    // the chain, from whichever device: always taken.
    const validTx = typeof tx === "string" && /^[0-9a-f]{64}$/.test(tx);
    const fenced = status === "pending" || (status === "approved" && !validTx);
    if (fenced && r.status === "paying" && typeof take === "string" && take !== "" && r.takeId && take !== r.takeId) throw new BoardError(409, "taken by another device");
    this.#write(now);
    Object.assign(r, { status, answeredAt: now, ...(status === "paying" ? { payingAt: now, takeId: randomBytes(9).toString("hex") } : {}), ...(typeof tx === "string" && /^[0-9a-f]{64}$/.test(tx) ? { tx } : {}) });
    this.#save();
    return r;
  }
}
