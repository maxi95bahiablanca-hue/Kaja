import assert from "node:assert/strict";
import { test } from "node:test";

import { Board, httpStatus } from "./board.mjs";

const manager = "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";
const supplier = "addr_test1qq3z8c65mr63w534n6wa5ch7udp0vkekje7q8fa634le8h3pxstmsmfm6r5xvecways7k3v0y48fxq3uf2vyfeynydqqagqjhs";

test("an invitation goes from open to accepted to ready, each side with its own token", () => {
  const board = new Board();
  const { id, ownerToken, managerToken } = board.createInvite({ shop: "Café", name: "Lucía" });
  assert.notEqual(ownerToken, managerToken);
  assert.equal(board.getInvite(id, managerToken).status, "open");
  assert.equal(board.getInvite(id, managerToken).side, "manager");
  assert.equal(board.getInvite(id, ownerToken).ownerToken, undefined);
  assert.throws(() => board.getInvite(id, "guess"), /wrong token/);
  assert.throws(() => board.accept(id, ownerToken, { address: manager }), /only the invited manager/);
  assert.throws(() => board.accept(id, managerToken, { address: "addr1qxyz" }), /preprod address/);
  const accepted = board.accept(id, managerToken, { address: manager, name: "Lu" });
  assert.equal(accepted.status, "accepted");
  // The link's token is spent: the manager goes on with the new one, given only here.
  const fresh = accepted.managerToken;
  assert.ok(fresh && fresh !== managerToken);
  assert.throws(() => board.accept(id, managerToken, { address: supplier }), /wrong token/);
  assert.throws(() => board.getInvite(id, managerToken), /wrong token/);
  assert.throws(() => board.request(id, managerToken, { to: supplier, amount: "900000000" }), /wrong token/);
  assert.throws(() => board.accept(id, fresh, { address: supplier }), /already accepted/);
  assert.equal(board.getInvite(id, ownerToken).managerToken, undefined);
  assert.throws(() => board.setPocket(id, fresh, "{}"), /only the owner/);
  assert.throws(() => board.setPocket(id, ownerToken, "not json"));
  assert.equal(board.setPocket(id, ownerToken, '{"pocket":1}').status, "ready");
  assert.equal(board.getInvite(id, fresh).plan, '{"pocket":1}');
  // Given again when it changes (new suppliers): the manager reads the new plan.
  assert.equal(board.setPocket(id, ownerToken, '{"pocket":2}').status, "ready");
  assert.equal(board.getInvite(id, fresh).plan, '{"pocket":2}');
});

test("a manager asks, only the owner answers, once", () => {
  const board = new Board();
  const { id, ownerToken, managerToken } = board.createInvite({ shop: "Café", name: "Lucía" });
  assert.throws(() => board.request(id, ownerToken, { to: supplier, amount: "1" }), /only the manager/);
  assert.throws(() => board.request(id, managerToken, { to: supplier, amount: "-5" }), /amount/);
  const r = board.request(id, managerToken, { to: supplier, toName: "Sur", amount: "180000000", note: "facturas" });
  assert.equal(board.requests(id, ownerToken)[0].id, r.id);
  assert.throws(() => board.answer(r.id, managerToken, { status: "approved" }), /only the owner/);
  assert.equal(board.answer(r.id, ownerToken, { status: "approved", tx: "ab".repeat(32) }).tx, "ab".repeat(32));
  assert.throws(() => board.answer(r.id, ownerToken, { status: "rejected" }), /already answered/);
});

test("an invitation expires after a day, can be cancelled, and is given only once accepted", () => {
  const board = new Board();
  const t0 = Date.UTC(2026, 11, 10, 12);
  const a = board.createInvite({ shop: "Café", name: "Lucía" }, t0);
  assert.throws(() => board.accept(a.id, a.managerToken, { address: manager }, t0 + 24 * 3_600_000 + 1), /expired/);
  const b = board.createInvite({ shop: "Café", name: "Martín" }, t0);
  assert.throws(() => board.setPocket(b.id, b.ownerToken, "{}"), /not accepted/);
  const fresh = board.accept(b.id, b.managerToken, { address: manager }, t0 + 60_000).managerToken;
  assert.equal(board.cancel(b.id, b.ownerToken).status, "cancelled");
  assert.throws(() => board.accept(b.id, fresh, { address: manager }), /cancelled/);
  assert.throws(() => board.cancel(b.id, fresh), /only the owner/);
});

test("the owner renames the business; the manager sees it, and only the owner can", () => {
  const board = new Board();
  const { id, ownerToken, managerToken } = board.createInvite({ shop: "Café", name: "Lucía" });
  assert.equal(board.renameShop(id, ownerToken, "Café Central").shop, "Café Central");
  assert.equal(board.getInvite(id, managerToken).shop, "Café Central");
  assert.throws(() => board.renameShop(id, managerToken, "Mío"), /only the owner/);
  assert.throws(() => board.renameShop(id, ownerToken, "  "), /a name/);
});

test("hostile ids reach nothing: __proto__, constructor", () => {
  const board = new Board();
  for (const id of ["__proto__", "constructor", "hasOwnProperty"]) {
    assert.throws(() => board.cancel(id, "x"), /no such invitation/);
    assert.throws(() => board.answer(id, "x", { status: "approved" }), /no such request/);
  }
  assert.equal({}.status, undefined);
});

test("only a JS error's own HTTP status (400 to 599) is used; anything else is 502", () => {
  assert.equal(httpStatus({ status: 404 }), 404);
  assert.equal(httpStatus({ status: "cancelled" }), 502);
  assert.equal(httpStatus({ status: 200 }), 502);
  assert.equal(httpStatus({ status: 600 }), 502);
  assert.equal(httpStatus(null), 502);
});

test("invitations nobody uses are dropped after two days, with their requests", () => {
  const board = new Board();
  const t0 = 1_000_000_000_000;
  const old = board.createInvite({ shop: "Café", name: "Lucía" }, t0);
  const cancelled = board.createInvite({ shop: "Café", name: "Pedro" }, t0);
  board.cancel(cancelled.id, cancelled.ownerToken);
  const kept = board.createInvite({ shop: "Café", name: "Ana" }, t0);
  board.accept(kept.id, kept.managerToken, { address: manager, name: "Ana" }, t0 + 23 * 3_600_000);
  assert.equal(board.purge(t0 + 49 * 3_600_000), 2);
  assert.throws(() => board.getInvite(old.id, old.ownerToken), /no such invitation/);
  assert.equal(board.getInvite(kept.id, kept.ownerToken).status, "accepted");
  // Accepted and never given a pocket: dropped two days after; a given one after a month without records.
  const given = board.createInvite({ shop: "Café", name: "Leo" }, t0);
  board.accept(given.id, given.managerToken, { address: manager }, t0);
  board.setPocket(given.id, given.ownerToken, "{}");
  assert.equal(board.purge(t0 + 23 * 3_600_000 + 49 * 3_600_000), 1);
  assert.throws(() => board.getInvite(kept.id, kept.ownerToken), /no such invitation/);
  assert.equal(board.getInvite(given.id, given.ownerToken).status, "ready");
});

test("a connection creates at most 30 invitations a day; an invitation holds at most 200 records", () => {
  const board = new Board();
  const t0 = 1_000_000_000_000;
  for (let i = 0; i < 30; i++) board.createInvite({ shop: "Café", name: `n${i}` }, t0, "1.2.3.4");
  assert.throws(() => board.createInvite({ shop: "Café", name: "x" }, t0, "1.2.3.4"), /too many invitations today/);
  board.createInvite({ shop: "Café", name: "x" }, t0, "5.6.7.8");
  const inv = board.createInvite({ shop: "Café", name: "Lucía" }, t0, "9.9.9.9");
  const fresh = board.accept(inv.id, inv.managerToken, { address: manager, name: "Lucía" }, t0).managerToken;
  const txOf = (i) => i.toString(16).padStart(64, "0");
  for (let i = 0; i < 200; i++) board.payment(inv.id, fresh, { to: supplier, toName: "S", amount: "1", note: "", tx: txOf(i) }, t0);
  assert.throws(() => board.payment(inv.id, fresh, { to: supplier, toName: "S", amount: "1", note: "", tx: txOf(200) }, t0), /too many records/);
});

test("a request is taken before it is paid: a second tab cannot pay it again", () => {
  const board = new Board();
  const { id, ownerToken, managerToken } = board.createInvite({ shop: "Café", name: "Lucía" });
  const r = board.request(id, managerToken, { to: supplier, amount: "5000000" });
  const taken = board.answer(r.id, ownerToken, { status: "paying" }, 1_000);
  assert.equal(taken.status, "paying");
  // When it was taken, so the owner's app can show it again if it stays there.
  assert.equal(taken.payingAt, 1_000);
  assert.throws(() => board.answer(r.id, ownerToken, { status: "paying" }, 2_000), /being paid/);
  // The payment did not go: back to pending, and it can be taken again.
  assert.equal(board.answer(r.id, ownerToken, { status: "pending" }, 3_000).status, "pending");
  board.answer(r.id, ownerToken, { status: "paying" }, 4_000);
  assert.equal(board.answer(r.id, ownerToken, { status: "approved", tx: "cd".repeat(32) }, 5_000).status, "approved");
  assert.throws(() => board.answer(r.id, ownerToken, { status: "pending" }, 6_000), /already answered/);
});

test("a request left paying by a page that never said how it went stays paying: only the owner, having checked, puts it back", () => {
  const board = new Board();
  const { id, ownerToken, managerToken } = board.createInvite({ shop: "Café", name: "Lucía" });
  const r = board.request(id, managerToken, { to: supplier, amount: "5000000" });
  board.answer(r.id, ownerToken, { status: "paying" }, 1_000);
  // Half an hour later, another of the owner's devices: it cannot be paid again.
  assert.equal(board.requests(id, managerToken)[0].status, "paying");
  assert.throws(() => board.answer(r.id, ownerToken, { status: "paying" }, 1_000 + 31 * 60_000), /being paid/);
  assert.equal(board.answer(r.id, ownerToken, { status: "pending" }, 1_000 + 32 * 60_000).status, "pending");
});

test("a request or a report to a script's address is refused: money there is no person's", () => {
  const board = new Board();
  const { id, managerToken } = board.createInvite({ shop: "Café", name: "Lucía" });
  // A script's address (type 7, enterprise), well formed.
  const script = "addr_test1wz0cggay93aff6c80fj6qm8letv89erldkthydcy37ttl2g24n5m0";
  assert.throws(() => board.request(id, managerToken, { to: script, amount: "5" }), /preprod address/);
  assert.throws(() => board.request(id, managerToken, { to: supplier.slice(0, -1) + "x", amount: "5" }), /preprod address/);
  assert.equal(board.request(id, managerToken, { to: supplier, amount: "5" }).status, "pending");
});

test("the answer to accepting was lost: the same phone (its secret) gets its token again, for ten minutes; no one else", () => {
  const board = new Board();
  const t0 = 1_000_000_000_000;
  const { id, managerToken } = board.createInvite({ shop: "Café", name: "Lucía" }, t0);
  const secret = "s".repeat(24);
  const first = board.accept(id, managerToken, { address: manager, secret }, t0);
  assert.equal(board.accept(id, managerToken, { address: manager, secret }, t0 + 60_000).managerToken, first.managerToken);
  // The link and the address are not enough: the phone's secret is.
  assert.throws(() => board.accept(id, managerToken, { address: manager }, t0 + 60_000), /wrong token/);
  assert.throws(() => board.accept(id, managerToken, { address: manager, secret: "t".repeat(24) }, t0 + 60_000), /wrong token/);
  assert.throws(() => board.accept(id, managerToken, { address: supplier, secret }, t0 + 60_000), /wrong token/);
  assert.throws(() => board.accept(id, managerToken, { address: manager, secret }, t0 + 11 * 60_000), /wrong token/);
  assert.equal(board.getInvite(id, first.managerToken).secretHash, undefined);
  // The link's token still reads nothing.
  assert.throws(() => board.getInvite(id, managerToken), /wrong token/);
});

test("a payment reported twice (a retry) is one record", () => {
  const board = new Board();
  const { id, managerToken, ownerToken } = board.createInvite({ shop: "Café", name: "Lucía" });
  const fresh = board.accept(id, managerToken, { address: manager }).managerToken;
  const tx = "ef".repeat(32);
  const a = board.payment(id, fresh, { to: supplier, toName: "S", amount: "5", note: "", tx });
  const b = board.payment(id, fresh, { to: supplier, toName: "S", amount: "5", note: "", tx });
  assert.equal(a.id, b.id);
  assert.equal(board.requests(id, ownerToken).length, 1);
});

test("two devices of the owner: one that took a request and went quiet cannot free it once the other took it", () => {
  const board = new Board();
  const { id, ownerToken, managerToken } = board.createInvite({ shop: "Café", name: "Lucía" });
  const r = board.request(id, managerToken, { to: supplier, amount: "5000000" });
  // A takes it, sends its payment, and its page closes.
  const a = board.answer(r.id, ownerToken, { status: "paying" }, 1_000).takeId;
  assert.ok(a);
  // Ten minutes on, B sees it stuck (by the board's clock), puts it back after checking, and takes it.
  assert.equal(board.requests(id, ownerToken, 1_000 + 11 * 60_000)[0].payingFor, 11 * 60_000);
  assert.equal(board.requests(id, ownerToken)[0].takeId, undefined, "who took it is not listed");
  board.answer(r.id, ownerToken, { status: "pending" }, 1_000 + 11 * 60_000);
  const b = board.answer(r.id, ownerToken, { status: "paying" }, 1_000 + 12 * 60_000).takeId;
  assert.notEqual(b, a);
  // A opens again and tells what its settling decided: refused, B's payment stays taken.
  assert.throws(() => board.answer(r.id, ownerToken, { status: "pending", take: a }, 1_000 + 13 * 60_000), /taken by another device/);
  assert.equal(board.requests(id, managerToken)[0].status, "paying");
  assert.throws(() => board.answer(r.id, ownerToken, { status: "paying" }, 1_000 + 14 * 60_000), /being paid/);
  // B's own word counts.
  assert.equal(board.answer(r.id, ownerToken, { status: "approved", tx: "cd".repeat(32), take: b }, 1_000 + 15 * 60_000).status, "approved");
});

test("A's payment went after all, while B had taken the request: it is approved, and B's 'did not go' is refused", () => {
  const board = new Board();
  const { id, ownerToken, managerToken } = board.createInvite({ shop: "Café", name: "Lucía" });
  const r = board.request(id, managerToken, { to: supplier, amount: "5000000" });
  const a = board.answer(r.id, ownerToken, { status: "paying" }, 1_000).takeId;
  board.answer(r.id, ownerToken, { status: "pending" }, 1_000 + 11 * 60_000);
  const b = board.answer(r.id, ownerToken, { status: "paying" }, 1_000 + 12 * 60_000).takeId;
  // A's transaction shows on the chain: its approval is a fact, whoever holds the take.
  assert.equal(board.answer(r.id, ownerToken, { status: "approved", tx: "ab".repeat(32), take: a }, 1_000 + 13 * 60_000).status, "approved");
  // B's payment met spent inputs and did not go: its "pending" does not reopen a paid request.
  assert.throws(() => board.answer(r.id, ownerToken, { status: "pending", take: b }, 1_000 + 14 * 60_000), /already answered/);
  assert.equal(board.requests(id, managerToken)[0].status, "approved");
  // An "approved" with no transaction is not a fact: fenced like "pending".
  const r2 = board.request(id, managerToken, { to: supplier, amount: "6000000" });
  const a2 = board.answer(r2.id, ownerToken, { status: "paying" }, 2_000).takeId;
  board.answer(r2.id, ownerToken, { status: "pending" }, 3_000);
  board.answer(r2.id, ownerToken, { status: "paying" }, 4_000);
  assert.throws(() => board.answer(r2.id, ownerToken, { status: "approved", take: a2 }, 5_000), /taken by another device/);
});

test("a request left paying by an older version (no time taken) shows as paying for long", () => {
  const board = new Board();
  const { id, ownerToken, managerToken } = board.createInvite({ shop: "Café", name: "Lucía" });
  const r = board.request(id, managerToken, { to: supplier, amount: "5000000" });
  board.answer(r.id, ownerToken, { status: "paying" }, 1_000);
  delete board.data.requests[r.id].payingAt;
  delete board.data.requests[r.id].answeredAt;
  assert.ok(board.requests(id, managerToken, 2 * 3_600_000)[0].payingFor >= 2 * 3_600_000 - 1);
});
