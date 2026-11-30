import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // UI-check tests drive a real Chromium page through all six stages (~38 s) and merge-queue tests
    // drive real git/CAS work; the 5 s default clips them instead of reporting a real failure.
    testTimeout: 90_000,
    hookTimeout: 60_000,
  },
});
