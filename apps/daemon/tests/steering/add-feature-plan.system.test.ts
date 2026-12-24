// covers: AREA-STEER — B6: a feature added during a build gets a brief and real checks
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenProjectStateDbs, openProjectStateDb } from "@ef-harness/db";
import { tempDir } from "@ef-harness/test-kit";
import { collectAcceptancePlan } from "../../src/execution/acceptance-checks.js";
import { SteeringHandler } from "../../src/steering/steering-handler.js";
import { planAddedFeature } from "../../src/steering/plan-added-feature.js";
import { readFeatureJourneys } from "../../src/execution/journey-check.js";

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

  it("keeps every file of a feature that goes from the screen to the data", async () => {
    const { stateDb, fields } = project();
    const files = Array.from({ length: 10 }, (_, index) => `src/part-${String(index)}.ts`);
    await planAddedFeature({ db: stateDb, modelGateway: gateway({ brief: "b", files, checks: [{ file: files[0], export: "f", expected: 1 }] }), featureId: "f", taskId: "t", words: "due dates" });
    expect(fields().write_scope).toEqual(files);
    stateDb.close();
  });

  it("is planned against the code on the build's branch, never against settings or tests", async () => {
    const { stateDb } = project();
    const folder = tempDir("add-feature-code");
    const git = (...args: string[]) => spawnSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8", windowsHide: true });
    const write = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
      fs.writeFileSync(path.join(folder, file), text);
    };
    git("init", "-b", "main");
    git("commit", "--allow-empty", "-m", "start");
    git("checkout", "-q", "-b", "harness/integration");
    write("src/form.tsx", "export const Form = () => <button>Keep it</button>; // h\u00e9\n");
    write("src/zlist.ts", "export const list = 1;\n");
    write("src/form.test.ts", "HIDDEN_TEST\n");
    write(".env.local", "HIDDEN_ENV=1\n");
    git("add", "-A");
    git("commit", "-m", "app");
    git("checkout", "-q", "main");
    let asked = "";
    const listening = { adapterForRole: () => ({ completeJson: async (input: { messages: { text: string }[] }) => ((asked = input.messages[0]!.text), { parsed: {} }) }) } as never;
    expect(await planAddedFeature({ db: stateDb, modelGateway: listening, featureId: "f", taskId: "t", words: "a due date in the form", folder })).toBeNull();
    expect(asked).toContain("<button>Keep it</button>; // h\u00e9");
    expect(asked).toContain("export const list = 1;");
    expect(asked.indexOf("src/form.tsx")).toBeLessThan(asked.indexOf("src/zlist.ts"));
    expect(asked).not.toContain("HIDDEN");
    stateDb.close();
  });

  it("is used on the finished app, without making a task check of the steps", async () => {
    const { stateDb } = project();
    stateDb.writer
      .prepare("INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev) VALUES ('f', 'feature', 1, 'h', 'Notes', 'add a note', '{}', 'active', 'c', 1, 1)")
      .run([]);
    await planAddedFeature({
      db: stateDb,
      modelGateway: gateway({
        brief: "Add a note.",
        files: ["src/note.ts"],
        checks: [{ file: "src/note.ts", export: "note", expected: "n" }],
        journey: [{ do: "goto", path: "/" }, { do: "fill", target: "label=Note", value: "milk" }, { do: "click", target: "role=button[name=Add]" }, { do: "expectText", text: "milk" }],
      }),
      featureId: "f",
      taskId: "t",
      words: "add a note that is saved",
    });
    // The same rule as for planned features: it is saved, so it is looked at again after a reload.
    expect(readFeatureJourneys(stateDb)[0]!.steps.map((step) => step.do)).toEqual(["goto", "fill", "click", "expectText", "reload", "expectText"]);
    expect(collectAcceptancePlan({ stateDb, taskId: "t", featureId: "f", requirementIds: [], writeScope: ["src/note.ts"], taskType: "leaf" }).checks).toHaveLength(1);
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
