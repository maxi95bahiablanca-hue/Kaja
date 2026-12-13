import assert from "node:assert/strict";
import { test } from "node:test";

import { Budget, cleanQuery, route, ShortCache } from "./chain.mjs";
import { cacheable } from "./chain.mjs";

const addr = "addr_test1qq3z8c65mr63w534n6wa5ch7udp0vkekje7q8fa634le8h3pxstmsmfm6r5xvecways7k3v0y48fxq3uf2vyfeynydqqagqjhs";
const tx = "ab".repeat(32);

test("only the endpoints the app uses pass, each with its cache time", () => {
  assert.equal(route("GET", "blocks/latest"), 5);
  assert.equal(route("GET", `addresses/${addr}/utxos`), 5);
  assert.equal(route("GET", `addresses/${addr}/utxos/${"cd".repeat(28)}74555344`), 5);
  assert.equal(route("GET", `txs/${tx}/utxos`), 20);
  assert.equal(route("GET", `scripts/${"ef".repeat(28)}/cbor`), 3600);
  assert.equal(route("POST", "tx/submit"), 0);
  assert.equal(route("POST", "utils/txs/evaluate/utxos"), 0);
  assert.equal(route("GET", "tx/submit"), null);
  assert.equal(route("POST", "blocks/latest"), null);
  assert.equal(route("GET", "pools"), null);
  assert.equal(route("GET", `addresses/${addr}/../../pools`), null);
  assert.equal(route("GET", "addresses/addr1mainnetaddressxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/utxos"), null);
});

test("only paging and ordering pass as query parameters", () => {
  assert.equal(cleanQuery("?page=2&count=100&order=desc&x=1"), "?page=2&count=100&order=desc");
  assert.equal(cleanQuery("?page=2%26x%3D1"), "");
  assert.equal(cleanQuery(""), "");
});

test("the cache keeps an answer for its seconds and the budget counts a minute", () => {
  const cache = new ShortCache(2);
  cache.set("a", { status: 200, body: "1" }, 5, 0);
  assert.equal(cache.get("a", 4_999).body, "1");
  assert.equal(cache.get("a", 5_001), null);
  cache.set("b", { status: 200, body: "2" }, 0, 0);
  assert.equal(cache.get("b", 0), null);
  const budget = new Budget(2);
  assert.equal(budget.allow("x", 0), true);
  assert.equal(budget.allow("x", 1), true);
  assert.equal(budget.allow("x", 2), false);
  assert.equal(budget.allow("x", 60_001), true);
});

test("only a real answer is kept: valid JSON with something in it", () => {
  assert.equal(cacheable(Buffer.from('{"hash":"ab"}')), true);
  assert.equal(cacheable(Buffer.from('[{"a":1}]')), true);
  assert.equal(cacheable(Buffer.from("[]")), false);
  assert.equal(cacheable(Buffer.from("{}")), false);
  assert.equal(cacheable(Buffer.from("")), false);
  assert.equal(cacheable(Buffer.from("<html>502</html>")), false);
});

test("a transaction sent makes every address list be read again", () => {
  const cache = new ShortCache();
  cache.set("https://x/addresses/addr_test1a/utxos?page=1", { status: 200, body: "[1]" }, 5, 0);
  cache.set("https://x/txs/ab/utxos", { status: 200, body: "{}" }, 20, 0);
  cache.forgetAddresses();
  assert.equal(cache.get("https://x/addresses/addr_test1a/utxos?page=1", 1), null);
  assert.ok(cache.get("https://x/txs/ab/utxos", 1));
});

test("an address list read while a transaction was sent is not kept", () => {
  const cache = new ShortCache();
  const seen = cache.seen;
  cache.forgetAddresses();
  cache.set("https://x/addresses/addr_test1a/utxos", { status: 200, body: "[1]" }, 5, 0, seen);
  assert.equal(cache.get("https://x/addresses/addr_test1a/utxos", 1), null);
  cache.set("https://x/addresses/addr_test1a/utxos", { status: 200, body: "[1]" }, 5, 0, cache.seen);
  assert.ok(cache.get("https://x/addresses/addr_test1a/utxos", 1));
  // Other answers do not change with a transaction.
  cache.set("https://x/scripts/ab/cbor", { status: 200, body: "{}" }, 5, 0, seen);
  assert.ok(cache.get("https://x/scripts/ab/cbor", 1));
});

test("the provider busy or failing: a read is asked again after its Retry-After or a short back-off; a transaction is never sent twice", async () => {
  const { askProvider } = await import("./chain.mjs");
  const answers = (statuses) => {
    const list = [...statuses];
    let calls = 0;
    return { doFetch: async () => (calls++, { status: list.shift(), headers: { get: (h) => (h === "retry-after" ? "2" : null) }, arrayBuffer: async () => new ArrayBuffer(0) }), calls: () => calls };
  };
  const waits = [];
  let busy = 0;
  const a = answers([429, 503, 200]);
  assert.equal((await askProvider(a.doFetch, { sleep: async (ms) => waits.push(ms), onBusy: () => busy++ })).status, 200);
  assert.equal(a.calls(), 3);
  assert.deepEqual(waits, [2000, 2000]);
  assert.equal(busy, 1);
  // At most two more times.
  const b = answers([429, 429, 429, 200]);
  assert.equal((await askProvider(b.doFetch, { sleep: async () => {} })).status, 429);
  assert.equal(b.calls(), 3);
  // A POST (a transaction) once.
  const c = answers([429, 200]);
  assert.equal((await askProvider(c.doFetch, { method: "POST", sleep: async () => {} })).status, 429);
  assert.equal(c.calls(), 1);
  // A real answer at once.
  const d = answers([404]);
  assert.equal((await askProvider(d.doFetch, { sleep: async () => {} })).status, 404);
});
