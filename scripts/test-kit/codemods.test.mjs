// covers: AREA-TOOLING — the four codemod transforms and the tier rename rule, on in-memory sources
import assert from "node:assert/strict";
import { test } from "node:test";
import { transformStartDaemon } from "./codemods/replace-startDaemon.mjs";
import { transformSleeps } from "./codemods/replace-sleeps.mjs";
import { transformUniquePaths } from "./codemods/unique-paths.mjs";
import { targetName } from "./codemods/rename-tier.mjs";

test("startDaemon call maps options and drops pipe and profile", () => {
  const src = [
    'import { startDaemon, uniquePipe } from "./support.js";',
    'it("boots", async () => {',
    "  const d = await startDaemon({ profile: p, pipe: q, simTask: true, idleMs: 60_000 });",
    "});",
  ].join("\n");
  const ok = transformStartDaemon(src);
  assert.equal(ok.flags.length, 0, ok.flags.join("; "));
  assert.equal(ok.changes, 1);
  assert.ok(ok.text.includes("inProcessDaemon({ simTask: true, idleMs: 60_000 })"), ok.text);
  assert.ok(ok.text.includes('import { inProcessDaemon } from "@ef-harness/test-kit";'));
  assert.ok(ok.text.includes('import { uniquePipe } from "./support.js";'));
  assert.ok(!ok.text.includes("startDaemon("));
});

test("startDaemon result used as a pid or a PipeClient is flagged", () => {
  const withPid = 'import { startDaemon } from "./support.js";\nit("x", async () => {\n  const d = await startDaemon({ simTask: true });\n  expect(d.pid).toBeGreaterThan(0);\n});';
  assert.ok(transformStartDaemon(withPid).flags.some((f) => f.includes(".pid")));
  const withClient = 'import { PipeClient, startDaemon } from "./support.js";\nconst c = new PipeClient(p);';
  assert.ok(transformStartDaemon(withClient).flags.some((f) => f.includes("PipeClient")));
});

test("startDaemon with an unmapped option is flagged and the file is left alone", () => {
  const src = 'import { startDaemon } from "./support.js";\nawait startDaemon({ profile: p, pipe: q, largeFlag: 1 });';
  const r = transformStartDaemon(src);
  assert.equal(r.text, src);
  assert.ok(r.flags.some((f) => f.includes('"largeFlag"')));
});

test("sleep inside an it body becomes clock.advance and gets the clock", () => {
  const src = [
    'import { it } from "vitest";',
    'it("waits", async () => {',
    "  await new Promise((resolve) => setTimeout(resolve, 80));",
    "  expect(1).toBe(1);",
    "});",
  ].join("\n");
  const r = transformSleeps(src);
  assert.equal(r.flags.length, 0, r.flags.join("; "));
  assert.equal(r.changes, 1);
  assert.ok(r.text.includes("await clock.advance(80);"));
  assert.ok(r.text.includes("const clock = useTestClock();"));
  assert.ok(r.text.includes('import { useTestClock } from "@ef-harness/test-kit";'));
});

test("sleep in a loop or outside a test body is flagged", () => {
  const loop = 'it("polls", async () => {\n  for (let i = 0; i < 3; i++) { await sleep(10); }\n});';
  assert.ok(transformSleeps(loop).flags.some((f) => f.includes("loop")));
  const outside = 'const x = 1;\nawait sleep(10);\nit("a", () => {});';
  assert.ok(transformSleeps(outside).flags.some((f) => f.includes("outside")));
});

test("temp folder and pipe name become the kit helpers", () => {
  const src = [
    'import { it } from "vitest";',
    'import os from "node:os";',
    'import fs from "node:fs";',
    'import path from "node:path";',
    'it("temp", () => {',
    '  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ef-root-"));',
    '  const pipe = "\\\\\\\\.\\\\pipe\\\\efharness-one";',
    "});",
  ].join("\n");
  const r = transformUniquePaths(src);
  assert.equal(r.flags.length, 0, r.flags.join("; "));
  assert.ok(r.text.includes('tempDir("ef-root")'), r.text);
  assert.ok(r.text.includes('uniquePipe("efharness-one")'), r.text);
  assert.ok(r.text.includes('import { tempDir, uniquePipe } from "@ef-harness/test-kit";'));
});

test("a pipe prefix is not turned into a unique name", () => {
  const src = 'it("x", () => { expect(p.startsWith("\\\\\\\\.\\\\pipe\\\\efharness-")).toBe(true); });';
  const r = transformUniquePaths(src);
  assert.equal(r.changes, 0);
  assert.ok(r.flags.some((f) => f.includes("prefix")));
});

test("rename-tier adds the tier suffix once", () => {
  assert.equal(targetName("tests/e2e/review-trials/area-a.test.ts", "MOVE-RELEASE"), "tests/e2e/review-trials/area-a.release.test.ts");
  assert.equal(targetName("packages/x/tests/y.test.mjs", "REWRITE-SYSTEM"), "packages/x/tests/y.system.test.mjs");
  assert.equal(targetName("packages/x/tests/y.release.test.mjs", "MOVE-RELEASE"), null);
  assert.equal(targetName("packages/x/tests/y.test.ts", "KEEP"), null);
});
