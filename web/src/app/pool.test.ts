import { describe, expect, it } from "vitest";

import { claimPrepared, firstVisit } from "./pool";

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
});
