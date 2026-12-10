import { defineConfig } from "vitest/config";

// Unit tests of the app's own helpers, in Node; the app's Vite config (with
// browser polyfills) is for the browser build only.
export default defineConfig({ test: { environment: "node", include: ["src/**/*.test.ts"] } });
