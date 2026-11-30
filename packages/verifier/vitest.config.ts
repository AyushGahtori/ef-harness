import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // The acceptance tests drive real git and SQLite (several hundred ms each on Windows); the
    // 5 s default clips them instead of reporting a real failure.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
