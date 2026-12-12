// What the app keeps in this browser: the business (its safe, its brake and
// its managers' pockets, all public chain data that re-derives every script)
// and the list of operations. Light: no chain code.
import type { PocketPlan, SafePlan, SettingsDeployment } from "kaja-off-chain";

/** The owner's side of an invitation on the shared board. */
export type InviteRef = { id: string; ownerToken: string; robot?: boolean };

export type ManagerEntry = { name: string; address: string; pocket: PocketPlan; invite?: InviteRef };

/** An invitation sent and not yet turned into a pocket. */
export type PendingInvite = InviteRef & {
  managerToken: string;
  name: string;
  cap: bigint;
  supplier?: { name: string; address: string };
  createdAt: number;
  /** A test manager run by the faucet (test network only). */
  robot?: boolean;
  /** The pocket planned and its scripts published while the invitation waits. */
  prepared?: PocketPlan;
};

/** Someone the business pays. The test network's contacts come with every field. */
export type Contact = {
  name: string;
  address: string;
  /** Made for the test network: shown with a discreet tag. */
  test?: boolean;
  category?: "supplier" | "rent" | "wages" | "other";
  /** What they do or sell. */
  trade?: string;
  /** Their alias, without the `$`. */
  alias?: string;
  note?: string;
};

export type AppShop = {
  version: 3;
  network: string;
  name: string;
  safe: SafePlan;
  pause: SettingsDeployment;
  managers: ManagerEntry[];
  /** People the owner paid and chose to keep, with a name. */
  contacts?: Contact[];
  invites?: PendingInvite[];
  /** The test contacts were added (test network only), once. */
  seeded?: boolean;
  /** The test network's sample schedule was set up, once. */
  agendaSeeded?: boolean;
  /** Money sent by link: the link's key stays here so the owner can share it again or take it back. */
  links?: SentLink[];
};

/** A payment sent by link. */
export type SentLink = {
  /** The link key's hash: where the money waits follows from it and the owner's key. */
  id: string;
  key: string;
  name: string;
  note: string;
  /** In the currency's smallest unit, as a decimal string. */
  amount: string;
  at: number;
  /** "sending": kept (with its key) before the money goes, so a page closed meanwhile does not lose it. */
  state: "sending" | "waiting" | "received" | "back";
};

/** What a manager's app keeps: the invitation, and once given, their pocket in the shop. */
export type ManagerView = {
  version: 1;
  shopName: string;
  safe: SafePlan;
  pause: SettingsDeployment;
  manager: ManagerEntry;
  contacts: { name: string; address: string }[];
};

export type ActivityKind = "open" | "load" | "pay" | "topup" | "manager" | "brake" | "subscription" | "close" | "suppliers" | "faucet" | "request" | "schedule" | "unschedule" | "installment" | "link" | "linkback";

/** One operation, one row: its state changes in place. */
export type Activity = {
  id: string;
  at: number;
  kind: ActivityKind;
  /** Who or what: a supplier's name or address, a manager, the brake. */
  title: string;
  /** In the currency's smallest unit, as a decimal string; signed for the safe's point of view. */
  amount?: string;
  note?: string;
  who?: string;
  /** When its (last) transaction was signed and about to be sent: its validity runs from about then. */
  sentAt?: number;
  /** It failed because its time ran out with no answer from the chain: looked at again for a day. */
  expired?: boolean;
  /** "unsure": it was sent and may have gone in; the chain decides (pending.ts). */
  status: "signing" | "waiting" | "done" | "failed" | "unsure";
  /** An approval: the manager's request it pays, and the invitation it belongs to. */
  requestId?: string;
  inviteId?: string;
  /** The approval was told to the board (approved with its transaction). */
  answered?: boolean;
  tx?: string;
  error?: string;
  /** For a payment by link: the link's id. */
  link?: string;
  /** Who was paid, when it is an address. */
  to?: string;
};

const SHOP = "kaja.app.shop.v3";
const ACTIVITY = "kaja.app.activity.v1";
const SESSION = "kaja.app.session.v1";

const reviver = (_k: string, v: unknown) =>
  v !== null && typeof v === "object" && typeof (v as { $bigint?: unknown }).$bigint === "string" ? BigInt((v as { $bigint: string }).$bigint) : v;
const replacer = (_k: string, v: unknown) => (typeof v === "bigint" ? { $bigint: v.toString() } : v);

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage refused (a private window): the app works for this visit only.
  }
};

export const shopToJson = (shop: AppShop) => JSON.stringify(shop, replacer, 2);

export function shopFromJson(text: string): AppShop {
  const shop = JSON.parse(text, reviver) as AppShop;
  if (shop?.version !== 3 || !shop.safe || !shop.pause || !Array.isArray(shop.managers)) throw new Error("This is not a Kaja file");
  return shop;
}

/** The business of `owner` (a key hash) kept in this browser, if any. */
export function loadShop(owner: string): AppShop | null {
  try {
    const text = read(`${SHOP}.${owner}`);
    return text ? shopFromJson(text) : null;
  } catch {
    return null;
  }
}

export const saveShop = (owner: string, shop: AppShop | null) => write(`${SHOP}.${owner}`, shop ? shopToJson(shop) : null);

export function loadActivity(owner: string): Activity[] {
  try {
    return JSON.parse(read(`${ACTIVITY}.${owner}`) ?? "[]") as Activity[];
  } catch {
    return [];
  }
}

/**
 * Rows this page dropped: its own (`own`, work it ran and dropped on purpose)
 * never come back in a merge; others' (left working by a closed page) only
 * while nothing was sent for them.
 */
const dropped = new Set<string>();
const droppedOwn = new Set<string>();
export const dropActivity = (id: string, own = false) => (own ? droppedOwn : dropped).add(id);

/**
 * Keep the activity: this page's rows as they are here, merged with rows
 * another tab of the same business kept meanwhile (by id), newest first.
 */
export const saveActivity = (owner: string, list: Activity[]) => {
  write(`${ACTIVITY}.${owner}`, JSON.stringify(mergeActivity(list, loadActivity(owner), dropped, droppedOwn).slice(0, 200)));
};

/**
 * Rows left working by a closed page: with a transaction, kept as unsure (the
 * chain decides); without one, nothing went out and the row goes, once it is
 * old enough that no other open tab of the business can still be signing it
 * (a recent one is left alone: not shown here, not dropped).
 */
export const SIGNING_FOR_MS = 15 * 60_000;
export function keptOnEnter(rows: Activity[], now = Date.now()): { kept: Activity[]; dropped: string[] } {
  const settledOrSent = (a: Activity) => a.status === "done" || a.status === "failed" || !!a.tx;
  const kept = rows.filter(settledOrSent).map((a) => (a.status === "signing" || a.status === "waiting" ? { ...a, status: "unsure" as const } : a));
  return { kept, dropped: rows.filter((a) => !settledOrSent(a) && now - a.at > SIGNING_FOR_MS).map((a) => a.id) };
}

/**
 * This page's rows as they are here, with rows another tab kept meanwhile (by
 * id), newest first. A row this page dropped stays dropped only while nothing
 * was sent for it: once another tab sent it (it has a transaction), it is kept.
 */
export function mergeActivity(mine: Activity[], stored: Activity[], gone: Set<string> = new Set(), goneOwn: Set<string> = new Set()): Activity[] {
  const ids = new Set(mine.map((a) => a.id));
  const theirs = stored.filter((a) => !ids.has(a.id) && !goneOwn.has(a.id) && !(gone.has(a.id) && !a.tx));
  return theirs.length === 0 ? mine : [...mine, ...theirs].sort((a, b) => b.at - a.at);
}

/** How the visitor entered last time, so a reload comes back to the panel. */
export type Session = { kind: "browser" } | { kind: "wallet"; wallet: string };
export function loadSession(): Session | null {
  try {
    return JSON.parse(read(SESSION) ?? "null") as Session | null;
  } catch {
    return null;
  }
}
export const saveSession = (s: Session | null) => write(SESSION, s ? JSON.stringify(s) : null);

const JOIN = "kaja.app.join.v1";
const MANAGER = "kaja.app.manager.v1";

/** The invitation this browser was opened with (kept across reloads). */
export function loadJoin(): { id: string; token: string } | null {
  try {
    return JSON.parse(read(JOIN) ?? "null");
  } catch {
    return null;
  }
}
export const saveJoin = (j: { id: string; token: string } | null) => {
  write(JOIN, j ? JSON.stringify(j) : null);
  // Each invitation's own token, kept apart: a phone can hold more than one.
  if (j) write(`${JOIN}.${j.id}`, j.token);
};

/** The token this browser keeps for an invitation (its own, once accepted), if any. */
export const joinToken = (id: string): string | null => read(`${JOIN}.${id}`);

export function loadManagerView(id: string): ManagerView | null {
  try {
    const text = read(`${MANAGER}.${id}`);
    return text ? (JSON.parse(text, reviver) as ManagerView) : null;
  } catch {
    return null;
  }
}
export const saveManagerView = (id: string, v: ManagerView) => write(`${MANAGER}.${id}`, JSON.stringify(v, replacer));
export const managerViewToJson = (v: ManagerView) => JSON.stringify(v, replacer);
export const managerViewFromJson = (text: string) => JSON.parse(text, reviver) as ManagerView;

/**
 * Forget everything this browser keeps (the test wallet's words included),
 * the language aside: for leaving a shared phone. What is on the chain stays.
 */
export function forgetAll(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith("kaja.") && k !== "kaja.lang.v1") keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch {
    // Nothing kept, nothing to forget.
  }
}

/** This phone's secret for accepting an invitation: made once, kept before it is used. */
export function acceptSecret(id: string): string {
  const key = `kaja.app.join.secret.${id}`;
  const kept = read(key);
  if (kept) return kept;
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  const made = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  write(key, made);
  return made;
}

/** Who this browser took a manager's request as, to pay it (the board's `takeId`), by request id. */
const TAKES = "kaja.app.takes.v1";
export function saveTake(requestId: string, take: string | undefined): void {
  if (!take) return;
  try {
    const all = JSON.parse(read(TAKES) ?? "{}") as Record<string, string>;
    all[requestId] = take;
    write(TAKES, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-200))));
  } catch {
    // Without it this browser's word is taken as before (the board accepts it).
  }
}
export function takeOf(requestId: string): string | undefined {
  try {
    return (JSON.parse(read(TAKES) ?? "{}") as Record<string, string>)[requestId];
  } catch {
    return undefined;
  }
}
