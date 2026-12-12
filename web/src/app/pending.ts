// One way to settle every operation that sent a transaction and did not see
// it through (a page closed, an answer lost, a wait that ran out): its row
// keeps the transaction's hash, and the chain decides. Light: no chain code.
import type { Activity } from "./store";

/**
 * How long a sent transaction may take to show before it is taken as not
 * gone: past its validity (the builders give 10 minutes from when it is
 * made), and a little more.
 */
export const UNSURE_FOR_MS = 12 * 60_000;
/** A row taken as not gone is still looked at for a day: if it shows after all, it was done. */
export const LOOK_AGAIN_FOR_MS = 24 * 3_600_000;

export type Settlement = {
  id: string;
  /** The row's new state, if it changes. */
  status?: "done" | "failed" | "unsure";
  /** It showed on the chain after it had been taken as not gone: said to the person. */
  late?: boolean;
  /** Taken as not gone because its time ran out (only such rows are looked at again). */
  expired?: boolean;
  /** For an approval: what the board is told (approved, with the transaction; or back to waiting). */
  answer?: "approved" | "pending";
};

const open = (a: Activity) => a.status === "signing" || a.status === "waiting" || a.status === "unsure";

/**
 * What to do with each row that is not settled: rows being worked on now
 * (`running`) are left alone. A row whose transaction shows is done (and an
 * approval is told to the board); one that never showed in `UNSURE_FOR_MS`
 * did not go (and its request goes back to waiting); in between it stays
 * unsure. An approval paid but not told to the board is told again.
 */
export async function settle(rows: Activity[], o: { seen: (tx: string) => Promise<boolean | undefined>; now: number; running: Set<string> }): Promise<Settlement[]> {
  const out: Settlement[] = [];
  for (const a of rows) {
    if (o.running.has(a.id)) continue;
    if (a.status === "done" && a.requestId && !a.answered) {
      out.push({ id: a.id, answer: "approved" });
      continue;
    }
    const sentAt = a.sentAt ?? a.at;
    // Taken as not gone only because its time ran out: looked at again for a
    // day. (A row that failed otherwise may hold an earlier step's transaction.)
    if (a.status === "failed" && a.expired && a.tx && o.now - sentAt < LOOK_AGAIN_FOR_MS) {
      if ((await o.seen(a.tx)) === true) out.push({ id: a.id, status: "done", late: true, ...(a.requestId ? { answer: "approved" as const } : {}) });
      continue;
    }
    if (!open(a)) continue;
    if (!a.tx) {
      // Nothing was sent: it did not go.
      out.push({ id: a.id, status: "failed", ...(a.requestId ? { answer: "pending" as const } : {}) });
      continue;
    }
    const seen = await o.seen(a.tx);
    // The chain could not be asked: nothing is decided.
    if (seen === undefined) continue;
    if (seen) out.push({ id: a.id, status: "done", ...(a.requestId ? { answer: "approved" as const } : {}) });
    // Not there, and past what its validity allows: it did not go.
    else if (o.now - sentAt > UNSURE_FOR_MS) out.push({ id: a.id, status: "failed", expired: true, ...(a.requestId ? { answer: "pending" as const } : {}) });
    else if (a.status !== "unsure") out.push({ id: a.id, status: "unsure" });
  }
  return out;
}

/** Whether a manager's request has an operation of this browser not yet settled: nothing may be offered for it meanwhile. */
export const unsettledFor = (rows: Activity[], requestId: string, same?: { to: string; amount: string }) =>
  rows.some(
    (a) =>
      (a.requestId === requestId || (!a.requestId && a.kind === "request" && same && a.to === same.to && a.amount === `-${same.amount}`)) &&
      (open(a) || (a.status === "done" && a.requestId !== undefined && !a.answered)),
  );

/**
 * Whether a payment like this one (to the same address, the same amount) is
 * not settled yet: it may have gone, so it is not offered again meanwhile.
 */
export const unsettledLike = (rows: Activity[], to: string, amount: bigint) =>
  rows.some((a) => open(a) && a.kind === "pay" && a.to === to && a.amount === (-amount).toString());

/**
 * Whether a payment link left "sending", whose money is not there, can be
 * forgotten (with its key): its operation surely did not go. Nothing was
 * signed (a failed row with no transaction), or a day passed after it was
 * taken as not gone; with no row at all (another page's, whose transaction
 * may be valid well after the link was made), a day after the link.
 */
export function linkGoneForSure(row: Activity | undefined, link: { at: number }, now: number): boolean {
  if (!row) return now - link.at > LOOK_AGAIN_FOR_MS;
  if (row.status !== "failed") return false;
  return !row.tx || now - (row.sentAt ?? row.at) > LOOK_AGAIN_FOR_MS;
}

/** A manager's payments that settled and were not told to the owner yet: this invitation's only (a phone may hold more than one). */
export const unreportedPayments = (rows: Activity[], inviteId: string, reported: (tx: string) => boolean) =>
  rows.filter((a) => a.kind === "pay" && a.inviteId === inviteId && a.status === "done" && !!a.tx && !!a.to && !!a.amount && !reported(a.tx));

/**
 * Whether the board's refusal of what this browser told it means the request
 * is settled elsewhere: answered already, or taken since by another device
 * (which then decides it). Either way this browser stops telling it.
 */
export const settledElsewhere = (error: unknown) => /already answered|taken by another device/.test(String((error as Error)?.message ?? error));

/**
 * When a request left "paying" is offered back to the owner (with "it did
 * not go"): after 20 minutes by the board's clock, well past the ten minutes
 * a payment is valid from when it is built (which can be a while after the
 * request was taken, behind other operations).
 */
export const STUCK_AFTER_MS = 20 * 60_000;
export const payingStuck = (r: { status: string; payingFor?: number; payingAt?: number }, now = Date.now()) =>
  r.status === "paying" && (r.payingFor ?? now - (r.payingAt ?? 0)) > STUCK_AFTER_MS;
