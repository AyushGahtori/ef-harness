// covers: AREA-PLAN — a task file asks for a test run only where a test is written
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { planAuthorWorld, renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import { swipeFixture } from "../task-author/fixture.js";

describe("the verification command", () => {
  it("runs exactly the task's test file, and no test run for a task without one", () => {
    const fixture = swipeFixture();
    const own = "tests/deck/deck-rules.test.ts";
    let given = "";
    const featurePlans = (fixture.featurePlans as { tasks: { id: string; writeScope: string[] }[] }[]).map((plan, index) => ({
      ...plan,
      tasks: plan.tasks.map((task, at) => {
        if (index > 0 || at > 0) return task;
        given = task.id;
        return { ...task, writeScope: [...task.writeScope, own] };
      }),
    }));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-test-command-"));
    try {
      renderGoldPlanPack(dir, { ...fixture, featurePlans: featurePlans as never });
      const docs = fs.readdirSync(path.join(dir, "tasks")).map((name) => fs.readFileSync(path.join(dir, "tasks", name), "utf8"));
      const mine = docs.find((text) => text.includes(`(${given})`))!;
      expect(mine).toContain(`node tests/ef-run.cjs ${own}\``);
      expect(mine).toContain(`(\`${own}\`)`);
      const others = docs.filter((text) => !/\.(?:test|spec)\./.test(text));
      expect(others.length).toBeGreaterThan(3);
      for (const text of others) expect(text).not.toContain("ef-run.cjs");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the Run line for an existing repository", () => {
  it.each([["npm run test", "- Run `npm run test`; it must pass."], [null, "- The checks above must pass."]] as const)("names its own test command (%s), never EF's runner", (testCommand, line) => {
    const fixture = swipeFixture();
    const own = "tests/deck/deck-rules.test.ts";
    const featurePlans = (fixture.featurePlans as { tasks: { writeScope: string[] }[] }[]).map((plan) => ({ ...plan, tasks: plan.tasks.map((task) => ({ ...task, writeScope: [...task.writeScope, own] })) }));
    const input = { ...fixture, featurePlans: featurePlans as never, testCommand };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-own-command-"));
    try {
      renderGoldPlanPack(dir, input);
      const docs = fs.readdirSync(path.join(dir, "tasks")).map((name) => fs.readFileSync(path.join(dir, "tasks", name), "utf8"));
      for (const text of docs) {
        expect(text).not.toContain("ef-run.cjs");
        expect(text).not.toContain("tsc --noEmit");
        expect(text).toContain(line);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    expect(planAuthorWorld(input).efRunner).toBe(false);
    expect(planAuthorWorld(fixture).efRunner).not.toBe(false);
  });
});

