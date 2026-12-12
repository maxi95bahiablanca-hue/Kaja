import assert from "node:assert/strict";
import { test } from "node:test";

import { paysForItself, soundSchedule } from "./keeper.mjs";

const unit = "aa".repeat(28) + "74555344";
const facts = { now: 1_000, scriptAddress: "addr_test1script", unit, minAdaEach: 1_500_000n };
const schedule = (over = {}) => ({
  owner: "addr_test1owner",
  beneficiary: "addr_test1landlord",
  asset: { policyId: "aa".repeat(28), assetName: "74555344" },
  amount: 10_000_000n,
  due: 500,
  every: 60_000,
  remaining: 2,
  adaEach: 1_600_000n,
  ...over,
});
const item = (s, held = 20_000_000n) => ({ schedule: s, utxo: { output: { amount: [{ unit: "lovelace", quantity: "5000000" }, { unit, quantity: String(held) }] } } });

test("a schedule the script would accept, in the test dollar, with its ADA: executed", () => {
  assert.equal(soundSchedule(item(schedule()), facts), null);
});

test("anything else is skipped, with the reason", () => {
  assert.equal(soundSchedule(item(schedule({ due: 2_000 })), facts), "not due");
  assert.equal(soundSchedule(item(schedule({ asset: { policyId: "bb".repeat(28), assetName: "74555344" } })), facts), "not the test dollar");
  assert.equal(soundSchedule(item(schedule({ amount: 0n })), facts), "no amount");
  assert.equal(soundSchedule(item(schedule({ adaEach: 1_000_000n })), facts), "too little ADA for its installments");
  assert.equal(soundSchedule(item(schedule({ remaining: 0 })), facts), "no installment left");
  assert.equal(soundSchedule(item(schedule({ every: 0 })), facts), "no period");
  assert.equal(soundSchedule(item(schedule({ beneficiary: "addr_test1owner" })), facts), "pays its owner");
  assert.equal(soundSchedule(item(schedule({ beneficiary: "addr_test1script" })), facts), "pays the script");
  assert.equal(soundSchedule(item(schedule(), 9_999_999n), facts), "holds less than an installment");
  // The last installment needs no period.
  assert.equal(soundSchedule(item(schedule({ remaining: 1, every: 0 })), facts), null);
});

test("an execution must cost the executor nothing: its fee and the beneficiary's ADA within ada_each", () => {
  const out = (lovelace) => ({ fee: 300_000n, outputs: [{ address: "addr_test1landlord", value: { lovelace } }, { address: "addr_test1other", value: { lovelace: 9_000_000n } }] });
  assert.equal(paysForItself(out(1_300_000n), schedule()), true);
  assert.equal(paysForItself(out(1_300_001n), schedule()), false);
});
