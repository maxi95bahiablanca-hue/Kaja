// Sending a signed transaction through a public provider, and when an
// operation may be built again. Light: no chain code, so it can be tested.

// A provider's failure: not the ledger's answer. Whole numbers only ("Coin 5000000" is not a 500).
const TRANSIENT = /Network\.Socket|socket|ECONN|ETIMEDOUT|timeout|"status(?:_code)?":\s*5\d\d\b|\b50[0-4]\b|Bad Gateway|Service Unavailable|Gateway Timeout/i;
// The ledger's own refusal: the transaction surely did not go in.
const LEDGER = /BadInputs|ValueNotConserved|OutsideValidity|ScriptFailure|FeeTooSmall|ConwayUtxowFailure|ShelleyBasedEra|MissingVKey|InsufficientCollateral/;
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
      // Its inputs spent at its first sending (no doubt before): the node guesses it "has probably
      // already been included", but this one was never sent; if the chain does not show it, its
      // coins were spent by an earlier transaction of this wallet that the reads did not show yet.
      const staleInputs = !doubt && /All inputs are spent|already been included/i.test(text);
      if (await o.seen(spentAfterDoubt || attempt >= 4 ? 300_000 : staleInputs ? 60_000 : 20_000)) return;
      if (staleInputs) throw Object.assign(error instanceof Error ? error : new Error(text), { kajaTx: o.txHash, kajaMaybeSent: false, kajaStale: true });
      // In doubt only when the provider failed; never when the ledger answered.
      if (TRANSIENT.test(text) && !LEDGER.test(text)) doubt = true;
      // The ledger answered (even inside a 5xx from the provider): no retry.
      if (spentAfterDoubt || !TRANSIENT.test(text) || LEDGER.test(text) || attempt >= 4) {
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
  // Never sent before, refused for coins already spent, and not on the chain: built again from fresh reads.
  if ((error as { kajaStale?: boolean })?.kajaStale) return true;
  const text = textOf(error);
  if (/already been included/i.test(text)) return false;
  return /refused|BadInputs|All inputs are spent|OutsideValidity|ValueNotConserved/i.test(text);
}

/**
 * Work done after a transaction was sent (waiting for it to show): if it
 * fails, the error says the transaction went out, or may have, so the
 * operation is never built and paid again.
 */
export async function afterSending<T>(txHash: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), { kajaMaybeSent: true, kajaTx: txHash });
  }
}

/** Whether a failure to read or build is the provider's (try again), in Mesh's words or the HTTP client's. */
export const isTransient = (text: string) =>
  /"status(?:_code)?":\s*(429|5\d\d)\b|status code (429|5\d\d)\b|Network Error|ERR_NETWORK|timeout|not found on chain|could not be read/i.test(text);
