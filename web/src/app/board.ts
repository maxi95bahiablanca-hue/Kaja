// The shared board (served next to the faucet, see ../../../faucet): what an
// owner and a manager hand each other. Public data only.
import { timeoutSignal } from "./timeout";

const BASE = (import.meta.env.VITE_FAUCET_URL ?? "").trim().replace(/\/+$/, "");

export const hasBoard = BASE.length > 0;

export type Invite = {
  id: string;
  /** Only in the answer to accepting: the manager's own token from then on. */
  managerToken?: string;
  shop: string;
  name: string;
  status: "open" | "accepted" | "ready" | "cancelled";
  createdAt: number;
  address?: string;
  managerName?: string;
  plan?: string;
  side?: "owner" | "manager";
};

export type PayRequest = {
  id: string;
  invite: string;
  to: string;
  toName: string;
  amount: string;
  note: string;
  createdAt: number;
  status: "pending" | "paying" | "approved" | "rejected" | "paid";
  tx?: string;
  /** When the owner started paying it ("paying"). */
  payingAt?: number;
  /** For how long it has been "paying", by the board's clock (ms). */
  payingFor?: number;
  /** Who took it to pay (given only to the owner who took it). */
  takeId?: string;
};

async function call<T>(path: string, init?: { method?: string; body?: unknown; token?: string }): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body) headers["content-type"] = "application/json";
  // A token on a read goes in a header, never in the address.
  if (init?.token) headers["x-kaja-token"] = init.token;
  const response = await fetch(`${BASE}${path}`, {
    method: init?.method ?? "GET",
    headers,
    body: init?.body ? JSON.stringify(init.body) : undefined,
    // Never waited for forever: a refresh waits for it.
    signal: timeoutSignal(30_000),
  });
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw Object.assign(new Error(body.error ?? `HTTP ${response.status}`), { kajaCode: "board", status: response.status });
  return body;
}

export const createInvite = (shop: string, name: string) =>
  call<{ id: string; ownerToken: string; managerToken: string }>("/invites", { method: "POST", body: { shop, name } });
export const getInvite = (id: string, token: string) => call<Invite>(`/invites/${encodeURIComponent(id)}`, { token });
/** Accepting, with this phone's secret (made and kept before asking), so a lost answer can be asked again by this phone only. */
export const acceptInvite = (id: string, token: string, address: string, name: string, secret: string) =>
  call<Invite>(`/invites/${encodeURIComponent(id)}/accept`, { method: "POST", body: { token, address, name, secret } });
export const givePocket = (id: string, token: string, plan: string) =>
  call<Invite>(`/invites/${encodeURIComponent(id)}/pocket`, { method: "POST", body: { token, plan } });
export const askApproval = (id: string, token: string, r: { to: string; toName: string; amount: string; note: string }) =>
  call<PayRequest>(`/invites/${encodeURIComponent(id)}/requests`, { method: "POST", body: { token, ...r } });
export const listRequests = (id: string, token: string) =>
  call<PayRequest[]>(`/invites/${encodeURIComponent(id)}/requests`, { token });
/**
 * The owner answers a request. "paying" gives back who took it (`takeId`);
 * this device then says it with its "pending" or "approved", so that once
 * another device took it, this one's word no longer frees it.
 */
export const answerRequest = (id: string, token: string, status: "paying" | "pending" | "approved" | "rejected", tx?: string, take?: string) =>
  call<PayRequest>(`/requests/${encodeURIComponent(id)}`, { method: "POST", body: { token, status, tx, ...(take ? { take } : {}) } });

/** The link a manager opens: the app, with the invitation and the manager's token. */
export const inviteLink = (id: string, managerToken: string) => `${window.location.origin}/app.html#join=${id}.${managerToken}`;

/** The invitation in this page's address, if it is a manager's link. */
export function joinFromHash(): { id: string; token: string } | null {
  const m = /join=([\w-]+)\.([\w-]+)/.exec(window.location.hash);
  return m ? { id: m[1]!, token: m[2]! } : null;
}

/** The manager reports a payment made within the rules, so the owner's list shows it. */
export const reportPayment = (id: string, token: string, r: { to: string; toName: string; amount: string; note: string; tx: string }) =>
  call<PayRequest>(`/invites/${encodeURIComponent(id)}/payments`, { method: "POST", body: { token, ...r } });

/** Test network only: the suppliers a new safe starts with, at addresses the faucet keeps. */
export const testContacts = () => call<{ name: string; address: string }[]>("/contacts");

/** Test network only: a test manager (run by the faucet) takes the invitation. */
export const startRobot = (id: string, managerToken: string, lang: "es" | "en" = "es") => call<{ state: string; code?: string }>("/robots", { method: "POST", body: { invite: id, token: managerToken, lang } });
/** The owner follows the test manager with the owner's token (the link's is spent once it accepts). */
export const robotStatus = (id: string, ownerToken: string) => call<{ state: string; code?: string }>(`/robots/${encodeURIComponent(id)}`, { token: ownerToken });

/** The business's new name, for the manager's screen. */
export const renameOnBoard = (id: string, token: string, shop: string) =>
  call<Invite>(`/invites/${encodeURIComponent(id)}/shop`, { method: "POST", body: { token, shop } });

export const cancelInvite = (id: string, token: string) =>
  call<Invite>(`/invites/${encodeURIComponent(id)}/cancel`, { method: "POST", body: { token } });

/**
 * A 4-digit code both phones show once the manager accepts: derived from the
 * invitation and the address that accepted it, so the owner can check that
 * the right person did before giving the pocket.
 */
export async function pairingCode(inviteId: string, address: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`kaja:${inviteId}:${address}`)));
  const n = ((digest[0]! << 24) | (digest[1]! << 16) | (digest[2]! << 8) | digest[3]!) >>> 0;
  return String(n % 10_000).padStart(4, "0");
}
