import assert from "node:assert/strict";
import { test } from "node:test";

import { Board } from "./board.mjs";
import { pairingCode, Robots, robotPlan } from "./robot.mjs";

const SUPPLIER = "addr_test1qzn95qa6lnkn5vcrxj30ee9lxjqjfllt7h60qmg3q5034h2rwj4xat0j4tdfcr5y9fy6wh5n5fa7qzvd5qrpfczn6fwskf2x73";
const ROBOT = "addr_test1qq3z8c65mr63w534n6wa5ch7udp0vkekje7q8fa634le8h3pxstmsmfm6r5xvecways7k3v0y48fxq3uf2vyfeynydqqagqjhs";
const TX = "ab".repeat(32);
const USD = 1_000_000n;

const plan = (cap, suppliers = [SUPPLIER]) =>
  JSON.stringify({
    version: 1,
    shopName: "Café",
    safe: {},
    pause: {},
    manager: { name: "Encargado de prueba", address: ROBOT, pocket: { pocket: { cap: { $bigint: String(cap) }, suppliers } } },
    contacts: [{ name: "Distribuidora Sur", address: SUPPLIER }],
  });

function setup({ balance = 0n } = {}) {
  let now = 1_000_000;
  const board = new Board(null);
  const calls = [];
  const chain = {
    state: { balance },
    walletFor: async (index) => ({ address: ROBOT, wallet: { index } }),
    fund: async (address) => calls.push(["fund", address]),
    pocketBalance: async () => chain.state.balance,
    pay: async (_view, _wallet, p) => (calls.push(["pay", p]), TX),
  };
  const robots = new Robots({ board, chain, now: () => now, maxActive: 2, perIpPerDay: 2, payAfterMs: 20_000, askAfterMs: 15_000 });
  const invite = board.createInvite({ shop: "Café", name: "Encargado de prueba" });
  return { board, robots, chain, calls, invite, advance: (ms) => (now += ms) };
}

test("the plan: 40 % of the day's budget, in whole dollars, then a request for the whole budget", () => {
  const p = robotPlan(plan(50n * USD));
  assert.equal(p.pay, 20n * USD);
  assert.equal(p.ask, 50n * USD);
  assert.equal(p.to, SUPPLIER);
  assert.equal(p.toName, "Distribuidora Sur");
  assert.equal(robotPlan(plan(1n * USD)).pay, USD);
  assert.equal(robotPlan(plan(50n * USD, [])), null);
});

test("the code is the app's: the same 4 digits from the invitation and the address", () => {
  assert.match(pairingCode("abc", ROBOT), /^\d{4}$/);
  assert.equal(pairingCode("abc", ROBOT), pairingCode("abc", ROBOT));
  assert.notEqual(pairingCode("abc", ROBOT), pairingCode("abd", ROBOT));
});

test("a test manager accepts, waits for its pocket and money, pays within the budget, then asks for more", async () => {
  const { board, robots, chain, calls, invite, advance } = setup();
  robots.start(invite.id, invite.managerToken, "1.2.3.4");
  await robots.tick();
  assert.deepEqual(calls[0], ["fund", ROBOT]);
  const accepted = board.getInvite(invite.id, invite.ownerToken);
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.address, ROBOT);
  assert.equal(robots.status(invite.id, invite.ownerToken).code, pairingCode(invite.id, ROBOT));
  // The link's token was spent by accepting: it no longer reads anything.
  assert.throws(() => robots.status(invite.id, invite.managerToken), /no such test manager/);

  // The owner checks the code and gives the pocket; no money in it yet.
  board.setPocket(invite.id, invite.ownerToken, plan(50n * USD));
  await robots.tick();
  await robots.tick();
  assert.equal(calls.length, 1);

  // Money arrives: it pays only after a moment.
  chain.state.balance = 100n * USD;
  await robots.tick();
  assert.equal(calls.length, 1);
  advance(20_000);
  await robots.tick();
  assert.deepEqual(calls[1], ["pay", { to: SUPPLIER, amount: 20n * USD, note: "Compra de mercadería" }]);
  let list = board.requests(invite.id, invite.ownerToken);
  assert.equal(list[0].status, "paid");
  assert.equal(list[0].tx, TX);
  assert.equal(list[0].toName, "Distribuidora Sur");

  // Then it asks for one over the day's budget: the owner sees it pending.
  advance(15_000);
  await robots.tick();
  list = board.requests(invite.id, invite.ownerToken);
  const pending = list.find((r) => r.status === "pending");
  assert.equal(pending.amount, String(50n * USD));
  assert.equal(robots.status(invite.id, invite.ownerToken).state, "done");
});

test("it pays no more than the pocket holds", async () => {
  const { board, robots, chain, calls, invite, advance } = setup();
  robots.start(invite.id, invite.managerToken, "1.2.3.4");
  await robots.tick();
  board.setPocket(invite.id, invite.ownerToken, plan(50n * USD));
  await robots.tick();
  chain.state.balance = 5n * USD;
  await robots.tick();
  advance(20_000);
  await robots.tick();
  assert.equal(calls[1][1].amount, 5n * USD);
});

test("a cancelled invitation stops the robot", async () => {
  const { board, robots, calls, invite } = setup();
  robots.start(invite.id, invite.managerToken, "1.2.3.4");
  await robots.tick();
  board.cancel(invite.id, invite.ownerToken);
  await robots.tick();
  assert.equal(robots.status(invite.id, invite.ownerToken).state, "done");
  await robots.tick();
  assert.equal(calls.length, 1);
});

test("limits: the manager's token only, an open invitation only, per connection and in all", async () => {
  const { board, robots, invite } = setup();
  assert.throws(() => robots.start(invite.id, invite.ownerToken, "1.2.3.4"), /manager's link/);
  assert.throws(() => robots.start(invite.id, "wrong", "1.2.3.4"), /wrong token/);
  robots.start(invite.id, invite.managerToken, "1.2.3.4");
  const second = board.createInvite({ shop: "Café", name: "Otro" });
  robots.start(second.id, second.managerToken, "1.2.3.4");
  const third = board.createInvite({ shop: "Café", name: "Otro más" });
  assert.throws(() => robots.start(third.id, third.managerToken, "5.6.7.8"), /too many test managers/);
  assert.throws(() => robots.status(invite.id, "wrong"), /no such test manager/);
});

test("a robot that keeps failing gives up", async () => {
  const { robots, chain, invite } = setup();
  chain.fund = async () => {
    throw new Error("no ADA");
  };
  robots.start(invite.id, invite.managerToken, "1.2.3.4");
  for (let i = 0; i < 8; i++) await robots.tick();
  assert.equal(robots.status(invite.id, invite.ownerToken).state, "done");
});

test("finished test managers are listed until the faucet takes back what they hold", async () => {
  const { robots, invite, board, chain, advance } = setup();
  robots.start(invite.id, invite.managerToken, "1.2.3.4");
  await robots.tick();
  assert.deepEqual(robots.finished(), []);
  board.setPocket(invite.id, invite.ownerToken, plan(50n * USD));
  await robots.tick();
  chain.state.balance = 100n * USD;
  await robots.tick();
  advance(20_000);
  await robots.tick();
  advance(15_000);
  await robots.tick();
  assert.deepEqual(robots.finished(), [0]);
  robots.swept(0);
  assert.deepEqual(robots.finished(), []);
});


test("paid on chain is paid: a board that fails to take the note does not make it pay again", async () => {
  const { board, robots, chain, calls, invite, advance } = setup();
  robots.start(invite.id, invite.managerToken, "1.2.3.4");
  await robots.tick();
  board.setPocket(invite.id, invite.ownerToken, plan(50n * USD));
  await robots.tick();
  chain.state.balance = 50n * USD;
  await robots.tick();
  advance(20_000);
  const payment = board.payment.bind(board);
  board.payment = () => {
    throw new Error("disk full");
  };
  await robots.tick();
  board.payment = payment;
  advance(1_000);
  await robots.tick();
  advance(1_000);
  await robots.tick();
  assert.equal(calls.filter((c) => c[0] === "pay").length, 1);
});

test("funded once: an accept that fails does not pay the robot's fees again", async () => {
  const { board, robots, calls, invite } = setup();
  robots.start(invite.id, invite.managerToken, "1.2.3.4");
  const accept = board.accept.bind(board);
  board.accept = () => {
    throw new Error("disk full");
  };
  await robots.tick();
  await robots.tick();
  board.accept = accept;
  await robots.tick();
  assert.equal(calls.filter((c) => c[0] === "fund").length, 1);
  assert.equal(board.getInvite(invite.id, invite.ownerToken).status, "accepted");
});

test("paid once: a payment sent but slow to show is not sent again", async () => {
  const { board, robots, chain, calls, invite, advance } = setup();
  robots.start(invite.id, invite.managerToken, "1.2.3.4");
  await robots.tick();
  board.setPocket(invite.id, invite.ownerToken, plan(50n * USD));
  await robots.tick();
  chain.state.balance = 50n * USD;
  await robots.tick();
  advance(20_000);
  chain.pay = async (_view, _wallet, p, onSent) => {
    calls.push(["pay", p]);
    onSent(TX);
    throw new Error("the transaction did not show up");
  };
  await robots.tick();
  advance(1_000);
  await robots.tick();
  await robots.tick();
  assert.equal(calls.filter((c) => c[0] === "pay").length, 1);
});
