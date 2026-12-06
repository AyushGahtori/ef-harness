import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assembleGoldPlan } from "../../src/views-export/gold-plans/assemble.js";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import type { GoldPlanInput } from "../../src/views-export/gold-plans/types.js";
import type { MasterPlan } from "../../src/master-plan/types.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const row = (id: string, goal: string, dependsOn: string[] = [], taskType = "leaf") => ({
  id,
  goal,
  level: "Mid",
  writeScope: [`src/features/${id}/**`],
  dependsOn,
  taskType,
  checks: [],
});

function plan(featureId: string, tasks: ReturnType<typeof row>[], integration: ReturnType<typeof row>) {
  return { featureId, tasks, integration };
}

/** F-Deck depends on F-Platform; the alphabetical order (F-Deck first) must not decide the wave. */
function masterPlan(): MasterPlan {
  return {
    schema: "master-planner@1",
    features: [
      { id: "F-Deck", title: "Swipe deck", dependsOn: ["F-Platform"] },
      { id: "F-Platform", title: "Platform store and envelope", dependsOn: [] },
    ],
    waves: [
      { index: 1, kind: "feature", featureIds: ["F-Platform"], dependsOn: [] },
      { index: 2, kind: "feature", featureIds: ["F-Deck"], dependsOn: ["F-Platform"] },
    ],
    completionWave: { id: "completion", kind: "completion", index: 3, dependsOn: [] },
    allocation: { currency: "usd", totalUnits: 100n, paperworkUnits: 20n, buildUnits: 80n, envelopes: {}, buckets: [] },
    phase0: [
      {
        id: "P0.1",
        title: "Project scaffold",
        stage: "serial",
        dependsOn: [],
        level: "Junior",
        writeScope: ["package.json", "src/server.ts"],
        steps: ["Create the manifest.", "Add the runnable entry module src/server.ts."],
        expectedOutputs: ["package.json", "src/server.ts"],
        refs: [],
      },
      {
        id: "P0.2",
        title: "Database schema skeleton",
        stage: "parallel",
        dependsOn: ["P0.1"],
        level: "Mid",
        writeScope: ["db/schema.sql"],
        steps: ["Write the skeleton schema.", "Add the migration harness."],
        expectedOutputs: ["db/schema.sql"],
        refs: [],
      },
    ],
  } as unknown as MasterPlan;
}

function input(overrides: Partial<GoldPlanInput> = {}): GoldPlanInput {
  return {
    nodes: [],
    draft: {},
    featurePlans: [
      plan("F-Deck", [row("deck-load", "Load the deck", ["platform-store"])], row("deck-int", "Integrate deck", ["deck-load"], "feature_integration")),
      plan(
        "F-Platform",
        [row("platform-store", "Open the SQLite store")],
        row("platform-int", "Integrate platform", ["platform-store"], "feature_integration"),
      ),
    ],
    tasks: [],
    masterPlan: masterPlan(),
    ...overrides,
  };
}

describe("gold plan with a master plan", () => {
  it("takes waves from the master plan, so F-Platform lands before F-Deck", () => {
    const assembled = assembleGoldPlan(input());
    const byId = new Map(assembled.tasks.map((task) => [task.id, task]));
    expect(byId.get("platform-store")!.wave).toBe(1);
    expect(byId.get("deck-load")!.wave).toBe(2);
    expect(byId.get("platform-store")!.number!).toBeLessThan(byId.get("deck-load")!.number!);
    expect(byId.get("P0.1")!.wave).toBe(0);
    expect(byId.get("FI-APP")!.wave).toBe(3);
  });

  it("numbers after sorting: every Depends On number is lower than the task's own, none unresolved", () => {
    const assembled = assembleGoldPlan(input());
    expect(assembled.unresolved).toEqual([]);
    for (const task of assembled.tasks) {
      for (const dep of task.deps ?? []) {
        expect(dep.number, `${task.id} -> ${dep.id}`).not.toBeNull();
        expect(dep.number!).toBeLessThan(task.number!);
      }
    }
    // leaf -> wiring -> integration inside a wave
    const order = assembled.tasks.map((task) => task.id);
    expect(order.indexOf("platform-store")).toBeLessThan(order.indexOf("platform-int"));
  });

  it("the completion task depends on every feature integration by number and never owns src/**", () => {
    const assembled = assembleGoldPlan(input());
    const completion = assembled.tasks.find((task) => task.id === "FI-APP")!;
    expect(completion.deps!.map((dep) => dep.id).sort()).toEqual(["deck-int", "platform-int"]);
    expect(completion.writeScope).toContain("e2e/**");
    expect(completion.writeScope).not.toContain("src/**");
    expect(completion.writeScope).toContain("src/server.ts");
    expect(completion.number).toBe(assembled.tasks.length);
  });

  it("renders Phase 0 from the recipes with steps and verification, and no scrub text", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gold-mp-"));
    dirs.push(dir);
    renderGoldPlanPack(dir, input());
    const md = fs.readFileSync(path.join(dir, "IMPLEMENTATION_TASKS.md"), "utf8");
    const p01 = md.slice(md.indexOf("## Task 001"), md.indexOf("## Task 002"));
    expect(p01).toContain("- [ ] Create the manifest.");
    expect(p01).toContain("- [ ] Add the runnable entry module src/server.ts.");
    expect(p01).toContain("Expected output exists: `package.json`");
    expect(p01).toContain("wave 0");
    expect(md).toContain("Task 002 Database schema skeleton");
    expect(md).toMatch(/Depends On: Task 001 \(P0\.1\)/);
    expect(md).not.toContain("the target app foundation");
    expect(md).not.toContain("unresolved:");
  });

  it("keeps a target-app task titled 'Task 048' intact", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gold-048-"));
    dirs.push(dir);
    renderGoldPlanPack(
      dir,
      input({
        featurePlans: [
          plan("F-Platform", [row("platform-store", "Task 048 backfill job")], row("platform-int", "Integrate", ["platform-store"], "feature_integration")),
        ],
      }),
    );
    const md = fs.readFileSync(path.join(dir, "IMPLEMENTATION_TASKS.md"), "utf8");
    expect(md).toMatch(/^## Task \d{3} Task 048 backfill job$/m);
  });

  it("marks an unknown dependency as unresolved instead of hiding it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gold-unres-"));
    dirs.push(dir);
    const bad = input({
      featurePlans: [plan("F-Platform", [row("platform-store", "Open", ["ghost-task"])], row("platform-int", "Integrate", ["platform-store"], "feature_integration"))],
    });
    expect(assembleGoldPlan(bad).unresolved).toEqual([{ task: "platform-store", dependency: "ghost-task" }]);
    renderGoldPlanPack(dir, bad);
    expect(fs.readFileSync(path.join(dir, "IMPLEMENTATION_TASKS.md"), "utf8")).toContain("unresolved: ghost-task");
  });
});
