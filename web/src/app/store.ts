// What the app keeps in this browser: the business (its safe, its brake and
// its managers' pockets, all public chain data that re-derives every script)
// and the list of operations. Light: no chain code.
import type { PocketPlan, SafePlan, SettingsDeployment } from "kaja-off-chain";

/** The owner's side of an invitation on the shared board. */
export type InviteRef = { id: string; ownerToken: string };

export type ManagerEntry = { name: string; address: string; pocket: PocketPlan; invite?: InviteRef };

/** An invitation sent and not yet turned into a pocket. */
export type PendingInvite = InviteRef & {
  managerToken: string;
  name: string;
  cap: bigint;
  supplier?: { name: string; address: string };
  createdAt: number;
};

export type AppShop = {
  version: 3;
  network: string;
  name: string;
  safe: SafePlan;
  pause: SettingsDeployment;
  managers: ManagerEntry[];
  /** People the owner paid and chose to keep, with a name. */
  contacts?: { name: string; address: string }[];
  invites?: PendingInvite[];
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

export type ActivityKind = "open" | "load" | "pay" | "topup" | "manager" | "brake" | "subscription" | "close" | "suppliers" | "faucet" | "request" | "schedule" | "unschedule" | "installment";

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
  status: "signing" | "waiting" | "done" | "failed";
  tx?: string;
  error?: string;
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

export const saveActivity = (owner: string, list: Activity[]) => write(`${ACTIVITY}.${owner}`, JSON.stringify(list.slice(0, 200)));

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
export const saveJoin = (j: { id: string; token: string } | null) => write(JOIN, j ? JSON.stringify(j) : null);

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
