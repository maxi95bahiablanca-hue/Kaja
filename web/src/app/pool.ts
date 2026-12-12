// A business already prepared, from the site's pool (faucet/pool.mjs), for a
// visitor who opens the app in a new browser. Light: no chain code.
import { timeoutSignal } from "./timeout";


const SESSION = "kaja.app.session.v1";
const OWNER_KEY = "kaja.demo-owner.v1";
const LANG = "kaja.lang.v1";
const CLAIM = "kaja.app.claim.v1";

type Store = Pick<Storage, "getItem" | "setItem">;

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
export async function claimPrepared(faucetUrl: string, fetchFn: Fetch = (u, i) => fetch(u, i), store: Store = localStorage): Promise<boolean> {
  // This browser's id for the claim, kept before asking: asked again (an answer lost), the same business comes.
  let claimId = store.getItem(CLAIM);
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
  if (store.getItem(OWNER_KEY)) return false;
  for (const [k, v] of Object.entries(storage)) if (k.startsWith("kaja.") && k !== LANG && typeof v === "string") store.setItem(k, v);
  return true;
}
