import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Bootstrap and execution tests spawn a real Electron/tsx `harnessd` plus several SQLite opens;
    // startup alone can take >20 s on a loaded Windows box, so the 5 s default (and even 30 s) clips
    // them before the assertion is ever reached.
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
