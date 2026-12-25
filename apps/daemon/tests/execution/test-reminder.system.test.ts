import { spawnSync } from "node:child_process";
import { TEST_RUNNER } from "@ef-harness/planner";
import { auditText } from "../../../../packages/integrator/src/merge-queue/audit.js";
// covers: AREA-EXEC — a worker that leaves its test file out is told once
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { TEST_RUNNER_SOURCE, testReminder } from "../../src/execution/test-reminder.js";

const scope = ["src/features/orders/rules.ts", "tests/orders/orders-rules.test.ts"];

describe("a missing test file", () => {
  it("is asked for when the worker changed code and wrote no test", () => {
    const root = tempDir("test-reminder");
    expect(testReminder(root, scope, ["src/features/orders/rules.ts"])).toContain("tests/orders/orders-rules.test.ts");
    expect(testReminder(root, scope, [])).toBeNull();
    fs.mkdirSync(path.join(root, "tests/orders"), { recursive: true });
    fs.writeFileSync(path.join(root, "tests/orders/orders-rules.test.ts"), "x");
    expect(testReminder(root, scope, ["src/features/orders/rules.ts"])).toBeNull();
  });

  it("is never asked of a task that owns none", () => {
    expect(testReminder(tempDir("test-reminder-none"), scope.slice(0, 1), scope.slice(0, 1))).toBeNull();
  });
});

describe("the runner the build puts into an app", () => {
  it("runs one test file with extensionless imports, and fails when the test does", () => {
    const dir = tempDir("test-runner-script");
    const put = (name: string, text: string): void => {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    };
    put(TEST_RUNNER, TEST_RUNNER_SOURCE);
    put("src/rules.ts", 'export { total } from "./sum";\n');
    put("src/sum.ts", "export const total = (a: number, b: number): number => a + b;\n");
    const check = (expected: number): string => `import { test } from "node:test";\nimport assert from "node:assert";\nimport { total } from "../src/rules";\ntest("adds", () => assert.equal(total(1, 1), ${String(expected)}));\n`;
    const run = (): number | null => spawnSync(process.execPath, [TEST_RUNNER, "tests/a.test.ts"], { cwd: dir }).status;
    put("tests/a.test.ts", check(2));
    expect(run()).toBe(0);
    put("tests/a.test.ts", check(3));
    expect(run()).not.toBe(0);
    expect(auditText(TEST_RUNNER, TEST_RUNNER_SOURCE)).toEqual([]);
  });
});
