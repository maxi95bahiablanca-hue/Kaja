import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// Mesh needs Node's Buffer and friends in the browser. The off-chain package
// is linked from ../off-chain; its Mesh must be this app's single copy.
// `just frontend` (vite dev) and `vite preview` serve Koios preprod from the
// app's own origin, so the browser needs no key and meets no CORS block: the
// same arrangement as a hosted site with a reverse proxy (README, Hosting).
// They also pass /grifo to a local faucet (../faucet) on port 3071, for
// "Try without a wallet" with VITE_FAUCET_URL=/grifo.
const koiosProxy = {
  "/koios": {
    target: "https://preprod.koios.rest",
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/koios/, ""),
  },
  "/grifo": { target: process.env.FAUCET_PROXY_TARGET ?? "http://127.0.0.1:3071" },
};

export default defineConfig({
  plugins: [react(), nodePolyfills()],
  server: { proxy: koiosProxy },
  preview: { proxy: koiosProxy },
  resolve: { dedupe: ["@meshsdk/core", "@contracts-library/meshjs"] },
  // Two pages: the site (index.html) and the app (app.html).
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 5000,
    rollupOptions: { input: { main: "index.html", app: "app.html" } },
  },
});
