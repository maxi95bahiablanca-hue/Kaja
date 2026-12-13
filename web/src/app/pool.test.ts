import { describe, expect, it } from "vitest";

import { claimPrepared, firstVisit, leaveUnfinished } from "./pool";

const memory = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe("opening the app in a new browser", () => {
  it("goes in on its own only on a first visit", () => {
    expect(firstVisit({ join: false, claim: false }, memory(), "")).toBe(true);
    expect(firstVisit({ join: false, claim: false }, memory({ "kaja.app.session.v1": '{"kind":"browser"}' }), "")).toBe(false);
    // Signed out before: the entry screen, to choose.
    expect(firstVisit({ join: false, claim: false }, memory({ "kaja.demo-owner.v1": "[]" }), "")).toBe(false);
    expect(firstVisit({ join: false, claim: false }, memory({ "kaja.demo-owner.v1": "[]" }), "#fresh")).toBe(true);
    expect(firstVisit({ join: true, claim: false }, memory(), "")).toBe(false);
    expect(firstVisit({ join: false, claim: true }, memory(), "")).toBe(false);
  });

  it("keeps a prepared business as the app keeps its own, the visitor's language aside", async () => {
    const store = memory({ "kaja.lang.v1": "en" });
    const storage = { "kaja.demo-owner.v1": '["a"]', "kaja.app.shop.v3.k": "{}", "kaja.lang.v1": "es", "other.key": "x" };
    const ok = await claimPrepared("/grifo", async (url) => (expect(url).toBe("/grifo/pool/claim"), { ok: true, json: async () => ({ storage }) }), store);
    expect(ok).toBe(true);
    expect(store.m.get("kaja.demo-owner.v1")).toBe('["a"]');
    expect(store.m.get("kaja.app.shop.v3.k")).toBe("{}");
    expect(store.m.get("kaja.lang.v1")).toBe("en");
    expect(store.m.has("other.key")).toBe(false);
  });

  it("none ready: false, and nothing is kept", async () => {
    const store = memory();
    expect(await claimPrepared("/grifo", async () => ({ ok: false, json: async () => ({ error: "none ready" }) }), store)).toBe(false);
    // Only this browser's claim id (to ask again for the same one), nothing of a business.
    expect([...store.m.keys()]).toEqual(["kaja.app.claim.v1"]);
  });

  it("another tab of the first visit already has a wallet: it is not overwritten", async () => {
    const store = memory({ "kaja.demo-owner.v1": '["mine"]' });
    const storage = { "kaja.demo-owner.v1": '["theirs"]', "kaja.app.shop.v3.k": "{}" };
    expect(await claimPrepared("/grifo", async () => ({ ok: true, json: async () => ({ storage }) }), store)).toBe(false);
    expect(store.m.get("kaja.demo-owner.v1")).toBe('["mine"]');
    expect(store.m.has("kaja.app.shop.v3.k")).toBe(false);
  });

  it("replacing a business of an earlier version: a new one from the pool, with a new claim id, keeping the old contacts", async () => {
    const store = memory({ "kaja.demo-owner.v1": '["old"]', "kaja.app.claim.v1": "first-visit-claim-id" });
    const storage = { "kaja.demo-owner.v1": '["new"]', "kaja.app.shop.v3.k": JSON.stringify({ name: "Café", contacts: [{ name: "Distribuidora Sur", address: "addr_test1a" }] }) };
    let asked = "";
    const ok = await claimPrepared("/grifo", async (_u, init) => ((asked = JSON.parse(init.body).claimId), { ok: true, json: async () => ({ storage }) }), store, {
      contacts: [{ name: "Mi proveedor", address: "addr_test1b" }, { name: "Distribuidora Sur", address: "addr_test1a" }],
    });
    expect(ok).toBe(true);
    expect(asked).not.toBe("first-visit-claim-id");
    expect(store.m.get("kaja.demo-owner.v1")).toBe('["new"]');
    // The wallet left behind: its words kept aside.
    expect([...store.m.keys()].filter((k) => k.startsWith("kaja.demo-owner.v1.left.")).map((k) => store.m.get(k))).toEqual(['["old"]']);
    expect(JSON.parse(store.m.get("kaja.app.shop.v3.k")!).contacts.map((c: { address: string }) => c.address)).toEqual(["addr_test1a", "addr_test1b"]);
  });

  it("replacing with the pool empty: nothing changes here (a new safe is prepared for the same wallet)", async () => {
    const store = memory({ "kaja.demo-owner.v1": '["old"]' });
    expect(await claimPrepared("/grifo", async () => ({ ok: false, json: async () => ({}) }), store, { contacts: [] })).toBe(false);
    expect(store.m.get("kaja.demo-owner.v1")).toBe('["old"]');
  });

  it("replacing, when another tab already replaced this browser's wallet: nothing is taken, and the page goes to that one", async () => {
    const store = memory({ "kaja.demo-owner.v1": '["opened-by-the-other-tab"]' });
    let asked = false;
    const result = await claimPrepared("/grifo", async () => ((asked = true), { ok: true, json: async () => ({ storage: { "kaja.demo-owner.v1": '["new"]' } }) }), store, { contacts: [], ownerKept: '["old"]' });
    expect(result).toBe("changed");
    expect(asked).toBe(false);
    expect(store.m.get("kaja.demo-owner.v1")).toBe('["opened-by-the-other-tab"]');
  });

  it("replacing, when the other tab replaces it while this one asks: the new one is not written over it", async () => {
    const store = memory({ "kaja.demo-owner.v1": '["old"]' });
    const result = await claimPrepared(
      "/grifo",
      async () => (store.setItem("kaja.demo-owner.v1", '["other-tab"]'), { ok: true, json: async () => ({ storage: { "kaja.demo-owner.v1": '["new"]' } }) }),
      store,
      { contacts: [], ownerKept: '["old"]' },
    );
    expect(result).toBe("changed");
    expect(store.m.get("kaja.demo-owner.v1")).toBe('["other-tab"]');
  });

  it("leaving a business never finished: the next visit is a new visitor's (the old words kept aside, unused)", () => {
    const m = new Map<string, string>(Object.entries({ "kaja.demo-owner.v1": '["stuck"]', "kaja.app.draft.v1": "{}", "kaja.app.session.v1": '{"kind":"browser"}', "kaja.app.claim.v1": "c", "kaja.lang.v1": "es" }));
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    leaveUnfinished(store);
    expect(firstVisit({ join: false, claim: false }, store, "")).toBe(true);
    expect([...m.keys()].filter((k) => k.startsWith("kaja.demo-owner.v1.left.")).map((k) => m.get(k))).toEqual(['["stuck"]']);
    expect(m.get("kaja.lang.v1")).toBe("es");
    expect(m.has("kaja.app.draft.v1")).toBe(false);
  });
});
