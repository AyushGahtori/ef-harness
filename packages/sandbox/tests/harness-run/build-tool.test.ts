// covers: AREA-SANDBOX — only a build tool may leave the guard for a worker, never a file it wrote
import { expect, it } from "vitest";
import { isBuildTool } from "../../src/harness-run/package-manager.js";

it.each([["npm", "run", "build"], ["pnpm", "test"], ["npx", "vitest", "run"], ["npx", "--no-install", "vite", "build"], ["pnpm", "exec", "tsc"], ["vitest", "run"], ["node", "node_modules/vitest/vitest.mjs", "run"]])("counts %s %s %s", (...command) => {
  expect(isBuildTool(command)).toBe(true);
});
it.each([["node", "x.js"], ["node", "scripts/build.mjs"], ["node", "-e", "1"], ["npx", "evil"], ["npm", "install"], ["git", "status"], ["python", "a.py"], ["npm", "run", "build", "&&", "node", "x.js"]])("does not count %s %s", (...command) => {
  expect(isBuildTool(command)).toBe(false);
});
