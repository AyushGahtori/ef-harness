// covers: AREA-STEER — B6: a feature added during a build gets a brief and real checks
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenProjectStateDbs, openProjectStateDb } from "@ef-harness/db";
import { tempDir } from "@ef-harness/test-kit";
import { collectAcceptancePlan } from "../../src/execution/acceptance-checks.js";
import { SteeringHandler } from "../../src/steering/steering-handler.js";
import { planAddedFeature } from "../../src/steering/plan-added-feature.js";

afterEach(() => closeOpenProjectStateDbs());

function project() {
  const stateDb = openProjectStateDb({ rootDir: tempDir("add-feature"), projectId: "p" });
  stateDb.writer.prepare("INSERT INTO change_sets(id, rev, origin, author, created_at, summary) VALUES ('c', 1, 'chat', 'steering', 1, 's')").run([]);
  stateDb.writer
    .prepare("INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev) VALUES ('t', 'task', 1, 'h', 'x', 'x', '{}', 'active', 'c', 1, 1)")
    .run([]);
  const fields = () => JSON.parse(String((stateDb.writer.prepare("SELECT fields FROM nodes WHERE id = 't'").get([]) as { fields: string }).fields)) as Record<string, unknown>;
  return { stateDb, fields };
}

const gateway = (answer: unknown) => ({ adapterForRole: () => ({ completeJson: async () => ({ parsed: answer }) }) }) as never;

describe("a feature added during a build", () => {
  it("has a brief, its files and a check the build runs", async () => {
    const { stateDb, fields } = project();
    const plan = await planAddedFeature({
      db: stateDb,
      modelGateway: gateway({ title: "Due dates", brief: "Show the date in the title.", files: ["src/title.ts", "../escape.ts"], checks: [{ file: "src/title.ts", export: "title", input: ["a", "2026-01-01"], expected: "a (2026-01-01)", assertion: "shows the date" }] }),
      featureId: "f",
      taskId: "t",
      words: "include the date in the title",
    });
    expect(plan).toEqual({ checks: 1, files: ["src/title.ts"] });
    expect(fields()).toMatchObject({ write_scope: ["src/title.ts"] });
    expect(fields()).not.toHaveProperty("surface");
    expect(String(fields().compiled_brief_text)).toContain("include the date in the title");
    const acceptance = collectAcceptancePlan({ stateDb, taskId: "t", featureId: "f", requirementIds: [], writeScope: ["src/title.ts"], taskType: "leaf" });
    expect(acceptance.checks).toHaveLength(1);
    stateDb.close();
  });

  it("can carry a change asked for before it starts (B5)", () => {
    const { stateDb, fields } = project();
    stateDb.writer.prepare("INSERT INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev) VALUES ('t', 'f', 'READY', 'L1', 1, 0, 1)").run([]);
    const handler = new SteeringHandler({ projectRuntime: {} as never, modelGateway: {} as never, buildCoordinator: {} as never });
    const apply = (handler as unknown as { applyTaskChange: (db: unknown, task: string, words: string) => string }).applyTaskChange.bind(handler);
    expect(apply(stateDb, "t", "make it blue")).toBe("edited");
    expect(fields()).toEqual({ user_changes: ["make it blue"] });
    stateDb.close();
  });

  it("is left as it was when no usable plan comes back", async () => {
    const { stateDb, fields } = project();
    expect(await planAddedFeature({ db: stateDb, modelGateway: gateway({ files: ["src/a.ts"] }), featureId: "f", taskId: "t", words: "w" })).toBeNull();
    expect(fields()).toEqual({});
    stateDb.close();
  });
});
