// covers: AREA-TOOLING — each lint rule from plan section 3.5 fires on a synthetic file and stays quiet on a clean one
import assert from "node:assert/strict";
import { test } from "node:test";
import { lintText } from "./lint-tests.mjs";

const rules = (file, text) => lintText(file, text).map((v) => v.rule);

test("R1 flags a fast test timeout above 5 s but not a child-process timeout", () => {
  const slow = 'import { it } from "vitest";\nit("slow", () => {}, 60_000);';
  assert.deepEqual(rules("x/a.test.ts", slow), ["R1"]);
  const processOpt = 'import { it } from "vitest";\nrunTool(args, { timeout: 60000 });\nit("fine", () => {});';
  assert.deepEqual(rules("x/a.test.ts", processOpt), []);
});

test("R1 uses the system limit of 30 s for system files", () => {
  const t = 'import { it } from "vitest";\nit("journey", () => {}, 20_000);';
  assert.deepEqual(rules("x/a.system.test.ts", t), []);
  assert.deepEqual(rules("x/a.test.ts", t), ["R1"]);
});

test("R2 flags vi.setConfig with testTimeout", () => {
  assert.ok(rules("x/a.test.ts", 'vi.setConfig({ testTimeout: 1000 });').includes("R2"));
});

test("R3 flags a retry in the fast tier", () => {
  assert.ok(rules("x/a.test.ts", 'it.retry(2)("x", () => {});').includes("R3"));
  assert.deepEqual(rules("x/a.system.test.ts", 'it("x", { retry: 1 }, () => {});'), []);
});

test("R4 flags a real wait of 50 ms or more in a fast test only", () => {
  const wait = 'import { it } from "vitest";\nit("w", async () => { await new Promise((r) => setTimeout(r, 50)); });';
  assert.ok(rules("x/a.test.ts", wait).includes("R4"));
  assert.ok(!rules("x/a.system.test.ts", wait).includes("R4"));
  const short = 'import { it } from "vitest";\nit("w", async () => { await new Promise((r) => setTimeout(r, 10)); });';
  assert.ok(!rules("x/a.test.ts", short).includes("R4"));
});

test("R5 flags child_process in a fast test", () => {
  assert.ok(rules("x/a.test.ts", 'import { spawn } from "node:child_process";').includes("R5"));
  assert.ok(!rules("x/a.system.test.ts", 'import { spawn } from "node:child_process";').includes("R5"));
});

test("R6 flags a daemon test that does not import the kit, and passes once it does", () => {
  const bad = 'import { startDaemon } from "../support.js";\nit("x", () => {});';
  assert.ok(rules("x/a.test.ts", bad).includes("R6"));
  const good = 'import { inProcessDaemon } from "@ef-harness/test-kit";\nit("x", () => { inProcessDaemon(); });';
  assert.ok(!rules("x/a.test.ts", good).includes("R6"));
});

test("R7 flags committed .only and .skip", () => {
  assert.ok(rules("x/a.test.ts", 'describe.skip("x", () => {});').includes("R7"));
  assert.ok(rules("x/a.test.ts", 'it.only("x", () => {});').includes("R7"));
  assert.ok(rules("x/a.test.ts", 'xit("x", () => {});').includes("R7"));
});

test("a clean fast test has no violations and release files are not linted", () => {
  const clean = 'import { it, expect } from "vitest";\nit("adds", () => { expect(1 + 1).toBe(2); });';
  assert.deepEqual(rules("x/a.test.ts", clean), []);
  assert.deepEqual(rules("x/a.release.test.ts", 'import { spawn } from "node:child_process";'), []);
});

// R6 narrowing (plan 3.5): a fake that only records the delay, a "git" string used as data, an object key named
// chromium and the kit's own files are not needs. A real git process, a real browser launch or a real timer call is.
const KIT = 'import { useTestClock } from "@ef-harness/test-kit";\n';

test("R6 ignores a sleep() method declared on an injected fake, typed or not", () => {
  const typed = 'const delays: number[] = [];\nconst sleeper: Sleeper = {\n  async sleep(ms: number): Promise<void> {\n    delays.push(ms);\n  },\n};\nit("paces", () => {});';
  assert.deepEqual(rules("x/a.test.ts", typed), []);
  const plain = 'class FakeSleeper {\n  sleep(ms) { this.waits.push(ms); }\n}\nit("records", () => {});';
  assert.deepEqual(rules("x/a.test.ts", plain), []);
});

test("R6 still flags a real sleep() call, even when the file also declares a sleep function", () => {
  const real = 'function sleep(ms) {\n  return new Promise((r) => setTimeout(r, ms));\n}\nit("waits", async () => { await sleep(10); });';
  assert.ok(rules("x/a.test.ts", real).includes("R6"));
});

test("R6 ignores a \"git\" string used as data and a git word inside a fixture", () => {
  const span = 'const git = byKind.get("git");\nconst call = { mechanism: "git", tool: "git" };\nit("spans", () => { expect(git).toBeDefined(); });';
  assert.deepEqual(rules("x/a.test.ts", span), []);
  const helper = 'function label(tool: string) { return tool; }\nit("labels", () => { label("git"); });';
  assert.deepEqual(rules("x/a.test.ts", helper), []);
});

test("R6 flags a real git process started without the kit, single line or split over lines", () => {
  assert.ok(rules("x/a.test.ts", 'import { spawnSync } from "node:child_process";\nspawnSync("git", ["init"]);').includes("R6"));
  const split = 'import { spawnSync } from "node:child_process";\nconst res = spawnSync(\n  "git",\n  ["init"],\n);';
  assert.ok(rules("x/a.test.ts", split).includes("R6"));
  assert.ok(!rules("x/a.test.ts", KIT + 'import { spawnSync } from "node:child_process";\nspawnSync("git", ["init"]);').includes("R6"));
});

test("R6 ignores an object key named chromium and flags a real browser launch", () => {
  assert.deepEqual(rules("x/a.test.ts", 'const base = { chromium: false, spawn: true };\nit("flags", () => {});'), []);
  assert.ok(rules("x/a.test.ts", 'const b = await chromium.launch();\nit("opens", () => {});').includes("R6"));
});

test("R6 does not apply the clock need to the kit's own files, but still applies it to other tests", () => {
  const fake = 'import { vi, it } from "vitest";\nit("fakes", () => { vi.useFakeTimers(); });';
  assert.deepEqual(rules("packages/test-kit/tests/clock.test.ts", fake), []);
  assert.ok(rules("packages/planner/tests/a.test.ts", fake).includes("R6"));
});

test("R6 flags a real setTimeout call in a test without the kit", () => {
  const wait = 'import { it } from "vitest";\nit("waits", async () => { await new Promise((r) => setTimeout(r, 5)); });';
  assert.ok(rules("x/a.test.ts", wait).includes("R6"));
  assert.ok(!rules("x/a.test.ts", KIT + wait).includes("R6"));
});

test("R3 ignores a retry field in a fixture object in the fast tier", () => {
  const src = "const fixture = { retry: 1, name: 'x' };\nit('plain', () => { expect(fixture.retry).toBe(1); });";
  assert.ok(!rules("x/a.test.ts", src).includes("R3"));
});

test("R3 flags a vitest retry option in the fast tier, and a chained retry", () => {
  assert.ok(rules("x/a.test.ts", "it('x', { retry: 1 }, () => {});").includes("R3"));
  assert.ok(rules("x/a.test.ts", "it.retry(2)('x', () => {});").includes("R3"));
});

test("R3 flags a vitest retry option of two or more in the system tier, and allows one", () => {
  assert.ok(rules("x/a.system.test.ts", "it('x', { retry: 2 }, () => {});").includes("R3"));
  assert.ok(!rules("x/a.system.test.ts", "const cfg = { retry: 5 };\nit('x', { retry: 1 }, () => {});").includes("R3"));
});
