// The devnet integration tests share one devnet and its faucet; run test
// files one at a time so their transactions never race for the same UTxOs.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { fileParallelism: false },
});
