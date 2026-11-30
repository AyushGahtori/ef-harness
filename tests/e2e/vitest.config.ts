import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "tests/**/*.test.ts",
      "full-lifecycle/**/*.test.ts",
      "perf-scale/**/*.test.ts",
      "packaging/**/*.test.mjs",
      "docs-parity/**/*.test.mjs",
    ],
    testTimeout: 300_000,
  },
});
