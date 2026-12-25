// covers: AREA-PLAN — takes waves from the master plan, so F-Platform lands before F-Deck
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assembleGoldPlan } from "../../src/views-export/gold-plans/assemble.js";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import { readTaskFiles } from "../../src/plan-quality/task-files.js";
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
  it("gives the page table with the menu to the wiring task, and to no other", () => {
    const draft = { stack: [{ name: "React", version: "19" }, { name: "Vite", version: "6" }] };
    const app = assembleGoldPlan(input({ draft })).tasks.find((task) => task.id === "FI-APP")!;
    expect(app.writeScope).toContain("src/App.tsx");
    expect(app.goal).toContain("src/App.tsx");
    expect(app.dependsOn).toContain("P0.1");
    expect(assembleGoldPlan(input()).tasks.find((task) => task.id === "FI-APP")!.writeScope).not.toContain("src/App.tsx");
  });

  it("gives the router files to the first setup alone, and wires the app after it", () => {
    const master = masterPlan();
    const files = ["package.json", "src/server.ts", "src/http/router.ts", "src/http/envelope.ts"];
    const phase0 = master.phase0.map((recipe) => (recipe.id === "P0.1" ? { ...recipe, writeScope: files, expectedOutputs: files } : recipe));
    const app = assembleGoldPlan(input({ masterPlan: { ...master, phase0 } })).tasks.find((task) => task.id === "FI-APP")!;
    expect(app.writeScope).toEqual(["e2e/**", "src/server.ts"]);
    expect(app.dependsOn).toContain("P0.1");
    expect(app.dependsOn).not.toContain("P0.2");
  });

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
    expect(completion.deps!.map((dep) => dep.id).sort()).toEqual(["P0.1", "deck-int", "platform-int"]);
    expect(completion.writeScope).toContain("e2e/**");
    expect(completion.writeScope).not.toContain("src/**");
    expect(completion.writeScope).toContain("src/server.ts");
    expect(completion.number).toBe(assembled.tasks.length);
  });

  it("renders Phase 0 from the recipes with steps and verification, and no scrub text", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gold-mp-"));
    dirs.push(dir);
    renderGoldPlanPack(dir, input());
    const md = readTaskFiles(dir);
    const p01 = md.slice(md.indexOf("## Task 001"), md.indexOf("## Task 002"));
    expect(p01).toContain("- [ ] Create the manifest.");
    expect(p01).toContain("- [ ] Add the runnable entry module src/server.ts.");
    expect(p01).toContain("Expected output exists: `package.json`");
    expect(p01).toContain("wave 0");
    expect(md).toContain("Task 002 Database schema skeleton");
    expect(md).toMatch(/Depends On: \[Task 001 \(P0\.1\)\]\(001-p0-1\.md\)/);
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
    const md = readTaskFiles(dir);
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
    expect(readTaskFiles(dir)).toContain("unresolved: ghost-task");
  });

  it("gives every wave with tasks its real task range and compiled tasks; only an empty wave is projected", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gold-mp-waves-"));
    dirs.push(dir);
    renderGoldPlanPack(dir, input());
    const md = fs.readFileSync(path.join(dir, "master-plan.md"), "utf8");
    expect(md.startsWith("# Master Plan\n")).toBe(true);

    const wave1 = md.slice(md.indexOf("## Wave 1 Compiled Tasks"), md.indexOf("## Wave 2 Compiled Tasks"));
    expect(wave1).toMatch(/^- Task \d{3} \(platform-store\) \[F-Platform\] \(Mid\): Open the SQLite store$/m);

    const wave2 = md.slice(md.indexOf("## Wave 2 Compiled Tasks"), md.indexOf("## Completion Wave Compiled Tasks"));
    expect(wave2).toMatch(/^- Task \d{3} \(deck-load\) \[F-Deck\] \(Mid\): Load the deck$/m);
    expect(md).not.toContain("projected");
    // The waves table gives each wave with tasks its real range.
    expect(md).toMatch(/^\| 2 \| F-Deck \| 2 \| Task \d{3}-\d{3} \|$/m);
    expect(md).toMatch(/^\| 1 \| F-Platform \| 2 \| Task \d{3}-\d{3} \|$/m);

    const completion = md.slice(md.indexOf("## Completion Wave Compiled Tasks"), md.indexOf("## Crew per wave"));
    expect(completion).toMatch(/^- Task \d{3} \(FI-APP\)/m);
  });

  it("renders a plan with no feature wave without failing, stating that Wave 1 is empty", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gold-mp-nowave-"));
    dirs.push(dir);
    const master = masterPlan();
    renderGoldPlanPack(dir, input({ featurePlans: [], masterPlan: { ...master, waves: [] } as unknown as MasterPlan }));
    const md = fs.readFileSync(path.join(dir, "master-plan.md"), "utf8");
    expect(md).toContain("# Master Plan");
    expect(md).toContain("## Wave 1 Compiled Tasks");
    expect(md).toContain("- None: no feature is scheduled in Wave 1.");
    expect(md).toContain("## Critical path");
  });
});
