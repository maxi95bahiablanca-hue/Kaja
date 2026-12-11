// A payment link: what travels in it, after the `#` so it never reaches a
// server. The key is the secret that unlocks the money; the rest is what the
// recipient sees before receiving it. Light: no chain code.

export type PayLink = {
  /** The link's key (32 bytes, hex): whoever has it can receive the money. */
  key: string;
  /** The owner's key hash: with the link's key, it fixes where the money waits. */
  owner: string;
  /** Who sends it: the business's name. */
  from: string;
  /** Who it is for, as the owner wrote it. */
  to?: string;
  note?: string;
  /** In the currency's smallest unit, as a decimal string; the chain has the last word. */
  amount: string;
};

const HEX64 = /^[0-9a-f]{64}$/;
const HEX56 = /^[0-9a-f]{56}$/;

const toBase64Url = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const fromBase64Url = (text: string) => {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
};

export function encodePayLink(link: PayLink): string {
  return toBase64Url(JSON.stringify({ k: link.key, o: link.owner, f: link.from, t: link.to, d: link.note, a: link.amount }));
}

export function decodePayLink(text: string): PayLink | null {
  try {
    const j = JSON.parse(fromBase64Url(text)) as Record<string, unknown>;
    const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : undefined);
    const key = str(j.k, 64);
    const owner = str(j.o, 56);
    const amount = str(j.a, 30);
    if (!key || !HEX64.test(key) || !owner || !HEX56.test(owner) || !amount || !/^\d+$/.test(amount)) return null;
    return { key, owner, from: str(j.f, 60) ?? "", to: str(j.t, 60), note: str(j.d, 140), amount };
  } catch {
    return null;
  }
}

/** The link the owner shares: the app, with the payment after `#cobrar=`. */
export const payLinkUrl = (origin: string, link: PayLink) => `${origin}/app.html#cobrar=${encodePayLink(link)}`;

/** The payment in this page's address, if it was opened from a payment link. */
export function payLinkFromHash(hash: string): PayLink | null {
  const m = /cobrar=([\w-]+)/.exec(hash);
  return m ? decodePayLink(m[1]!) : null;
}

/**
 * Whether what someone typed as an alias is an Argentine bank's: a CBU or CVU
 * (22 digits) or a bank alias (6 to 20 letters, digits, dots and dashes, with
 * a dot). An ADA Handle is letters, digits, `-` and `_`, with no dot.
 */
export function looksLikeBankAlias(typed: string): boolean {
  const t = typed.trim().replace(/^\$/, "");
  if (/^\d{22}$/.test(t.replace(/[\s-]/g, ""))) return true;
  return /^[a-z0-9.-]{6,20}$/i.test(t) && t.includes(".");
}
