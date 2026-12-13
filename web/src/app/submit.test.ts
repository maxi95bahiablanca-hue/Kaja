import { describe, expect, it } from "vitest";

import { afterSending, isTransient, mayRebuild, submitSurely } from "./submit";

const run = (answers: (Error | null)[], seenAfter: number[] = []) => {
  let n = 0;
  const seenCalls: number[] = [];
  const done = submitSurely({
    txHash: "aa",
    submit: async () => {
      const a = answers[n++];
      if (a) throw a;
    },
    seen: async (ms) => (seenCalls.push(ms), seenAfter.includes(seenCalls.length)),
    pause: async () => {},
  });
  return { done, submits: () => n, seenCalls };
};

describe("sending a transaction", () => {
  it("a 5xx and then 'inputs spent' is its own transaction gone in: waited for, never built again", async () => {
    const r = run([new Error('{"status": 502} Bad Gateway'), new Error("BadInputsUTxO All inputs are spent")], [2]);
    await r.done;
    expect(r.submits()).toBe(2);
    expect(r.seenCalls).toEqual([20_000, 300_000]);
  });

  it("if it still does not show, the error says it may have been sent: no rebuild", async () => {
    const r = run([new Error("503 Service Unavailable"), new Error("All inputs are spent")]);
    const error = await r.done.catch((e) => e);
    expect(error.kajaMaybeSent).toBe(true);
    expect(error.kajaTx).toBe("aa");
    expect(mayRebuild(error)).toBe(false);
  });

  it("a coin spent by something else, at the first try, may be built again", async () => {
    const r = run([new Error("BadInputsUTxO")]);
    const error = await r.done.catch((e) => e);
    expect(error.kajaMaybeSent).toBe(false);
    expect(mayRebuild(error)).toBe(true);
  });

  it("'all inputs are spent, probably already included' at its first sending, and not on the chain: an earlier step spent them; built again from fresh reads", async () => {
    const r = run([new Error('{"status":400} ConwayMempoolFailure "All inputs are spent. Transaction has probably already been included"')]);
    const error = await r.done.catch((e) => e);
    // Looked for on the chain a minute first: if it were there, it would be done.
    expect(r.seenCalls).toEqual([60_000]);
    expect(error.kajaMaybeSent).toBe(false);
    expect(error.kajaStale).toBe(true);
    expect(mayRebuild(error)).toBe(true);
  });

  it("the same refusal for a transaction that is on the chain after all: done", async () => {
    const r = run([new Error("All inputs are spent. Transaction has probably already been included")], [1]);
    await r.done;
    expect(r.submits()).toBe(1);
  });

  it("'already been included' is never built again", () => {
    expect(mayRebuild(new Error("transaction has already been included"))).toBe(false);
  });

  it("a 5xx that did reach the node is found on chain, without sending twice", async () => {
    const r = run([new Error("502 Bad Gateway")], [1]);
    await r.done;
    expect(r.submits()).toBe(1);
  });
});

describe("telling the ledger's answer from a provider's failure", () => {
  it("a ledger refusal that mentions 5000000 is no 500: the operation may be built again, without waiting long", async () => {
    const r = run([new Error('{"status_code":400,"message":"ConwayUtxowFailure (BadInputsUTxO ...) Coin 5000000"}')]);
    const error = await r.done.catch((e) => e);
    expect(error.kajaMaybeSent).toBe(false);
    expect(mayRebuild(error)).toBe(true);
    expect(r.seenCalls).toEqual([20_000]);
  });
});

describe("after a transaction was sent", () => {
  it("a wait that fails (not shown in time) still says it went out: never paid twice", async () => {
    const error = await afterSending("cc", async () => {
      throw new Error("Transaction cc was not confirmed in time");
    }).catch((e) => e);
    expect(error.kajaMaybeSent).toBe(true);
    expect(error.kajaTx).toBe("cc");
    expect(mayRebuild(error)).toBe(false);
  });
});

describe("a provider's failure, however it is worded", () => {
  it("Mesh's and the HTTP client's 429 and 5xx are worth trying again; a ledger refusal is not", () => {
    expect(isTransient("Request failed with status code 429")).toBe(true);
    expect(isTransient('{"status": 503}')).toBe(true);
    expect(isTransient("ConwayUtxowFailure BadInputsUTxO")).toBe(false);
    expect(isTransient("Coin 5000000")).toBe(false);
  });
});
