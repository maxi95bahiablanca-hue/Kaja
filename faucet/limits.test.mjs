import assert from "node:assert/strict";
import { test } from "node:test";

import { isTestAddress, Limits } from "./limits.mjs";

const a = "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";
const b = "addr_test1qq3z8c65mr63w534n6wa5ch7udp0vkekje7q8fa634le8h3pxstmsmfm6r5xvecways7k3v0y48fxq3uf2vyfeynydqqagqjhs";

test("pays only test-network addresses", () => {
  assert.equal(isTestAddress(a), true);
  assert.equal(isTestAddress(b), true);
  assert.equal(isTestAddress("addr1qq3z8c65mr63w534n6wa5ch7udp0vkekje7q8fa634le8h3pxstmsmfm6r5xvecways7k3v0y48fxq3uf2vyfeynydqqagqjhs"), false);
  assert.equal(isTestAddress("stake_test1uq"), false);
  assert.equal(isTestAddress(undefined), false);
  assert.equal(isTestAddress(`${a}<script>`), false);
});

test("one payment per IP and per address every ten minutes", () => {
  const l = new Limits();
  const t = Date.UTC(2026, 11, 10, 12);
  assert.equal(l.refusal("1.1.1.1", a, t), null);
  l.record("1.1.1.1", a, t);
  assert.match(l.refusal("1.1.1.1", b, t + 60_000), /every 10 minutes/);
  assert.match(l.refusal("2.2.2.2", a, t + 60_000), /this address/);
  assert.equal(l.refusal("2.2.2.2", b, t + 60_000), null);
  assert.equal(l.refusal("1.1.1.1", b, t + 10 * 60_000), null);
});

test("daily limits per IP and in all, reset the next UTC day", () => {
  const l = new Limits({ everyMs: 0, perIpPerDay: 2, perDay: 3 });
  const t = Date.UTC(2026, 11, 10, 12);
  l.record("1.1.1.1", a, t);
  l.record("1.1.1.1", b, t);
  assert.match(l.refusal("1.1.1.1", a, t), /this connection/);
  l.record("2.2.2.2", a, t);
  assert.match(l.refusal("3.3.3.3", a, t), /faucet's daily limit/);
  assert.equal(l.refusal("1.1.1.1", a, Date.UTC(2026, 11, 11, 0, 0, 1)), null);
});
