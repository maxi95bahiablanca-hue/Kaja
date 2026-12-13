// A business already prepared, from the site's pool (faucet/pool.mjs), for a
// visitor who opens the app in a new browser. Light: no chain code.
import { timeoutSignal } from "./timeout";


const SESSION = "kaja.app.session.v1";
const OWNER_KEY = "kaja.demo-owner.v1";
const LANG = "kaja.lang.v1";
const CLAIM = "kaja.app.claim.v1";
const SHOP_PREFIX = "kaja.app.shop.v3.";

type Store = Pick<Storage, "getItem" | "setItem">;

const DRAFT = "kaja.app.draft.v1";

/**
 * Leave behind a business this browser never finished preparing (its test
 * wallet, its draft, the session): the next visit starts as a new visitor's
 * (a business from the pool, or a new one). Test money only; the old words are
 * kept aside, unused, so nothing is lost for good.
 */
export function leaveUnfinished(store: Pick<Storage, "getItem" | "setItem" | "removeItem"> = localStorage): void {
  setAside(store);
  for (const k of [OWNER_KEY, DRAFT, SESSION, CLAIM]) store.removeItem(k);
}

/** This browser's test wallet words kept aside, unused (a business it holds is never lost for good). */
function setAside(store: Pick<Storage, "getItem" | "setItem">): void {
  const words = store.getItem(OWNER_KEY);
  if (words) store.setItem(`${OWNER_KEY}.left.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, words);
}

/**
 * Whether this is a first visit that should go in on its own: no session to
 * come back to and no wallet made here before (someone who signed out sees
 * the entry screen, to choose), and not a manager's invitation or a payment
 * link. `#fresh` asks for a new business even after a wallet was made here.
 */
export function firstVisit(o: { join: boolean; claim: boolean }, store: Store = localStorage, hash = window.location.hash): boolean {
  if (o.join || o.claim) return false;
  try {
    if (store.getItem(SESSION)) return false;
    return hash === "#fresh" || !store.getItem(OWNER_KEY);
  } catch {
    return false;
  }
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

/**
 * Ask the pool for a prepared business and keep it in this browser, as the
 * app keeps its own (its test wallet, the business, its activity). False when
 * none is ready, or it cannot be kept: then a new one is prepared here.
 */
export async function claimPrepared(
  faucetUrl: string,
  fetchFn: Fetch = (u, i) => fetch(u, i),
  store: Store = localStorage,
  /**
   * Replacing this browser's test business (one of an earlier version): its
   * contacts go with the new one. `ownerKept`: its wallet's words as this page
   * read them; when another tab replaced them meanwhile, nothing is taken
   * ("changed": this page reloads into that one).
   */
  replace?: { contacts: { name: string; address: string }[]; ownerKept?: string },
): Promise<boolean | "changed"> {
  const changed = () => replace?.ownerKept !== undefined && store.getItem(OWNER_KEY) !== replace.ownerKept;
  if (changed()) return "changed";
  // This browser's id for the claim, kept before asking: asked again (an answer lost), the same business comes.
  // A replacement asks with a new id (the one of the first visit would bring back that same business).
  let claimId = replace ? null : store.getItem(CLAIM);
  if (!claimId) {
    claimId = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
    store.setItem(CLAIM, claimId);
  }
  const response = await fetchFn(`${faucetUrl.replace(/\/$/, "")}/pool/claim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ claimId }),
    signal: timeoutSignal(20_000),
  });
  if (!response.ok) return false;
  const { storage } = ((await response.json().catch(() => ({}))) ?? {}) as { storage?: Record<string, unknown> };
  if (!storage || typeof storage[OWNER_KEY] !== "string") return false;
  // Another tab of this first visit took one (or made a wallet) meanwhile: that one stays.
  if (!replace && store.getItem(OWNER_KEY)) return false;
  if (changed()) return "changed";
  // Replacing: the words of the wallet left behind are kept aside first (it may hold a business with money).
  if (replace) setAside(store);
  for (const [k, v] of Object.entries(storage)) if (k.startsWith("kaja.") && k !== LANG && typeof v === "string") store.setItem(k, v);
  // The contacts of the business it replaces, added to the new one's (none twice).
  if (replace && replace.contacts.length > 0) {
    const key = Object.keys(storage).find((k) => k.startsWith(SHOP_PREFIX));
    if (key) {
      try {
        const shop = JSON.parse(store.getItem(key) ?? "{}") as { contacts?: { name: string; address: string }[] };
        const have = shop.contacts ?? [];
        shop.contacts = [...have, ...replace.contacts.filter((c) => !have.some((x) => x.address === c.address))];
        store.setItem(key, JSON.stringify(shop));
      } catch {
        // The new business keeps its own contacts.
      }
    }
  }
  return true;
}
