import { describe, expect, it } from "vitest";

import { cspFor } from "./csp";

const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";

describe("the site's Content-Security-Policy", () => {
  it("the hosted build (chain and faucet through the site) connects only to the site", () => {
    const csp = cspFor({ chainUrl: "/grifo/chain", faucetUrl: "/grifo" });
    expect(directive(csp, "connect-src")).toBe("connect-src 'self'");
    expect(directive(csp, "frame-src")).toBe("");
  });

  it("a build that names nothing reads Koios directly: Koios is allowed", () => {
    expect(directive(cspFor({}), "connect-src")).toBe("connect-src 'self' https://preprod.koios.rest");
  });

  it("URLs on other origins are allowed, only their origin", () => {
    const csp = cspFor({ koiosUrl: "https://koios.example.org/api/v1", faucetUrl: "https://faucet.example.org/grifo" });
    expect(directive(csp, "connect-src")).toBe("connect-src 'self' https://koios.example.org https://faucet.example.org");
  });

  it("sign-in through UTXOS: its scripts, API and frames", () => {
    const csp = cspFor({ chainUrl: "/grifo/chain", utxosProjectId: "abc" });
    expect(directive(csp, "connect-src")).toContain("https://*.utxos.dev");
    expect(directive(csp, "frame-src")).toContain("https://utxos.dev");
    expect(directive(csp, "script-src")).toContain("https://*.utxos.dev");
    expect(directive(csp, "frame-ancestors")).toBe("frame-ancestors 'none'");
  });
});

describe("the README's Caddy line", () => {
  it("is the hosted build's policy, word for word", async () => {
    const { readFileSync } = await import("node:fs");
    const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf-8");
    const line = /Content-Security-Policy "([^"]+)"/.exec(readme)?.[1];
    expect(line).toBe(cspFor({ chainUrl: "/grifo/chain", faucetUrl: "/grifo" }));
  });
});
