import { afterEach, describe, expect, it } from "vitest";

import { publicProviderConfig } from "./node.js";

describe("publicProviderConfig", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("sends a Demeter key as a header, without its dmtr_ prefix and never in the URL", () => {
    process.env.DEMETER_API_KEY = "dmtr_secretvalue";
    delete process.env.BLOCKFROST_PROJECT_ID;
    const config = publicProviderConfig("preprod");
    expect(config).toEqual({
      kind: "blockfrost",
      url: "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0",
      projectId: "secretvalue",
    });
    expect(config?.url).not.toContain("secret");
  });

  it("falls back to a Blockfrost project id", () => {
    delete process.env.DEMETER_API_KEY;
    process.env.BLOCKFROST_PROJECT_ID = "preprodabc";
    expect(publicProviderConfig("preprod")).toEqual({
      kind: "blockfrost",
      url: "https://cardano-preprod.blockfrost.io/api/v0",
      projectId: "preprodabc",
    });
  });

  it("is null without a key", () => {
    delete process.env.DEMETER_API_KEY;
    delete process.env.BLOCKFROST_PROJECT_ID;
    expect(publicProviderConfig("preprod")).toBeNull();
  });
});
