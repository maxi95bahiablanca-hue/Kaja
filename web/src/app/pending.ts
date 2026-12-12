// One way to settle every operation that sent a transaction and did not see
// it through (a page closed, an answer lost, a wait that ran out): its row
// keeps the transaction's hash, and the chain decides. Light: no chain code.
import type { Activity } from "./store";

/** How long a sent transaction may take to show before it is taken as not gone. */
export const UNSURE_FOR_MS = 10 * 60_000;

export type Settlement = {
  id: string;
  /** The row's new state, if it changes. */
  status?: "done" | "failed" | "unsure";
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
export async function settle(rows: Activity[], o: { seen: (tx: string) => Promise<boolean>; now: number; running: Set<string> }): Promise<Settlement[]> {
  const out: Settlement[] = [];
  for (const a of rows) {
    if (o.running.has(a.id)) continue;
    if (a.status === "done" && a.requestId && !a.answered) {
      out.push({ id: a.id, answer: "approved" });
      continue;
    }
    if (!open(a)) continue;
    if (!a.tx) {
      // Nothing was sent: it did not go.
      out.push({ id: a.id, status: "failed", ...(a.requestId ? { answer: "pending" as const } : {}) });
      continue;
    }
    if (await o.seen(a.tx)) out.push({ id: a.id, status: "done", ...(a.requestId ? { answer: "approved" as const } : {}) });
    else if (o.now - a.at > UNSURE_FOR_MS) out.push({ id: a.id, status: "failed", ...(a.requestId ? { answer: "pending" as const } : {}) });
    else if (a.status !== "unsure") out.push({ id: a.id, status: "unsure" });
  }
  return out;
}

/** Whether a manager's request has an operation of this browser not yet settled: nothing may be offered for it meanwhile. */
export const unsettledFor = (rows: Activity[], requestId: string) => rows.some((a) => a.requestId === requestId && (open(a) || (a.status === "done" && !a.answered)));
