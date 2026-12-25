// covers: the final wiring task's worker gets the steps the plan wrote for it, what there is to connect, and every journey
import { KnowledgePacketSlicer } from "@ef-harness/planner";
import { expect, it } from "vitest";
import { compileNarrowBrief } from "../../src/execution/build-coordinator-task.js";

const detail = (over: object): object => ({
  schema: "task-detail@1",
  basis: "model",
  scope_steps: ["One", "Two", "Three", "Four", "Five"].map((name) => ({ title: `Mount route ${name}`, file: "src/server.ts", detail: `Send POST /api/${name} to its handler.` })),
  edge_cases: ["a", "b", "c", "d"].map((name) => ({ case: `GET /api/unknown-${name}`, handling: "404 with the error envelope." })),
  invariants: [{ name: "One handle", rule: "Open the database once.", source_id: "adr:x" }, { name: "Envelope", rule: "Errors share one shape.", source_id: "adr:y" }, { name: "No secrets", rule: "Never print the path.", source_id: "X-05" }],
  exports: [],
  handoff_to: [],
  acceptance: "The journey passes on a freshly started server.",
  ...over,
});

const nodes: Record<string, object> = {
  "FI-APP": { text: "Connect every feature's API handlers in handleApi.", fields: JSON.stringify({ detail: detail({}) }) },
  "session-route": { fields: JSON.stringify({ compiled_brief_text: "Call checkSession." }) },
  "tasks-feature-integration": {
    fields: JSON.stringify({ write_scope: ["src/tasks/index.ts"], detail: detail({ exports: [{ name: "handleCreateTask", kind: "function", signature: "handleCreateTask(db: Database, body: unknown)" }] }) }),
  },
};
const db = {
  writer: {
    all: () => [],
    prepare: (sql: string) => ({
      all: (params: readonly string[] = []) => {
        if (sql.includes("FROM nodes WHERE id = ?")) return [nodes[params[0] ?? ""]].filter(Boolean);
        if (sql.includes("kind = 'check'")) return ["F-a", "F-b"].map((feature) => ({ fields: JSON.stringify({ gate: "feature_journey", feature, journey_steps: [{ do: "goto", path: `/${feature}` }, { do: "click", target: "role=button[name=Add]" }, { do: "expectText", text: "Added" }] }) }));
        if (sql.includes("kind = 'feature'")) return ["F-a", "F-b"].map((id) => ({ id, title: `Feature ${id}` }));
        return [];
      },
    }),
  },
};

const self = {
  slicer: new KnowledgePacketSlicer(),
  retryFeedback: new Map(),
  carriedFiles: new Map(),
  foundWhenBlocked: new Map(),
  opts: { pipelineOrchestrator: { readPlanSnapshot: () => ({ projectKind: "web_saas" }) } },
};

it("tells a task with a prepared brief where the parts it builds on are", () => {
  const task = { taskId: "session-route", title: "Session route", featureId: "F-a", writeScope: ["src/route.ts"], implementsRequirementIds: [], dependsOn: ["tasks-feature-integration"], level: "Junior" };
  const brief = compileNarrowBrief(self as never, { stateDb: db, projectId: "p", title: "To-do" } as never, task as never, "att-1", "0".repeat(40));
  expect(brief).toContain("Call checkSession.");
  expect(brief).toContain("src/tasks/index.ts\n  - handleCreateTask(db: Database, body: unknown)");
});

it("tells the worker what to connect", () => {
  const task = { taskId: "FI-APP", title: "Full-application wiring", featureId: "phase0-foundation", writeScope: ["src/server.ts"], implementsRequirementIds: [], dependsOn: ["tasks-feature-integration"], level: "Senior" };
  const brief = compileNarrowBrief(self as never, { stateDb: db, projectId: "p", title: "To-do" } as never, task as never, "att-1", "0".repeat(40));
  expect(brief).toContain("Connect every feature's API handlers in handleApi.");
  expect(brief).toContain("Mount route Two (src/server.ts): Send POST /api/Two to its handler.");
  expect(brief).toContain("GET /api/unknown-a: 404 with the error envelope.");
  expect(brief).toContain("src/tasks/index.ts\n  - handleCreateTask(db: Database, body: unknown)");
  expect(brief).toContain("Feature F-a:");
  expect(brief).toContain("/F-b");
});

it("keeps what a blocked try found when a later try is rejected for something else", () => {
  const task = { taskId: "FI-APP", title: "Full-application wiring", featureId: "phase0-foundation", writeScope: ["src/server.ts"], implementsRequirementIds: [], dependsOn: [], level: "Senior" };
  const brief = (feedback: string) =>
    compileNarrowBrief(
      { ...self, retryFeedback: new Map([["FI-APP", feedback]]), foundWhenBlocked: new Map([["FI-APP", "The session lookup returns no e-mail."]]) } as never,
      { stateDb: db, projectId: "p", title: "To-do" } as never,
      task as never,
      "att-2",
      "0".repeat(40),
    );
  expect(brief("A type escape in e2e/a.ts.")).toContain("An earlier try found this, and it is still part of the work: The session lookup returns no e-mail.");
  expect(brief("Blocked: The session lookup returns no e-mail.")).not.toContain("An earlier try found this");
});
