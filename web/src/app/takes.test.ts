import { afterEach, describe, expect, it, vi } from "vitest";

describe("taking a request to pay it", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("the device keeps who it took it as, and says it when it answers", async () => {
    const m = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ id: "q", status: "paying", takeId: "t1" }) };
    });
    vi.resetModules();
    const { answerRequest } = await import("./board");
    const { saveTake, takeOf } = await import("./store");
    saveTake("q", (await answerRequest("q", "tok", "paying")).takeId);
    expect(takeOf("q")).toBe("t1");
    await answerRequest("q", "tok", "pending", undefined, takeOf("q"));
    expect(bodies[1]).toEqual({ token: "tok", status: "pending", take: "t1" });
  });
});
