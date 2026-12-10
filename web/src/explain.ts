// Turning what goes wrong into a sentence a visitor can act on, in the
// page's language. Light: no chain library, so the page does not load it to
// explain an error.
import type { Lang, Strings } from "./i18n";

export const tusdText = (units: bigint, lang: Lang = "en") =>
  `${(Number(units) / 1_000_000).toLocaleString(lang === "es" ? "es-AR" : "en-US", { maximumFractionDigits: 6 })} tUSD`;

/** `ruleHashes`: each pocket rule's script hash, by rule name. Returns the sentence and whether a rule refused. */
export function explain(error: unknown, s: Strings, lang: Lang, ruleHashes?: Record<string, string>): { text: string; refused: boolean } {
  const e = error as { left?: bigint; amount?: bigint; address?: string; info?: string; message?: string; kajaCode?: string };
  const say = (text: string, refused = false) => ({ text, refused });
  if (e?.kajaCode === "wrongNetwork") return say(s.errors.wrongNetwork);
  if (e?.kajaCode === "faucet") {
    const status = (e as { status?: number }).status;
    return say(status === 429 ? s.errors.faucetWait : status === 503 ? s.errors.faucetEmpty : s.errors.faucetDown);
  }
  if (typeof e?.left === "bigint" && typeof e?.amount === "bigint") return say(s.errors.cap(tusdText(e.left, lang), tusdText(e.amount, lang)));
  if (typeof e?.address === "string" && /supplier/i.test(String(e.message))) return say(s.errors.supplier);
  const text = typeof error === "string" ? error : String(e?.info ?? e?.message ?? error);
  if (/declin|reject|cancel/i.test(text) && /user|sign/i.test(text)) return say(s.errors.cancelled);
  if (ruleHashes) {
    for (const [name, hash] of Object.entries(ruleHashes)) {
      if (text.includes(hash)) return say(s.errors.refused(s.errors.rules[name] ?? name), true);
    }
  }
  if (/"status":\s*\d{3}/.test(text) && text.trimStart().startsWith("{")) return say(s.errors.provider);
  if (/outcome of the delivery is unknown|ledger refused the transaction/i.test(text)) return say(s.errors.unknown);
  if (/ERR_NETWORK|Network Error|Failed to fetch/i.test(text)) return say(s.errors.network);
  if (/insufficient|not enough|are missing|balance|no ADA-only UTxO/i.test(text)) return say(s.errors.funds);
  return say(text.split("\n")[0].slice(0, 280));
}
