// The faucet's HTTP routes, with the real server: hostile ids and writes from
// other sites. Runs offline (a throwaway wallet; nothing it does here reaches
// the chain).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { MeshWallet } from "@meshsdk/core";

const dir = mkdtempSync(join(tmpdir(), "kaja-faucet-"));
const port = 3900 + Math.floor(Math.random() * 90);
const base = `http://127.0.0.1:${port}`;
let server;

before(async () => {
  const brewed = MeshWallet.brew();
  // One business prepared, as the pool keeps it.
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "data", "pool.json"), JSON.stringify({ ready: [{ id: "a", createdAt: 1, storage: { "kaja.demo-owner.v1": '["one"]' } }], taken: [] }));
  writeFileSync(join(dir, "wallet.json"), JSON.stringify({ mnemonic: Array.isArray(brewed) ? brewed.join(" ") : String(brewed) }), { mode: 0o600 });
  server = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL(".", import.meta.url).pathname,
    env: { ...process.env, FAUCET_WALLET_FILE: join(dir, "wallet.json"), FAUCET_DATA_DIR: join(dir, "data"), FAUCET_PORT: String(port), RECYCLE: "off", KEEPER: "off", FAUCET_POOL_APP_URL: "", DEMETER_PROJECT_ID: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the faucet did not start")), 30_000);
    server.stdout.on("data", (chunk) => String(chunk).includes("Kaja faucet on") && (clearTimeout(timer), resolve()));
    server.on("exit", (code) => reject(new Error(`the faucet exited with ${code}`)));
  });
});

after(() => {
  server?.kill();
  rmSync(dir, { recursive: true, force: true });
});

const post = (path, body, headers = { "content-type": "application/json", "sec-fetch-site": "same-origin" }) =>
  fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });

test("an id like __proto__ or constructor is not an invitation, and the faucet stays up", async () => {
  for (const id of ["__proto__", "constructor", "toString"]) {
    const r = await post(`/grifo/invites/${id}/cancel`, {});
    assert.equal(r.status, 404, id);
    assert.equal((await post(`/grifo/requests/${id}`, { token: "x", status: "approved" })).status, 404);
    assert.equal((await fetch(`${base}/grifo/robots/${id}?token=x`)).status, 404);
  }
  // Nothing leaked into every object: a new invitation is open, and the server answers.
  const created = await (await post("/grifo/invites", { shop: "Café", name: "Lucía" })).json();
  const invite = await (await fetch(`${base}/grifo/invites/${created.id}?token=${created.ownerToken}`)).json();
  assert.equal(invite.status, "open");
  assert.equal({}.status, undefined);
});

test("an empty token is no token", async () => {
  const created = await (await post("/grifo/invites", { shop: "Café", name: "Lucía" })).json();
  assert.equal((await post(`/grifo/invites/${created.id}/cancel`, { token: "" })).status, 403);
  assert.equal((await post(`/grifo/invites/${created.id}/cancel`, {})).status, 403);
});

test("writes come as JSON from the site itself: a simple cross-site POST is refused", async () => {
  assert.equal((await post("/grifo/invites", { shop: "x", name: "y" }, { "content-type": "text/plain" })).status, 415);
  assert.equal((await post("/grifo/invites", { shop: "x", name: "y" }, { "content-type": "application/json", "sec-fetch-site": "cross-site" })).status, 415);
  assert.equal((await post("/grifo", { address: "addr_test1x" }, { "content-type": "application/x-www-form-urlencoded" })).status, 415);
  // Without a browser (no Sec-Fetch-Site), JSON is accepted.
  assert.equal((await post("/grifo/invites", { shop: "x", name: "y" }, { "content-type": "application/json" })).status, 200);
});

test("a token on a read goes in a header", async () => {
  const created = await (await post("/grifo/invites", { shop: "Café", name: "Lucía" })).json();
  const r = await fetch(`${base}/grifo/invites/${created.id}`, { headers: { "x-kaja-token": created.ownerToken } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).status, "open");
  assert.equal((await fetch(`${base}/grifo/invites/${created.id}`)).status, 403);
});

test("going too fast is refused with when to come back (Retry-After)", async () => {
  let refused = null;
  for (let i = 0; i < 80 && !refused; i++) {
    const r = await post("/grifo/invites", { shop: "Café", name: `n${i}` });
    if (r.status === 429) refused = r;
  }
  assert.ok(refused, "a refusal");
  assert.equal(refused.headers.get("retry-after"), "5");
});

test("a prepared business goes to the first visitor who asks, once; then there is none, and no key is logged", async () => {
  let logged = "";
  server.stdout.on("data", (c) => (logged += String(c)));
  server.stderr.on("data", (c) => (logged += String(c)));
  const asks = await Promise.all([post("/grifo/pool/claim", {}), post("/grifo/pool/claim", {}), post("/grifo/pool/claim", {})]);
  const got = asks.filter((r) => r.status === 200);
  assert.equal(got.length, 1);
  assert.deepEqual((await got[0].json()).storage, { "kaja.demo-owner.v1": '["one"]' });
  assert.deepEqual(asks.map((r) => r.status).sort(), [200, 404, 404]);
  // From another site: refused like any write.
  assert.equal((await post("/grifo/pool/claim", {}, { "content-type": "application/json", "sec-fetch-site": "cross-site" })).status, 415);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(logged.includes("went to a visitor"));
  assert.ok(!logged.includes("one"));
  assert.ok(!readFileSync(join(dir, "data", "pool.json"), "utf-8").includes("one"));
});
