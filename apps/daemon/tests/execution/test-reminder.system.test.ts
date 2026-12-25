// covers: AREA-EXEC — a worker that leaves its test file out is told once
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { testReminder } from "../../src/execution/test-reminder.js";
import { projectRunsVitest } from "../../src/pipeline/task-test-runner.js";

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

describe("whether a project's tasks get test files", () => {
  it("does for a new project, and for one that lists vitest", () => {
    const root = tempDir("test-runner");
    expect(projectRunsVitest(root, false)).toBe(true);
    fs.writeFileSync(path.join(root, "package.json"), '{"devDependencies":{}}');
    expect(projectRunsVitest(root, false)).toBe(false);
    fs.writeFileSync(path.join(root, "package.json"), '{"devDependencies":{"vitest":"^3.0.0"}}');
    expect(projectRunsVitest(root, false)).toBe(true);
    // Half built and nothing to read on its build branch: as before.
    expect(projectRunsVitest(tempDir("test-runner-built"), true)).toBe(false);
  });
});
