// covers: WP5 one file per task, WP6 honest master-plan.md, D3.1 reference files under 500 lines
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readTaskFiles } from "../../src/plan-quality/task-files.js";
import type { MasterPlan } from "../../src/master-plan/types.js";
import type { AssembledPlan } from "../../src/views-export/gold-plans/assemble.js";
import { taskFileName, taskSlug } from "../../src/views-export/gold-plans/render-implementation-tasks-md.js";
import { MAX_REFERENCE_LINES, renderApiReference, renderDataReference } from "../../src/views-export/gold-plans/render-reference-docs.js";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import type { GoldPlanInput } from "../../src/views-export/gold-plans/types.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const tempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-d3-"));
  dirs.push(dir);
  return dir;
};

const row = (id: string, goal: string, dependsOn: string[] = [], taskType = "leaf") => ({
  id,
  goal,
  level: "Mid",
  writeScope: [`src/features/${id}/**`],
  dependsOn,
  taskType,
  checks: [],
});

const plan = (featureId: string, tasks: ReturnType<typeof row>[], integration: ReturnType<typeof row>) => ({ featureId, tasks, integration });

function input(featurePlans: ReturnType<typeof plan>[], overrides: Partial<GoldPlanInput> = {}): GoldPlanInput {
  return { nodes: [], draft: {}, featurePlans: featurePlans as never, tasks: [], ...overrides };
}

const storePlan = (): ReturnType<typeof plan>[] => [
  plan(
    "F-Platform",
    [row("platform-store", "Open the SQLite store"), row("platform-cache", "Warm the cache", ["platform-store"])],
    row("platform-int", "Integrate platform", ["platform-store", "platform-cache"], "feature_integration"),
  ),
];

/** A minimal master plan: the renderer reads the waves, the completion wave and the allocation. */
function masterOf(overrides: Partial<{ waves: unknown[]; currency: string; totalUnits: bigint; paperworkUnits: bigint; buildUnits: bigint }>): MasterPlan {
  return {
    schema: "master-planner@1",
    features: [],
    phase0: [],
    waves: overrides.waves ?? [],
    completionWave: { id: "completion", kind: "completion", index: 9, dependsOn: [] },
    allocation: {
      currency: overrides.currency ?? "usd",
      totalUnits: overrides.totalUnits ?? 20_000_000n,
      paperworkUnits: overrides.paperworkUnits ?? 5_000_000n,
      buildUnits: overrides.buildUnits ?? 15_000_000n,
      envelopes: {},
      buckets: [],
    },
  } as unknown as MasterPlan;
}

describe("taskSlug and taskFileName", () => {
  it("uses [a-z0-9-] only, at most 50 characters, and never a Windows device name", () => {
    expect(taskSlug("P0.1")).toBe("p0-1");
    expect(taskSlug("Shared Auth/Session!")).toBe("shared-auth-session");
    expect(taskSlug("a".repeat(80)).length).toBeLessThanOrEqual(50);
    for (const reserved of ["CON", "prn", "aux", "nul", "COM1", "lpt9"]) {
      const slug = taskSlug(reserved);
      expect(slug).toMatch(/^[a-z0-9-]+$/);
      expect(slug).not.toMatch(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/);
    }
    expect(taskSlug("")).toBe("task");
  });

  it("zero-pads the number to the width of the task count", () => {
    expect(taskFileName(1, "platform-store", 3)).toBe("001-platform-store.md");
    expect(taskFileName(12, "x", 4)).toBe("0012-x.md");
  });
});

describe("one file per task (WP5)", () => {
  it("writes tasks/NNN-<slug>.md per task, the index links each one, and the dependency is a link", () => {
    const dir = tempDir();
    renderGoldPlanPack(dir, input(storePlan()));
    const files = fs.readdirSync(path.join(dir, "tasks")).sort();
    // Three feature tasks plus the completion task FI-APP.
    expect(files.length).toBe(4);
    for (const name of files) expect(name).toMatch(/^\d{3}-[a-z0-9-]+\.md$/);

    const index = fs.readFileSync(path.join(dir, "IMPLEMENTATION_TASKS.md"), "utf8");
    for (const name of files) expect(index).toContain(`](tasks/${name})`);
    expect(index).not.toContain("## Task 001");
    expect(index).toContain("## Shared Rules");

    const cache = files.map((name) => fs.readFileSync(path.join(dir, "tasks", name), "utf8")).find((body) => body.includes("(platform-cache)\n"));
    expect(cache).toBeDefined();
    const storeFile = files.find((name) => fs.readFileSync(path.join(dir, "tasks", name), "utf8").includes("(platform-store)\n"))!;
    expect(cache!).toMatch(new RegExp(`Depends On: \\[Task \\d{3} \\(platform-store\\)\\]\\(${storeFile.replace(/\./g, "\\.")}\\)`));
    expect(cache!).toContain("#### Goal");
    expect(cache!).toContain("Acceptance (definition of done)");
  });

  it("removes task files that an earlier render wrote and the plan no longer has, and keeps other files", () => {
    const dir = tempDir();
    renderGoldPlanPack(dir, input(storePlan()));
    fs.writeFileSync(path.join(dir, "tasks", "099-stale-task.md"), "old\n");
    fs.writeFileSync(path.join(dir, "tasks", "notes.md"), "keep me\n");
    renderGoldPlanPack(dir, input([plan("F-Platform", [row("platform-store", "Open the SQLite store")], row("platform-int", "Integrate platform", ["platform-store"], "feature_integration"))]));
    const names = fs.readdirSync(path.join(dir, "tasks")).sort();
    expect(names).not.toContain("099-stale-task.md");
    expect(names).toContain("notes.md");
    // Two feature tasks plus the completion task FI-APP.
    expect(names.filter((name) => /^\d{3}-/.test(name)).length).toBe(3);
  });

  it("readTaskFiles returns the per-task text in number order, and the old single file when no tasks folder exists", () => {
    const dir = tempDir();
    renderGoldPlanPack(dir, input(storePlan()));
    const text = readTaskFiles(dir);
    expect(text.indexOf("## Task 001")).toBeLessThan(text.indexOf("## Task 002"));
    expect(text).toContain("## Task 003");

    const legacy = tempDir();
    fs.writeFileSync(path.join(legacy, "IMPLEMENTATION_TASKS.md"), "## Task 001 Old layout\n");
    expect(readTaskFiles(legacy)).toBe("## Task 001 Old layout\n");
  });
});

describe("master-plan.md (WP6)", () => {
  it("reports a dependency cycle and finishes instead of hanging", () => {
    const dir = tempDir();
    renderGoldPlanPack(
      dir,
      input([
        plan(
          "F-Platform",
          [row("cyc-a", "Task A", ["cyc-b"]), row("cyc-b", "Task B", ["cyc-a"])],
          row("platform-int", "Integrate", ["cyc-a", "cyc-b"], "feature_integration"),
        ),
      ]),
    );
    const md = fs.readFileSync(path.join(dir, "master-plan.md"), "utf8");
    expect(md).toContain("- Dependency cycle: ");
    expect(md).toContain("## Critical path");
    expect(md).toMatch(/^1\. Task \d{3} \(/m);
  });

  it("prints money only for usd (micro-USD) and says not estimated for allowance units", () => {
    const usdDir = tempDir();
    renderGoldPlanPack(usdDir, input(storePlan(), { masterPlan: masterOf({}) }));
    expect(fs.readFileSync(path.join(usdDir, "master-plan.md"), "utf8")).toContain(
      "- Budget: $20.00 (paperwork $5.00, build $15.00).",
    );

    const allowanceDir = tempDir();
    renderGoldPlanPack(allowanceDir, input(storePlan(), { masterPlan: masterOf({ currency: "allowance_ppm", totalUnits: 5n }) }));
    expect(fs.readFileSync(path.join(allowanceDir, "master-plan.md"), "utf8")).toContain(
      "- Budget: not estimated (the allocation is in allowance_ppm units, not money).",
    );
  });

  it("projects an empty wave with its features, and gives a wave with tasks its real range", () => {
    const dir = tempDir();
    const waves = [
      { index: 1, kind: "feature", featureIds: ["F-Platform"], dependsOn: [], status: "planned", projected: null, leafTasks: [], weightTasks: 0 },
      { index: 2, kind: "feature", featureIds: ["F-Deck"], dependsOn: ["F-Platform"], status: "projected", projected: null, leafTasks: [], weightTasks: 0 },
    ];
    renderGoldPlanPack(dir, input(storePlan(), { masterPlan: masterOf({ waves }) }));
    const md = fs.readFileSync(path.join(dir, "master-plan.md"), "utf8");
    expect(md).toMatch(/^\| 2 \| F-Deck \| 0 \| projected \|$/m);
    expect(md).toContain("- Projected: F-Deck is scheduled here; no task is compiled for it yet.");
    expect(md).toMatch(/^\| 1 \| F-Platform \| 3 \| Task 001-003 \|$/m);
  });
});

/** A plan with the fields the reference renderers read, and nothing else. */
function referencePlan(contracts: unknown[], entities: unknown[] = []): AssembledPlan {
  return { narrative: [], contracts, entities, diagrams: [] } as unknown as AssembledPlan;
}

function contract(index: number, producer: string) {
  return {
    id: `contract:c${String(index)}`,
    route: `/api/r${String(index)}`,
    method: "GET",
    producer,
    consumers: ["F-Web"],
    schema: ["line 1", "line 2", "line 3", "line 4", "line 5", "line 6"].join("\n"),
  };
}

describe("reference docs split under the line limit (D3.1)", () => {
  it("keeps a small API reference as one file", () => {
    const files = renderApiReference(referencePlan([contract(0, "F-Auth"), contract(1, "F-Auth")]));
    expect(files.map((file) => file.path)).toEqual(["docs/api.md"]);
    expect(files[0]!.body).toContain("Producer: F-Auth\n\nConsumers: F-Web\n\nRoute: `GET /api/r0`");
  });

  it("splits a large API reference into an index and parts, each part under the limit, with every contract kept", () => {
    const contracts = Array.from({ length: 150 }, (_, index) => contract(index, "F-Big"));
    const files = renderApiReference(referencePlan(contracts));
    expect(files.length).toBeGreaterThan(2);
    expect(files[0]!.path).toBe("docs/api.md");
    expect(files[0]!.body).toContain("## Parts");
    for (const file of files) expect(file.body.split("\n").length).toBeLessThanOrEqual(MAX_REFERENCE_LINES);
    const parts = files.slice(1).map((file) => file.body).join("\n");
    expect(parts.split("### GET ").length - 1).toBe(150);
    for (const file of files.slice(1)) expect(files[0]!.body).toContain(`](api/${path.basename(file.path)})`);
  });

  it("writes the data reference with the DDL link and each entity under its owner", () => {
    const entities = [
      {
        table: "widgets",
        owner: "F-Core",
        columns: [{ name: "id", type: "TEXT", nullable: false, unique: true }],
        indexes: [],
        uniqueTogether: [],
      },
    ];
    const files = renderDataReference(referencePlan([], entities));
    expect(files.map((file) => file.path)).toEqual(["docs/data-model.md"]);
    expect(files[0]!.body).toContain("Executable DDL: [schema.sql](../schema.sql).");
    expect(files[0]!.body).toContain("## Owner F-Core");
    expect(files[0]!.body).toContain("### widgets");
    expect(files[0]!.body).toContain("| id | TEXT | no | unique |");
  });
});
