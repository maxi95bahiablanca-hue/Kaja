import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// Mesh needs Node's Buffer and friends in the browser. The off-chain package
// is linked from ../off-chain; its Mesh must be this app's single copy.
//
// `just frontend` (vite dev) and `vite preview` reach preprod from the app's
// own origin, as the hosted site does (README, Hosting), so the browser holds
// no key and meets no CORS block:
// - with a provider key in web/.env.local (BLOCKFROST_PROJECT_ID, and
//   BLOCKFROST_URL for Demeter or another Blockfrost-compatible API), /chain
//   goes straight to that API with the key added here, and the app uses it;
// - /grifo goes to the site's service (faucet, board, chain pass-through):
//   the public site by default, or FAUCET_PROXY_TARGET (a local ../faucet).
// None of these values reach the built files: only VITE_* ones would.
const PUBLIC_SERVICE = "https://kaja.metaboss.com.ar";

/**
 * The Content-Security-Policy the hosted site sends (README, Hosting), also
 * sent by `vite preview`: scripts only from the site itself (and the
 * WebAssembly the wallet code compiles), connections only to it, fonts from
 * Google Fonts, no framing.
 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const key = (env.BLOCKFROST_PROJECT_ID ?? "").trim().replace(/^dmtr_/, "");
  const blockfrost = (env.BLOCKFROST_URL ?? "").trim() || "https://cardano-preprod.blockfrost.io/api/v0";
  const service = (env.FAUCET_PROXY_TARGET ?? "").trim() || PUBLIC_SERVICE;
  const proxy = {
    "/koios": { target: "https://preprod.koios.rest", changeOrigin: true, rewrite: (path: string) => path.replace(/^\/koios/, "") },
    "/grifo": { target: service, changeOrigin: true },
    ...(key ? { "/chain": { target: blockfrost, changeOrigin: true, rewrite: (path: string) => path.replace(/^\/chain/, ""), headers: { project_id: key } } } : {}),
  };
  // When served here, the app reads the chain through /chain (with the key)
  // or the site's service, and gets test funds from the service, unless the
  // build settings say otherwise.
  const served = command === "serve";
  const chainUrl = (env.VITE_CHAIN_URL ?? "").trim() || (served ? (key ? "/chain" : "/grifo/chain") : "");
  const faucetUrl = (env.VITE_FAUCET_URL ?? "").trim() || (served ? "/grifo" : "");
  return {
    plugins: [react(), nodePolyfills()],
    server: { proxy },
    preview: { proxy, headers: { "Content-Security-Policy": CSP } },
    define: {
      "import.meta.env.VITE_CHAIN_URL": JSON.stringify(chainUrl),
      "import.meta.env.VITE_FAUCET_URL": JSON.stringify(faucetUrl),
    },
    resolve: { dedupe: ["@meshsdk/core", "@contracts-library/meshjs"] },
    // Two pages: the site (index.html) and the app (app.html).
    build: {
      target: "es2022",
      chunkSizeWarningLimit: 5000,
      rollupOptions: { input: { main: "index.html", app: "app.html" } },
    },
  };
});
