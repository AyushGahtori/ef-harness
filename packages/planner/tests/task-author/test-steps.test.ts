// covers: AREA-PLAN — a task's test step points at its test file, never at a source file
import { describe, expect, it } from "vitest";
import { buildTaskContextPacket, correctTestSteps, deterministicTaskDetail, TASK_AUTHOR_SCHEMA_GUIDE, type TaskDetail } from "../../src/task-author/index.js";
import { planAuthorWorld } from "../../src/views-export/gold-plans/index.js";
import { swipeFixture } from "./fixture.js";

const source = "src/features/orders/status-rules.ts";
const test = "tests/orders/orders-rules.test.ts";
const step = (title: string, file = source, detail = "Do it.") => ({ title, file, detail });
const detail = (...steps: ReturnType<typeof step>[]) => ({ scope_steps: steps }) as unknown as TaskDetail;
const files = (value: TaskDetail) => value.scope_steps.map((item) => item.file);
const five = [step("Define the statuses"), step("Write the rule"), step("Refuse a bad move"), step("Export the rule"), step("Run the task checks locally", source, "Run the task's own tests.")];

describe("test steps", () => {
  it("move to the task's test file", () => {
    const out = correctTestSteps(detail(...five, step("Cover the paths in one test file", source, "One test per edge case.")), [source, test]);
    expect(files(out)).toEqual([source, source, source, source, source, test]);
  });

  it("are added when the model named none", () => {
    const out = correctTestSteps(detail(...five), [source, test]);
    expect(out.scope_steps.at(-1)!.file).toBe(test);
    expect(out.scope_steps).toHaveLength(6);
  });

  it("are dropped for a task that has no test file, while enough steps stay", () => {
    const out = correctTestSteps(detail(...five, step("Write unit tests", "tests/orders/x.test.ts")), [source]);
    expect(files(out)).toEqual([source, source, source, source, source]);
  });

  it("the model is told where tests go", () => {
    expect(TASK_AUTHOR_SCHEMA_GUIDE).toContain("Tests are written only in");
    expect(TASK_AUTHOR_SCHEMA_GUIDE).toContain('openDatabase(":memory:")');
  });
});

describe("a setup task that owns folders only", () => {
  it("has its steps inside one of them", () => {
    const world = planAuthorWorld(swipeFixture());
    const packet = buildTaskContextPacket(world, world.tasks[0]!.id);
    const setup = { ...packet, task: { ...packet.task, task: { ...packet.task.task, files: [], writeScope: ["src/auth/**", "src/http/**"], expectedOutputs: [], seedSteps: ["Add session checks."] } } };
    for (const item of deterministicTaskDetail(setup).scope_steps) expect(item.file).toMatch(/^src\/auth\//);
  });
});

describe("the test step of a task with a table", () => {
  it("opens a database of its own in memory", () => {
    const world = planAuthorWorld(swipeFixture());
    const packet = world.tasks.map((task) => buildTaskContextPacket(world, task.id)).find((one) => one.task.entities.length > 0)!;
    const tested = { ...packet, task: { ...packet.task, task: { ...packet.task.task, writeScope: [...packet.task.task.writeScope, "tests/deck/a.test.ts"], seedSteps: [] } } };
    const step = deterministicTaskDetail(tested).scope_steps.find((item) => item.file === "tests/deck/a.test.ts")!;
    expect(step.detail).toContain('openDatabase(":memory:")');
  });
});

describe("a repository with its own tests", () => {
  it("keeps the step that writes tests beside the code", () => {
    const steps = ["Add rounding", "Export it", "Use it", "Handle zero", "Handle negatives"].map((title) => ({ title, file: "src/lib/price.ts", detail: title }));
    const detail = { scope_steps: [...steps, { title: "Write unit tests for rounding", file: "src/lib/price.test.ts", detail: "Cover rounding." }] } as unknown as TaskDetail;
    expect(correctTestSteps(detail, ["src/lib/price.ts", "src/lib/price.test.ts"], false).scope_steps).toHaveLength(6);
  });
});
