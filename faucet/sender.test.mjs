import assert from "node:assert/strict";
import { test } from "node:test";

import { SendQueue, settledAt, submitSurely, withTimeout } from "./sender.mjs";

const never = () => new Promise(() => {});

test("a submission whose answer was lost (504) but went in is a success, not an error to retry", async () => {
  const tx = await submitSurely({ txHash: "aa", submit: async () => Promise.reject(new Error("504 Gateway Timeout")), seen: async () => true, every: 1 });
  assert.equal(tx, "aa");
});

test("a submission that hangs is not waited for forever; if the chain never shows it, it failed", async () => {
  const error = await submitSurely({ txHash: "aa", submit: never, seen: async () => false, submitTimeoutMs: 20, lookMs: 30, every: 5 }).catch((e) => e);
  assert.match(error.message, /took too long/);
});

test("a job that hangs does not stop the queue: the next one runs", async () => {
  const q = new SendQueue({ settle: async () => {}, jobTimeoutMs: 30 });
  const first = q.run(never).catch((e) => e.message);
  const second = q.run(async () => "next");
  assert.match(await first, /took too long/);
  assert.equal(await second, "next");
});

test("the next payment waits until the last one settled (its coins no longer listed), but no longer than its timeout", async () => {
  const order = [];
  let settle;
  const q = new SendQueue({ settle: () => new Promise((r) => (settle = () => (order.push("settled"), r()))), settleTimeoutMs: 1_000 });
  const a = await q.run(async () => ({ txHash: "a", inputs: [] }));
  assert.equal(a.txHash, "a");
  const b = q.run(async () => (order.push("b"), "b"));
  await withTimeout(new Promise((r) => setTimeout(r, 20)), 100);
  assert.deepEqual(order, []);
  settle();
  assert.equal(await b, "b");
  assert.deepEqual(order, ["settled", "b"]);

  const stuck = new SendQueue({ settle: never, settleTimeoutMs: 20 });
  await stuck.run(async () => ({ txHash: "c" }));
  assert.equal(await stuck.run(async () => "d"), "d");
});

test("settled means shown on chain and the spent coins gone from the faucet's list", async () => {
  const spent = { txHash: "old", outputIndex: 0 };
  let listing = [{ input: spent }];
  let n = 0;
  const done = await settledAt({
    txHash: "new",
    inputs: [spent],
    seen: async () => true,
    listed: async () => (++n === 3 && (listing = [{ input: { txHash: "new", outputIndex: 1 } }]), listing),
    every: 1,
  });
  assert.equal(done, true);
  assert.equal(n, 3);
  assert.equal(await settledAt({ txHash: "x", seen: async () => false, listed: async () => [], every: 1, tries: 3 }), false);
});
