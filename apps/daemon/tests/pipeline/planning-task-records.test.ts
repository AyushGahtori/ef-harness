// covers: AREA-PLAN — tasks and dependencies added after the feature planner saved its plan reach the records a build reads
import { describe, expect, it } from "vitest";
import { bindKnowledgeGraph, openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import { FeaturePlanDatabase, type FeaturePlanDocument, type PlannedTask } from "@ef-harness/planner";
import { tempDir } from "@ef-harness/test-kit";
import { plansOfDesign, recordPlannedTasks } from "../../src/pipeline/planning-task-records.js";

function task(id: string, dependsOn: readonly string[] = []): PlannedTask {
  return {
    id,
    goal: `Build ${id}`,
    level: "Junior",
    writeScope: [`src/${id}.ts`],
    files: [`src/${id}.ts`],
    touches: [],
    requirementIds: ["REQ-NOT-RECORDED"],
    dependsOn: [...dependsOn],
    behaviors: [`${id} works`],
    taskType: "leaf",
    contractIds: [],
    entityIds: [],
    checks: [],
  };
}

function plan(tasks: readonly PlannedTask[], integrationDependsOn: readonly string[]): FeaturePlanDocument {
  return {
    featureId: "F-Shell",
    tasks,
    integration: { ...task("shell-integration", integrationDependsOn), taskType: "feature_integration" },
    journeyCheck: { id: "J-shell", kind: "api", requirementIds: [], visibility: "visible", entryPoint: "GET /", example: { input: "", expected: "200", assertion: "" } },
  } as unknown as FeaturePlanDocument;
}

function seeded(): { state: ProjectStateDb; records: FeaturePlanDatabase } {
  const state = openProjectStateDb({ rootDir: tempDir("task-records"), projectId: "proj-task-records" });
  bindKnowledgeGraph(state).commitChangeSet({
    origin: "planner",
    author: "seed",
    summary: "feature",
    nodes: [{ op: "create", id: "F-Shell", kind: "feature", title: "Shell", text: "Shell", status: "active", fields: {} }],
    edges: [],
  });
  return { state, records: FeaturePlanDatabase.fromState(state) };
}

const rows = (state: ProjectStateDb, sql: string): string[] => (state.writer.all(sql) as readonly { value: string }[]).map((row) => row.value).sort();
const buildable = (state: ProjectStateDb): string[] =>
  rows(state, "SELECT tr.task AS value FROM task_runtime tr JOIN nodes n ON n.id = tr.task WHERE n.kind = 'task' AND n.status = 'active'");
const order = (state: ProjectStateDb): string[] =>
  rows(state, "SELECT src || ' after ' || dst AS value FROM edges WHERE type = 'depends_on' AND valid_to_rev IS NULL");

describe("recordPlannedTasks", () => {
  it("records a task and dependencies added after the first save, and nothing twice", () => {
    const { state, records } = seeded();
    try {
      recordPlannedTasks(state, records, [plan([task("shell-nav")], ["shell-nav"])], []);
      expect(buildable(state)).toEqual(["shell-integration", "shell-nav"]);

      // A repair adds a page: the wiring task and the integration task now wait for it.
      const repaired = [plan([task("shell-nav", ["list-page"]), task("list-page")], ["shell-nav", "list-page"])];
      const second = recordPlannedTasks(state, records, repaired, []);
      expect(second).toEqual({ added: ["list-page"], dependencies: 2, replaced: [] });
      expect(buildable(state)).toEqual(["list-page", "shell-integration", "shell-nav"]);
      expect(order(state)).toEqual(["shell-integration after list-page", "shell-integration after shell-nav", "shell-nav after list-page"]);

      expect(recordPlannedTasks(state, records, repaired, [])).toEqual({ added: [], dependencies: 0, replaced: [] });
    } finally {
      state.close();
    }
  });

  it("drops the old record of a task that was given a new id, so it is not built twice", () => {
    const { state, records } = seeded();
    try {
      recordPlannedTasks(state, records, [plan([task("shell-leaf-1")], ["shell-leaf-1"])], []);

      const renamed = [plan([task("shell-nav")], ["shell-nav"])];
      const result = recordPlannedTasks(state, records, renamed, [{ from: "shell-leaf-1", to: "shell-nav" }]);
      expect(result.replaced).toEqual(["shell-leaf-1"]);
      expect(buildable(state)).toEqual(["shell-integration", "shell-nav"]);
      expect(order(state)).toEqual(["shell-integration after shell-nav"]);
    } finally {
      state.close();
    }
  });

  it("takes the tasks and checks of a feature the new design dropped out of the plan, unless its work was started", () => {
    const { state, records } = seeded();
    const active = (): string[] => rows(state, "SELECT id AS value FROM nodes WHERE status = 'active' AND kind IN ('task', 'check')");
    try {
      recordPlannedTasks(state, records, [plan([task("shell-nav")], ["shell-nav"])], []);
      expect(active()).toEqual(["J-shell", "shell-integration", "shell-nav"]);
      const graph = bindKnowledgeGraph(state);
      const node = graph.getNode("F-Shell")!;
      const drop = { op: "update" as const, id: node.id, class: "compatible" as const, title: node.title, text: node.text, fields: node.fields, status: "superseded" as const };
      graph.commitChangeSet({ origin: "planner", author: "seed", summary: "dropped", nodes: [drop], edges: [] });
      // Its plan file can still lie in the folder, for example after a restore.
      expect(plansOfDesign(state, [{ featureId: "F-Shell" }, { featureId: "F-New" }])).toEqual([{ featureId: "F-New" }]);

      state.writer.run("UPDATE task_runtime SET state = 'ACCEPTED' WHERE task = 'shell-nav'");
      expect(recordPlannedTasks(state, records, [], []).replaced).toEqual(["shell-integration"]);
      state.writer.run("UPDATE task_runtime SET state = 'READY' WHERE task = 'shell-nav'");
      expect([...recordPlannedTasks(state, records, [], []).replaced].sort()).toEqual(["J-shell", "shell-nav"]);
      expect(active()).toEqual([]);
    } finally {
      state.close();
    }
  });

  it("takes out the design's copy of a requirement the plan no longer has", () => {
    const { state, records } = seeded();
    try {
      const item = (id: string) => ({ op: "create" as const, id, kind: "spec_item" as const, title: id, text: id, status: "active" as const, fields: {} });
      bindKnowledgeGraph(state).commitChangeSet({
        origin: "planner",
        author: "seed",
        summary: "items",
        nodes: [item("CAP-news"), item("SI-CAP-news"), item("CAP-orders"), item("SI-CAP-orders")],
        edges: [],
      });
      bindKnowledgeGraph(state).commitChangeSet({ origin: "planner", author: "seed", summary: "news taken out", nodes: [{ op: "retire", id: "CAP-news" }], edges: [] });
      expect(recordPlannedTasks(state, records, [], []).replaced).toEqual(["SI-CAP-news"]);
    } finally {
      state.close();
    }
  });

  it("takes out an endpoint EF once guessed when the architect has a contract for the path, and keeps the only record of a path", () => {
    const { state, records } = seeded();
    try {
      const contract = (id: string, fields: Record<string, unknown>) => ({ op: "create" as const, id, kind: "contract" as const, title: id, text: id, status: "active" as const, fields });
      bindKnowledgeGraph(state).commitChangeSet({
        origin: "planner",
        author: "seed",
        summary: "contracts",
        nodes: [
          contract("contract:place-order", { route: "/api/orders", method: "POST", basis: "derived" }),
          contract("EP-shell-1", { path: "/api/orders", method: "GET", basis: "derived" }),
          contract("EP-shell-2", { path: "/api/other", method: "GET", basis: "derived" }),
        ],
        edges: [{ op: "create", src: "F-Shell", type: "produces_contract", dst: "EP-shell-1" }],
      });
      expect(recordPlannedTasks(state, records, [plan([task("shell-nav")], [])], []).replaced).toEqual(["EP-shell-1", "EP-shell-2"]);
      expect(rows(state, "SELECT id AS value FROM nodes WHERE kind = 'contract' AND status = 'active'")).toEqual(["contract:place-order"]);
    } finally {
      state.close();
    }
  });

  it("leaves a guessed endpoint and its links alone once a task that reads it was started", () => {
    const { state, records } = seeded();
    try {
      recordPlannedTasks(state, records, [plan([task("shell-nav")], [])], []);
      const contract = (id: string, fields: Record<string, unknown>) => ({ op: "create" as const, id, kind: "contract" as const, title: id, text: id, status: "active" as const, fields });
      bindKnowledgeGraph(state).commitChangeSet({
        origin: "planner",
        author: "seed",
        summary: "contracts",
        nodes: [contract("contract:place-order", { route: "/api/orders", method: "POST" }), contract("EP-shell-1", { path: "/api/orders", method: "GET", basis: "derived" })],
        edges: [
          { op: "create", src: "F-Shell", type: "produces_contract", dst: "EP-shell-1" },
          { op: "create", src: "shell-nav", type: "consumes_contract", dst: "EP-shell-1" },
        ],
      });
      state.writer.run("UPDATE task_runtime SET state = 'ACCEPTED' WHERE task = 'shell-nav'");
      expect(recordPlannedTasks(state, records, [], []).replaced).toEqual([]);
      expect(rows(state, "SELECT src AS value FROM edges WHERE dst = 'EP-shell-1' AND valid_to_rev IS NULL")).toEqual(["F-Shell", "shell-nav"]);
      state.writer.run("UPDATE task_runtime SET state = 'READY' WHERE task = 'shell-nav'");
      expect(recordPlannedTasks(state, records, [], []).replaced).toEqual(["EP-shell-1"]);
    } finally {
      state.close();
    }
  });
});
