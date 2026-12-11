// covers: every in-call FeaturePlanError code has a sentence in the feature-planner prompt
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FEATURE_PLANNER_ERROR_LINES, FEATURE_PLANNER_RULES_TEXT } from "../../src/prompts/feature-planner-rules.js";

const PROMPT = path.resolve(import.meta.dirname, "../../../../apps/daemon/src/prompts/feature-planning.ts");

describe("feature-planner prompt rules", () => {
  it("maps each FeaturePlanError code to a prompt sentence, including the new ones", () => {
    const source = readFileSync(PROMPT, "utf8");
    expect(source).toContain("FEATURE_PLANNER_RULES_TEXT");
    const codes = FEATURE_PLANNER_ERROR_LINES.map((line) => line.code);
    expect(codes).toContain("route_file_missing");
    expect(codes).toContain("check_expected_prose");
    for (const line of FEATURE_PLANNER_ERROR_LINES) {
      expect(FEATURE_PLANNER_RULES_TEXT, line.code).toContain(`${line.code}: ${line.sentence}`);
    }
    expect(FEATURE_PLANNER_RULES_TEXT).toContain("src/app/login/page.tsx");
    expect(FEATURE_PLANNER_RULES_TEXT).toContain("src/app/api/orders/[id]/route.ts");
    expect(FEATURE_PLANNER_RULES_TEXT).toContain('"addTasks"');
    expect(FEATURE_PLANNER_RULES_TEXT).toContain('"changeTasks"');
    expect(FEATURE_PLANNER_RULES_TEXT).toContain('"removeTaskIds"');
    expect(FEATURE_PLANNER_RULES_TEXT).toContain('"reasons"');
    expect(source).toContain('"requirement_ids": ["REQ-budget"]');
  });
});
