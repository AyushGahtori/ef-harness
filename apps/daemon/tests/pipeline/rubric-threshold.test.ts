// covers: AREA-PLAN — accepts a numeric threshold and an array of criteria on the first parse
import { describe, expect, it } from "vitest";
import { OracleAuthorV1Schema } from "../../../../packages/planner/src/feature-plan/schema.js";
import { normalizeOracleAuthorPayload } from "../../src/pipeline/feature-plan-guard.js";

const held = {
  check_id: "C1",
  requirement_ids: ["R1"],
  input: "request",
  expected: "200",
  rule_id: null,
  diversity: "happy",
  kind: "api",
  entry_point: "GET /health",
  export_name: null,
  assertion: "expect(res.status).toBe(200)",
};

describe("oracle rubric threshold", () => {
  it("accepts a numeric threshold and an array of criteria on the first parse", () => {
    const normalized = normalizeOracleAuthorPayload({
      schema: "oracle-author@1",
      held_back: [held],
      rubrics: [{ check_id: "C1", criteria: ["a", "b"], threshold: 1 }],
    }) as { rubrics: Array<{ criteria: string; threshold: string }> };
    expect(normalized.rubrics[0]?.criteria).toBe("a; b");
    expect(normalized.rubrics[0]?.threshold).toBe("1");
    const parsed = OracleAuthorV1Schema.parse(normalized);
    expect(parsed.rubrics[0]?.threshold).toBe("1");
    expect(parsed.rubrics[0]?.criteria).toBe("a; b");
  });
});
