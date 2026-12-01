import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    {
      name: "tmj-as-text",
      transform(code, id) {
        if (id.split("?")[0]?.endsWith(".tmj")) {
          return { code: `export default ${JSON.stringify(code)};`, map: null };
        }
        return null;
      },
    },
  ],
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // The accessibility suite drives a real Playwright browser; closing it needs more than 10 s under load.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
