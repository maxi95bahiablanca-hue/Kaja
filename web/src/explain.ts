// Turning what goes wrong into a sentence a visitor can act on. Light: no
// chain library, so the page does not load it to explain an error.
const RULES: Record<string, string> = {
  feeCap: "the network-fee limit",
  dailyCap: "the daily cap: the manager has used today's budget",
  suppliers: "the supplier list: that address is not one of the pocket's suppliers",
  brake: "the brake: the owner has stopped the pocket",
  paymentFee: "the protocol fee rule",
};

export const tusdText = (units: bigint) =>
  `${(Number(units) / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 6 })} tUSD`;

/** `ruleHashes`: each pocket rule's script hash, by rule name. */
export function explain(error: unknown, ruleHashes?: Record<string, string>): string {
  const e = error as { left?: bigint; amount?: bigint; address?: string; info?: string; message?: string };
  if (typeof e?.left === "bigint" && typeof e?.amount === "bigint") {
    return `Over today's cap: ${tusdText(e.left)} left, and this would take ${tusdText(e.amount)}.`;
  }
  if (typeof e?.address === "string" && /supplier/i.test(String(e.message))) {
    return "That address is not one of the pocket's suppliers. Only the owner can add it.";
  }
  const text = typeof error === "string" ? error : String(e?.info ?? e?.message ?? error);
  if (/declin|reject|cancel/i.test(text) && /user|sign/i.test(text)) return "You cancelled the signature in your wallet.";
  if (ruleHashes) {
    for (const [name, hash] of Object.entries(ruleHashes)) {
      if (text.includes(hash)) return `Refused on chain by ${RULES[name] ?? name}.`;
    }
  }
  const status = /"status":\s*(\d{3})/.exec(text)?.[1];
  if (status && text.trimStart().startsWith("{")) {
    return `The chain provider answered with an error (HTTP ${status}). Wait a moment and try again; a shop being created continues where it stopped.`;
  }
  if (/outcome of the delivery is unknown/i.test(text)) {
    return "The provider did not confirm the transaction and it did not show up. Try again; a shop being created continues where it stopped.";
  }
  if (/ERR_NETWORK|Network Error|Failed to fetch/i.test(text)) {
    return "The chain provider did not answer this browser. Add a preprod key under “Chain access”, or try again.";
  }
  if (/insufficient|not enough|are missing|balance/i.test(text)) {
    return "Your wallet needs more tADA for this (fees and deposits). Get some from the preprod faucet.";
  }
  return text.split("\n")[0].slice(0, 280);
}
