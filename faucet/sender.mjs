// Sending the faucet's own transactions, one at a time, without ever stopping
// for good: a provider that hangs, answers late, or loses its answer. Kept
// apart from the network so it can be tested.

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** `promise`, or an error after `ms` (the work itself is not stopped, only no longer waited for). */
export function withTimeout(promise, ms, what = "the request") {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(`${what} took too long`), { timedOut: true })), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Submit a signed transaction, and be sure of the answer: when the submission
 * fails or hangs (the node may have taken it anyway, and only the answer was
 * lost), the chain is asked before saying it failed. Returns the hash once
 * it was taken; throws only when the chain does not show it either.
 * `seen(txHash)` says whether the chain shows it.
 */
export async function submitSurely({ txHash, submit, seen, submitTimeoutMs = 90_000, lookMs = 60_000, every = 5_000 }) {
  try {
    await withTimeout(submit(), submitTimeoutMs, "sending the transaction");
    return txHash;
  } catch (error) {
    const until = Date.now() + lookMs;
    for (;;) {
      if (await seen(txHash).catch(() => false)) return txHash;
      if (Date.now() >= until) throw error;
      await wait(every);
    }
  }
}

/**
 * One job at a time on the faucet's wallet. A job returns its result, and,
 * for a payment, `{ txHash, inputs }` so the next job waits until the chain
 * shows it and no longer lists the coins it spent (else the next one would
 * pick a spent coin). No job and no wait can hold the queue for longer than
 * its timeout. The caller gets the result as soon as the job is done.
 */
export class SendQueue {
  constructor({ settle, jobTimeoutMs = 5 * 60_000, settleTimeoutMs = 4 * 60_000 }) {
    Object.assign(this, { settle, jobTimeoutMs, settleTimeoutMs });
    this.tail = Promise.resolve();
  }

  run(task, what = "the payment") {
    const job = this.tail.then(() => withTimeout(Promise.resolve().then(task), this.jobTimeoutMs, what));
    this.tail = job.then(
      (r) => (r && typeof r === "object" && typeof r.txHash === "string" ? withTimeout(this.settle(r), this.settleTimeoutMs, "settling").catch(() => {}) : undefined),
      () => undefined,
    );
    return job;
  }
}

/**
 * Whether a payment from `address` settled: the chain shows the transaction,
 * and the address no longer lists the coins it spent.
 */
export async function settledAt({ txHash, inputs = [], seen, listed, every = 3_000, tries = 60 }) {
  for (let i = 0; i < tries; i++) {
    if (await seen(txHash).catch(() => false)) {
      const left = await listed().catch(() => null);
      if (left && !left.some((u) => inputs.some((x) => x.txHash === u.input.txHash && x.outputIndex === u.input.outputIndex))) return true;
    }
    await wait(every);
  }
  return false;
}
