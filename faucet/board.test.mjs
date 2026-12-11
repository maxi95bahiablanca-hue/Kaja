import assert from "node:assert/strict";
import { test } from "node:test";

import { Board } from "./board.mjs";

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
  assert.equal(board.accept(id, managerToken, { address: manager, name: "Lu" }).status, "accepted");
  assert.throws(() => board.accept(id, managerToken, { address: supplier }), /already accepted/);
  assert.throws(() => board.setPocket(id, managerToken, "{}"), /only the owner/);
  assert.throws(() => board.setPocket(id, ownerToken, "not json"));
  assert.equal(board.setPocket(id, ownerToken, '{"pocket":1}').status, "ready");
  assert.equal(board.getInvite(id, managerToken).plan, '{"pocket":1}');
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
  board.accept(b.id, b.managerToken, { address: manager }, t0 + 60_000);
  assert.equal(board.cancel(b.id, b.ownerToken).status, "cancelled");
  assert.throws(() => board.accept(b.id, b.managerToken, { address: manager }), /cancelled/);
  assert.throws(() => board.cancel(b.id, b.managerToken), /only the owner/);
});
