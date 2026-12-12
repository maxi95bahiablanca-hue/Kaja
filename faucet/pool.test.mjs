import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Pool } from "./pool.mjs";

const business = (n) => ({ "kaja.demo-owner.v1": JSON.stringify([`word${n}`]), "kaja.app.session.v1": '{"kind":"browser"}' });

test("each prepared business goes to one visitor only, and leaves the pool as it is taken", () => {
  const pool = new Pool({ size: 3 });
  pool.add(business(1));
  pool.add(business(2));
  assert.equal(pool.wants(), true);
  const a = pool.take("1.1.1.1");
  const b = pool.take("2.2.2.2");
  assert.notEqual(a.storage["kaja.demo-owner.v1"], b.storage["kaja.demo-owner.v1"]);
  assert.equal(pool.count, 0);
  assert.equal(pool.take("3.3.3.3").refusal, "none ready");
});

test("one connection can take a few a day (several browsers), not the pool", () => {
  let now = Date.UTC(2026, 11, 13, 10);
  const pool = new Pool({ size: 10, perIpPerDay: 2, now: () => now });
  for (let i = 0; i < 5; i++) pool.add(business(i));
  assert.ok(pool.take("1.1.1.1").storage);
  assert.ok(pool.take("1.1.1.1").storage);
  assert.match(pool.take("1.1.1.1").refusal, /for today/);
  assert.ok(pool.take("2.2.2.2").storage);
  now += 86_400_000;
  assert.ok(pool.take("1.1.1.1").storage);
});

test("only something that looks like a prepared business goes in", () => {
  const pool = new Pool();
  assert.throws(() => pool.add({ other: "x" }), /not a prepared business/);
  assert.throws(() => pool.add(null), /not a prepared business/);
});

test("kept on disk for the service only; what was taken is no longer there", () => {
  const dir = mkdtempSync(join(tmpdir(), "kaja-pool-"));
  try {
    const pool = new Pool({ dir });
    pool.add(business(1));
    pool.add(business(2));
    pool.take("1.1.1.1");
    assert.equal(statSync(join(dir, "pool.json")).mode & 0o777, 0o600);
    const again = new Pool({ dir });
    assert.equal(again.count, 1);
    assert.ok(!readFileSync(join(dir, "pool.json"), "utf-8").includes("word1"));
    assert.equal(again.take("1.1.1.1").storage["kaja.demo-owner.v1"], JSON.stringify(["word2"]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
