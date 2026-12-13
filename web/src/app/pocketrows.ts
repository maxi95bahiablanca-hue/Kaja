// Which money moves come out of a manager's pocket, not the safe. Light: no chain code.
import type { Activity } from "./store";

/**
 * The manager whose pocket a row's money left (an approval the owner paid
 * from it, or a payment the manager made), or null when it is the safe's own.
 * The safe's balance does not change for these.
 */
export function pocketOf(a: Activity, you: string): string | null {
  if (a.kind === "request" && a.who) return a.who;
  if (a.kind === "pay" && a.who && a.who !== you) return a.who;
  return null;
}

/** A top-up of this manager's pocket still being confirmed: its amount, or null. */
export function loadingPocket(rows: Activity[], name: string): bigint | null {
  const row = rows.find((a) => a.kind === "topup" && a.title === name && (a.status === "signing" || a.status === "waiting" || a.status === "unsure") && a.amount);
  return row ? -BigInt(row.amount!) : null;
}
