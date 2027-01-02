/** Module-level constants and helpers shared by PlanningStage and its method groups. */

import { ORACLE_AUTHOR_GUIDE_PROMPT } from "../prompts/feature-planning.js";
import { FEATURE_PLANNER_GUIDE_PROMPT } from "../prompts/feature-planning.js";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  FeaturePlanningSession,
  isNextjs,
  nextRouteFile,
  type ArchitectureContext,
  type EndpointInput,
  type FeaturePlanDocument,
  type GateRoute,
  type HeldBackCase,
  type FeaturePlanModelRoster,
  type OwnershipMap,
  type RequiredRouteFile,
  type ScreenInput,
  type SealReceipt,
  navScreens,
} from "@ef-harness/planner";

import type { ModelSession } from "../models/model-session.js";
import { JsonPatchError, applyJsonPatch, parsePatchResponse } from "@ef-harness/shared-contracts";
import type {
  CompiledTaskSummary,
  PlanningContractSpec,
  PlanningFeatureSpec,
  PlanningRequirementSpec,
} from "./planning-stage.js";

export const DEFAULT_ROSTER: FeaturePlanModelRoster = {
  families: [
    {
      id: "planner-family",
      models: [
        { id: "planner-senior", tier: "senior" },
        { id: "planner-mid", tier: "mid" },
        { id: "planner-cheap", tier: "cheap" },
      ],
    },
    {
      id: "oracle-family",
      models: [
        { id: "oracle-senior", tier: "senior" },
        { id: "oracle-mid", tier: "mid" },
      ],
    },
  ],
};

/**
 * Conservative default ceiling on compiled wave-1 leaf tasks for the whole wave.
 *
 * Spec expansion rewrites each interview criterion into a matrix of requirement specs (~200 specs
 * for a settled 10-criterion interview). Expansion cells are acceptance coverage, not units of
 * work: turning every spec into its own leaf task, documentation shard, and worker session made a
 * small app cost ~200 sessions, which no real build envelope can fund. The ceiling is divided
 * across the active features, and requirement specs are grouped into slice leaves — one leaf per
 * (feature × matrix/screen/flow) where the cells carry that grouping — so each leaf implements a
 * coherent slice. Grouped requirements keep exactly one implementing task and at least one check.
 */
/**
 * Safety bound only. The real wave size is derived from the project context (requirement volume and
 * feature count) so a small site plans a handful of tasks and a large product plans hundreds.
 */
export const DEFAULT_MAX_LEAF_TASKS_TOTAL = 16;

/** Requirement specs a single leaf task is expected to cover; the wave size scales with this ratio. */
export const SPECS_PER_LEAF_TASK = 6;

/** Floor for a tiny project so the wave is still a real breakdown rather than one mega task. */
export const MIN_LEAF_TASKS = 4;

/**
 * Derives the wave size from project context instead of a constant: a small site plans a handful of
 * tasks, a large product plans hundreds, and the safety bound only prevents runaway plans.
 */
export function adaptiveLeafTaskBudget(
  specCount: number,
  featureCount: number,
  safety = 400,
): number {
  const byVolume = Math.ceil(Math.max(0, specCount) / SPECS_PER_LEAF_TASK);
  return Math.min(safety, Math.max(MIN_LEAF_TASKS, featureCount, byVolume));
}

/**
 * Default planning time-box. Past it the stage stops expanding task briefs (and refuses outright if
 * the plan is not traceable yet) instead of spending minutes compiling paperwork.
 */
/**
 * Thinking time is part of the product: a deep plan may legitimately take many minutes, so the
 * default budget is generous (30 min) and only an explicit override can make it shorter.
 */
export const DEFAULT_PLANNING_DEADLINE_MS = 1_800_000;

/** Keeps every fulfilled feature in a parallel planning batch, then reports the first rejection. */
export function collectSettled<T>(settled: readonly PromiseSettledResult<T>[]): {
  readonly fulfilled: T[];
  readonly firstFailure: unknown;
} {
  const fulfilled: T[] = [];
  let firstFailure: unknown;
  for (const item of settled) {
    if (item.status === "fulfilled") fulfilled.push(item.value);
    else if (firstFailure === undefined) firstFailure = item.reason;
  }
  return { fulfilled, firstFailure };
}

export const FEATURE_PLANNER_SCHEMA_GUIDE = FEATURE_PLANNER_GUIDE_PROMPT.text;

export const ORACLE_AUTHOR_SCHEMA_GUIDE = ORACLE_AUTHOR_GUIDE_PROMPT.text;

export interface ArchitectureFacts {
  readonly stack: readonly {
    readonly name: string;
    readonly version?: string;
    readonly boundary?: string;
  }[];
  readonly conventions: readonly string[];
  readonly errorEnvelope: string | undefined;
  readonly adrs: readonly { readonly id: string; readonly title: string }[];
}

/** The feature's one root: its first write path without the trailing glob, else `src/<slug>`. */
export function featureRootOf(feature: {
  readonly id: string;
  readonly slug?: string;
  readonly writePaths?: readonly string[];
}): string {
  const first = (feature.writePaths ?? []).find((entry) => entry.trim().length > 0);
  const cleaned = first
    ?.replaceAll("\\", "/")
    .replace(/\/\*\*$/, "")
    .replace(/\/\*$/, "")
    .replace(/\/+$/, "");
  if (cleaned !== undefined && cleaned.length > 0 && !/\.[A-Za-z0-9]+$/.test(cleaned))
    return cleaned;
  if (cleaned !== undefined && cleaned.length > 0)
    return (
      cleaned.slice(0, Math.max(0, cleaned.lastIndexOf("/"))) || `src/${feature.slug ?? feature.id}`
    );
  return `src/${feature.slug ?? feature.id.replace(/^F-/, "").toLowerCase()}`;
}

/** Features that must be built before this one: declared dependencies plus the ownership map's edges. */
export function upstreamFeaturesOf(
  feature: PlanningFeatureSpec,
  map: OwnershipMap | null,
): string[] {
  const upstream = new Set(feature.dependsOn ?? []);
  for (const edge of map?.featureEdges ?? []) {
    if (edge.to === feature.id) upstream.add(edge.from);
  }
  upstream.delete(feature.id);
  return [...upstream].sort();
}

function splitEndpoint(contract: PlanningContractSpec): {
  method: string | undefined;
  route: string;
} {
  const match = /^(GET|POST|PUT|PATCH|DELETE)\s+(\/\S*)$/i.exec(contract.route.trim());
  return match
    ? { method: match[1]?.toUpperCase(), route: match[2] ?? contract.route }
    : { method: contract.method?.toUpperCase(), route: contract.route.trim() };
}

function endpointOf(contract: PlanningContractSpec): EndpointInput | null {
  const { method, route } = splitEndpoint(contract);
  if (!route.startsWith("/")) return null;
  return {
    ...(method !== undefined ? { method } : {}),
    route,
    contractId: contract.id,
    ...(contract.responseType !== undefined ? { responseType: contract.responseType } : {}),
    ...(contract.statuses !== undefined ? { statuses: contract.statuses } : {}),
  };
}

/**
 * What the feature planner is told about the architecture: stack, its one root, conventions, the
 * endpoints it owns and consumes (with statuses), and what upstream features export. Sorted for a
 * stable prompt prefix.
 */
export function buildFeatureArchitectureContext(input: {
  readonly feature: PlanningFeatureSpec;
  readonly contracts: readonly PlanningContractSpec[];
  readonly facts: ArchitectureFacts;
  readonly upstream: readonly string[];
  readonly exportsByFeature: ReadonlyMap<string, readonly string[]>;
  readonly databaseExists?: boolean;
  readonly screens?: readonly ScreenInput[];
}): ArchitectureContext {
  const owned = input.contracts
    .filter((c) => c.featureId === input.feature.id)
    .flatMap((c) => endpointOf(c) ?? []);
  // What its own pages call counts too: a page that changes another feature's thing has to know that address.
  const called = new Set((input.screens ?? []).flatMap((screen) => screen.calls));
  const consumed = input.contracts
    .filter((c) => c.featureId !== input.feature.id && ((c.consumers ?? []).includes(input.feature.id) || called.has(c.id)))
    .flatMap((c) => endpointOf(c) ?? []);
  const upstreamExports = input.upstream.map((featureId) => {
    const produced = input.contracts
      .filter((c) => c.featureId === featureId)
      .map((c) => c.schemaName);
    const planned = input.exportsByFeature.get(featureId) ?? [];
    return { feature: featureId, exports: [...new Set([...planned, ...produced])].sort() };
  });
  return {
    featureRoot: featureRootOf(input.feature),
    ...(input.databaseExists === true ? { databaseExists: true as const } : {}),
    stack: input.facts.stack,
    conventions: input.facts.conventions,
    ...(input.facts.errorEnvelope !== undefined
      ? { errorEnvelope: input.facts.errorEnvelope }
      : {}),
    ownedEndpoints: owned,
    consumedEndpoints: consumed,
    upstreamExports,
    adrs: input.facts.adrs,
    requiredRouteFiles: requiredRouteFilesFor(input.feature, input.facts),
    ...(input.screens?.length ? { screens: input.screens } : {}),
  };
}

/** The pages the accepted architecture gives each feature (`screen:` nodes). */
export function readScreensByFeature(db: { readonly writer: { all: (sql: string) => readonly unknown[] } }): Map<string, ScreenInput[]> {
  const screens = new Map<string, ScreenInput[]>();
  const rows = db.writer.all("SELECT fields FROM nodes WHERE id LIKE 'screen:%' AND kind = 'arch_node' AND status = 'active' ORDER BY id") as readonly { fields?: unknown }[];
  for (const row of rows) {
    const fields = JSON.parse(String(row.fields ?? "{}")) as { route?: unknown; purpose?: unknown; screen_owner?: unknown; calls?: unknown; signed_in?: unknown; reached_from?: unknown; page_title?: unknown };
    if (typeof fields.route !== "string" || typeof fields.screen_owner !== "string") continue;
    const list = screens.get(fields.screen_owner) ?? [];
    list.push({ route: fields.route, purpose: String(fields.purpose ?? ""), calls: Array.isArray(fields.calls) ? fields.calls.map(String) : [], ...(navScreens([fields])[0] ?? {}) });
    screens.set(fields.screen_owner, list);
  }
  return screens;
}

/**
 * Next.js route files for this feature's `names` (page_route / http_route), the same entries
 * `readFeatureRoutes` reads. Other stacks get an empty list so G2 is not invented here.
 * The file path is `nextRouteFile` — `[id]` segments are not computed locally.
 */
export function requiredRouteFilesFor(
  feature: { readonly id: string; readonly names?: PlanningFeatureSpec["names"] },
  facts: ArchitectureFacts,
): RequiredRouteFile[] {
  if (!facts.stack.some((item) => isNextjs(item.name))) return [];
  const files: RequiredRouteFile[] = [];
  for (const name of feature.names ?? []) {
    if (name.kind !== "page_route" && name.kind !== "http_route") continue;
    const route = routePathOf(name.value);
    if (route.length === 0) continue;
    const gate: GateRoute = { featureId: feature.id, kind: name.kind, value: route };
    files.push({ kind: name.kind, route, file: nextRouteFile(gate) });
  }
  return files;
}

function routePathOf(value: string): string {
  const trimmed = value.trim();
  const embedded = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S+)$/i.exec(trimmed);
  return embedded?.[1] ?? trimmed;
}

export const MAX_FEATURE_REPAIRS = 2;

export interface FeatureSessionFactory {
  sessionFor(role: string, featureId: string): ModelSession;
}

export interface PatchedOutputOptions {
  /**
   * When set, `removeTaskIds` may only name these tasks (the ones the gaps named).
   * Any other removal is rejected and the base plan is left unchanged.
   */
  readonly removableTaskIds?: readonly string[];
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

export function isSemanticRepair(response: Record<string, unknown>): boolean {
  return "addTasks" in response || "changeTasks" in response || "removeTaskIds" in response || "reasons" in response;
}

/**
 * Applies `{ addTasks, changeTasks, removeTaskIds, reasons }` onto a feature plan.
 * Unchanged tasks keep their original objects so their author hash stays the same.
 */
export function applySemanticRepair(
  response: Record<string, unknown>,
  base: Record<string, unknown>,
  options: PatchedOutputOptions | undefined,
): Record<string, unknown> | string {
  const tasks = base.tasks;
  if (!Array.isArray(tasks)) return "the feature plan has no tasks array";
  const removeIds = stringList(response.removeTaskIds);
  if (options?.removableTaskIds !== undefined) {
    const allowed = new Set(options.removableTaskIds);
    const illegal = removeIds.filter((id) => !allowed.has(id));
    if (illegal.length > 0) return `refused to remove tasks not named in the gaps: ${illegal.join(", ")}`;
  }
  const integrationId = isJsonRecord(base.integration) && typeof base.integration.id === "string" ? base.integration.id : "";
  if (integrationId.length > 0 && removeIds.includes(integrationId)) return "refused to remove the feature integration task";
  const removed = new Set(removeIds);
  const next = tasks.filter((task) => !(isJsonRecord(task) && typeof task.id === "string" && removed.has(task.id)));
  let integration = base.integration;
  const changes = Array.isArray(response.changeTasks) ? response.changeTasks : [];
  for (const change of changes) {
    if (!isJsonRecord(change) || typeof change.id !== "string" || change.id.length === 0) return "a changeTasks entry has no id";
    // The integration slot is a real task the model may legitimately ask to update. Merge safe fields while
    // keeping its identity, taskType and integrationSlot immutable; applyValidatedPatch rebuilds dependsOn.
    if (integrationId.length > 0 && change.id === integrationId && isJsonRecord(integration)) {
      const safePatch: Record<string, unknown> = {};
      for (const key of ["goal", "behaviors", "checks", "contractIds", "entityIds", "exports", "consumes", "files", "writeScope", "touches", "requirementIds", "delivers", "level"] as const) {
        if (key in change) safePatch[key] = change[key];
      }
      integration = { ...integration, ...safePatch };
      continue;
    }
    const index = next.findIndex((task) => isJsonRecord(task) && task.id === change.id);
    if (index < 0) return `changeTasks names unknown task ${change.id}`;
    const current = next[index];
    if (!isJsonRecord(current)) return `changeTasks names unknown task ${change.id}`;
    next[index] = { ...current, ...change };
  }
  const adds = Array.isArray(response.addTasks) ? response.addTasks : [];
  for (const add of adds) {
    if (!isJsonRecord(add) || typeof add.id !== "string" || add.id.length === 0) return "an addTasks entry has no id";
    if (next.some((task) => isJsonRecord(task) && task.id === add.id)) return `addTasks duplicates ${add.id}`;
    next.push(add);
  }
  return { ...base, tasks: next, integration };
}

/**
 * Applies a patch-shaped repair response to the previous output. A full replacement (it carries
 * `schema`) is accepted as is. An R2 repair `{ addTasks, changeTasks, removeTaskIds, reasons }`
 * is applied onto the current plan. Returns the new output, or the reason it cannot be used.
 */
export function applyPatchedOutput(
  response: Record<string, unknown> | undefined,
  base: Record<string, unknown>,
  options?: PatchedOutputOptions,
): Record<string, unknown> | string {
  if (response === undefined) return "the response was not JSON";
  if (isSemanticRepair(response) && !("patch" in response)) return applySemanticRepair(response, base, options);
  if ("schema" in response && !("patch" in response)) return response;
  try {
    const next: unknown = applyJsonPatch(base, parsePatchResponse(response));
    return isJsonRecord(next) ? next : "the patched output is not an object";
  } catch (error) {
    return error instanceof JsonPatchError
      ? error.message
      : error instanceof Error
        ? error.message
        : String(error);
  }
}

export function featureIdFromModelInput(input: unknown): string {
  if (isJsonRecord(input) && typeof input.featureId === "string" && input.featureId.length > 0)
    return input.featureId;
  return "feature";
}

export function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function toPlannerRequirementInput(
  req: PlanningRequirementSpec,
  feature: PlanningFeatureSpec,
): Parameters<FeaturePlanningSession["planAndSeal"]>[0]["requirements"][number] {
  const slug = (feature.slug ?? feature.id.replace(/^F-/, "")).toLowerCase();
  const touches = toTouchTags(
    req.touches ?? (req.kind === "api" ? ["route"] : ["interactive_ui", "form_input"]),
  );
  return {
    id: req.id,
    title: req.title,
    ears: req.ears,
    oracleSketch: req.oracleSketch,
    touches,
    trivial: req.trivial ?? false,
    nodeKind: req.nodeKind ?? "spec_item",
    kind: req.kind ?? (feature.surface === "api" ? "api" : "ui"),
    entryPoint:
      req.entryPoint ?? (req.kind === "api" ? `POST /api/${slug}` : `role=button[name=Save]`),
    files: [...(req.files ?? [`src/${slug}/${safeToken(req.id)}.ts`])],
    contractId: req.contractId ?? null,
    entityId: req.entityId ?? null,
    ruleId: req.ruleId ?? null,
  };
}

export function toTouchTags(
  raw: readonly string[],
): Parameters<FeaturePlanningSession["planAndSeal"]>[0]["requirements"][number]["touches"] {
  return raw as Parameters<
    FeaturePlanningSession["planAndSeal"]
  >[0]["requirements"][number]["touches"];
}

/**
 * Stage bound resolution. The bound is a safety valve, so an unusable value (0, negative, NaN)
 * falls back to the configured/parent bound instead of disabling the bound silently.
 */
export function resolveLeafTaskBound(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  const bound = Math.floor(value);
  return bound >= 1 ? bound : fallback;
}

/** Explicit bound or `undefined`; unusable values fall through to the computed wave bound. */
export function resolveOptionalLeafTaskBound(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  const bound = Math.floor(value);
  return bound >= 1 ? bound : undefined;
}

/** Lets the backend answer the app between two pieces of a long list: nothing else runs while one is worked on. */
export const letOthersRun = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A time limit in the words a person uses. */
export const inMinutes = (ms: number): string => (ms < 60_000 ? `${String(Math.ceil(ms / 1_000))} seconds` : `${String(Math.round(ms / 60_000))} minutes`);

/** Time allowed per planned task when the deadline is not set explicitly (BUG-017). */
export const PLANNING_MS_PER_TASK = 45_000;

/** max(the 30 minute floor, tasks × 45 s). The task count is the requirement count at the start of the run. */
export function planningDeadlineFor(taskCount: number, floorMs: number = DEFAULT_PLANNING_DEADLINE_MS): number {
  return Math.max(floorMs, Math.max(0, Math.floor(taskCount)) * PLANNING_MS_PER_TASK);
}

/** Time-box resolution; 0 is legal and means "deadline already blown" (fail closed). */
export function resolvePlanningDeadlineMs(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

/**
 * Default wave execution envelope for the paperwork ratio gate.
 *
 * `FeatureArchitectureSynthesizer` refuses a wave whose paperwork exceeds
 * `FEATURE_ARCH_PAPERWORK_SHARE` (5%) of `waveTokenBudget`. Paperwork grows with the number of
 * requirement specs (~350 tokens of shard text each), so a fixed envelope silently refuses any
 * plan larger than ~28 requirements. Each requirement needs roughly 7k tokens of build work for
 * its own paperwork to fit inside the 5% share, so the default envelope follows the plan size
 * while staying at the 200k floor for small plans.
 */
export function defaultWaveTokenBudget(requirementCount: number): number {
  const perRequirement = 8_000;
  return Math.max(200_000, Math.max(0, requirementCount) * perRequirement);
}

export function toSafeMicroUsd(value: bigint): number {
  if (value <= 0n) return 0;
  if (value >= BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
  return Number(value);
}

export function encodeBigInts(value: unknown): unknown {
  if (typeof value === "bigint") return { $u: value.toString() };
  if (Array.isArray(value)) return value.map((item) => encodeBigInts(item));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = encodeBigInts(item);
    return out;
  }
  return value;
}

function safeToken(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned : "item";
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function parseJsonRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value !== "string" || value.length === 0) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch (error) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

export function verifyCrossWaveConsistency(args: {
  readonly plannedWaves: readonly {
    readonly index: number;
    readonly featureIds: readonly string[];
  }[];
  readonly plannedSpecs: readonly PlanningFeatureSpec[];
  readonly featurePlans: readonly FeaturePlanDocument[];
  readonly sealReceipts: readonly SealReceipt[];
  readonly compiledTasks: readonly CompiledTaskSummary[];
  readonly waveIndexByFeature: ReadonlyMap<string, number>;
}): string[] {
  const errors: string[] = [];
  const planByFeature = new Set(args.featurePlans.map((plan) => plan.featureId));
  const receiptByFeature = new Set(args.sealReceipts.map((receipt) => receipt.featureId));
  const activeFeatureIds = new Set(args.plannedSpecs.map((spec) => spec.id));
  const tasksByFeature = new Map<string, CompiledTaskSummary[]>();
  for (const task of args.compiledTasks) {
    if (task.band === "phase0") continue;
    const list = tasksByFeature.get(task.featureId) ?? [];
    list.push(task);
    tasksByFeature.set(task.featureId, list);
  }

  for (const wave of args.plannedWaves) {
    if (wave.featureIds.length === 0) continue;
    for (const featureId of wave.featureIds) {
      if (!planByFeature.has(featureId)) {
        errors.push(
          `Cross-wave consistency: feature ${featureId} (wave ${String(wave.index)}) is missing a feature plan.`,
        );
      }
      if (!receiptByFeature.has(featureId)) {
        errors.push(
          `Cross-wave consistency: feature ${featureId} (wave ${String(wave.index)}) is missing a sealed check receipt.`,
        );
      }
      const featureTasks = tasksByFeature.get(featureId) ?? [];
      if (featureTasks.length === 0) {
        errors.push(
          `Cross-wave consistency: feature ${featureId} (wave ${String(wave.index)}) compiled zero tasks.`,
        );
      }
      for (const task of featureTasks) {
        if (task.writeScope.length === 0) {
          errors.push(`Cross-wave consistency: task ${task.taskId} has an empty writeScope.`);
        }
      }
    }
  }

  for (const spec of args.plannedSpecs) {
    const specWave = args.waveIndexByFeature.get(spec.id) ?? 1;
    for (const dep of spec.dependsOn ?? []) {
      if (!activeFeatureIds.has(dep)) {
        errors.push(
          `Cross-wave consistency: feature ${spec.id} depends on unknown/unplanned feature ${dep}.`,
        );
        continue;
      }
      const depWave = args.waveIndexByFeature.get(dep) ?? 1;
      if (depWave > specWave) {
        errors.push(
          `Cross-wave consistency: feature ${spec.id} (wave ${String(specWave)}) depends on later-wave feature ${dep} (wave ${String(depWave)}).`,
        );
      }
    }
  }

  return errors;
}

export function isHeldBackCase(value: unknown): value is HeldBackCase {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as { checkId?: unknown; requirementIds?: unknown };
  return typeof record.checkId === "string" && Array.isArray(record.requirementIds);
}

export function cachedFeatureStillMatches(cached: {
  readonly featurePlan: { readonly featureId: string };
}): boolean {
  return cached.featurePlan.featureId.length > 0;
}

export function specItemId(id: string): string {
  if (id.startsWith("SI-") || id.startsWith("rule:") || id.startsWith("spec:")) return id;
  return `SI-${id}`;
}

export function readCheckpointDraft(
  projectDataDir: string,
  onWarn?: (event: string, error: unknown) => void,
): unknown {
  const file = path.join(projectDataDir, "dev-checkpoints", "WI-PROJECT.json");
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as {
      stages?: { architecture?: { accepted?: { synthesis?: { lastDraftRaw?: string } } } };
    };
    const raw = parsed.stages?.architecture?.accepted?.synthesis?.lastDraftRaw;
    if (typeof raw !== "string" || raw.length === 0) return null;
    return JSON.parse(raw) as unknown;
  } catch (error) {
    onWarn?.("planning-stage.read_checkpoint_draft.failed", error);
    return null;
  }
}

export function readFeaturePlanFiles(
  dir: string,
  onWarn?: (event: string, error: unknown) => void,
): unknown[] {
  if (!fs.existsSync(dir)) return [];
  const plans: unknown[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      plans.push(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as unknown);
    } catch (error) {
      // A torn feature file is skipped; the checkpoint still holds the plan.
      onWarn?.("planning-stage.read_feature_plan_files.failed", error);
    }
  }
  return plans;
}
