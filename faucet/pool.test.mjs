import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { killPool, oneAtATime, Pool, poolProcesses, poolWaits, redact, strayAction } from "./pool.mjs";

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

test("the same browser asking again (its answer was lost) gets the same business, for ten minutes", () => {
  let now = 1_000_000;
  const pool = new Pool({ size: 3, now: () => now });
  pool.add(business(1));
  pool.add(business(2));
  const claim = "c".repeat(20);
  const a = pool.take("1.1.1.1", claim);
  const again = pool.take("1.1.1.1", claim);
  assert.equal(again.id, a.id);
  assert.equal(pool.count, 1);
  // Another connection with the same id gets another one, not that one.
  const other = pool.take("2.2.2.2", claim);
  assert.ok(other.id && other.storage);
  assert.notEqual(other.id, a.id);
  now += 11 * 60_000;
  assert.match(pool.take("1.1.1.1", claim).refusal ?? "", /none ready|for today/);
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

test("a business that failed after being funded is kept, on disk, until what it holds is taken back", () => {
  const dir = mkdtempSync(join(tmpdir(), "kaja-pool-"));
  try {
    const pool = new Pool({ dir });
    const id = pool.keepStray(business(7));
    assert.equal(pool.keepStray({ other: "x" }), null);
    const again = new Pool({ dir });
    assert.equal(again.strays.length, 1);
    assert.equal(again.count, 0, "never handed to a visitor");
    again.settled(id);
    assert.equal(new Pool({ dir }).strays.length, 0);
    assert.equal(statSync(join(dir, "pool.json")).mode & 0o777, 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a business's wallet address goes with it, so its top-ups are given again when it is taken", () => {
  const pool = new Pool();
  pool.add(business(1), "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t");
  assert.equal(pool.take("1.1.1.1").address, "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t");
});

test("what is logged has no link, link key or address in it", () => {
  const line = redact("TimeoutError at https://kaja.example/app.html#cobrar=abc.DEF-123 paying addr_test1qq3z8c65mr63w534n6wa5ch7udp0vk and #cobrar=zz9");
  assert.ok(!/https?:|abc\.DEF|addr_test1|zz9/.test(line), line);
  assert.match(line, /TimeoutError/);
});

test("a failed business's wallet with nothing in it yet is waited for half an hour (its payment may be queued), then forgotten", () => {
  assert.equal(strayAction(260_000_000n, 0, 1), "sweep");
  assert.equal(strayAction(0n, 0, 10 * 60_000), "wait");
  assert.equal(strayAction(1_000_000n, 0, 29 * 60_000), "wait");
  assert.equal(strayAction(0n, 0, 31 * 60_000), "forget");
  // What cannot be swept is not tried forever.
  assert.equal(strayAction(2_100_000n, 0, 25 * 3_600_000), "forget");
});

test("after a run or a restart, the pool's runner and its browser (in its own group) are killed, never another program's", () => {
  const proc = mkdtempSync(join(tmpdir(), "kaja-proc-"));
  try {
    const fake = (pid, pgrp, argv, comm = "node") => {
      mkdirSync(join(proc, String(pid)));
      writeFileSync(join(proc, String(pid), "stat"), `${pid} (${comm}) S 1 ${pgrp} ${pgrp} 0 -1`);
      writeFileSync(join(proc, String(pid), "cmdline"), argv.join("\0"));
    };
    const runner = "/srv/kaja/faucet/pool-fill.mjs";
    fake(100, 100, ["node", runner]);
    // Its browser, launched in a process group of its own, and a helper of it.
    fake(150, 150, ["/usr/bin/chrome", "--user-data-dir=/tmp/kaja-pool-abc123"], "chrome (x)");
    fake(151, 150, ["/opt/chrome/chrome", "--type=renderer", "--user-data-dir=/tmp/kaja-pool-abc123"]);
    // The same group number reused by a customer's bot, another copy of the runner, another run's browser.
    fake(102, 100, ["node", "/opt/bot/index.js"]);
    fake(103, 100, ["node", "/tmp/other-clone/faucet/pool-fill.mjs"]);
    fake(200, 200, ["node", "/tmp/other-clone/faucet/pool-fill.mjs"]);
    fake(250, 250, ["/usr/bin/chrome", "--user-data-dir=/tmp/kaja-pool-zzz999"]);
    // A profile whose name starts like this one's is another run's.
    fake(260, 260, ["/usr/bin/chrome", "--user-data-dir=/tmp/kaja-pool-abc1234"]);
    const found = poolProcesses(100, "/tmp/kaja-pool-abc123", runner, proc).sort((a, b) => a.pid - b.pid);
    assert.deepEqual(found, [{ pid: 100, group: 100 }, { pid: 150, group: 150 }, { pid: 151, group: null }]);
    const killed = [];
    killPool(found, (target) => killed.push(target));
    assert.deepEqual(killed, [-100, -150, 151]);
    assert.deepEqual(poolProcesses(100, undefined, runner, proc), [{ pid: 100, group: 100 }]);
  } finally {
    rmSync(proc, { recursive: true, force: true });
  }
});

test("two callers at once (the tick and a visitor's claim) start one preparation, held until it ends", async () => {
  let starts = 0;
  let release = null;
  const gate = oneAtATime(async (r) => {
    starts += 1;
    // The balance is read first: both callers would pass a check made after this await.
    await new Promise((resolve) => setTimeout(resolve, 5));
    release = r;
    return true;
  });
  const [a, b] = await Promise.all([gate.run(), gate.run()]);
  assert.deepEqual([a, b].sort(), [false, true]);
  assert.equal(starts, 1);
  assert.equal(await gate.run(), false, "held while it runs");
  release();
  assert.equal(await gate.run(), true);
  // One that starts nothing frees the turn at once.
  const idle = oneAtATime(async () => false);
  assert.equal(await idle.run(), false);
  assert.equal(idle.busy, false);
});

test("visitors first: the pool's browser waits while the provider is busy, and goes slowly while visitors read", () => {
  const yes = () => true;
  const no = () => false;
  assert.equal(poolWaits({ now: 1_000, busyUntil: 2_000, lastVisitorRead: 0, allow: yes }), true);
  assert.equal(poolWaits({ now: 200_000, busyUntil: 0, lastVisitorRead: 150_000, allow: no }), true);
  assert.equal(poolWaits({ now: 200_000, busyUntil: 0, lastVisitorRead: 150_000, allow: yes }), false);
  // No visitor for two minutes: at full pace.
  assert.equal(poolWaits({ now: 300_000, busyUntil: 0, lastVisitorRead: 150_000, allow: no }), false);
});
