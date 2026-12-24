import {
  FeaturePlanError,
  FeaturePlannerV1Schema,
  OracleAuthorV1Schema,
  assertDiversePools,
  assertRubrics,
  isTouchTag,
  lintHeldBack,
  validateFeaturePlan,
  type ArchitectureContext,
  type CompilationDiagnostic,
  type CompilationInput,
  type EndpointInput,
  type FeaturePlanDocument,
  type PlanContext,
  type PlanTask,
  type PlannedTask,
  type RequiredRouteFile,
  type RequirementInput,
  type UpstreamExportInput,
} from "@ef-harness/planner";

const MIN_FILES = 1;
const MAX_FILES = 5;
const SCOPE_REPAIR_CODES = new Set(["parallel_write_overlap", "windows_case_collision", "broad_leaf_wildcard"]);

export interface FeaturePlanNormalizeContext {
  readonly featureId: string;
  readonly featureSlug: string;
  /** The feature's one root directory (for example `src/features/deck`). Falls back to `src/<slug>`. */
  readonly featureRoot?: string;
  readonly contracts: readonly { readonly id: string }[];
  readonly entities: readonly { readonly id: string; readonly touches: readonly string[] }[];
}

function rootOf(context: { readonly featureRoot?: string; readonly featureSlug: string }): string {
  const declared = context.featureRoot?.replaceAll("\\", "/").replace(/\/+$/, "") ?? "";
  return declared.length > 0 ? declared : `src/${context.featureSlug}`;
}

export function featureSlugOf(featureId: string): string {
  const cleaned = featureId.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();
  return cleaned.length > 0 ? cleaned : "feature";
}

export function formatFeaturePlanError(error: unknown): string {
  if (error instanceof FeaturePlanError) {
    const issues = error.details.issues;
    const codes = Array.isArray(issues) ? issues.map((issue) => String(issue)).filter((issue) => issue.length > 0) : [];
    return codes.length > 0 ? `${error.message} (${error.code}: ${codes.join(", ")})` : `${error.message} (${error.code})`;
  }
  return error instanceof Error ? error.message : String(error);
}

export function planContextFromModelInput(input: unknown, fallbackFeatureId: string): PlanContext | null {
  if (!isRecord(input) || !Array.isArray(input.requirements)) return null;
  const featureId = typeof input.featureId === "string" && input.featureId.length > 0 ? input.featureId : fallbackFeatureId;
  return {
    featureId,
    featureTitle: typeof input.featureTitle === "string" && input.featureTitle.length > 0 ? input.featureTitle : featureId,
    architecture: { schema: "feature-architect@1", featureId, passed: true, failures: [] },
    requirements: input.requirements as RequirementInput[],
    contracts: Array.isArray(input.contracts) ? (input.contracts as PlanContext["contracts"]) : [],
    entities: readEntities(input.entities),
    ...architectureContextFromInput(input.architectureContext),
  };
}

/** Rebuilds the optional `architectureContext` from the serialized model input (null fields mean unset). */
function architectureContextFromInput(value: unknown): { architectureContext?: ArchitectureContext } {
  if (!isRecord(value)) return {};
  const list = <T>(item: unknown): T[] | undefined => (Array.isArray(item) ? (item as T[]) : undefined);
  const featureRoot = typeof value.featureRoot === "string" && value.featureRoot.length > 0 ? value.featureRoot : undefined;
  const owned = list<EndpointInput>(value.ownedEndpoints);
  const consumed = list<EndpointInput>(value.consumedEndpoints);
  const upstream = list<UpstreamExportInput>(value.upstreamExports);
  const requiredRouteFiles = list<unknown>(value.requiredRouteFiles)?.filter(isRequiredRouteFile);
  const screens = list<NonNullable<ArchitectureContext["screens"]>[number]>(value.screens);
  const stack = list<NonNullable<ArchitectureContext["stack"]>[number]>(value.stack);
  const context: ArchitectureContext = {
    ...(featureRoot !== undefined ? { featureRoot } : {}),
    ...(value.databaseExists === true ? { databaseExists: true as const } : {}),
    ...(owned !== undefined ? { ownedEndpoints: owned } : {}),
    ...(consumed !== undefined ? { consumedEndpoints: consumed } : {}),
    ...(upstream !== undefined ? { upstreamExports: upstream } : {}),
    ...(requiredRouteFiles !== undefined ? { requiredRouteFiles } : {}),
    ...(screens !== undefined ? { screens } : {}),
    ...(stack !== undefined ? { stack } : {}),
    ...(isRecord(value.product) ? { product: value.product as unknown as NonNullable<ArchitectureContext["product"]> } : {}),
  };
  return { architectureContext: context };
}

function isRequiredRouteFile(value: unknown): value is RequiredRouteFile {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    (record.kind === "page_route" || record.kind === "http_route") &&
    typeof record.route === "string" &&
    typeof record.file === "string"
  );
}

export function oracleRequirementsFromModelInput(input: unknown): RequirementInput[] | null {
  if (!isRecord(input) || !Array.isArray(input.requirements)) return null;
  const requirements: RequirementInput[] = [];
  for (const item of input.requirements) {
    if (!isRecord(item) || typeof item.id !== "string" || item.id.length === 0) continue;
    const kind = item.kind === "api" || item.kind === "ui" || item.kind === "unit" ? item.kind : "unit";
    const nodeKind = item.nodeKind === "edge_case" || item.nodeKind === "rule" ? item.nodeKind : "spec_item";
    requirements.push({
      id: item.id,
      title: typeof item.title === "string" ? item.title : item.id,
      ears: typeof item.ears === "string" ? item.ears : "",
      oracleSketch: typeof item.oracleSketch === "string" ? item.oracleSketch : "",
      touches: [],
      trivial: item.trivial === true,
      nodeKind,
      kind,
      entryPoint: typeof item.entryPoint === "string" && item.entryPoint.length > 0 ? item.entryPoint : "index.ts",
      files: [],
      contractId: null,
      entityId: null,
      ruleId: typeof item.ruleId === "string" ? item.ruleId : null,
    });
  }
  return requirements;
}

/**
 * Mechanical cleanup for feature-planner@1 before schema parse: stringify example
 * fields, pin write scopes to concrete files, and inherit entity tags.
 */
export function normalizeFeaturePlanPayload(raw: unknown, context: FeaturePlanNormalizeContext): unknown {
  if (!isRecord(raw)) return raw;
  const payload = structuredClone(raw);
  nullBlankExportNames(payload);
  stringifyExample(payload.journey_check);
  const groups = ["tasks", "wiring_tasks"] as const;
  const tasks: Record<string, unknown>[] = [];
  for (const key of groups) {
    const list = payload[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!isRecord(item)) continue;
      tasks.push(item);
    }
  }
  if (isRecord(payload.feature_integration)) tasks.push(payload.feature_integration);
  for (const task of tasks) prepareTask(task, context);
  deoverlapTasks(tasks, context);
  for (const task of tasks) normalizeTaskUnitChecks(task);
  const journey = payload.journey_check;
  const integration = payload.feature_integration;
  if (isRecord(integration)) {
    // Code owns the integration dependencies: the slot waits for every leaf and wiring task.
    const integrationId = typeof integration.id === "string" ? integration.id : "";
    const upstream = tasks
      .filter((task) => task !== integration && task.task_type !== "feature_integration")
      .map((task) => (typeof task.id === "string" ? task.id : ""))
      .filter((id) => id.length > 0 && id !== integrationId);
    integration.depends_on = [...new Set([...readStrings(integration.depends_on), ...upstream])];
  }
  if (isRecord(journey) && isRecord(integration)) {
    const journeyId = typeof journey.id === "string" ? journey.id : "";
    const checks = Array.isArray(integration.checks) ? integration.checks : [];
    const present = checks.some((check) => isRecord(check) && check.id === journeyId && journeyId.length > 0);
    if (!present && journeyId.length > 0) integration.checks = [...checks, structuredClone(journey)];
  }
  return payload;
}

/**
 * A check or held-back case names its entry point; its export name is either a non-empty string or null. A missing, empty
 * or non-string export name becomes null (WP10.3), so the schema reads it as "exports nothing" instead of failing the feature.
 */
function nullBlankExportNames(value: unknown, depth = 0): void {
  if (depth > 12 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) nullBlankExportNames(item, depth + 1);
    return;
  }
  const record = value as Record<string, unknown>;
  if ("entry_point" in record) {
    const name = record.export_name;
    if (typeof name !== "string" || name.trim().length === 0) record.export_name = null;
  }
  for (const child of Object.values(record)) nullBlankExportNames(child, depth + 1);
}

export function normalizeOracleAuthorPayload(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const payload = structuredClone(raw);
  const held = Array.isArray(payload.held_back) ? payload.held_back : [];
  const ids = new Set<string>();
  for (const item of held) {
    if (!isRecord(item)) continue;
    if (typeof item.input !== "string") item.input = jsonString(item.input);
    if (typeof item.expected !== "string") item.expected = jsonString(item.expected);
    if (typeof item.assertion !== "string") item.assertion = jsonString(item.assertion);
    if (typeof item.check_id === "string") ids.add(item.check_id);
  }
  if (Array.isArray(payload.rubrics)) {
    payload.rubrics = payload.rubrics
      .filter((rubric) => isRecord(rubric) && typeof rubric.check_id === "string" && ids.has(rubric.check_id))
      .map((rubric) => {
        if (!isRecord(rubric)) return rubric;
        const next = { ...rubric };
        if (typeof next.threshold === "number" && Number.isFinite(next.threshold)) next.threshold = String(next.threshold);
        if (Array.isArray(next.criteria)) {
          next.criteria = next.criteria.filter((item): item is string => typeof item === "string" && item.length > 0).join("; ");
        }
        return next;
      });
  }
  return payload;
}

export function assertPlannerCandidate(
  raw: unknown,
  featureId: string,
  context: PlanContext | null,
  options: { readonly requireLeafRequirements?: boolean; readonly checkDelivers?: boolean } = {},
): void {
  const doc = FeaturePlannerV1Schema.parse(raw, featureId);
  if (context) validateFeaturePlan(doc, context, { requireLeafRequirements: options.requireLeafRequirements === true, checkDelivers: options.checkDelivers === true });
}

const BARE_EXPORT = /^[A-Za-z_$][\w$]*$/;
const CHECK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,80}$/;

function primaryScopeFile(task: Record<string, unknown>): string | null {
  const scope = readStrings(task.write_scope);
  return (
    scope.find((entry) => !entry.startsWith("#") && /\.[a-z0-9]{1,5}$/i.test(entry)) ??
    scope.find((entry) => !entry.startsWith("#") && entry.includes("/")) ??
    null
  );
}

/**
 * Ensures unit checks always name a concrete file path in `entry_point` plus an explicit `export_name`,
 * never a bare function identifier that the check runner cannot locate on disk (B1).
 */
function normalizeTaskUnitChecks(task: Record<string, unknown>): void {
  if (!Array.isArray(task.checks)) return;
  const targetFile = primaryScopeFile(task);
  if (targetFile === null) return;
  for (const check of task.checks) {
    if (!isRecord(check)) continue;
    const kind = typeof check.kind === "string" ? check.kind : "unit";
    if (kind !== "unit") continue;
    const ep = typeof check.entry_point === "string" ? check.entry_point.trim() : "";
    if (BARE_EXPORT.test(ep)) {
      if (typeof check.export_name !== "string" || check.export_name.trim().length === 0) {
        check.export_name = ep;
      }
      check.entry_point = targetFile;
    }
  }
}

/**
 * Last-resort cover for a plan whose only remaining error is a missing visible check.
 * Adds one module check whose entry point is the owning leaf's concrete file and export name.
 * Returns null when the error is something else, or the owner exports no bare name.
 */
export function attachExportVisibleCheck(raw: unknown, error: unknown): Record<string, unknown> | null {
  if (!(error instanceof FeaturePlanError) || error.code !== "missing_visible_check") return null;
  const requirementId = error.details.nodeId;
  if (typeof requirementId !== "string" || requirementId.length === 0) return null;
  if (!isRecord(raw)) return null;
  const next = structuredClone(raw);
  const lists = [next.tasks, next.wiring_tasks];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!isRecord(item) || item.task_type !== "leaf") continue;
      if (!Array.isArray(item.requirements) || !item.requirements.includes(requirementId)) continue;
      const exportName = readStrings(item.exports).find((name) => BARE_EXPORT.test(name));
      if (exportName === undefined) continue;
      const targetFile = primaryScopeFile(item) ?? `src/${exportName}.ts`;
      const checks = Array.isArray(item.checks) ? item.checks : [];
      const id = nextCheckId(requirementId, checkIds(next));
      item.checks = [
        ...checks,
        {
          id,
          kind: "unit",
          requirement_ids: [requirementId],
          visibility: "visible",
          entry_point: targetFile,
          export_name: exportName,
          example: {
            input: `call ${exportName}`,
            expected: "ok",
            assertion: 'expect(result.value).toBe("ok")',
          },
        },
      ];
      return next;
    }
  }
  return null;
}

function checkIds(raw: Record<string, unknown>): Set<string> {
  const ids = new Set<string>();
  const take = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    for (const item of value) {
      if (!isRecord(item)) continue;
      if (typeof item.id === "string") ids.add(item.id);
      if (!Array.isArray(item.checks)) continue;
      for (const check of item.checks) {
        if (isRecord(check) && typeof check.id === "string") ids.add(check.id);
      }
    }
  };
  take(raw.tasks);
  take(raw.wiring_tasks);
  if (isRecord(raw.feature_integration)) take([raw.feature_integration]);
  if (isRecord(raw.journey_check) && typeof raw.journey_check.id === "string") ids.add(raw.journey_check.id);
  return ids;
}

function nextCheckId(requirementId: string, used: Set<string>): string {
  const cleaned = requirementId.replace(/[^A-Za-z0-9._:-]/g, "-");
  const base = (`visible-${cleaned}`.slice(0, 80) || "visible-export");
  let id = CHECK_ID.test(base) ? base : "visible-export";
  let n = 2;
  while (used.has(id) && n < 50) {
    const suffix = `-${String(n)}`;
    const stem = base.slice(0, Math.max(1, 80 - suffix.length));
    id = `${stem}${suffix}`;
    n += 1;
  }
  return id;
}

export function assertOracleCandidate(raw: unknown, input: unknown, repair: boolean): void {
  const doc = OracleAuthorV1Schema.parse(raw);
  const issues: string[] = [];
  const messages: string[] = [];
  for (const item of doc.heldBack) {
    const lint = lintHeldBack(item);
    if (lint.length === 0) continue;
    issues.push(...lint.map((issue) => issue.code));
    messages.push(`Hidden check ${item.checkId} failed oracle lint (${lint.map((issue) => issue.code).join(", ")})`);
  }
  if (!repair) {
    const requirements = oracleRequirementsFromModelInput(input);
    if (requirements) {
      try {
        assertDiversePools(requirements, doc.heldBack);
      } catch (error) {
        messages.push(formatFeaturePlanError(error));
      }
    }
    try {
      assertRubrics(doc);
    } catch (error) {
      messages.push(formatFeaturePlanError(error));
    }
  }
  if (messages.length > 0) {
    throw new FeaturePlanError("oracle_lint", messages.join("; "), { issues });
  }
}

export function repairParallelWriteScopes(
  input: CompilationInput,
  diagnostics: readonly CompilationDiagnostic[],
): CompilationInput | null {
  const relevant = diagnostics.filter((item) => SCOPE_REPAIR_CODES.has(item.code));
  if (relevant.length === 0) return null;
  const affected = new Set(relevant.flatMap((item) => item.taskIds));
  const colliding = new Set(relevant.flatMap((item) => item.paths.map((file) => normalizePath(file).toLowerCase())));
  const used = new Set<string>();
  for (const task of input.tasks) {
    for (const pattern of [...task.writeScope, ...task.primaryFiles]) {
      const normalized = normalizePath(pattern);
      if (shouldNamespace(task.id, normalized, affected, colliding)) continue;
      used.add(normalized.toLowerCase());
    }
  }
  const replacements = new Map<string, string>();
  const replacementFor = (task: PlanTask): string => {
    const existing = replacements.get(task.id);
    if (existing) return existing;
    const allocated = allocateConcreteFile(task, used);
    replacements.set(task.id, allocated);
    return allocated;
  };
  let changed = false;
  const tasks = input.tasks.map((task) => {
    const writeScope = task.writeScope.map((pattern) => rewritePath(task, pattern, affected, colliding, replacementFor, () => {
      changed = true;
    }));
    const primaryFiles = task.primaryFiles.map((pattern) => rewritePath(task, pattern, affected, colliding, replacementFor, () => {
      changed = true;
    }));
    if (writeScope.join("\n") === task.writeScope.join("\n") && primaryFiles.join("\n") === task.primaryFiles.join("\n")) {
      return task;
    }
    return { ...task, writeScope, primaryFiles };
  });
  if (!changed) return null;
  return { ...input, tasks };
}

export function syncFeaturePlanWriteScopes(plans: FeaturePlanDocument[], repaired: CompilationInput): void {
  const byId = new Map(repaired.tasks.map((task) => [task.id, task]));
  for (let index = 0; index < plans.length; index += 1) {
    const plan = plans[index];
    if (!plan) continue;
    const mapTask = (task: PlannedTask): PlannedTask => {
      const compiled = byId.get(task.id);
      if (!compiled) return task;
      const nextScope = compiled.writeScope;
      const nextFiles = compiled.primaryFiles.length > 0 ? compiled.primaryFiles : compiled.writeScope;
      if (sameList(task.writeScope, nextScope) && sameList(task.files, nextFiles)) return task;
      return { ...task, writeScope: nextScope, files: nextFiles };
    };
    plans[index] = {
      ...plan,
      tasks: plan.tasks.map(mapTask),
      integration: mapTask(plan.integration),
    };
  }
}

function prepareTask(task: Record<string, unknown>, context: FeaturePlanNormalizeContext): void {
  stringifyExampleList(task.checks);
  const taskId = typeof task.id === "string" && task.id.length > 0 ? task.id : "task";
  const taskSlug = featureSlugOf(taskId);
  const files = normalizeFiles(readStrings(task.files), rootOf(context), taskSlug);
  task.files = files;
  // The model no longer writes write_scope; code pins it to the concrete files.
  task.write_scope = [...files];
  if (!Array.isArray(task.exports)) task.exports = [];
  if (!Array.isArray(task.consumes)) task.consumes = [];
  const contracts = new Set(context.contracts.map((contract) => contract.id));
  const entities = new Map(context.entities.map((entity) => [entity.id, entity]));
  task.contract_ids = readStrings(task.contract_ids).filter((id) => contracts.has(id));
  const entityIds = readStrings(task.entity_ids).filter((id) => entities.has(id));
  task.entity_ids = entityIds;
  const touches = new Set(readStrings(task.touches).filter((tag) => isTouchTag(tag)));
  for (const entityId of entityIds) {
    const entity = entities.get(entityId);
    for (const tag of entity?.touches ?? []) {
      if (isTouchTag(tag)) touches.add(tag);
    }
  }
  if (touches.size === 0) touches.add("route");
  task.touches = [...touches];
  if (task.task_type === "feature_integration") task.integration_slot = "096";
  else task.integration_slot = null;
}

function deoverlapTasks(tasks: readonly Record<string, unknown>[], context: FeaturePlanNormalizeContext): void {
  const root = rootOf(context);
  const used = new Set<string>();
  for (const task of tasks) {
    const taskId = typeof task.id === "string" && task.id.length > 0 ? task.id : "task";
    const files = readStrings(task.files);
    const next: string[] = [];
    for (const file of files) {
      const normalized = normalizePath(file);
      if (!used.has(normalized.toLowerCase())) {
        used.add(normalized.toLowerCase());
        next.push(normalized);
        continue;
      }
      const unique = allocateSlugFile(root, featureSlugOf(taskId), used);
      next.push(unique);
    }
    const clamped = next.slice(0, MAX_FILES);
    if (clamped.length < MIN_FILES) clamped.push(allocateSlugFile(root, featureSlugOf(taskId), used));
    task.files = clamped;
    task.write_scope = [...clamped];
  }
}

function normalizeFiles(files: readonly string[], root: string, taskSlug: string): string[] {
  const next = files.map((file) => namespaceFile(file, root, taskSlug));
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const file of next) {
    const key = file.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(file);
  }
  if (unique.length > MAX_FILES) return unique.slice(0, MAX_FILES);
  if (unique.length === 0) return [`${root}/${taskSlug}.ts`];
  return unique;
}

function namespaceFile(file: string, root: string, taskSlug: string): string {
  const normalized = normalizePath(file);
  if (isConcreteFile(normalized)) return normalized;
  const base = normalized.split("/").pop() || taskSlug;
  const name = base.includes(".") ? base : `${base || taskSlug}.ts`;
  return `${root}/${name}`;
}

function isConcreteFile(value: string): boolean {
  if (value.includes("*") || !value.includes("/")) return false;
  return /\.[A-Za-z0-9]+$/.test(value);
}

function stringifyExampleList(value: unknown): void {
  if (!Array.isArray(value)) return;
  for (const check of value) stringifyExample(check);
}

function stringifyExample(value: unknown): void {
  if (!isRecord(value)) return;
  const example = value.example;
  if (!isRecord(example)) return;
  if (typeof example.input !== "string") example.input = jsonString(example.input);
  if (typeof example.expected !== "string") example.expected = jsonString(example.expected);
  if (typeof example.assertion !== "string") example.assertion = jsonString(example.assertion);
}

function jsonString(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    // A value that cannot be serialised (cycle, BigInt) contributes no text to the prompt line.
    return "";
  }
}

function readStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function readEntities(value: unknown): PlanContext["entities"] {
  if (!Array.isArray(value)) return [];
  const entities: PlanContext["entities"][number][] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string" || item.id.length === 0) continue;
    const touches = Array.isArray(item.touches)
      ? item.touches.filter((tag): tag is PlanContext["entities"][number]["touches"][number] => typeof tag === "string" && isTouchTag(tag))
      : [];
    entities.push({
      id: item.id,
      title: typeof item.title === "string" ? item.title : item.id,
      touches,
    });
  }
  return entities;
}

function normalizePath(value: string): string {
  return value.replaceAll("\\", "/").replace(/^\.\//, "");
}

function shouldNamespace(
  taskId: string,
  pattern: string,
  affected: ReadonlySet<string>,
  colliding: ReadonlySet<string>,
): boolean {
  return affected.has(taskId) && (pattern.includes("**") || colliding.has(pattern.toLowerCase()));
}

function rewritePath(
  task: PlanTask,
  pattern: string,
  affected: ReadonlySet<string>,
  colliding: ReadonlySet<string>,
  replacementFor: (task: PlanTask) => string,
  mark: () => void,
): string {
  const normalized = normalizePath(pattern);
  if (!shouldNamespace(task.id, normalized, affected, colliding)) return normalized;
  mark();
  return replacementFor(task);
}

function allocateConcreteFile(task: PlanTask, used: Set<string>): string {
  return allocateSlugFile(`src/${featureSlugOf(task.featureId)}`, featureSlugOf(task.id), used);
}

function allocateSlugFile(root: string, taskSlug: string, used: Set<string>): string {
  let candidate = `${root}/${taskSlug}.ts`;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${root}/${taskSlug}-${String(suffix)}.ts`;
    suffix += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
