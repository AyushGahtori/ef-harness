import { FeaturePlanError } from "./errors.js";
import { splitModuleExport } from "./journey-script.js";
import { parseJourneySteps } from "./journey-steps.js";
import { isTouchTag, type TouchTag } from "./touches.js";
import {
  asRecord,
  assertExactKeys,
  assertId,
  optionalString,
  requireString,
  requireStringArray,
} from "./canonical.js";
import {
  FEATURE_INTEGRATION_SLOT,
  FEATURE_PLANNER_SCHEMA,
  MAX_BEHAVIORS,
  MIN_BEHAVIORS,
  ORACLE_AUTHOR_SCHEMA,
  type CheckExample,
  type CheckKind,
  type Diversity,
  type FeaturePlanDocument,
  type HeldBackCase,
  type OracleAuthorDocument,
  type OracleRubric,
  type PlannedCheck,
  type PlannedTask,
  type TaskLevel,
  type TaskType,
  type WiringNeed,
  isSharedRegistryFile,
} from "./types.js";

const CHECK_KINDS = new Set<CheckKind>(["api", "ui", "unit"]);
const DIVERSITY = new Set<Diversity>(["happy", "boundary", "negative", "adversarial"]);
const LEVELS = new Set<TaskLevel>(["Junior", "Mid", "Senior"]);
const TASK_TYPES = new Set<TaskType>(["leaf", "wiring", "feature_integration"]);

const PLAN_KEYS = ["schema", "tasks", "wiring_tasks", "journey_check", "journey", "feature_integration", "proves"] as const;
const TASK_KEYS = [
  "id",
  "goal",
  "write_scope",
  "files",
  "touches",
  "requirements",
  "delivers",
  "depends_on",
  "level",
  "behaviors",
  "task_type",
  "checks",
  "integration_slot",
  "contract_ids",
  "entity_ids",
  "exports",
  "consumes",
  "wiring_needs",
] as const;
const WIRING_KEYS = ["kind", "path", "symbol"] as const;
const WIRING_KINDS = new Set<WiringNeed["kind"]>(["route", "nav", "export", "provider"]);
const CHECK_KEYS = ["id", "kind", "requirement_ids", "visibility", "entry_point", "export_name", "example"] as const;
const EXAMPLE_KEYS = ["input", "expected", "assertion"] as const;
const ORACLE_KEYS = ["schema", "held_back", "rubrics"] as const;
const HELD_KEYS = [
  "check_id",
  "requirement_ids",
  "input",
  "expected",
  "rule_id",
  "diversity",
  "kind",
  "entry_point",
  "export_name",
  "assertion",
] as const;
const RUBRIC_KEYS = ["check_id", "criteria", "threshold"] as const;

/**
 * Local port for Task 009 `FeaturePlannerV1Schema`.
 * Closed object matching prompt-contracts.md feature-planner@1 output,
 * plus the Feature Integration slot required by Task 091.
 */
export const FeaturePlannerV1Schema = {
  schemaId: FEATURE_PLANNER_SCHEMA,
  parse(input: unknown, featureId: string): FeaturePlanDocument {
    const record = asRecord(input, "feature-planner@1");
    assertExactKeys(record, PLAN_KEYS, "feature-planner@1");
    if (record.schema !== FEATURE_PLANNER_SCHEMA) {
      throw new FeaturePlanError("invalid_model_output", "schema must be feature-planner@1");
    }
    const tasks = parseTasks(record.tasks, "tasks");
    const wiring = parseTasks(record.wiring_tasks, "wiring_tasks");
    const integrationRecord = asRecord(record.feature_integration, "feature_integration");
    const integrationDropsDependsOn = integrationRecord.depends_on === undefined;
    const parsedIntegration = parseTask(integrationRecord, "feature_integration");
    const journey = parseCheck(asRecord(record.journey_check, "journey_check"), "journey_check");
    if (journey.visibility !== "visible") {
      throw new FeaturePlanError("invalid_model_output", "journey_check must be visible");
    }
    const allTasks = [...tasks, ...wiring];
    const steps = parseJourneySteps(record.journey);
    const proves = record.proves === undefined ? [] : requireStringArray(record.proves, "proves");
    // The model no longer writes depends_on for the integration slot; code adds every leaf.
    const integration = integrationDropsDependsOn
      ? { ...parsedIntegration, dependsOn: allTasks.filter((task) => task.taskType === "leaf").map((task) => task.id) }
      : parsedIntegration;
    return {
      schema: FEATURE_PLANNER_SCHEMA,
      featureId,
      tasks: allTasks,
      integration,
      journeyCheck: journey,
      ...(steps.length === 0 ? {} : { journey: steps }),
      ...(proves.length === 0 ? {} : { proves }),
    };
  },
};

/**
 * Local port for Task 009 `OracleAuthorV1Schema`.
 * Held-back cases and rubrics only. Task decomposition is not a field.
 */
export const OracleAuthorV1Schema = {
  schemaId: ORACLE_AUTHOR_SCHEMA,
  parse(input: unknown): OracleAuthorDocument {
    const record = asRecord(input, "oracle-author@1");
    assertExactKeys(record, ORACLE_KEYS, "oracle-author@1");
    if (record.schema !== ORACLE_AUTHOR_SCHEMA) {
      throw new FeaturePlanError("invalid_model_output", "schema must be oracle-author@1");
    }
    if (!Array.isArray(record.held_back)) {
      throw new FeaturePlanError("invalid_model_output", "held_back must be an array");
    }
    if (!Array.isArray(record.rubrics)) {
      throw new FeaturePlanError("invalid_model_output", "rubrics must be an array");
    }
    return {
      schema: ORACLE_AUTHOR_SCHEMA,
      heldBack: record.held_back.map((item, index) => parseHeldBack(item, index)),
      rubrics: record.rubrics.map((item, index) => parseRubric(item, index)),
    };
  },
};

function parseWiringNeeds(value: unknown, label: string): WiringNeed[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new FeaturePlanError("invalid_model_output", `${label} must be an array`);
  return value.map((item, index) => {
    const at = `${label}[${String(index)}]`;
    const record = asRecord(item, at);
    assertExactKeys(record, WIRING_KEYS, at);
    const kind = parseEnum(record.kind, WIRING_KINDS, `${at}.kind`) as WiringNeed["kind"];
    const where = requireString(record.path, `${at}.path`);
    const symbol = typeof record.symbol === "string" ? record.symbol.trim() : "";
    if ((kind === "route" || kind === "nav") && !where.startsWith("/")) {
      throw new FeaturePlanError("invalid_model_output", `${at}.path must be a page address starting with /`);
    }
    if ((kind === "export" || kind === "provider") && symbol === "") {
      throw new FeaturePlanError("invalid_model_output", `${at}.symbol must name what to register`);
    }
    return { kind, path: where, symbol };
  });
}

function parseTasks(value: unknown, label: string): PlannedTask[] {
  if (!Array.isArray(value)) {
    throw new FeaturePlanError("invalid_model_output", `${label} must be an array`);
  }
  return value.map((item, index) => parseTask(asRecord(item, `${label}[${index}]`), `${label}[${index}]`));
}

function parseTask(record: Record<string, unknown>, label: string): PlannedTask {
  assertExactKeys(record, TASK_KEYS, label);
  const taskType = parseEnum(record.task_type, TASK_TYPES, `${label}.task_type`) as TaskType;
  const integrationSlot = record.integration_slot;
  let slot: typeof FEATURE_INTEGRATION_SLOT | null = null;
  if (taskType === "feature_integration") {
    if (integrationSlot !== undefined && integrationSlot !== FEATURE_INTEGRATION_SLOT) {
      throw new FeaturePlanError(
        "missing_integration_slot",
        "Feature integration slot must be Task 096",
        { integrationSlot: integrationSlot ?? null },
      );
    }
    slot = FEATURE_INTEGRATION_SLOT;
  } else if (integrationSlot !== null && integrationSlot !== undefined) {
    throw new FeaturePlanError("invalid_model_output", `${label} must not carry an integration slot`);
  }
  const behaviors = requireStringArray(record.behaviors, `${label}.behaviors`);
  if (behaviors.length < MIN_BEHAVIORS || behaviors.length > MAX_BEHAVIORS) {
    throw new FeaturePlanError(
      "multiple_behaviors",
      `${label} declares ${behaviors.length} behaviors; each task declares ${MIN_BEHAVIORS} to ${MAX_BEHAVIORS} verifiable behaviors`,
      { count: behaviors.length },
    );
  }
  const checks = parseChecks(record.checks, `${label}.checks`);
  for (const check of checks) {
    if (check.visibility !== "visible") {
      throw new FeaturePlanError(
        "held_back_in_planner",
        "feature-planner@1 cannot author held-back checks",
        { checkId: check.id },
      );
    }
  }
  const files = requireStringArray(record.files, `${label}.files`);
  // Code owns write_scope: it is the concrete file list. A model that still writes it is tolerated.
  const writeScope = record.write_scope === undefined ? [...files] : requireStringArray(record.write_scope, `${label}.write_scope`);
  const dependsOn =
    record.depends_on === undefined && taskType === "feature_integration"
      ? []
      : requireStringArray(record.depends_on, `${label}.depends_on`).map((id) => assertId(id, id));
  const wiringNeeds = parseWiringNeeds(record.wiring_needs, `${label}.wiring_needs`);
  const delivers = record.delivers === undefined ? [] : requireStringArray(record.delivers, `${label}.delivers`);
  // A shared file is wired once, after the features are merged; a task that also lists it may not write it.
  const own = writeScope.filter((file) => !isSharedRegistryFile(file));
  return {
    ...(wiringNeeds.length === 0 ? {} : { wiringNeeds }),
    id: assertId(requireString(record.id, `${label}.id`), `${label}.id`),
    goal: requireString(record.goal, `${label}.goal`),
    writeScope: own.length === 0 ? writeScope : own,
    files,
    touches: parseTouches(record.touches, `${label}.touches`),
    requirementIds: requireStringArray(record.requirements, `${label}.requirements`).map((id) => assertId(id, id)),
    ...(delivers.length === 0 ? {} : { delivers }),
    dependsOn,
    level: parseEnum(record.level, LEVELS, `${label}.level`) as TaskLevel,
    behaviors,
    taskType,
    integrationSlot: slot,
    contractIds: requireStringArray(record.contract_ids, `${label}.contract_ids`).map((id) => assertId(id, id)),
    entityIds: requireStringArray(record.entity_ids, `${label}.entity_ids`).map((id) => assertId(id, id)),
    exports: record.exports === undefined ? [] : requireStringArray(record.exports, `${label}.exports`),
    consumes: record.consumes === undefined ? [] : parseConsumes(record.consumes, `${label}.consumes`),
    checks,
  };
}

function parseConsumes(value: unknown, label: string): { feature: string; export: string }[] {
  if (!Array.isArray(value)) {
    throw new FeaturePlanError("invalid_model_output", `${label} must be an array`);
  }
  return value.map((item, index) => {
    const record = asRecord(item, `${label}[${index}]`);
    assertExactKeys(record, ["feature", "export"], `${label}[${index}]`);
    return {
      feature: assertId(requireString(record.feature, `${label}[${index}].feature`), `${label}[${index}].feature`),
      export: requireString(record.export, `${label}[${index}].export`),
    };
  });
}

/**
 * A task may have no checks, or only checks that are not visible entry points, when it owns no requirement
 * (setup, data, or glue). validateFeaturePlan still requires every requirement to have a visible check on a task that implements it.
 */
function parseChecks(value: unknown, label: string): PlannedCheck[] {
  if (!Array.isArray(value)) {
    throw new FeaturePlanError("invalid_model_output", `${label} must be an array of checks (use [] when the task has none)`);
  }
  return value.map((item, index) => parseCheck(asRecord(item, `${label}[${index}]`), `${label}[${index}]`));
}

function parseCheck(record: Record<string, unknown>, label: string): PlannedCheck {
  assertExactKeys(record, CHECK_KEYS, label);
  if (record.visibility !== "visible") {
    throw new FeaturePlanError("held_back_in_planner", `${label} must be visible`, { visibility: record.visibility });
  }
  const named = splitModuleExport(
    requireString(record.entry_point, `${label}.entry_point`),
    optionalString(record.export_name, `${label}.export_name`),
  );
  return {
    id: assertId(requireString(record.id, `${label}.id`), `${label}.id`),
    kind: parseEnum(record.kind, CHECK_KINDS, `${label}.kind`) as CheckKind,
    requirementIds: requireStringArray(record.requirement_ids, `${label}.requirement_ids`).map((id) => assertId(id, id)),
    visibility: "visible",
    entryPoint: named.entryPoint,
    ...(named.exportName !== null ? { exportName: named.exportName } : {}),
    example: parseExample(asRecord(record.example, `${label}.example`), `${label}.example`),
  };
}

function parseExample(record: Record<string, unknown>, label: string): CheckExample {
  assertExactKeys(record, EXAMPLE_KEYS, label);
  return {
    input: requireString(record.input, `${label}.input`),
    expected: requireString(record.expected, `${label}.expected`),
    assertion: requireString(record.assertion, `${label}.assertion`),
  };
}

function parseHeldBack(value: unknown, index: number): HeldBackCase {
  const record = asRecord(value, `held_back[${index}]`);
  assertExactKeys(record, HELD_KEYS, `held_back[${index}]`);
  const named = splitModuleExport(
    requireString(record.entry_point, "entry_point"),
    optionalString(record.export_name, "export_name"),
  );
  return {
    checkId: assertId(requireString(record.check_id, "check_id"), "check_id"),
    requirementIds: requireStringArray(record.requirement_ids, "requirement_ids").map((id) => assertId(id, id)),
    input: requireString(record.input, "input"),
    expected: requireString(record.expected, "expected"),
    ruleId: optionalString(record.rule_id, "rule_id"),
    diversity: parseEnum(record.diversity, DIVERSITY, "diversity") as Diversity,
    kind: parseEnum(record.kind, CHECK_KINDS, "kind") as CheckKind,
    entryPoint: named.entryPoint,
    ...(named.exportName !== null ? { exportName: named.exportName } : {}),
    assertion: requireString(record.assertion, "assertion"),
  };
}

function rubricCriteria(value: unknown): string {
  if (Array.isArray(value)) {
    const text = value.filter((item): item is string => typeof item === "string" && item.length > 0).join("; ");
    return requireString(text, "criteria");
  }
  return requireString(value, "criteria");
}

function rubricThreshold(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return requireString(value, "threshold");
}

function parseRubric(value: unknown, index: number): OracleRubric {
  const record = asRecord(value, `rubrics[${index}]`);
  assertExactKeys(record, RUBRIC_KEYS, `rubrics[${index}]`);
  return {
    checkId: assertId(requireString(record.check_id, "check_id"), "check_id"),
    criteria: rubricCriteria(record.criteria),
    threshold: rubricThreshold(record.threshold),
  };
}

function parseTouches(value: unknown, label: string): TouchTag[] {
  const raw = requireStringArray(value, label);
  const tags: TouchTag[] = [];
  for (const tag of raw) {
    if (!isTouchTag(tag)) {
      throw new FeaturePlanError("closed_tag", `${label} contains a tag outside the closed vocabulary`, { tag });
    }
    tags.push(tag);
  }
  return tags;
}

function parseEnum(value: unknown, allowed: ReadonlySet<string>, label: string): string {
  if (typeof value !== "string" || !allowed.has(value)) {
    throw new FeaturePlanError("invalid_model_output", `${label} is not an allowed value`, { value: value ?? null });
  }
  return value;
}
