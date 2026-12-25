// covers: AREA-PLAN — the plan files say what each task delivers and which tasks build what was asked for
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseProductPlan, renderProductMd, unbuiltTitles, type ProductPlanRecord } from "../../src/product-plan/index.js";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import type { GoldPlanInput } from "../../src/views-export/gold-plans/types.js";
import { bakeryPlan } from "../product-plan/bakery.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const todoPlan = {
  problem: "Things get forgotten.",
  success: "A task is added and ticked off.",
  actors: [{ name: "person", wants: "to keep a list", signs_in: false }],
  capabilities: [
    { id: "CAP-add-task", title: "Add a task", actor: "person", story: "A person can add a task.", priority: "must", basis: ["proposed"], acceptance: [{ given: "", when: "a title is typed", then: "the task is listed" }] },
    { id: "CAP-tick-task", title: "Tick a task off", actor: "person", story: "A person can tick off a task.", priority: "must", basis: ["proposed"], acceptance: [{ given: "a task", when: "it is ticked", then: "it shows as done" }] },
  ],
  rules: [{ id: "RULE-title", text: "A task needs a title", basis: ["proposed"] }],
};

const SHAPES = [
  { name: "to-do", raw: todoPlan, built: "CAP-add-task", builtTitle: "Add a task", left: "Tick a task off" },
  { name: "bakery", raw: bakeryPlan(), built: "CAP-see-products", builtTitle: "See breads and cakes", left: "Order for pickup" },
];

function render(raw: unknown, delivers: readonly string[] | undefined, reviewNote?: string): { index: string; task: string } {
  const row = (id: string, taskType: string, more: Record<string, unknown> = {}) => ({ id, goal: `Build ${id}`, level: "Mid", writeScope: [`src/${id}.ts`], dependsOn: [], taskType, checks: [], ...more });
  const input: GoldPlanInput = {
    nodes: [],
    draft: {},
    tasks: [],
    product: { plan: parseProductPlan(raw)!, problems: [], sources: {} } satisfies ProductPlanRecord,
    featurePlans: [
      {
        featureId: "F-App",
        tasks: [row("first", "leaf", { ...(delivers ? { delivers } : {}), ...(reviewNote ? { reviewNote } : {}) })],
        integration: row("app-integration", "feature_integration", { dependsOn: ["first"] }),
        ...(delivers ? { proves: [`${delivers[0]!}#1`] } : {}),
        journey: [{ do: "fill", target: "label=Title", value: "Milk" }, { do: "click", target: "role=button[name=Add]" }, { do: "expectText", text: "Milk" }],
      },
    ],
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-delivers-"));
  dirs.push(dir);
  renderGoldPlanPack(dir, input);
  const tasks = fs.readdirSync(path.join(dir, "tasks")).find((name) => name.includes("first"))!;
  return { index: fs.readFileSync(path.join(dir, "IMPLEMENTATION_TASKS.md"), "utf8"), task: fs.readFileSync(path.join(dir, "tasks", tasks), "utf8") };
}

describe("a task whose check was given up", () => {
  it("says so on its task file", () => {
    expect(render(bakeryPlan(), undefined, "Only the export is checked.").task).toContain("- Review note: Only the export is checked.\n");
  });
});

describe.each(SHAPES)("what no task builds: $name", (shape) => {
  const plan = parseProductPlan(shape.raw)!;
  const product = (unbuilt: string[]) => renderProductMd({ plan, problems: [], sources: {}, unbuilt });

  it("stands in PRODUCT.md under what is still open, in plain words", () => {
    const open = unbuiltTitles(plan, [{ tasks: [{ delivers: [shape.built] }], integration: {} }]);
    expect(open).toContain(shape.left);
    expect(open).not.toContain(shape.builtTitle);
    const md = product(open);
    expect(md).toContain("## Still open in this plan");
    expect(md).toContain(`- No task builds this yet: ${shape.left}.\n`);
  });

  it("says nothing for a plan from before this change", () => {
    expect(unbuiltTitles(plan, [{ tasks: [{}], integration: {} }])).toEqual([]);
    expect(product([])).not.toContain("Still open in this plan");
  });
});

describe.each(SHAPES)("what was asked for and which tasks build it: $name", (shape) => {
  it("names the delivered titles on the task and lists every capability and rule in the index", () => {
    const { index, task } = render(shape.raw, [shape.built]);
    expect(task).toContain(`- Delivers: ${shape.builtTitle}\n`);
    expect(index).toContain("## What you asked for and which tasks build it");
    const rows = index.split("\n").filter((line) => line.startsWith("| "));
    expect(rows.find((line) => line.startsWith(`| ${shape.builtTitle} |`))).toMatch(/\[\d{3}\]\(tasks\/\d{3}-first\.md\)/);
    expect(rows.find((line) => line.startsWith(`| ${shape.left} |`))).toContain("no task yet (open point)");
    expect(index.split("## What you asked for")[1]!.split("\n## ")[0]).not.toMatch(/CAP-|RULE-/);
  });

  it("renders a plan from before this change as it did", () => {
    const { index, task } = render(shape.raw, undefined);
    expect(task).not.toContain("Delivers:");
    expect(index).not.toContain("What you asked for");
  });
});

describe("a rule that forbids something", () => {
  it("is not listed as a point no task builds yet", () => {
    const raw = { ...todoPlan, rules: [...todoPlan.rules, { id: "RULE-free", text: "Nothing is paid in the app.", holds_by: "leaving_out", basis: ["proposed"] }] };
    const rows = render(raw, ["CAP-add-task"]).index.split("\n");
    expect(rows.find((line) => line.startsWith("| Nothing is paid in the app. |"))).toContain("nothing to build: it holds because this is left out");
    expect(rows.find((line) => line.startsWith("| A task needs a title |"))).toContain("no task yet (open point)");
  });
});
