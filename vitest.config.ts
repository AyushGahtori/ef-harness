// One vitest process for the whole repo (TEST-SPEED-PLAN 3.2). The tier is chosen ONLY by the file name:
//   *.test.ts(x|mjs)          fast    in-process, fakes, 5 s per test, the guard blocks process spawns
//   *.system.test.*           system  real git, one daemon and one browser per worker, 30 s per test
//   *.release.test.*          release builds, conformance, live keys; run only by `pnpm gate:release`
// Tests are run against source through workspaceAliases(); nothing needs a dist build.
import os from "node:os";
import { defineConfig } from "vitest/config";
import { workspaceAliases } from "./packages/test-kit/src/aliases";

// scripts/test-kit/** are node:test self-tests of the test tooling; scripts/run-tests.mjs runs them with node --test.
// The Windows proof (scripts/ci/run-shard.mjs) gives some files their own job; the whole tiers then leave them out there.
const LEFT_OUT = (process.env.EF_LEFT_OUT ?? "").split(",").filter(Boolean);
const ONE_AT_A_TIME = process.env.EF_ONE_AT_A_TIME === "1";

const NOT_TESTS = ["**/node_modules/**", "**/dist/**", "**/test-results/**", "**/.git/**", "scripts/test-kit/**", "opencode/**"];
const FAST = ["**/*.test.ts", "**/*.test.tsx", "**/*.test.mjs"];
const SYSTEM = ["**/*.system.test.ts", "**/*.system.test.tsx", "**/*.system.test.mjs"];
const RELEASE = ["**/*.release.test.ts", "**/*.release.test.tsx", "**/*.release.test.mjs"];
const NOT_FAST = [...SYSTEM, ...RELEASE, ...NOT_TESTS];

// Same transform as apps/renderer/vitest.config.ts: a Tiled map (*.tmj) is read as text, so a test can parse it.
// The renderer's discovery UI loads apps/renderer/assets/office/floorplan-v1.tmj this way.
const tmjAsText = {
  name: "tmj-as-text",
  transform(code: string, id: string) {
    if (id.split("?")[0]?.endsWith(".tmj")) {
      return { code: `export default ${JSON.stringify(code)};`, map: null };
    }
    return null;
  },
};

export default defineConfig({
  plugins: [tmjAsText],
  resolve: { alias: workspaceAliases() },
  test: {
    // The budget reporter writes test-results/timings.json and last-run.json. Warn-only unless EF_TEST_BUDGET=strict.
    reporters: ["default", "./packages/test-kit/src/budget-reporter.ts"],
    projects: [
      {
        extends: true,
        test: {
          name: "fast",
          include: FAST,
          exclude: [...NOT_FAST, ...LEFT_OUT],
          // Forks, not threads: the native modules in intake and portability segfault (exit 139) in worker threads.
          pool: "forks",
          // Never more than the computer has: ten forks on a four-core runner push database tests past their 5 s.
          maxWorkers: ONE_AT_A_TIME ? 1 : Math.min(10, os.availableParallelism()),
          sequence: { groupOrder: 1 },
          // One module graph per worker, shared by its files: the modules are imported once, not once per file.
          // Measured on db + providers + discovery (114 files): isolate true 45 s, isolate false 14 s, same 620 tests.
          // Per-file state is reset by the kit's hooks (setup-hooks.ts): temp folders, fake timers, and the handle check.
          isolate: false,
          environment: "node",
          testTimeout: 5_000,
          hookTimeout: 5_000,
          retry: 0,
          setupFiles: ["./packages/test-kit/src/fast-guard.ts"],
          // Builds (or reuses) the daemon bundle in the main process; workers import it. See daemon-bundle.ts.
          globalSetup: ["./packages/test-kit/src/fast-global-setup.ts"],
          // happy-dom is not approved yet (plan section 10). When the owner approves it, add it here as a per-file
          // environment (`// @vitest-environment happy-dom`) or as a project of its own, never as a package config:
          // environmentMatchGlobs: [["apps/renderer/**/*.test.tsx", "happy-dom"]],
        },
      },
      {
        extends: true,
        test: {
          name: "system",
          include: SYSTEM,
          exclude: [...NOT_TESTS, ...LEFT_OUT],
          pool: "forks",
          maxWorkers: ONE_AT_A_TIME ? 1 : 4,
          sequence: { groupOrder: 2 },
          environment: "node",
          testTimeout: 30_000,
          hookTimeout: 60_000,
          retry: 0,
          setupFiles: ["./packages/test-kit/src/system-setup.ts"],
          // The first one builds the daemon bundle: without it this tier only passes after the fast tier has run.
          globalSetup: ["./packages/test-kit/src/fast-global-setup.ts", "./packages/test-kit/src/system-global-setup.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "release",
          include: RELEASE,
          exclude: [...NOT_TESTS, ...LEFT_OUT],
          // Windows keeps keys with DPAPI, which other systems do not have: there the test key store stands in.
          env: process.platform === "win32" ? {} : { EF_HARNESS_TEST_PLAINTEXT_VAULT: "1" },
          pool: "forks",
          maxWorkers: 1,
          sequence: { groupOrder: 3 },
          environment: "node",
          // Release checks build installers and run conformance; they are long by nature. Set here once, not per file.
          testTimeout: 300_000,
          hookTimeout: 300_000,
          retry: 0,
          setupFiles: ["./packages/test-kit/src/system-setup.ts"],
          // inProcessDaemon() loads the bundle: without this a release test would run whatever an earlier tier built.
          // Release tests moved up from the system tier still use its git templates.
          globalSetup: ["./packages/test-kit/src/fast-global-setup.ts", "./packages/test-kit/src/system-global-setup.ts"],
        },
      },
    ],
  },
});
