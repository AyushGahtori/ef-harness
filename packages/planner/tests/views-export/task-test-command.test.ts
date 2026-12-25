// covers: AREA-PLAN — a task file asks for a test run only where a test is written
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { filesForTask } from "../../src/phase0/foundation-files.js";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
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
      expect(mine).toContain(`pnpm exec vitest run ${own}\``);
      expect(mine).toContain(`(\`${own}\`)`);
      const others = docs.filter((text) => !/\.(?:test|spec)\./.test(text));
      expect(others.length).toBeGreaterThan(3);
      for (const text of others) expect(text).not.toContain("vitest run");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs in a scaffolded app, which installs the runner", () => {
    expect(filesForTask("P0.1", "web_saas", "Node.js 22, React 18, SQLite 3")["package.json"]).toContain('"vitest"');
  });
});
