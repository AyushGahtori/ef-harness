// covers: AREA-PLAN — EARS requirement matrix covers every requirement
import { describe, expect, it } from "vitest";
import { buildConcreteEarsForCell, buildOpenCells } from "../../src/pipeline/spec-expansion-cells.js";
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
});
