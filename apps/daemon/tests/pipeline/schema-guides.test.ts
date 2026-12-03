import { describe, expect, it } from "vitest";
import { FEATURE_PLANNER_SCHEMA_GUIDE, ORACLE_AUTHOR_SCHEMA_GUIDE } from "../../src/pipeline/planning-stage.js";

const PLAN_KEYS = ["schema", "tasks", "wiring_tasks", "journey_check", "feature_integration"];
const TASK_KEYS = [
  "id",
  "goal",
  "write_scope",
  "files",
  "touches",
  "requirements",
  "depends_on",
  "level",
  "behaviors",
  "task_type",
  "checks",
  "integration_slot",
  "contract_ids",
  "entity_ids",
];
const ORACLE_KEYS = ["schema", "held_back", "rubrics"];

describe("feature planner schema guides", () => {
  it("names every closed planner and oracle key, including optional export_name", () => {
    for (const key of PLAN_KEYS) expect(FEATURE_PLANNER_SCHEMA_GUIDE).toContain(key);
    for (const key of TASK_KEYS) expect(FEATURE_PLANNER_SCHEMA_GUIDE).toContain(key);
    expect(FEATURE_PLANNER_SCHEMA_GUIDE).toContain("export_name");
    expect(FEATURE_PLANNER_SCHEMA_GUIDE).toContain('"096"');
    for (const key of ORACLE_KEYS) expect(ORACLE_AUTHOR_SCHEMA_GUIDE).toContain(key);
    expect(ORACLE_AUTHOR_SCHEMA_GUIDE).toContain("export_name");
  });
});
