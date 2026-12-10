import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// Mesh needs Node's Buffer and friends in the browser. The off-chain package
// is linked from ../off-chain; its Mesh must be this app's single copy.
export default defineConfig({
  plugins: [react(), nodePolyfills()],
  resolve: { dedupe: ["@meshsdk/core", "@contracts-library/meshjs"] },
  build: { target: "es2022", chunkSizeWarningLimit: 5000 },
});
