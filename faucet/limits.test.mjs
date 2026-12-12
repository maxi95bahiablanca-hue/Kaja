import assert from "node:assert/strict";
import { test } from "node:test";

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clientIp, isTestAddress, Limits, readJsonOr, sameSiteJson, writeAtomic } from "./limits.mjs";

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

test("one payment a minute per connection (several people may share it), one every ten minutes per address", () => {
  const l = new Limits();
  const t = Date.UTC(2026, 11, 10, 12);
  assert.equal(l.refusal("1.1.1.1", a, t), null);
  l.record("1.1.1.1", a, t);
  assert.match(l.refusal("1.1.1.1", b, t + 30_000), /a minute from one connection/);
  assert.equal(l.refusal("1.1.1.1", b, t + 60_000), null);
  assert.match(l.refusal("2.2.2.2", a, t + 60_000), /this address/);
  assert.equal(l.refusal("2.2.2.2", b, t + 60_000), null);
  assert.equal(l.refusal("2.2.2.2", a, t + 10 * 60_000), null);
});

test("daily limits per IP and in all, reset the next UTC day", () => {
  const l = new Limits({ everyMs: 0, ipEveryMs: 0, perIpPerDay: 2, perDay: 3 });
  const t = Date.UTC(2026, 11, 10, 12);
  l.record("1.1.1.1", a, t);
  l.record("1.1.1.1", b, t);
  assert.match(l.refusal("1.1.1.1", a, t), /this connection/);
  l.record("2.2.2.2", a, t);
  assert.match(l.refusal("3.3.3.3", a, t), /faucet's daily limit/);
  assert.equal(l.refusal("1.1.1.1", a, Date.UTC(2026, 11, 11, 0, 0, 1)), null);
});

test("the visitor's IP comes from the proxy's header only behind the proxy", () => {
  assert.equal(clientIp({ "x-forwarded-for": "203.0.113.7" }, "127.0.0.1"), "203.0.113.7");
  assert.equal(clientIp({ "x-forwarded-for": "203.0.113.7" }, "::ffff:127.0.0.1"), "203.0.113.7");
  assert.equal(clientIp({ "x-forwarded-for": "6.6.6.6, 203.0.113.7" }, "::1"), "203.0.113.7");
  assert.equal(clientIp({ "x-forwarded-for": "6.6.6.6" }, "198.51.100.2"), "198.51.100.2");
  assert.equal(clientIp({}, "127.0.0.1"), "127.0.0.1");
});

test("the limits survive a restart: they are kept on disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "kaja-limits-"));
  const file = join(dir, "limits.json");
  const first = new Limits({ everyMs: 600_000, file });
  first.record("1.2.3.4", a, 1_000_000);
  const second = new Limits({ everyMs: 600_000, file });
  assert.match(second.refusal("1.2.3.4", b, 1_000_000 + 30_000), /a minute from one connection/);
  assert.match(second.refusal("5.6.7.8", a, 1_000_000 + 60_000), /this address/);
  rmSync(dir, { recursive: true, force: true });
});

test("writes are JSON, and not from another site", () => {
  assert.equal(sameSiteJson({ "content-type": "application/json", "sec-fetch-site": "same-origin" }), true);
  assert.equal(sameSiteJson({ "content-type": "application/json; charset=utf-8" }), true);
  assert.equal(sameSiteJson({ "content-type": "text/plain", "sec-fetch-site": "same-origin" }), false);
  assert.equal(sameSiteJson({ "content-type": "application/json", "sec-fetch-site": "cross-site" }), false);
  assert.equal(sameSiteJson({ "content-type": "application/json", "sec-fetch-site": "same-site" }), false);
  // The origin the service was told to allow (FAUCET_ALLOW_ORIGIN), and only it.
  const dev = "http://localhost:5173";
  assert.equal(sameSiteJson({ "content-type": "application/json", "sec-fetch-site": "cross-site", origin: dev }, dev), true);
  assert.equal(sameSiteJson({ "content-type": "application/json", "sec-fetch-site": "cross-site", origin: "https://evil.example" }, dev), false);
  assert.equal(sameSiteJson({ "content-type": "text/plain", "sec-fetch-site": "cross-site", origin: dev }, dev), false);
});

test("a top-up goes only to an address funded today, a few times, minutes apart", () => {
  const limits = new Limits({ topupsPerAddress: 2, topupEveryMs: 120_000 });
  const a = "addr_test1" + "q".repeat(60);
  const t0 = Date.UTC(2026, 11, 12, 10);
  assert.match(limits.topupRefusal(a, t0), /funded today/);
  limits.record("1.1.1.1", a, t0);
  assert.equal(limits.topupRefusal(a, t0 + 1), null);
  limits.recordTopup(a, t0 + 1);
  assert.match(limits.topupRefusal(a, t0 + 60_000), /every 2 minutes/);
  limits.recordTopup(a, t0 + 200_000);
  assert.match(limits.topupRefusal(a, t0 + 400_000), /for today/);
  assert.match(limits.topupRefusal(a, t0 + 90_000_000), /funded today/);
});

test("requests sent together: the first holds the turn, the others are refused until it is done", () => {
  const limits = new Limits({ everyMs: 600_000, ipEveryMs: 600_000 });
  const a = "addr_test1" + "q".repeat(60);
  const keys = ["ip:1.1.1.1", `address:${a}`];
  assert.equal(limits.take(keys, limits.refusal("1.1.1.1", a)), null);
  assert.match(limits.take(keys, limits.refusal("1.1.1.1", a)), /under way/);
  assert.match(limits.refusal("2.2.2.2", a), /under way/);
  assert.match(limits.refusal("1.1.1.1", "addr_test1" + "z".repeat(60)), /under way/);
  // Paid: recorded, then released; the usual limits answer from then on.
  limits.record("1.1.1.1", a);
  limits.release(keys);
  assert.match(limits.refusal("1.1.1.1", a), /from one connection/);
  // Failed: released without a record, the turn is not used up.
  const b = "addr_test1" + "w".repeat(60);
  const other = ["ip:3.3.3.3", `address:${b}`];
  assert.equal(limits.take(other, limits.refusal("3.3.3.3", b)), null);
  limits.release(other);
  assert.equal(limits.refusal("3.3.3.3", b), null);
  // Top-ups too.
  assert.equal(limits.take([`topup:${a}`], limits.topupRefusal(a)), null);
  assert.match(limits.topupRefusal(a), /under way/);
});

test("a file cut short does not stop the service: it starts empty and keeps the bad copy aside", () => {
  const dir = mkdtempSync(join(tmpdir(), "kaja-limits-"));
  const file = join(dir, "limits.json");
  writeFileSync(file, '{"lastByIp": [["1.1.1.1", 1');
  const limits = new Limits({ file });
  assert.equal(limits.refusal("1.1.1.1", "addr_test1" + "q".repeat(60)), null);
  assert.ok(readdirSync(dir).some((f) => f.startsWith("limits.json.corrupt-")));
  assert.deepEqual(readJsonOr(join(dir, "none.json"), { a: 1 }), { a: 1 });
});

test("a turn is counted before paying and given back only when the payment surely did not go out", () => {
  const limits = new Limits({ everyMs: 600_000, perIpPerDay: 5 });
  const a = "addr_test1" + "q".repeat(60);
  const undo = limits.record("1.1.1.1", a);
  assert.match(limits.refusal("1.1.1.1", a), /from one connection/);
  undo();
  assert.equal(limits.refusal("1.1.1.1", a), null);
  limits.record("1.1.1.1", "addr_test1" + "z".repeat(60));
  const undoTopup = limits.recordTopup("addr_test1" + "z".repeat(60));
  undoTopup();
  assert.equal(limits.topups.size, 0);
});

test("an IPv6 connection is counted by its /64", async () => {
  const { ipKey, clientIp } = await import("./limits.mjs");
  assert.equal(ipKey("2001:db8:1:2:aaaa::1"), "2001:db8:1:2::/64");
  assert.equal(ipKey("2001:db8:1:2:bbbb:cccc:dddd:eeee"), "2001:db8:1:2::/64");
  assert.equal(ipKey("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(ipKey("1.2.3.4"), "1.2.3.4");
  assert.equal(ipKey("::ffff:1.2.3.4"), "1.2.3.4");
  assert.equal(ipKey("::FFFF:5.6.7.8"), "5.6.7.8");
  assert.equal(clientIp({ "x-forwarded-for": "::ffff:9.9.9.9" }, "127.0.0.1"), "9.9.9.9");
  assert.equal(clientIp({ "x-forwarded-for": "2001:db8:1:2::77" }, "127.0.0.1"), "2001:db8:1:2::/64");
});

test("a file written whole or not at all; an empty file starts empty", () => {
  const dir = mkdtempSync(join(tmpdir(), "kaja-limits-"));
  const file = join(dir, "x.json");
  writeAtomic(file, '{"a":1}');
  assert.deepEqual(readJsonOr(file, null), { a: 1 });
  writeFileSync(file, "");
  assert.equal(readJsonOr(file, "fallback"), "fallback");
  assert.ok(readdirSync(dir).some((f) => f.startsWith("x.json.corrupt-")));
});

test("a business from the pool handed over late, its top-ups used while it was prepared, can still get its top-ups", () => {
  const limits = new Limits({ topupsPerAddress: 3, topupEveryMs: 60_000 });
  const t0 = Date.UTC(2026, 11, 12, 10);
  limits.record("pool:x", b, t0);
  for (let i = 0; i < 3; i++) limits.recordTopup(b, t0 + i * 120_000);
  // Taken by a visitor two days later: as if funded now, with its top-ups ahead.
  const later = t0 + 2 * 86_400_000;
  assert.match(limits.topupRefusal(b, later), /funded today/);
  limits.handOver(b, later);
  assert.equal(limits.topupRefusal(b, later + 1), null);
  limits.handOver("not an address", later);
  assert.equal(limits.lastByAddress.has("not an address"), false);
});
