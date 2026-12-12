// Sending a signed transaction through a public provider, and when an
// operation may be built again. Light: no chain code, so it can be tested.

const TRANSIENT = /Network\.Socket|socket|ECONN|ETIMEDOUT|timeout|"status":\s*5\d\d|50[0-4]|Bad Gateway|Service Unavailable/i;
const ALREADY = /already been included|All inputs are spent|BadInputs/i;

const textOf = (error: unknown) => `${String((error as Error)?.message ?? error)} ${String((error as { cause?: unknown })?.cause ?? "")}`;

/**
 * Submit one signed transaction until the chain has it. A failure on the
 * provider's side (a 5xx, a socket) may still have reached the node, so the
 * chain is checked before sending the same transaction again; and once a
 * submission was in doubt, a refusal saying its inputs are spent most likely
 * means it went in: it is waited for, longer. An error that leaves it in
 * doubt says so (`kajaMaybeSent`, with its `kajaTx`): the operation must not
 * be built again, or it could be paid twice.
 */
export async function submitSurely(o: {
  txHash: string;
  submit: () => Promise<unknown>;
  /** Whether the chain shows the transaction within `ms`. */
  seen: (ms: number) => Promise<boolean>;
  pause: (ms: number) => Promise<unknown>;
}): Promise<void> {
  let doubt = false;
  for (let attempt = 1; ; attempt++) {
    try {
      await o.submit();
      return;
    } catch (error) {
      const text = textOf(error);
      const spentAfterDoubt = doubt && ALREADY.test(text);
      if (await o.seen(spentAfterDoubt || attempt >= 4 ? 300_000 : 20_000)) return;
      if (TRANSIENT.test(text)) doubt = true;
      if (spentAfterDoubt || !TRANSIENT.test(text) || attempt >= 4) {
        throw Object.assign(error instanceof Error ? error : new Error(text), { kajaTx: o.txHash, kajaMaybeSent: doubt || /already been included/i.test(text) });
      }
      await o.pause(5_000 * attempt);
    }
  }
}

/**
 * Whether an operation the ledger refused may be built and sent once more: a
 * coin spent meanwhile by something else, never a transaction of its own
 * that may have gone in.
 */
export function mayRebuild(error: unknown): boolean {
  if ((error as { kajaMaybeSent?: boolean })?.kajaMaybeSent) return false;
  const text = textOf(error);
  if (/already been included/i.test(text)) return false;
  return /refused|BadInputs|All inputs are spent|OutsideValidity|ValueNotConserved/i.test(text);
}
