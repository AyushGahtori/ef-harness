import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // The accessibility suite drives a real Playwright browser; closing it needs more than 10 s under load.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
