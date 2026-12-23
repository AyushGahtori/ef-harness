// covers: AREA-PLAN — EARS requirement matrix covers every requirement
import { describe, expect, it } from "vitest";
import { evaluateApplicability } from "@ef-harness/spec-expansion";
import { buildConcreteEarsForCell, buildOpenCells } from "../../src/pipeline/spec-expansion-cells.js";
import { buildSettledProjectGraph } from "../../src/pipeline/spec-expansion-project-graph.js";
import { deriveEntityTouches, planningContractFromNode } from "../../src/pipeline/pipeline-planning-inputs.js";

describe("concrete spec cells", () => {
  it("writes a specific sentence for every matrix and skips not applicable cells", () => {
    const matrices = ["M01", "M02", "M03", "M04", "M05", "M06", "M07", "M08", "M09", "M10", "M11", "M12"];
    for (const matrixId of matrices) {
      const text = buildConcreteEarsForCell({ id: "c", matrixId, subject: "order", title: "HTTP 401 unauthenticated" } as never, "buy now");
      expect(text).not.toContain("apply the settled rule and show a confirmation status");
      expect(text.length).toBeGreaterThan(20);
    }
    expect(buildConcreteEarsForCell({ id: "c", matrixId: "M02", subject: "order", title: "save", applicability: "not_applicable" } as never, "x")).toBe("");
  });

  it("avoids shopper hardcoding, double entity prefixes, and splitting words like cutoff_expired on 'to'", () => {
    const m02 = buildConcreteEarsForCell(
      { id: "c1", matrixId: "M02", subject: "entity.task.create", title: "M02 entity.task create" } as never,
      "Task items",
    );
    expect(m02).not.toContain("shopper");

    const m06 = buildConcreteEarsForCell(
      { id: "c2", matrixId: "M06", subject: "state.task.cutoff_expired", title: "M06 state.task cutoff_expired" } as never,
      "Tasks",
    );
    expect(m06).not.toContain("cu → ff_expired");

    const open = buildOpenCells(
      [{ id: "raw1", matrixId: "M02", axisA: "entity.task", axisB: "create", notApplicable: false } as never],
      { nodes: [], touches: [] } as never,
      [],
    );
    expect(open[0]?.subject).toBe("entity.task.create");
  });

  it("keeps real routes and column-derived touches", () => {
    const contract = planningContractFromNode(
      {
        id: "contract:error-envelope",
        title: "Error envelope",
        text: "type ErrorEnvelope = { code: string }",
        fields: { owner: "F-Platform", schema_text: "type ErrorEnvelope = { code: string }" },
      },
      new Set(["F-Platform"]),
      "F-Platform",
      [{ id: "F-Platform", slug: "platform" }],
      ["src/features"],
    );
    expect(contract.route).toBe("");
    expect(contract.schemaText).toContain("ErrorEnvelope");
    expect(deriveEntityTouches("orders", [{ name: "price_cents" }, { name: "email" }])).toEqual(
      expect.arrayContaining(["money", "personal_data", "migration"]),
    );
  });

  it("keeps small single-user local apps free of fake sign-in, external webhooks, and personal data", () => {
    const decisions = [
      { nodeId: "D-1", criterionId: "actors.roles", title: "Roles", text: "single_role", value: "single_role", status: "settled", rawBasis: "delegated" },
      { nodeId: "D-2", criterionId: "product.audience", title: "Audience", text: "Just me (no login needed)", value: "Just me (no login needed)", status: "settled", rawBasis: "explicit" },
      { nodeId: "D-3", criterionId: "integrations.external", title: "Integrations", text: "none", value: "none", status: "settled", rawBasis: "delegated" },
      { nodeId: "D-4", criterionId: "privacy.class", title: "Privacy", text: "no_personal_data", value: "no_personal_data", status: "settled", rawBasis: "delegated" },
      { nodeId: "D-5", criterionId: "data.ownership", title: "Ownership", text: "owner_soft_delete", value: "owner_soft_delete", status: "settled", rawBasis: "delegated" },
      { nodeId: "D-6", criterionId: "constraints.stack_preferences", title: "Stack", text: "sqlite", value: "sqlite", status: "settled", rawBasis: "defaulted" },
      { nodeId: "D-7", criterionId: "data.entities", title: "Entities", text: "Task", value: "Task", status: "settled", rawBasis: "explicit" },
    ] as never;
    const graph = buildSettledProjectGraph(
      "proj-todo",
      "WI-PROJECT",
      "Simple To-Do List",
      decisions,
      "Build me a simple to-do list app. I want to add tasks, tick them off and delete them.",
      {
        projectTitle: "Simple To-Do List",
        profile: "web_saas",
        roles: [{ slug: "owner", title: "Owner", admin: false, unauthenticated: false }],
        entities: [{ slug: "task", title: "Task", personalData: false, primaryField: "title" }],
        screens: [{ slug: "todo_list", title: "To-Do List", formInput: true }],
        states: [
          { slug: "active", title: "active", terminal: false },
          { slug: "completed", title: "completed", terminal: false },
          { slug: "deleted", title: "deleted", terminal: true },
        ],
        transitions: [{ fromSlug: "active", toSlug: "completed", kind: "valid" }],
        integrations: [],
        endpoints: [{ slug: "list_tasks", method: "GET", path: "/api/tasks", title: "List tasks" }],
        extraTouches: ["interactive_ui", "form_input", "route"],
      },
    );

    expect(graph.touches).not.toContain("authn");
    expect(graph.touches).not.toContain("authz");
    expect(graph.touches).not.toContain("external_api");
    expect(graph.touches).not.toContain("personal_data");
    expect(graph.nodes.some((n) => n.nodeId === "role.visitor")).toBe(false);
    expect(graph.nodes.some((n) => n.kind === "integration")).toBe(false);

    const applicability = evaluateApplicability(graph, graph.nodes);
    const byMatrix = new Map(applicability.map((a) => [a.matrixId, a]));
    expect(byMatrix.get("M01")?.active).toBe(false);
    expect(byMatrix.get("M07")?.active).toBe(false);
  });
});
