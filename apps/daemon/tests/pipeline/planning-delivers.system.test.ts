// covers: AREA-PLAN — a feature plan says what each task delivers: asked for again when left out, never a failed plan
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { deterministicFeaturePlan, deterministicOracle, parseProductPlan, type PlannerOracleModel } from "@ef-harness/planner";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("planning-delivers");
const dirs: string[] = [];
afterEach(() => {
  closeOpenProjectStateDbs();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const capability = (id: string, title: string, actor: string) => ({
  id,
  title,
  actor,
  story: `A ${actor} can use: ${title}.`,
  priority: "must",
  basis: ["proposed"],
  acceptance: [{ given: "", when: "it is used", then: "it works" }],
});

/** The to-do shape and the bakery shape: one feature, its capabilities and a rule. */
const SHAPES = [
  { name: "to-do", things: [["CAP-add-task", "Add a task"], ["CAP-tick-task", "Tick a task off"]], rule: ["RULE-title", "A task needs a title"] },
  { name: "bakery", things: [["CAP-browse-products", "See breads and cakes"], ["CAP-manage-products", "Keep the product list up to date"]], rule: ["RULE-euros", "Prices are in euros"] },
] as const;

async function plan(shape: (typeof SHAPES)[number], answersDeliversFrom: number, withGroundwork = false) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-delivers-"));
  dirs.push(rootDir);
  const logs: { event: string; fields: Record<string, unknown> }[] = [];
  const said: string[] = [];
  const { stateDb, projectId } = stateDbPool.open();
  const planning = new PlanningStage({
    stateDb,
    workspaceDir: path.join(rootDir, "workspace"),
    now: () => 1_700_000_000_000,
    onLog: (_level, event, fields) => logs.push({ event, fields }),
  });
  const asked: string[] = [];
  const model = {
    complete: async (request: { role: string; input: unknown }) => {
      if (request.role !== "feature-planner@1") return deterministicOracle(request.input as never);
      asked.push(JSON.stringify(request.input));
      const input = request.input as { architectureContext: { product: { items: { id: string }[] } } };
      const answer = JSON.parse(
        JSON.stringify(deterministicFeaturePlan(request.input as never)).replace(/"(write_scope|files)":\[[^\]]*\]/g, (match) => match.replace(/LEAFGROUP-/g, "leaf-")),
      ) as { tasks: Record<string, unknown>[] };
      if (asked.length >= answersDeliversFrom) answer.tasks[0]!["delivers"] = input.architectureContext.product.items.map((item) => item.id);
      if (withGroundwork) {
        const first = answer.tasks[0]!;
        const copy = JSON.parse(JSON.stringify(first).replaceAll(String(first["id"]), `${String(first["id"])}-store`).replaceAll("src/app/", "src/app/store/")) as Record<string, unknown>;
        delete copy["delivers"];
        answer.tasks.push(copy);
        for (const check of copy["checks"] as { id: string }[]) check.id = `${check.id}-store`;
        (answer as unknown as { feature_integration: { depends_on: unknown[] } }).feature_integration.depends_on.push(copy["id"]);
      }
      return answer;
    },
  } as unknown as PlannerOracleModel;
  const items = [...shape.things, shape.rule];
  const completed: { delivers: readonly string[] }[] = [];
  let tasks = 0;
  const result = await planning.run({
    projectId,
    projectKind: "mobile_web",
    features: [{ id: "F-App", slug: "app", title: "App", dependsOn: [], verticalSlice: true, surface: "web", writePaths: ["src/app/store.ts"] }],
    requirements: items.map(([id, title]) => ({ id, featureId: "F-App", title, ears: `${title}.`, oracleSketch: title, touches: ["interactive_ui"], kind: "ui" as const, entryPoint: "role=main", files: ["src/app/a.ts"] })),
    product: {
      plan: parseProductPlan({
        problem: "p",
        success: "s",
        actors: [{ name: "person", wants: "to use it", signs_in: false }],
        capabilities: shape.things.map(([id, title]) => capability(id, title, "person")),
        rules: [{ id: shape.rule[0], text: shape.rule[1], basis: ["proposed"] }],
      })!,
      ownerBrief: "words",
    },
    skipTaskAuthor: true,
    parallelism: { hardwareSlots: 1, providerSlots: 1 },
    featureModel: model,
    onFeatureCompleted: (_id, value) => {
      tasks = value.featurePlan.tasks.length;
      completed.push({ delivers: value.featurePlan.tasks.flatMap((task) => task.delivers ?? []) });
    },
  });
  for (const line of logs) if (line.event === "planning.feature.delivers_open") said.push(...(line.fields["missing"] as string[]));
  return { result, asked, tasks, completed, open: said, items: items.map(([id]) => id), titles: items.map(([, title]) => title) };
}

describe.each(SHAPES)("delivers, asked of the feature planner: $name", (shape) => {
  it("asks once more when it is left out, naming what is missing", async () => {
    const run = await plan(shape, 2);
    expect(run.result.ok).toBe(true);
    expect(run.asked).toHaveLength(2);
    for (const id of run.items) expect(run.asked[1]).toContain(`Nothing delivers`);
    for (const id of run.items) expect(run.asked[1]).toContain(id);
    expect(run.asked[1]).toContain("groundwork task names the capability");
    expect(run.completed[0]!.delivers).toEqual(run.items);
    expect(run.open).toEqual([]);
  }, 100_000);

  it("does not ask only because a groundwork task names nothing", async () => {
    const run = await plan(shape, 1, true);
    expect(run.tasks).toBeGreaterThan(1);
    expect(run.asked).toHaveLength(1);
  }, 100_000);

  it("keeps the plan when the repair leaves it out too, and names what no task delivers", async () => {
    const run = await plan(shape, 99);
    expect(run.result.ok).toBe(true);
    expect(run.completed).toHaveLength(1);
    expect(run.open).toEqual(run.titles);
  }, 100_000);
});
