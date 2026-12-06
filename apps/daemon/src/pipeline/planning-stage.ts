import { RUNTIME_LIMITS } from "../config/runtime-limits.js";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { DuplicateCurrentEdgeError, bindKnowledgeGraph, type ProjectStateDb } from "@ef-harness/db";
import { FlightRecorder } from "../diagnostics/flight-recorder.js";
import {
  DeterministicGraphCompiler,
  FeatureArchitectureSynthesizer,
  FeaturePlanDatabase,
  FeaturePlanError,
  FeaturePlanningSession,
  KnowledgePacketSlicer,
  KnowledgeViewExporter,
  MasterPlanError,
  MasterPlanOrchestrator,
  MasterPlanStore,
  MemoryKnowledgeViewSource,
  PHASE0_FOUNDATION,
  PaperworkBudgetEnvelopeAllocator,
  Phase0RecipeGenerator,
  PlanPreviewBuilder,
  planRequestFromMasterPlan,
  RULE_CATALOG,
  TraceabilitySqlGate,
  TASK_AUTHOR_PROMPT_VERSION,
  TASK_AUTHOR_ROLE_PROMPT,
  TASK_AUTHOR_SCHEMA_GUIDE,
  TASK_AUTHOR_STAGE_GUIDE,
  TASK_DETAIL_SCHEMA,
  authorTasks,
  buildOwnershipMap,
  planAuthorWorld,
  deterministicFeaturePlan,
  deterministicOracle,
  deterministicOracleRepair,
  ledgerRows,
  matchingRules,
  renderGoldPlanPack,
  requiredScreenStates,
  type ArchitectureContext,
  type StoredTaskDetail,
  type TaskAuthorCallMeta,
  type TaskAuthorNode,
  type TaskAuthorPort,
  type CompilationInput,
  type CompilationResult,
  type EndpointInput,
  type CompiledTaskBrief,
  type CurrencyKind,
  type FeatureArchSynthesisResult,
  type FeatureArchitecturePersistResult,
  type FeatureInput as FeatureArchFeatureInput,
  type FeaturePlanDocument,
  type HeldBackCase,
  type FeaturePlanModelRoster,
  type MasterPlan,
  type MasterPlanFeatureInput,
  type MasterPlanRequest,
  type MustBandOversizeRefusal,
  type OwnershipMap,
  type Phase0Recipe,
  type PlanCheck,
  type PlanFeature,
  type PlanPreview,
  type PlanRequirement,
  type PlanTask,
  type PlannerOracleModel,
  type ProjectKind,
  type SealReceipt,
  type SliceEdge,
  type SliceGraph,
  type SliceNode,
  type ViewEdge,
  type ViewNode,
  type WorkerTier,
} from "@ef-harness/planner";

type WorkerBrief = ReturnType<FeaturePlanningSession["authorizeWorker"]>;
import { describePlanArtifact, type LiveActivityEvent } from "../diagnostics/live-activity.js";
import type { ModelGateway } from "../models/model-gateway.js";
import type { ModelSession } from "../models/model-session.js";
import { describeError } from "../diagnostics/describe-error.js";
import { ModelSessionStore, hasSessionTables, sessionDbFromWriter } from "../models/model-session-store.js";
import { serializeForPrompt } from "../models/prompt-serialize.js";
import { JsonPatchError, applyJsonPatch, parsePatchResponse } from "@ef-harness/shared-contracts";
import type { LockedArchitectureSummary } from "./architecture-stage.js";
import {
  assertOracleCandidate,
  assertPlannerCandidate,
  featureSlugOf,
  formatFeaturePlanError,
  normalizeFeaturePlanPayload,
  normalizeOracleAuthorPayload,
  planContextFromModelInput,
  repairParallelWriteScopes,
  syncFeaturePlanWriteScopes,
} from "./feature-plan-guard.js";

const DEFAULT_ROSTER: FeaturePlanModelRoster = {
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

export interface PlanningRequirementSpec {
  readonly id: string;
  readonly featureId: string;
  readonly title: string;
  readonly ears: string;
  readonly oracleSketch: string;
  readonly touches?: readonly string[];
  readonly trivial?: boolean;
  readonly nodeKind?: "spec_item" | "edge_case" | "rule";
  readonly kind?: "api" | "ui" | "unit";
  readonly entryPoint?: string;
  readonly files?: readonly string[];
  readonly contractId?: string | null;
  readonly entityId?: string | null;
  readonly ruleId?: string | null;
  readonly risk?: "low" | "medium" | "high";
  readonly sensitivities?: readonly ("auth" | "payments" | "pii")[];
}

export interface PlanningFeatureSpec {
  readonly id: string;
  readonly slug?: string;
  readonly title: string;
  readonly dependsOn?: readonly string[];
  readonly verticalSlice?: boolean;
  readonly active?: boolean;
  readonly surface?: "web" | "api" | "cli" | "headless";
  readonly writePaths?: readonly string[];
  readonly endpoints?: FeatureArchFeatureInput["endpoints"];
  readonly cliCommands?: FeatureArchFeatureInput["cliCommands"];
  readonly seams?: FeatureArchFeatureInput["seams"];
  readonly transitions?: FeatureArchFeatureInput["transitions"];
  readonly failureModes?: readonly string[];
  readonly journey?: readonly string[];
  readonly screens?: readonly unknown[];
  readonly routeHints?: readonly string[];
  readonly tags?: readonly string[];
  readonly schemaDeltas?: FeatureArchFeatureInput["schemaDeltas"];
  readonly rules?: FeatureArchFeatureInput["rules"];
  readonly sequenceMermaid?: string;
  readonly stateMermaid?: string;
}

export interface PlanningContractSpec {
  readonly id: string;
  readonly featureId: string;
  readonly title: string;
  readonly entryPoint: string;
  readonly schemaName: string;
  readonly route: string;
  readonly schemaText?: string;
  readonly consumers?: readonly string[];
  readonly method?: string;
  readonly responseType?: string;
  readonly requestType?: string;
  readonly statuses?: readonly { readonly code: number; readonly errorCode?: string; readonly when: string }[];
}

export interface PlanningEntitySpec {
  readonly id: string;
  readonly featureId: string;
  readonly title: string;
  readonly touches?: readonly string[];
  readonly table?: string;
  readonly columns?: readonly { readonly name: string; readonly type: string; readonly nullable: boolean }[];
  readonly relations?: readonly unknown[];
}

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
export function adaptiveLeafTaskBudget(specCount: number, featureCount: number, safety = 400): number {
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

export const FEATURE_PLANNER_SCHEMA_GUIDE = [
  "Closed feature-planner@1 keys only: schema, tasks, wiring_tasks, journey_check, feature_integration.",
  'schema must be "feature-planner@1".',
  "Each task, wiring task, and feature_integration has only these keys: id, goal, files, touches, requirements, depends_on, level, behaviors, task_type, checks, contract_ids, entity_ids, exports, consumes.",
  'Code sets write_scope (it equals files), integration_slot ("096" for feature_integration, null otherwise) and the feature_integration depends_on (every leaf). Do NOT write write_scope, integration_slot, or depends_on on feature_integration.',
  'task_type is "leaf" | "wiring" | "feature_integration". Never use the key "type".',
  'level is "Junior" | "Mid" | "Senior".',
  "behaviors is an array of 1 to 6 short, individually verifiable behaviors. A task that covers several related behaviors lists each one.",
  "exports lists the names this task makes public to later tasks (for example a function or type name). consumes is [{ \"feature\": \"F-Other\", \"export\": \"name\" }] and may only cite upstream exports supplied in input.architectureContext.upstreamExports.",
  "checks and journey_check use only these 7 keys: id, kind, requirement_ids, visibility, entry_point, export_name, example.",
  'visibility is "visible". kind is "api" | "ui" | "unit". example has only these 3 keys: input, expected, assertion.',
  "example.input, example.expected, and example.assertion MUST ALL be non-empty JSON strings. NEVER nest a JSON object or array in those fields.",
  "input.architectureContext.featureRoot is this feature's one root directory. Each task's files MUST be 1-5 concrete file paths strictly under that root (or under tests/<slug>/). NEVER use shared paths like src/shared/... and NEVER write into another feature's directory. Use the featureRoot value verbatim; do not invent another root.",
  'Every file in files is a concrete path ("src/features/deck/deck-service.ts"), never a bare directory and never "**". No two tasks, including feature_integration, share a file.',
  "feature_integration.checks MUST include a check whose id equals journey_check.id.",
  "contract_ids and entity_ids MUST ONLY cite ids supplied in input.contracts and input.entities. Whenever entity_ids includes an entity, task.touches MUST include every tag in that entity's touches.",
  "A check of kind api may only call an endpoint listed in input.architectureContext.ownedEndpoints or consumedEndpoints, and its assertion may only read response fields named in that endpoint's response type.",
  "Every check in tasks[].checks, journey_check, and feature_integration.checks obeys the oracle lint:",
  "example.assertion MUST contain at least one concrete expect(...) or assert(...) call, for example expect(res.status).toBe(200). NEVER use plain English without expect( or assert(. NEVER use tautologies such as expect(true).toBe(true), .toBeDefined(), or .toBeTruthy().",
  'If kind is "api", entry_point, input, expected, and assertion together MUST include a route starting with / and an HTTP status code such as 200, 400, or 401.',
  'If kind is "ui", the check MUST reference an accessible hook (getByRole(...), getByLabelText(...), getByTestId(...), aria-label, or data-testid) and NEVER Tailwind utility classes (bg-*, text-*, flex-*, className).',
  "NEVER reference Date.now(), sleep(), setTimeout(), setInterval(), a non-loopback https:// URL, or a private src/... file path inside check input, expected, assertion, or entry_point.",
  "Every supplied requirement id appears in some tasks[].requirements.",
  "Do not invent keys: type, name, title, description, status, priority, wave, featureId.",
].join("\n");

export const ORACLE_AUTHOR_SCHEMA_GUIDE = [
  "Closed oracle-author@1 keys only: schema, held_back, rubrics.",
  'schema must be "oracle-author@1".',
  "held_back items have only: check_id, requirement_ids, input, expected, rule_id, diversity, kind, entry_point, export_name, assertion.",
  "input, expected, and assertion MUST be non-empty strings. NEVER nest a JSON object or array.",
  'diversity is "happy" | "boundary" | "negative" | "adversarial".',
  "rubrics items have only: check_id, criteria, threshold.",
  'criteria is one non-empty string (join multiple sentences with "; "). threshold is a non-empty string such as "1.0" or "all checks pass", never a bare number.',
  'Diversity floor: for EVERY supplied non-trivial requirement id, emit at least 3 held_back cases covering ALL THREE diversities "happy", "boundary", and "negative" (plus optional "adversarial").',
  "Rubric integrity: every rubrics[].check_id MUST exactly match a check_id present in held_back[].",
  "Every held_back case MUST contain a concrete expect(...) or assert(...) call and must not be a tautology (expect(true).toBe(true), .toBeDefined(), .toBeTruthy()).",
  'If kind is "api", include a route starting with / and an HTTP status code. If kind is "ui", reference an accessible role, label, or data-testid and do not mention Tailwind classes.',
  "NEVER reference Date.now(), sleep(), setTimeout(), setInterval(), a live non-loopback URL, or a private src/... path.",
].join("\n");

interface ArchitectureFacts {
  readonly stack: readonly { readonly name: string; readonly version?: string; readonly boundary?: string }[];
  readonly conventions: readonly string[];
  readonly errorEnvelope: string | undefined;
  readonly adrs: readonly { readonly id: string; readonly title: string }[];
}

/** The feature's one root: its first write path without the trailing glob, else `src/<slug>`. */
export function featureRootOf(feature: { readonly id: string; readonly slug?: string; readonly writePaths?: readonly string[] }): string {
  const first = (feature.writePaths ?? []).find((entry) => entry.trim().length > 0);
  const cleaned = first?.replaceAll("\\", "/").replace(/\/\*\*$/, "").replace(/\/\*$/, "").replace(/\/+$/, "");
  if (cleaned !== undefined && cleaned.length > 0 && !/\.[A-Za-z0-9]+$/.test(cleaned)) return cleaned;
  if (cleaned !== undefined && cleaned.length > 0) return cleaned.slice(0, Math.max(0, cleaned.lastIndexOf("/"))) || `src/${feature.slug ?? feature.id}`;
  return `src/${feature.slug ?? feature.id.replace(/^F-/, "").toLowerCase()}`;
}

/** Features that must be built before this one: declared dependencies plus the ownership map's edges. */
function upstreamFeaturesOf(feature: PlanningFeatureSpec, map: OwnershipMap | null): string[] {
  const upstream = new Set(feature.dependsOn ?? []);
  for (const edge of map?.featureEdges ?? []) {
    if (edge.to === feature.id) upstream.add(edge.from);
  }
  upstream.delete(feature.id);
  return [...upstream].sort();
}

function splitEndpoint(contract: PlanningContractSpec): { method: string | undefined; route: string } {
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
function buildFeatureArchitectureContext(input: {
  readonly feature: PlanningFeatureSpec;
  readonly contracts: readonly PlanningContractSpec[];
  readonly facts: ArchitectureFacts;
  readonly upstream: readonly string[];
  readonly exportsByFeature: ReadonlyMap<string, readonly string[]>;
}): ArchitectureContext {
  const owned = input.contracts.filter((c) => c.featureId === input.feature.id).flatMap((c) => endpointOf(c) ?? []);
  const consumed = input.contracts
    .filter((c) => c.featureId !== input.feature.id && (c.consumers ?? []).includes(input.feature.id))
    .flatMap((c) => endpointOf(c) ?? []);
  const upstreamExports = input.upstream.map((featureId) => {
    const produced = input.contracts.filter((c) => c.featureId === featureId).map((c) => c.schemaName);
    const planned = input.exportsByFeature.get(featureId) ?? [];
    return { feature: featureId, exports: [...new Set([...planned, ...produced])].sort() };
  });
  return {
    featureRoot: featureRootOf(input.feature),
    stack: input.facts.stack,
    conventions: input.facts.conventions,
    ...(input.facts.errorEnvelope !== undefined ? { errorEnvelope: input.facts.errorEnvelope } : {}),
    ownedEndpoints: owned,
    consumedEndpoints: consumed,
    upstreamExports,
    adrs: input.facts.adrs,
  };
}

const MAX_FEATURE_REPAIRS = 2;

interface FeatureSessionFactory {
  sessionFor(role: string, featureId: string): ModelSession;
}

/**
 * Applies a patch-shaped repair response to the previous output. A full replacement (it carries
 * `schema`) is accepted as is. Returns the new output, or the reason it cannot be used.
 */
function applyPatchedOutput(response: Record<string, unknown> | undefined, base: Record<string, unknown>): Record<string, unknown> | string {
  if (response === undefined) return "the response was not JSON";
  if ("schema" in response && !("patch" in response)) return response;
  try {
    const next: unknown = applyJsonPatch(base, parsePatchResponse(response));
    return isJsonRecord(next) ? next : "the patched output is not an object";
  } catch (error) {
    return error instanceof JsonPatchError ? error.message : error instanceof Error ? error.message : String(error);
  }
}

function featureIdFromModelInput(input: unknown): string {
  if (isJsonRecord(input) && typeof input.featureId === "string" && input.featureId.length > 0) return input.featureId;
  return "feature";
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export interface PlanningStageOptions {
  readonly stateDb: ProjectStateDb;
  readonly workspaceDir: string;
  readonly modelGateway?: ModelGateway;
  readonly featureModel?: PlannerOracleModel;
  readonly slicer?: KnowledgePacketSlicer;
  readonly now?: () => number;
  /**
   * Explicit upper bound on compiled wave-1 leaf tasks per feature. When omitted, the bound is
   * `max(1, floor(maxLeafTasksTotal / activeFeatureCount))` so the wave stays inside the total
   * ceiling. Requirements beyond the bound are grouped into shared slice leaves, never dropped.
   */
  readonly maxLeafTasksPerFeature?: number;
  /**
   * Hard ceiling on compiled wave-1 leaf tasks across every feature of the wave; leaves over the
   * ceiling are merged, never dropped. Defaults to {@link DEFAULT_MAX_LEAF_TASKS_TOTAL}.
   */
  readonly maxLeafTasksTotal?: number;
  /**
   * Planning time-box in milliseconds. Defaults to {@link DEFAULT_PLANNING_DEADLINE_MS}.
   */
  readonly planningDeadlineMs?: number;
  readonly onLog?: (level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void;
  readonly flightRecorder?: FlightRecorder;
  readonly onActivity?: (event: LiveActivityEvent, opts?: { readonly ephemeral?: boolean }) => void;
}

export interface PlanningStageInput {
  readonly projectId?: string;
  readonly workItemId?: string;
  readonly projectKind?: ProjectKind;
  readonly architecture?: LockedArchitectureSummary;
  readonly features: readonly PlanningFeatureSpec[];
  readonly requirements: readonly PlanningRequirementSpec[];
  readonly contracts?: readonly PlanningContractSpec[];
  readonly entities?: readonly PlanningEntitySpec[];
  readonly stackOverview?: string;
  readonly universalRules?: readonly string[];
  readonly currency?: CurrencyKind;
  readonly totalBudgetUnits?: bigint;
  readonly plannedPaperworkUnits?: bigint;
  readonly waveTokenBudget?: number;
  readonly cachedPlanning?: import("../dev-resume/checkpoint-store.js").DevPlanningCheckpoint;
  readonly onFeatureCompleted?: (
    featureId: string,
    data: import("../dev-resume/checkpoint-store.js").DevCompletedFeature,
  ) => void;
  readonly parallelism?: {
    readonly hardwareSlots: number;
    readonly providerSlots: number;
    readonly developerMax?: number;
  };
  readonly platform?: "windows" | "posix";
  readonly planEpoch?: number;
  readonly plansExportDir?: string;
  readonly featureModel?: PlannerOracleModel;
  readonly omitChecksForRequirementIds?: readonly string[];
  /**
   * Per-run override of {@link PlanningStageOptions.maxLeafTasksPerFeature}. Wins over the bound
   * computed from `maxLeafTasksTotal`; the total ceiling still merges over-budget leaves.
   */
  readonly maxLeafTasksPerFeature?: number;
  /** Per-run override of {@link PlanningStageOptions.maxLeafTasksTotal}. */
  readonly maxLeafTasksTotal?: number;
  /** Per-run override of {@link PlanningStageOptions.planningDeadlineMs}. */
  readonly planningDeadlineMs?: number;
}

export interface CompiledTaskSummary {
  readonly taskId: string;
  readonly featureId: string;
  readonly title: string;
  readonly band: "phase0" | "wave1";
  readonly waveIndex?: number;
  readonly level: WorkerTier;
  readonly writeScope: readonly string[];
  readonly dependsOn: readonly string[];
  readonly implementsRequirementIds: readonly string[];
  readonly sliceSha256: string;
  readonly briefText: string;
  readonly workerBrief: WorkerBrief | null;
  readonly compiledBrief: CompiledTaskBrief | null;
}

export interface DependencyGraphSummary {
  readonly features: readonly { readonly id: string; readonly title: string; readonly dependsOn: readonly string[] }[];
  readonly tasks: readonly { readonly id: string; readonly featureId: string; readonly dependsOn: readonly string[] }[];
  readonly edges: readonly { readonly src: string; readonly type: string; readonly dst: string }[];
}

export interface TraceabilityVerificationSummary {
  readonly passed: boolean;
  readonly unverifiedRequirements: readonly string[];
  readonly unimplementedRequirements: readonly string[];
  readonly orphanTasks: readonly string[];
  readonly diagnostics: readonly { readonly code: string; readonly message: string }[];
  readonly sealedCheckCount: number;
  readonly visibleCheckCount: number;
}

export interface ExportedPlanFiles {
  readonly viewsDir: string;
  readonly plansDir: string;
  readonly markdown: readonly string[];
  readonly mermaid: readonly string[];
  readonly all: readonly string[];
}

export interface PlanPreviewSummary {
  readonly preset: string;
  readonly estimatedCrewCounts: Readonly<Record<string, number>>;
  readonly peakWorkers: number;
  readonly plannedCostLabel: string;
  readonly projectedCostLabel: string | null;
  readonly wallClockLabel: string;
  readonly projectedWallClockLabel: string | null;
  readonly criticalPathMinutes: number;
  readonly sequentialMinutes: number;
  readonly parallelSpeedupFactor: number;
  readonly paperworkCapPercent: number;
  readonly preview: PlanPreview;
}

export interface LeafTaskFeatureSummary {
  readonly featureId: string;
  readonly sliceCount: number;
  readonly sliceTaskCount: number;
  readonly leafTaskCount: number;
  readonly requirementCount: number;
}

/**
 * Honest accounting of the wave-1 leaf budget: how many requirement specs were synthesized into
 * how many slice leaves, which leaves were merged to respect the ceiling, and whether the planning
 * time-box cut brief expansion short. Rendered into `master-plan.md` so the plan preview shows the
 * real session count and its provenance.
 */
export interface LeafTaskPlanSummary {
  readonly maxLeafTasksTotal: number;
  readonly maxLeafTasksPerFeature: number;
  readonly leafTaskCount: number;
  readonly integrationTaskCount: number;
  readonly requirementSpecCount: number;
  readonly requirementGroupCount: number;
  readonly mergedLeafCount: number;
  readonly features: readonly LeafTaskFeatureSummary[];
  readonly planningDeadlineMs: number;
  readonly planningElapsedMs: number;
  readonly deadlineExceeded: boolean;
  readonly fallbackBriefCount: number;
  readonly warnings: readonly string[];
}

export interface PlanningStageSuccess {
  readonly ok: true;
  readonly status: "accepted";
  readonly projectId: string;
  readonly masterPlan: MasterPlan;
  readonly phase0Recipes: readonly Phase0Recipe[];
  readonly featureArchitectures: FeatureArchitecturePersistResult | null;
  readonly featurePlans: readonly FeaturePlanDocument[];
  readonly sealReceipts: readonly SealReceipt[];
  readonly compiledTasks: readonly CompiledTaskSummary[];
  readonly dependencyGraph: DependencyGraphSummary;
  readonly traceability: TraceabilityVerificationSummary;
  readonly compilation: CompilationResult;
  readonly exportedFiles: ExportedPlanFiles;
  readonly planPreview: PlanPreviewSummary;
  readonly leafPlan: LeafTaskPlanSummary;
}

export interface PlanningStageFailure {
  readonly ok: false;
  readonly status: "rejected";
  readonly projectId: string;
  readonly reason:
    | "paperwork_budget_exceeded"
    | "feature_architecture_rejected"
    | "traceability_gate_failed"
    | "oversized_must_task"
    | "feature_plan_rejected"
    | "ownership_conflict"
    | "planning_deadline_exceeded";
  readonly message: string;
  readonly masterPlan: MasterPlan | null;
  readonly phase0Recipes: readonly Phase0Recipe[];
  readonly featureArchitectures: FeatureArchitecturePersistResult | null;
  readonly traceability: TraceabilityVerificationSummary | null;
  readonly compilation: CompilationResult | null;
  readonly errors: readonly string[];
}

export type PlanningStageResult = PlanningStageSuccess | PlanningStageFailure;

/**
 * Phase 8 pipeline stage:
 * Generates the master plan and Phase 0 foundation recipes, synthesizes wave-1
 * feature architectures and leaf task briefs, seals hidden checks, runs
 * `DeterministicGraphCompiler` + `TraceabilitySqlGate` with paperwork budget
 * enforcement, compiles task briefs via `KnowledgePacketSlicer`, and exports
 * Markdown & Mermaid plan files via `views-export`.
 */
export class PlanningStage {
  private readonly stateDb: ProjectStateDb;
  private readonly workspaceDir: string;
  private readonly modelGateway: ModelGateway | undefined;
  private readonly defaultFeatureModel: PlannerOracleModel | undefined;
  private readonly slicer: KnowledgePacketSlicer;
  private readonly now: () => number;
  private readonly maxLeafTasksPerFeature: number | undefined;
  private readonly maxLeafTasksTotal: number;
  private readonly planningDeadlineMs: number;
  private readonly onLog: ((level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void) | undefined;
  private readonly flightRecorder: FlightRecorder | undefined;
  private planningStartedAt: number | null = null;
  /** Set by `run`; carries `ownedEndpoints`, `ownedEntities` and `upstreamFeatures` to feature planning. */
  private ownershipMap: OwnershipMap | null = null;
  private deterministicFallbackCount = 0;
  private planningAbort: AbortController | null = null;
  private readonly onActivity: PlanningStageOptions["onActivity"];

  constructor(options: PlanningStageOptions) {
    this.stateDb = options.stateDb;
    this.workspaceDir = path.resolve(options.workspaceDir);
    this.modelGateway = options.modelGateway;
    this.defaultFeatureModel = options.featureModel;
    this.slicer = options.slicer ?? new KnowledgePacketSlicer();
    this.now = options.now ?? (() => Date.now());
    this.maxLeafTasksPerFeature = resolveOptionalLeafTaskBound(options.maxLeafTasksPerFeature);
    this.maxLeafTasksTotal = resolveLeafTaskBound(options.maxLeafTasksTotal, DEFAULT_MAX_LEAF_TASKS_TOTAL);
    this.onLog = options.onLog;
    this.flightRecorder = options.flightRecorder;
    this.planningDeadlineMs = resolvePlanningDeadlineMs(
      options.planningDeadlineMs,
      DEFAULT_PLANNING_DEADLINE_MS,
    );
    this.onActivity = options.onActivity;
  }

  async run(input: PlanningStageInput): Promise<PlanningStageResult> {
    const projectId = input.projectId ?? this.stateDb.projectId;
    const projectKind = input.projectKind ?? "web_saas";
    this.deterministicFallbackCount = 0;
    const createdAt = this.now();
    const compiledAt = new Date(createdAt).toISOString();
    const planEpoch = input.planEpoch ?? 1;
    const currency: CurrencyKind = input.currency ?? "usd";
    const totalUnits = input.totalBudgetUnits ?? 20_000_000n;
    const waveTokenBudget = input.waveTokenBudget ?? defaultWaveTokenBudget(input.requirements.length);
    const parallelism = input.parallelism ?? { ...RUNTIME_LIMITS.planningParallelism };
    const maxLeafTasksTotal = resolveLeafTaskBound(input.maxLeafTasksTotal, this.maxLeafTasksTotal);
    const planningDeadlineMs = resolvePlanningDeadlineMs(input.planningDeadlineMs, this.planningDeadlineMs);
    const deadlineAt = createdAt + planningDeadlineMs;

    const recipeGenerator = new Phase0RecipeGenerator();
    const phase0Plan = recipeGenerator.generate({
      projectKind,
      database: input.architecture?.database ?? true,
      auth: input.architecture?.auth ?? false,
    });
    const phase0Recipes = phase0Plan.recipes;

    const masterPlanBudget = new PaperworkBudgetEnvelopeAllocator();
    const orchestrator = new MasterPlanOrchestrator({
      recipes: recipeGenerator,
      budgets: masterPlanBudget,
      clock: () => createdAt,
    });

    const masterFeatures: MasterPlanFeatureInput[] = input.features.map((feature) => {
      const reqCount = input.requirements.filter((req) => req.featureId === feature.id).length;
      return {
        id: feature.id,
        title: feature.title,
        dependsOn: [...(feature.dependsOn ?? [])],
        ...(feature.active !== undefined ? { active: feature.active } : {}),
        ...(feature.verticalSlice !== undefined ? { verticalSlice: feature.verticalSlice } : {}),
        specItems: Math.max(1, reqCount),
        screens: Math.max(feature.screens?.length ?? 0, feature.surface === "api" || feature.surface === "cli" ? 0 : 1),
        endpoints: feature.endpoints?.length ?? 0,
      };
    });

    // The ownership map runs before the wave schedule: its cross-feature edges decide the waves, so
    // foundation features (store, envelope, session) land ahead of everyone who uses them.
    const activeFeatures = input.features.filter((feature) => feature.active !== false);
    const ownershipFeatures = activeFeatures.map((feature) => ({ id: feature.id, dependsOn: [...(feature.dependsOn ?? [])] }));
    const ownership = buildOwnershipMap({
      features: ownershipFeatures,
      contracts: (input.contracts ?? []).map((contract) => ({
        id: contract.id,
        producer: contract.featureId,
        consumers: [...(contract.consumers ?? [])],
        route: contract.route,
        ...(contract.method !== undefined ? { method: contract.method } : {}),
        ...(contract.schemaText !== undefined ? { schemaText: contract.schemaText } : {}),
      })),
      entities: (input.entities ?? []).map((entity) => ({
        id: entity.id,
        table: entity.table ?? entity.title,
        owner: entity.featureId,
      })),
      routes: activeFeatures.flatMap((feature) =>
        (feature.endpoints ?? []).map((endpoint) => ({ route: endpoint.path, method: endpoint.method, owner: feature.id })),
      ),
    });
    if (ownership.duplicates.length > 0) {
      const lines = ownership.duplicates.map(
        (duplicate) => `${duplicate.kind} ${duplicate.key} is claimed by ${duplicate.owners.join(" and ")}`,
      );
      return {
        ok: false,
        status: "rejected",
        projectId,
        reason: "ownership_conflict",
        message: `Two features own the same thing: ${lines.join("; ")}. Give each endpoint, entity and contract exactly one owner.`,
        masterPlan: null,
        phase0Recipes,
        featureArchitectures: null,
        traceability: null,
        compilation: null,
        errors: lines,
      };
    }
    this.ownershipMap = ownership;

    const masterRequest: MasterPlanRequest = {
      featureEdges: ownership.featureEdges.map((edge) => ({ from: edge.from, to: edge.to })),
      projectId,
      architecture: {
        schema: "system-architect@1",
        projectId,
        projectKind,
        featureIds: input.features.filter((f) => f.active !== false).map((f) => f.id),
        database: input.architecture?.database ?? true,
        auth: input.architecture?.auth ?? false,
      },
      features: masterFeatures,
      budget: {
        currency,
        totalUnits,
      },
      parallelism,
      createdAt,
    };

    const masterPlan = orchestrator.plan(masterRequest);

    const planningBucket = masterPlan.allocation.buckets[0]?.key ?? "phase0";
    const requestedPaperworkUnits = input.plannedPaperworkUnits ?? 10_000n;
    const admitDecision = masterPlanBudget.admit({
      bucket: planningBucket,
      envelope: "planning",
      amountUnits: requestedPaperworkUnits,
      callClass: "mandatory_planning",
    });
    if (!admitDecision.admitted) {
      return {
        ok: false,
        status: "rejected",
        projectId,
        reason: "paperwork_budget_exceeded",
        message: `Planning paperwork ${String(requestedPaperworkUnits)} exceeds cap (${admitDecision.reason}).`,
        masterPlan,
        phase0Recipes,
        featureArchitectures: null,
        traceability: null,
        compilation: null,
        errors: [admitDecision.reason],
      };
    }

    this.commitMasterPlanIdempotent(masterPlan);
    this.storeOwnershipNode(ownership, masterPlan);

    const plannedWaves =
      masterPlan.waves.length > 0
        ? masterPlan.waves
        : [{ index: 1, featureIds: input.features.filter((f) => f.active !== false).map((f) => f.id) }];
    const waveIndexByFeature = new Map<string, number>();
    for (const wave of plannedWaves) {
      for (const fid of wave.featureIds) waveIndexByFeature.set(fid, wave.index);
    }
    const wave1Ids = new Set(plannedWaves.flatMap((wave) => wave.featureIds));
    const wave1Specs = [...input.features]
      .filter((feature) => wave1Ids.has(feature.id))
      .sort((a, b) => (waveIndexByFeature.get(a.id) ?? 1) - (waveIndexByFeature.get(b.id) ?? 1));
    const perFeatureLeafBound = resolveLeafTaskBound(
      input.maxLeafTasksPerFeature ?? this.maxLeafTasksPerFeature,
      Math.max(1, Math.floor(maxLeafTasksTotal / Math.max(1, wave1Specs.length))),
    );
    if (this.deadlineReached(deadlineAt)) {
      return this.deadlineFailure({
        projectId,
        masterPlan,
        phase0Recipes,
        featureArchitectures: null,
        planningDeadlineMs,
        stage: "before feature architecture synthesis",
      });
    }
    const leafSynthesis = synthesizeLeafTasks({
      features: wave1Specs,
      requirements: input.requirements,
      perFeatureLeafBound,
      maxLeafTasksTotal,
    });
    const wave1ArchResult = await this.synthesizeWaveArchitectures(
      plannedWaves,
      wave1Specs,
      input.requirements,
      input.contracts ?? [],
      input.architecture,
      waveTokenBudget,
    );
    if (wave1ArchResult && (!wave1ArchResult.persisted || wave1ArchResult.drafted.status !== "accepted")) {
      const reasons = wave1ArchResult.drafted.issues.map((issue) => `${issue.code}: ${issue.message}`);
      const isBudget = wave1ArchResult.drafted.issues.some((issue) => issue.code === "paperwork_budget");
      return {
        ok: false,
        status: "rejected",
        projectId,
        reason: isBudget ? "paperwork_budget_exceeded" : "feature_architecture_rejected",
        message: reasons.join("; ") || "Feature architecture failed consistency checks.",
        masterPlan,
        phase0Recipes,
        featureArchitectures: wave1ArchResult,
        traceability: null,
        compilation: null,
        errors: reasons,
      };
    }
    if (this.deadlineReached(deadlineAt)) {
      return this.deadlineFailure({
        projectId,
        masterPlan,
        phase0Recipes,
        featureArchitectures: wave1ArchResult,
        planningDeadlineMs,
        stage: "before requirement slicing",
      });
    }

    const featureDb = FeaturePlanDatabase.fromState(this.stateDb);
    const preservedFeatureEdges = this.snapshotFeatureEdges(wave1Specs.map((f) => f.id));
    const featurePlans: FeaturePlanDocument[] = [];
    const sealReceipts: SealReceipt[] = [];
    const workerBriefsByTask = new Map<string, WorkerBrief>();
    const model = this.resolveFeatureModel(input.featureModel, {
      features: [...input.features]
        .map((feature) => ({ id: feature.id, title: feature.title }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      contracts: [...(input.contracts ?? [])]
        .map((c) => ({ id: c.id, title: c.title, featureId: c.featureId, route: c.route, schemaName: c.schemaName }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      entities: [...(input.entities ?? [])]
        .map((e) => ({ id: e.id, title: e.title, featureId: e.featureId }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      limits: { minFiles: 1, maxFiles: 5, maxBehaviors: 6, integrationSlot: "096" },
    });
    // Group ids are planner-internal: they never replace a requirement spec, they only let one leaf
    // task implement several specs. The member map restores per-requirement traceability below.
    const memberIdsByRequirementGroup = new Map<string, readonly string[]>();
    const allocateRequirementGroupId = createRequirementGroupIdAllocator(
      new Set([
        ...input.features.map((feature) => feature.id),
        ...input.requirements.map((requirement) => requirement.id),
      ]),
    );

    const featureSpecById = new Map(wave1Specs.map((spec) => [spec.id, spec]));
    const architectureFacts = this.readArchitectureFacts();
    const ownershipMap = this.ownershipMap;
    /** Names each planned feature makes public; later waves read them as upstream exports. */
    const exportsByFeature = new Map<string, readonly string[]>();
    const MAX_PARALLEL_FEATURE_PLANS = 3;
    try {
        for (const wave of plannedWaves) {
        const seenFeatureIds = new Set<string>();
        const waveSpecs = wave.featureIds.flatMap((fid) => {
          if (seenFeatureIds.has(fid)) return [];
          seenFeatureIds.add(fid);
          const spec = featureSpecById.get(fid);
          return spec ? [spec] : [];
        });
        for (let offset = 0; offset < waveSpecs.length; offset += MAX_PARALLEL_FEATURE_PLANS) {
          const batch = waveSpecs.slice(offset, offset + MAX_PARALLEL_FEATURE_PLANS);
          const batchPayloads = batch.map((feature) => {
            const featureLeaves = leafSynthesis.leavesByFeature.get(feature.id) ?? [];
            const reqs = featureLeaves.map((leaf, index) => {
              const groupId = allocateRequirementGroupId();
              memberIdsByRequirementGroup.set(
                groupId,
                leaf.requirements.map((requirement) => requirement.id),
              );
              return toPlannerRequirementInput(
                toGroupedRequirement(feature, groupId, index + 1, featureLeaves.length, leaf),
                feature,
              );
            });
            const contracts = (input.contracts ?? [])
              .filter((c) => c.featureId === feature.id)
              .map((c) => ({
                id: c.id,
                title: c.title,
                entryPoint: c.entryPoint,
                schemaName: c.schemaName,
                route: c.route,
                ...(c.schemaText !== undefined ? { schemaText: c.schemaText } : {}),
                ...(c.method !== undefined ? { method: c.method } : {}),
                ...(c.responseType !== undefined ? { responseType: c.responseType } : {}),
                ...(c.requestType !== undefined ? { requestType: c.requestType } : {}),
                ...(c.statuses !== undefined ? { statuses: c.statuses } : {}),
              }));
            const entities = (input.entities ?? [])
              .filter((e) => e.featureId === feature.id)
              .map((e) => ({
                id: e.id,
                title: e.title,
                touches: toTouchTags(e.touches ?? []),
                ...(e.table !== undefined ? { table: e.table } : {}),
                ...(e.columns !== undefined ? { columns: e.columns } : {}),
              }));
            const architectureContext = buildFeatureArchitectureContext({
              feature,
              contracts: input.contracts ?? [],
              facts: architectureFacts,
              upstream: upstreamFeaturesOf(feature, ownershipMap),
              exportsByFeature,
            });
            return { feature, reqs, contracts, entities, architectureContext };
          });

          const batchAbort = new AbortController();
          this.planningAbort = batchAbort;
          const batchWork = batchPayloads.map(async ({ feature, reqs, contracts, entities, architectureContext }) => {
              const cached = input.cachedPlanning?.completedFeatures?.[feature.id];
              if (cached && cachedFeatureStillMatches(cached)) {
                this.rehydrateHiddenChecks(featureDb, feature.id, cached.hiddenChecks);
                this.onLog?.("info", "planning.feature.resumed_from_checkpoint", { featureId: feature.id });
                this.writeFeaturePlanFile(feature.id, cached.featurePlan);
                return { planDoc: cached.featurePlan, receipt: cached.sealReceipt, briefs: cached.workerBriefs };
              }
              const session = new FeaturePlanningSession(featureDb);
              // LLM calls run concurrently. SQLite writes stay inside FeaturePlanDatabase.transaction,
              // which is synchronous, so the batch does not hold a lock across the model round-trip.
              const receipt = await session.planAndSeal({
                featureId: feature.id,
                featureTitle: feature.title,
                architecture: {
                  schema: "feature-architect@1",
                  featureId: feature.id,
                  passed: true,
                  failures: [],
                },
                architectureContext,
                requirements: reqs,
                contracts,
                entities,
                roster: DEFAULT_ROSTER,
                buildWorker: { family: "planner-family", model: "planner-senior" },
                model,
                now: createdAt,
                worktree: this.workspaceDir,
              });
              session.beginGraphCompile(createdAt + 1);
              const planDoc = session.currentPlan();
              exportsByFeature.set(
                feature.id,
                [...new Set([...planDoc.tasks, planDoc.integration].flatMap((task) => [...(task.exports ?? [])]))].sort(),
              );
              const briefs = [...planDoc.tasks, planDoc.integration].map(
                (task) => [task.id, session.authorizeWorker(task.id)] as const,
              );
              input.onFeatureCompleted?.(feature.id, {
                completedAt: this.now(),
                featurePlan: planDoc,
                sealReceipt: receipt,
                workerBriefs: briefs.map((brief) => [brief[0], brief[1]] as const),
                hiddenChecks: featureDb.listHidden(feature.id).map((row) => {
                  try {
                    return JSON.parse(row.contentJson) as unknown;
                  } catch (error) {
                    this.warn("planning-stage.hidden_checks.parse_failed", error);
                    return row;
                  }
                }),
              });
              this.writeFeaturePlanFile(feature.id, planDoc);
              return { planDoc, receipt, briefs };
          });
          const settled = await Promise.allSettled(batchWork);
          const { fulfilled: batchResults, firstFailure } = collectSettled(settled);

          for (const item of batchResults) {
            featurePlans.push(item.planDoc);
            sealReceipts.push(item.receipt);
            for (const [taskId, brief] of item.briefs) {
              workerBriefsByTask.set(taskId, brief as WorkerBrief);
            }
          }
          if (firstFailure !== undefined) throw firstFailure;
        }
      }
    } catch (error) {
      this.planningAbort?.abort();
      const detail = error instanceof Error ? error.message : String(error);
      const isMissingCheck =
        error instanceof FeaturePlanError &&
        (error.code === "missing_visible_check" ||
          error.code === "uncovered_requirement" ||
          error.code === "missing_oracle");
      return {
        ok: false,
        status: "rejected",
        projectId,
        reason: isMissingCheck ? "traceability_gate_failed" : "feature_plan_rejected",
        message: detail,
        masterPlan,
        phase0Recipes,
        featureArchitectures: wave1ArchResult,
        traceability: null,
        compilation: null,
        errors: [detail],
      };
    }

    this.restoreFeatureEdges(preservedFeatureEdges);

    // Task author: runs once the feature plans are committed and before the graph compiles.
    await this.authorTaskDetails(featurePlans, masterPlan, {
      useModel: input.featureModel === undefined && this.defaultFeatureModel === undefined,
      parallelism: Math.max(1, Math.min(parallelism.providerSlots, parallelism.hardwareSlots)),
    });

    if (this.deadlineReached(deadlineAt)) {
      return this.deadlineFailure({
        projectId,
        masterPlan,
        phase0Recipes,
        featureArchitectures: wave1ArchResult,
        planningDeadlineMs,
        stage: "before the traceability gate; the plan is not yet proven traceable",
      });
    }

    const omittedChecks = new Set(input.omitChecksForRequirementIds ?? []);
    const compilationInput = this.buildCompilationInput({
      masterPlan,
      wave1Specs,
      featurePlans,
      sealReceipts,
      featureDb,
      requirementsInput: input.requirements,
      totalBudgetMicroUsd: toSafeMicroUsd(totalUnits),
      platform: input.platform ?? "windows",
      planEpoch,
      compiledAt,
      omittedChecks,
      requirementGroups: memberIdsByRequirementGroup,
    });

    const traceabilityReport = new TraceabilitySqlGate().check(
      compilationInput,
      {
        unresolvedContradictions: (compInput) => compInput.contradictions.filter((edge) => !edge.resolved),
      },
      {
        sealedCheckIds: (compInput, featureId) =>
          compInput.checks.filter((check) => check.featureId === featureId && check.visibility === "sealed").map((c) => c.id),
      },
    );

    let repairedCompilation: CompilationInput | null = null;
    const compiler = new DeterministicGraphCompiler({
      planner: {
        repair: (current, diagnostics) => {
          const repaired = repairParallelWriteScopes(current, diagnostics);
          if (repaired) repairedCompilation = repaired;
          return repaired;
        },
      },
    });
    const compilation = compiler.compileFeatureWave(compilationInput);
    if (compilation.ok && repairedCompilation) {
      syncFeaturePlanWriteScopes(featurePlans, repairedCompilation);
    }

    const traceabilitySummary: TraceabilityVerificationSummary = {
      passed:
        traceabilityReport.diagnostics.length === 0 &&
        traceabilityReport.unverifiedRequirements.length === 0 &&
        traceabilityReport.unimplementedRequirements.length === 0 &&
        traceabilityReport.orphanTasks.length === 0,
      unverifiedRequirements: traceabilityReport.unverifiedRequirements,
      unimplementedRequirements: traceabilityReport.unimplementedRequirements,
      orphanTasks: traceabilityReport.orphanTasks,
      diagnostics: traceabilityReport.diagnostics.map((d) => ({ code: d.code, message: d.message })),
      sealedCheckCount: compilationInput.checks.filter((c) => c.visibility === "sealed").length,
      visibleCheckCount: compilationInput.checks.filter((c) => c.visibility === "visible").length,
    };

    if (!traceabilitySummary.passed || !compilation.ok) {
      const errorMessages = [
        ...traceabilityReport.diagnostics.map((d) => d.message),
        ...compilation.diagnostics.map((d) => d.message),
      ];
      return {
        ok: false,
        status: "rejected",
        projectId,
        reason: "traceability_gate_failed",
        message: errorMessages.join(" ") || "TraceabilitySqlGate / DeterministicGraphCompiler rejected the plan.",
        masterPlan,
        phase0Recipes,
        featureArchitectures: wave1ArchResult,
        traceability: traceabilitySummary,
        compilation,
        errors: [...new Set(errorMessages)],
      };
    }

    const sliceGraphBase = this.readSliceGraphBase(planEpoch);
    const projectPrefix = {
      projectId,
      stackOverview: input.stackOverview ?? `${projectKind} web application`,
      universalRules: [...(input.universalRules ?? [])],
    };

    const compiledTasks: CompiledTaskSummary[] = [];
    const stampByTask = new Map(compilation.snapshot.tasks.map((stamp) => [stamp.taskId, stamp]));
    // Time-box: once the deadline is reached, stop expanding briefs. Tasks, checks and traceability
    // are already final at this point, so the emitted plan stays fully traceable; only documentation
    // depth degrades and the plan summary says so.
    let briefExpansionStopped = false;
    let fallbackBriefCount = 0;
    const allowBriefExpansion = (): boolean => {
      if (briefExpansionStopped) return false;
      if (this.deadlineReached(deadlineAt)) {
        briefExpansionStopped = true;
        return false;
      }
      return true;
    };

    for (const recipe of phase0Recipes) {
      const expandBrief = allowBriefExpansion();
      if (!expandBrief) fallbackBriefCount += 1;
      const sliceBrief = expandBrief
        ? this.compileBriefSafe(sliceGraphBase, projectPrefix, recipe.id, recipe.level, recipe.writeScope)
        : null;
      if (isOversizeRefusal(sliceBrief)) {
        return {
          ok: false,
          status: "rejected",
          projectId,
          reason: "oversized_must_task",
          message: sliceBrief.summary,
          masterPlan,
          phase0Recipes,
          featureArchitectures: wave1ArchResult,
          traceability: traceabilitySummary,
          compilation,
          errors: [sliceBrief.summary],
        };
      }
      const sliceSha = sliceBrief ? sliceBrief.brief.manifest.sliceSha256 : sha256Hex(recipe.id);
      const briefText = sliceBrief ? sliceBrief.text : recipe.steps.join("\n");
      this.persistCompiledTaskBrief(recipe.id, {
        band: "phase0",
        step: recipe.id,
        level: recipe.level,
        writeScope: recipe.writeScope,
        briefText,
        sliceSha256: sliceSha,
        compiledAt,
        planEpoch,
        packet: sliceBrief?.brief.packet ?? null,
        durationMinutes: 15,
        juniorCostMicroUsd: 25_000,
        criticalPath: recipe.stage === "serial",
      });
      compiledTasks.push({
        taskId: recipe.id,
        featureId: masterPlan.walkingSkeletonFeatureId,
        title: recipe.title,
        band: "phase0",
        level: recipe.level,
        writeScope: recipe.writeScope,
        dependsOn: recipe.dependsOn,
        implementsRequirementIds: [],
        sliceSha256: sliceSha,
        briefText,
        workerBrief: null,
        compiledBrief: sliceBrief,
      });
    }

    for (const planDoc of featurePlans) {
      const waveIndex = waveIndexByFeature.get(planDoc.featureId) ?? 1;
      const allTasks = [...planDoc.tasks, planDoc.integration];
      for (const task of allTasks) {
        const expandBrief = allowBriefExpansion();
        if (!expandBrief) fallbackBriefCount += 1;
        const sliceBrief = expandBrief
          ? this.compileBriefSafe(sliceGraphBase, projectPrefix, task.id, task.level, task.writeScope)
          : null;
        if (isOversizeRefusal(sliceBrief)) {
          return {
            ok: false,
            status: "rejected",
            projectId,
            reason: "oversized_must_task",
            message: sliceBrief.summary,
            masterPlan,
            phase0Recipes,
            featureArchitectures: wave1ArchResult,
            traceability: traceabilitySummary,
            compilation,
            errors: [sliceBrief.summary],
          };
        }
        const stamp = stampByTask.get(task.id);
        const sliceSha = stamp?.compiledSliceSha256 ?? sliceBrief?.brief.manifest.sliceSha256 ?? sha256Hex(task.id);
        const briefText = sliceBrief?.text ?? task.goal;
        this.persistCompiledTaskBrief(task.id, {
          band: "wave1",
          waveIndex,
          step: null,
          level: task.level,
          writeScope: task.writeScope,
          briefText,
          sliceSha256: sliceSha,
          compiledAt,
          planEpoch,
          packet: sliceBrief?.brief.packet ?? null,
          durationMinutes: task.taskType === "feature_integration" ? 25 : 20,
          juniorCostMicroUsd: task.taskType === "feature_integration" ? 50_000 : 30_000,
          criticalPath: task.taskType === "feature_integration",
        });
        compiledTasks.push({
          taskId: task.id,
          featureId: planDoc.featureId,
          title: task.goal,
          band: "wave1",
          waveIndex,
          level: task.level,
          writeScope: task.writeScope,
          dependsOn: task.dependsOn,
          implementsRequirementIds: expandRequirementIds(task.requirementIds, memberIdsByRequirementGroup),
          sliceSha256: sliceSha,
          briefText,
          workerBrief: workerBriefsByTask.get(task.id) ?? null,
          compiledBrief: sliceBrief,
        });
      }
    }

    const crossWaveErrors = verifyCrossWaveConsistency({
      plannedWaves,
      plannedSpecs: wave1Specs,
      featurePlans,
      sealReceipts,
      compiledTasks,
      waveIndexByFeature,
    });
    if (crossWaveErrors.length > 0) {
      return {
        ok: false,
        status: "rejected",
        projectId,
        reason: "feature_plan_rejected",
        message: crossWaveErrors.join("; "),
        masterPlan,
        phase0Recipes,
        featureArchitectures: wave1ArchResult,
        traceability: traceabilitySummary,
        compilation,
        errors: crossWaveErrors,
      };
    }

    const planningElapsedMs = this.now() - createdAt;
    const deadlineExceeded = briefExpansionStopped || planningElapsedMs >= planningDeadlineMs;
    const mergedLeafCount = Math.max(0, leafSynthesis.sliceTaskCount - leafSynthesis.leafTaskCount);
    const leafWarnings: string[] = [];
    if (this.deterministicFallbackCount > 0) {
      leafWarnings.push(
        `${String(this.deterministicFallbackCount)} feature planner/oracle LLM call(s) fell back to deterministic synthesis.`,
      );
    }
    if (deadlineExceeded) {
      leafWarnings.push(
        `Planning deadline ${String(planningDeadlineMs)} ms exceeded after ${String(planningElapsedMs)} ms; ${String(fallbackBriefCount)} task brief(s) kept deterministic goal text. Traceability is unaffected.`,
      );
    }
    if (leafSynthesis.leafTaskCount > maxLeafTasksTotal) {
      leafWarnings.push(
        `Leaf ceiling ${String(maxLeafTasksTotal)} could not be enforced because every one of the ${String(wave1Specs.length)} feature(s) keeps at least one leaf; emitting ${String(leafSynthesis.leafTaskCount)} leaves.`,
      );
    }
    const leafPlan: LeafTaskPlanSummary = {
      maxLeafTasksTotal,
      maxLeafTasksPerFeature: perFeatureLeafBound,
      leafTaskCount: leafSynthesis.leafTaskCount,
      integrationTaskCount: featurePlans.length,
      requirementSpecCount: input.requirements.filter((requirement) => wave1Ids.has(requirement.featureId)).length,
      requirementGroupCount: memberIdsByRequirementGroup.size,
      mergedLeafCount,
      features: leafSynthesis.features,
      planningDeadlineMs,
      planningElapsedMs,
      deadlineExceeded,
      fallbackBriefCount,
      warnings: leafWarnings,
    };

    const dependencyGraph = this.buildDependencyGraph(masterPlan, compiledTasks);
    const planPreview = this.buildPlanPreview(masterPlan, compiledTasks, input.workItemId ?? "WI-PROJECT");
    const exportedFiles = await this.exportPlanViews({
      masterPlan,
      compiledTasks,
      dependencyGraph,
      traceability: traceabilitySummary,
      planPreview,
      leafPlan,
      plansExportDir: input.plansExportDir ?? path.join(this.workspaceDir, ".ef-harness", "plans"),
    });

    return {
      ok: true,
      status: "accepted",
      projectId,
      masterPlan,
      phase0Recipes,
      featureArchitectures: wave1ArchResult,
      featurePlans,
      sealReceipts,
      compiledTasks,
      dependencyGraph,
      traceability: traceabilitySummary,
      compilation,
      exportedFiles,
      planPreview,
      leafPlan,
    };
  }

  private deadlineReached(deadlineAt: number): boolean {
    return this.now() >= deadlineAt;
  }

  /**
   * Fail closed: without a passed `TraceabilitySqlGate` there is no honest plan to emit, so a blown
   * deadline before the gate refuses instead of writing a partial plan preview.
   */
  private deadlineFailure(args: {
    readonly projectId: string;
    readonly masterPlan: MasterPlan;
    readonly phase0Recipes: readonly Phase0Recipe[];
    readonly featureArchitectures: FeatureArchitecturePersistResult | null;
    readonly planningDeadlineMs: number;
    readonly stage: string;
  }): PlanningStageFailure {
    const message = `Planning exceeded its ${String(args.planningDeadlineMs)} ms deadline ${args.stage}; refusing to emit an untraceable plan.`;
    return {
      ok: false,
      status: "rejected",
      projectId: args.projectId,
      reason: "planning_deadline_exceeded",
      message,
      masterPlan: args.masterPlan,
      phase0Recipes: args.phase0Recipes,
      featureArchitectures: args.featureArchitectures,
      traceability: null,
      compilation: null,
      errors: [message],
    };
  }

  private resolveFeatureModel(override?: PlannerOracleModel, projectSnapshot?: unknown): PlannerOracleModel {
    const explicit = override ?? this.defaultFeatureModel;
    if (explicit) return this.guardFeatureModel(explicit);
    if (this.modelGateway) return this.guardFeatureModel(null, projectSnapshot);
    return {
      complete: async (request) =>
        request.role === "feature-planner@1"
          ? deterministicFeaturePlan(request.input)
          : deterministicOracle(request.input),
    };
  }

  /**
   * Schema, write-scope, oracle-lint, diversity, and rubric checks run inside the
   * repair loop. A caller repair turn (oracle-author@1's own 1-shot) skips the
   * diversity floor because that payload is a partial case list the sealer merges.
   * If the repair still fails, the deterministic plan is returned so one feature
   * cannot crash Step 4. Repair-shaped oracle inputs use deterministicOracleRepair
   * because they do not carry the requirement list deterministicOracle expects.
   */
  private guardFeatureModel(inner: PlannerOracleModel | null, projectSnapshot?: unknown): PlannerOracleModel {
    const adapter = inner ? null : this.modelGateway?.adapterForRole("featurePlanner") ?? null;
    const sessionFactory = inner ? undefined : this.featureSessionFactory(projectSnapshot);
    return {
      complete: async (request) => {
        const featureId = featureIdFromModelInput(request.input);
        const originalInput = request.input;
        const guide = request.role === "feature-planner@1" ? FEATURE_PLANNER_SCHEMA_GUIDE : ORACLE_AUTHOR_SCHEMA_GUIDE;
        const ask = async (retryAttempt: number, extra: string) => {
          if (inner) {
            const nextInput =
              extra.length > 0 && isJsonRecord(originalInput) ? { ...originalInput, repairNote: extra } : originalInput;
            const raw = await inner.complete({
              ...request,
              input: nextInput,
              repair: extra.length > 0 ? { attempt: 1, reasons: [extra] } : request.repair,
            });
            return { parsed: isJsonRecord(raw) ? raw : null, model: "feature-model", finishReason: undefined as string | undefined };
          }
          if (!adapter) return { parsed: null, model: "planner", finishReason: undefined as string | undefined };
          return adapter.completeTurn({
            // The system prompt is byte-identical on every call of this role (cache prefix):
            // repair notes go after the input as a second user message, never into the prompt.
            systemPrompt: [
              `You are executing ${request.role}. Return strictly one JSON object matching the schema.`,
              guide,
            ].join("\n"),
            zone2: "Return strictly one valid JSON object. No markdown prose.",
            messages: [
              { role: "user", text: serializeForPrompt(originalInput) },
              ...(extra.length > 0 ? [{ role: "user" as const, text: extra }] : []),
            ],
            expectJson: true,
            feature: featureId,
            stage: "planning",
            activityLabel: `${featureId} · ${request.role}`,
            taskProfile: { kind: "planning", criticality: "critical", retryAttempt },
            ...(this.planningAbort ? { signal: this.planningAbort.signal } : {}),
          });
        };
        const accept = (raw: Record<string, unknown>): unknown => {
          if (request.role === "feature-planner@1") {
            const context = planContextFromModelInput(originalInput, featureId);
            const normalized = normalizeFeaturePlanPayload(raw, {
              featureId: context?.featureId ?? featureId,
              featureSlug: featureSlugOf(context?.featureId ?? featureId),
              ...(context?.architectureContext?.featureRoot !== undefined ? { featureRoot: context.architectureContext.featureRoot } : {}),
              contracts: context?.contracts ?? [],
              entities: (context?.entities ?? []).map((entity) => ({ id: entity.id, touches: entity.touches })),
            });
            assertPlannerCandidate(normalized, context?.featureId ?? featureId, context);
            return normalized;
          }
          const normalized = normalizeOracleAuthorPayload(raw);
          assertOracleCandidate(normalized, originalInput, request.repair !== null);
          return normalized;
        };
        const fallback = () => {
          if (request.role === "feature-planner@1") return deterministicFeaturePlan(originalInput);
          if (request.repair !== null) return deterministicOracleRepair(originalInput);
          return deterministicOracle(originalInput);
        };
        const recordFallback = (message: string, stack?: string) => {
          this.deterministicFallbackCount += 1;
          const failurePacketPath = this.flightRecorder?.writeFailurePacket({
            projectId: this.stateDb.projectId,
            stage: "planning",
            role: request.role,
            featureId,
            errorCode: "schema_fallback",
            errorMessage: message,
            ...(stack ? { stack } : {}),
          }) ?? null;
          this.onLog?.("warn", "planning.feature_model.schema_fallback", {
            role: request.role,
            featureId,
            error: message,
            fallbackCount: this.deterministicFallbackCount,
            failurePacketPath,
          });
          return fallback();
        };
        const runWithSession = async (factory: FeatureSessionFactory): Promise<unknown> => {
          const session = factory.sessionFor(request.role, featureId);
          const common = {
            feature: featureId,
            stage: "planning",
            activityLabel: `${featureId} · ${request.role}`,
            ...(this.planningAbort ? { signal: this.planningAbort.signal } : {}),
          } as const;
          const first = await session.ask({
            instruction: serializeForPrompt(originalInput),
            taskProfile: { kind: "planning", criticality: "critical", retryAttempt: 0 },
            expectJson: true,
            ...common,
          });
          let base = isJsonRecord(first.parsed) ? first.parsed : null;
          if (base === null) return recordFallback("unparsed");
          let message: string;
          try {
            return accept(base);
          } catch (error) {
            message = formatFeaturePlanError(error);
            this.onLog?.("warn", "planning.feature_model.validation_failed", {
              role: request.role,
              featureId,
              error: message,
              retry: 1,
            });
          }
          // Repairs continue the same conversation and ask for a patch of the first output.
          for (let attempt = 1; attempt <= MAX_FEATURE_REPAIRS; attempt += 1) {
            const repaired = await session.repair({ violations: [message], schemaId: request.role, ...common });
            const next = applyPatchedOutput(repaired.parsed, base);
            if (typeof next === "string") {
              message = `the patch was rejected: ${next}`;
              continue;
            }
            base = next;
            try {
              return accept(base);
            } catch (error) {
              message = formatFeaturePlanError(error);
            }
          }
          return recordFallback(message);
        };
        try {
          if (sessionFactory !== undefined) return await runWithSession(sessionFactory);
          const first = await ask(0, "");
          const firstParsed = isJsonRecord(first.parsed) ? first.parsed : null;
          if (firstParsed) {
            try {
              return accept(firstParsed);
            } catch (error) {
              const message = formatFeaturePlanError(error);
              const failurePacketPath = this.flightRecorder?.writeFailurePacket({
                projectId: this.stateDb.projectId,
                stage: "planning",
                role: request.role,
                featureId,
                model: first.model,
                ...(first.finishReason ? { finishReason: first.finishReason } : {}),
                errorCode: "invalid_model_output",
                errorMessage: message,
                parsedTopLevelKeys: Object.keys(firstParsed),
                rawOutput: JSON.stringify(firstParsed),
                stack: error instanceof Error ? error.stack : undefined,
              }) ?? null;
              this.onLog?.("warn", "planning.feature_model.validation_failed", {
                role: request.role,
                featureId,
                error: message,
                retry: 1,
                failurePacketPath,
              });
              const repaired = await ask(
                1,
                `The previous JSON failed validation: ${message}. Fix ONLY those issues. Return strictly conforming JSON.`,
              );
              const repairedParsed = isJsonRecord(repaired.parsed) ? repaired.parsed : null;
              if (repairedParsed) return accept(repairedParsed);
            }
          }
        } catch (error) {
          return recordFallback(formatFeaturePlanError(error), error instanceof Error ? error.stack : undefined);
        }
        return recordFallback("unparsed");
      },
    };
  }

  /**
   * One planning parent session per run (project-wide context as its snapshot), one fork per feature
   * planner, and a separate, never-forked session per feature for the oracle author. Undefined when
   * the gateway or the state database cannot hold sessions; the caller then sends single-shot prompts.
   */
  private featureSessionFactory(projectSnapshot: unknown): FeatureSessionFactory | undefined {
    const gateway = this.modelGateway;
    if (gateway === undefined || typeof gateway.sessions !== "function" || projectSnapshot === undefined) return undefined;
    let db;
    try {
      db = sessionDbFromWriter(this.stateDb.writer);
      if (!hasSessionTables(db)) return undefined;
    } catch (error) {
      this.warn("planning-stage.feature_session_factory.failed", error);
      return undefined;
    }
    const sessions = gateway.sessions(new ModelSessionStore(db, this.now));
    const revision = createHash("sha256").update(JSON.stringify(projectSnapshot)).digest("hex").slice(0, 16);
    const projectId = this.stateDb.projectId;
    const touched = new Set<string>();
    let parent: ModelSession | undefined;
    const rolePrompt = (role: string, guide: string): string =>
      [`You are executing ${role}. Return strictly one JSON object matching the schema.`, guide].join("\n");
    const stageGuide = "Return strictly one valid JSON object. No markdown prose.";
    const fresh = (key: string, open: () => ModelSession): ModelSession => {
      // A new planning run starts a fresh conversation; the previous one stays for audit.
      let session = open();
      if (!touched.has(key)) {
        touched.add(key);
        if (session.history().length > 0) {
          session.close();
          session = open();
        }
      }
      return session;
    };
    return {
      sessionFor: (role, featureId) => {
        if (role === "feature-planner@1") {
          parent ??= sessions.open({
            projectId,
            stage: "planning",
            key: "features",
            revision,
            role: "featurePlanner",
            rolePrompt: rolePrompt(role, FEATURE_PLANNER_SCHEMA_GUIDE),
            stageGuide,
            snapshot: projectSnapshot,
            promptVersion: "feature-planner@1",
          });
          const root = parent;
          return fresh(`planner:${featureId}`, () => root.fork(featureId));
        }
        return fresh(`oracle:${featureId}`, () =>
          sessions.open({
            projectId,
            stage: "oracle",
            key: featureId,
            revision,
            role: "planner",
            rolePrompt: rolePrompt(role, ORACLE_AUTHOR_SCHEMA_GUIDE),
            stageGuide,
            promptVersion: "oracle-author@1",
          }),
        );
      },
    };
  }

  /** Stack rows, shared conventions and ADR titles from the locked architecture, read once per run. */
  private readArchitectureFacts(): ArchitectureFacts {
    const empty: ArchitectureFacts = { stack: [], conventions: [], errorEnvelope: undefined, adrs: [] };
    try {
      const rows = this.stateDb.writer.all(
        `SELECT id, kind, title, text, fields FROM nodes WHERE status = 'active' AND kind = 'arch_node' ORDER BY id`,
      ) as readonly Record<string, unknown>[];
      const stack: ArchitectureFacts["stack"][number][] = [];
      const adrs: { id: string; title: string }[] = [];
      const conventions: string[] = [];
      let errorEnvelope: string | undefined;
      for (const row of rows) {
        const fields = parseJsonRecord(row.fields);
        const role = fields.arch_role;
        if (role === "stack") {
          stack.push({
            name: String(row.title),
            ...(typeof fields.version === "string" ? { version: fields.version } : {}),
            ...(typeof fields.boundary === "string" ? { boundary: fields.boundary } : {}),
          });
        } else if (role === "convention" && row.id === "arch:conventions") {
          if (typeof row.text === "string" && row.text.length > 0) conventions.push(row.text);
          if (typeof fields.error_envelope === "string") errorEnvelope = fields.error_envelope;
        } else if (role === "adr" || fields.adr === true) {
          adrs.push({ id: String(row.id), title: String(row.title) });
        }
      }
      return { stack, conventions, errorEnvelope, adrs };
    } catch (error) {
      this.warn("planning-stage.read_architecture_facts.failed", error);
      return empty;
    }
  }

  /**
   * Writes the author's `task-detail@1` into `task.fields.detail` (with `detail_basis` and `detail_hash`) for
   * every task of the plan, so exports and worker briefs read the same text. With a model gateway the
   * `taskAuthor` role writes it through a session tree and a task whose packet hash is unchanged makes no
   * call; otherwise, or when the model cannot produce a valid detail, the deterministic author's text is stored.
   */
  private async authorTaskDetails(
    featurePlans: readonly FeaturePlanDocument[],
    masterPlan: MasterPlan,
    options: { readonly useModel: boolean; readonly parallelism: number },
  ): Promise<void> {
    try {
      const nodeRows = this.stateDb.writer.all(
        `SELECT id, kind, title, text, fields, status FROM nodes WHERE status IN ('draft', 'active') ORDER BY id`,
      ) as readonly Record<string, unknown>[];
      const nodes = nodeRows.map((row) => ({
        id: String(row.id),
        kind: String(row.kind),
        title: String(row.title),
        text: typeof row.text === "string" ? row.text : "",
        status: String(row.status),
        fields: parseJsonRecord(row.fields),
      }));
      const world = planAuthorWorld({
        nodes,
        draft: readCheckpointDraft(path.dirname(this.stateDb.databasePath), (event, error) => this.warn(event, error)),
        featurePlans,
        tasks: [],
        masterPlan,
      });
      const stored = new Map<string, StoredTaskDetail>();
      for (const node of nodes) {
        if (node.fields.detail === undefined) continue;
        stored.set(node.id, {
          detail: node.fields.detail,
          hash: typeof node.fields.detail_hash === "string" ? node.fields.detail_hash : undefined,
          basis: typeof node.fields.detail_basis === "string" ? node.fields.detail_basis : undefined,
        });
      }
      const authored = await authorTasks({
        world,
        port: (options.useModel ? this.taskAuthorPort() : undefined) ?? null,
        stored,
        parallelism: options.parallelism,
        onFallback: (taskId, reason) => {
          this.onLog?.("warn", "planning.task_author.fallback", { taskId, reason });
        },
      });
      const kg = bindKnowledgeGraph(this.stateDb);
      const mutations: Array<{ op: "update"; id: string; class: "compatible"; fields: Record<string, unknown> }> = [];
      for (const node of nodes) {
        const result = authored.get(node.id);
        if (result === undefined || node.kind === "contract" || node.kind === "entity") continue;
        if (result.cached && node.fields.detail_hash === result.hash) continue;
        mutations.push({
          op: "update",
          id: node.id,
          class: "compatible",
          fields: { ...node.fields, detail: result.detail, detail_basis: result.basis, detail_hash: result.hash },
        });
      }
      this.taskAuthorStats = {
        tasks: authored.size,
        cached: [...authored.values()].filter((item) => item.cached).length,
        model: [...authored.values()].filter((item) => item.basis === "model" && !item.cached).length,
        calls: [...authored.values()].reduce((sum, item) => sum + item.modelCalls, 0),
      };
      if (mutations.length === 0) return;
      kg.commitChangeSet({
        origin: "planner",
        author: "task-author@1",
        summary: `task detail for ${String(mutations.length)} tasks`,
        nodes: mutations,
      });
    } catch (error) {
      // The renderer derives the same detail offline, so a failed store only costs the cache.
      this.onLog?.("warn", "planning.task_author.failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Counts from the last task-author pass, for tests and the run report. */
  taskAuthorStats: { tasks: number; cached: number; model: number; calls: number } = { tasks: 0, cached: 0, model: 0, calls: 0 };

  /**
   * Session tree for the task author: a parent holding the plan-wide part as its snapshot, a fork per
   * feature carrying the feature part, a fork per task carrying the task part. Undefined when the
   * gateway or the state database cannot hold sessions.
   */
  private taskAuthorPort(): TaskAuthorPort | undefined {
    const gateway = this.modelGateway;
    if (gateway === undefined || typeof gateway.sessions !== "function") return undefined;
    let db;
    try {
      db = sessionDbFromWriter(this.stateDb.writer);
      if (!hasSessionTables(db)) return undefined;
    } catch (error) {
      this.warn("planning-stage.task_author_port.failed", error);
      return undefined;
    }
    const sessions = gateway.sessions(new ModelSessionStore(db, this.now));
    const projectId = this.stateDb.projectId;
    const wrap = (session: ModelSession, open: (key: string) => ModelSession): TaskAuthorNode => {
      const common = (meta: TaskAuthorCallMeta) =>
        ({
          taskId: meta.taskId,
          feature: meta.featureId,
          stage: "planning",
          activityLabel: `${meta.taskId} · task-author`,
          ...(this.planningAbort ? { signal: this.planningAbort.signal } : {}),
        }) as const;
      return {
        fork: (key) => {
          // A new run starts a fresh conversation; the previous one stays for audit.
          let child = open(key);
          if (child.history().length > 0) {
            child.close();
            child = open(key);
          }
          return wrap(child, (inner) => child.fork(inner));
        },
        prime: (text) => session.prime(text),
        ask: async (instruction, meta) => {
          const result = await session.ask({
            instruction,
            taskProfile: { kind: "planning", criticality: "critical", retryAttempt: 0 },
            expectJson: true,
            ...common(meta),
          });
          return isJsonRecord(result.parsed) ? result.parsed : null;
        },
        repair: async (violations, meta) => {
          const result = await session.repair({ violations: [...violations], schemaId: TASK_DETAIL_SCHEMA, ...common(meta) });
          return isJsonRecord(result.parsed) ? result.parsed : null;
        },
      };
    };
    return {
      open: (shared) => {
        const revision = createHash("sha256").update(JSON.stringify(shared)).update(TASK_AUTHOR_PROMPT_VERSION).digest("hex").slice(0, 16);
        const parent = sessions.open({
          projectId,
          stage: "task-author",
          key: "tasks",
          revision,
          role: "taskAuthor",
          rolePrompt: `${TASK_AUTHOR_ROLE_PROMPT}\n${TASK_AUTHOR_SCHEMA_GUIDE}`,
          stageGuide: TASK_AUTHOR_STAGE_GUIDE,
          snapshot: shared,
          promptVersion: TASK_AUTHOR_PROMPT_VERSION,
        });
        return wrap(parent, (key) => parent.fork(key));
      },
    };
  }

  /** Logs a swallowed failure at warn level with a redacted description of the error. */
  private warn(event: string, error: unknown, extra: Record<string, unknown> = {}): void {
    this.onLog?.("warn", event, { ...extra, ...describeError(error) });
  }

  /** Persists the ownership map as node `plan:ownership` so later stages and the renderer can read it. */
  private storeOwnershipNode(map: OwnershipMap, plan: MasterPlan): void {
    const kg = bindKnowledgeGraph(this.stateDb);
    const exists = (
      this.stateDb.writer.all("SELECT id FROM nodes WHERE id = ?", ["plan:ownership"]) as readonly unknown[]
    ).length > 0;
    if (exists) return;
    kg.commitChangeSet({
      origin: "planner",
      author: "ownership-map@1",
      summary: `ownership map for ${plan.planId}`,
      nodes: [
        {
          op: "create",
          id: "plan:ownership",
          kind: "plan",
          title: "Ownership map",
          text: JSON.stringify({
            endpointOwner: Object.fromEntries(map.endpointOwner),
            entityWriter: Object.fromEntries(map.entityWriter),
            featureEdges: map.featureEdges,
            skippedEdges: map.skippedEdges,
            foundation: map.foundation,
          }),
          status: "active",
          fields: { record: "ownership_map", planId: plan.planId },
        },
      ],
      edges: [],
    });
  }

  private commitMasterPlanIdempotent(plan: MasterPlan): void {
    const existingIds = new Set<string>();
    const rows = this.stateDb.writer.all("SELECT id FROM nodes") as readonly Record<string, unknown>[];
    for (const row of rows) {
      if (typeof row.id === "string") existingIds.add(row.id);
    }
    const anyCollision =
      existingIds.has(plan.planId) ||
      plan.features.some((f) => existingIds.has(f.id)) ||
      plan.phase0.some((r) => existingIds.has(r.id));

    if (!anyCollision) {
      MasterPlanStore.fromState(this.stateDb).commit(plan);
      return;
    }

    const kg = bindKnowledgeGraph(this.stateDb);
    const payload = JSON.stringify(encodeBigInts(plan));
    const nodesToCreate: Array<{
      op: "create";
      id: string;
      kind: string;
      title: string;
      text: string;
      status: "active";
      fields: Record<string, unknown>;
    }> = [];

    if (!existingIds.has(plan.planId)) {
      nodesToCreate.push({
        op: "create",
        id: plan.planId,
        kind: "plan",
        title: plan.planId,
        text: payload,
        status: "active",
        fields: {
          projectId: plan.projectId,
          createdAt: plan.createdAt,
          record: "master_plan",
          committed: true,
        },
      });
    }
    for (const feature of plan.features) {
      if (existingIds.has(feature.id)) continue;
      nodesToCreate.push({
        op: "create",
        id: feature.id,
        kind: "feature",
        title: feature.title,
        text: feature.title,
        status: "active",
        fields: { feature: feature.id, title: feature.title },
      });
    }
    for (const recipe of plan.phase0) {
      if (existingIds.has(recipe.id)) continue;
      nodesToCreate.push({
        op: "create",
        id: recipe.id,
        kind: "task",
        title: recipe.title,
        text: recipe.title,
        status: "active",
        fields: {
          feature: plan.walkingSkeletonFeatureId,
          level: recipe.level,
          stage: recipe.stage,
          write_scope: recipe.writeScope,
        },
      });
    }

    const existingEdges = new Set<string>();
    const edgeRows = this.stateDb.writer.all(
      "SELECT src, type, dst FROM edges WHERE valid_to_rev IS NULL",
    ) as readonly Record<string, unknown>[];
    for (const row of edgeRows) {
      if (typeof row.src === "string" && typeof row.type === "string" && typeof row.dst === "string") {
        existingEdges.add(`${row.src}\u0000${row.type}\u0000${row.dst}`);
      }
    }

    const edgesToCreate: Array<{ op: "create"; src: string; type: string; dst: string }> = [];
    const candidateEdges = [
      ...plan.features.flatMap((feature) =>
        feature.dependsOn.map((dep) => ({ src: feature.id, type: "depends_on", dst: dep })),
      ),
      ...plan.phase0.flatMap((recipe) =>
        recipe.dependsOn.map((dep) => ({ src: recipe.id, type: "depends_on", dst: dep })),
      ),
    ];
    for (const edge of candidateEdges) {
      const key = `${edge.src}\u0000${edge.type}\u0000${edge.dst}`;
      if (existingEdges.has(key)) continue;
      existingEdges.add(key);
      edgesToCreate.push({ op: "create", ...edge });
    }

    const committedRev =
      nodesToCreate.length > 0 || edgesToCreate.length > 0
        ? kg.commitChangeSet({
            origin: "planner",
            author: "master-planner@1",
            summary: `master plan ${plan.planId}`,
            nodes: nodesToCreate,
            edges: edgesToCreate,
          }).rev
        : kg.currentRevision();

    this.stateDb.writer.transaction(() => {
      for (const feature of plan.features) {
        const wave = plan.waves.find((item) => item.featureIds.includes(feature.id));
        this.stateDb.writer.run(
          `INSERT INTO feature_runtime(feature, state, wave, epoch, updated_rev)
           VALUES (?, 'PLANNED', ?, 0, ?)
           ON CONFLICT(feature) DO NOTHING`,
          [feature.id, wave ? wave.index : null, committedRev],
        );
      }
      for (const recipe of plan.phase0) {
        this.stateDb.writer.run(
          `INSERT INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev)
           VALUES (?, ?, 'DRAFTED', ?, 0, 0, ?)
           ON CONFLICT(task) DO NOTHING`,
          [recipe.id, plan.walkingSkeletonFeatureId, recipe.level, committedRev],
        );
      }
      if (plan.currencyCode !== "usd") {
        this.stateDb.writer.run(
          `INSERT INTO currencies(code, unit, scale) VALUES (?, 'ppm of window share', 1000000)
           ON CONFLICT(code) DO NOTHING`,
          [plan.currencyCode],
        );
      }
      for (const row of ledgerRows(plan)) {
        const limit = Number(row.limitUnits > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : row.limitUnits);
        this.stateDb.writer.run(
          `INSERT INTO budgets(
             scope_kind, scope_id, currency, limit_units, reserved_units, spent_units, closed, parent_kind, parent_id
           ) VALUES (?, ?, ?, ?, 0, 0, 0, ?, ?)
           ON CONFLICT(scope_kind, scope_id, currency) DO NOTHING`,
          [row.scopeKind, row.scopeId, row.currency, limit, row.parentKind, row.parentId],
        );
      }
    });
  }

  private async synthesizeWaveArchitectures(
    plannedWaves: readonly { readonly index: number; readonly featureIds: readonly string[] }[],
    allSpecs: readonly PlanningFeatureSpec[],
    requirements: readonly PlanningRequirementSpec[],
    contracts: readonly PlanningContractSpec[],
    architecture: LockedArchitectureSummary | undefined,
    waveTokenBudget: number,
  ): Promise<FeatureArchitecturePersistResult | null> {
    if (allSpecs.length === 0 || plannedWaves.length === 0) return null;
    const specById = new Map(allSpecs.map((spec) => [spec.id, spec]));
    let lastResult: FeatureArchitecturePersistResult | null = null;
    const combinedNodes = new Map<string, FeatureArchSynthesisResult["nodes"][number]>();
    const combinedEdges = new Map<string, FeatureArchSynthesisResult["edges"][number]>();
    const combinedIssues: FeatureArchSynthesisResult["issues"][number][] = [];
    const combinedShards: FeatureArchSynthesisResult["shards"][number][] = [];
    const combinedCcrs: FeatureArchSynthesisResult["ccrProposals"][number][] = [];
    const priorFeatureIds: string[] = [];

    for (const wave of plannedWaves) {
      const waveSpecs = wave.featureIds
        .map((id) => specById.get(id))
        .filter((spec): spec is PlanningFeatureSpec => Boolean(spec));
      if (waveSpecs.length === 0) continue;
      const waveResult = await this.synthesizeSingleWaveArchitecture(
        wave.index,
        waveSpecs,
        priorFeatureIds,
        requirements,
        contracts,
        architecture,
        waveTokenBudget,
      );
      if (!waveResult) continue;
      for (const spec of waveSpecs) priorFeatureIds.push(spec.id);
      lastResult = waveResult;
      for (const node of waveResult.drafted.nodes) combinedNodes.set(node.id, node);
      for (const edge of waveResult.drafted.edges) {
        combinedEdges.set(`${edge.src}\u0000${edge.type}\u0000${edge.dst}`, edge);
      }
      combinedIssues.push(...waveResult.drafted.issues);
      combinedShards.push(...waveResult.drafted.shards);
      combinedCcrs.push(...waveResult.drafted.ccrProposals);
      if (!waveResult.persisted || waveResult.drafted.status !== "accepted") {
        return {
          ...waveResult,
          drafted: {
            ...waveResult.drafted,
            nodes: [...combinedNodes.values()],
            edges: [...combinedEdges.values()],
            issues: combinedIssues,
            shards: combinedShards,
            ccrProposals: combinedCcrs,
          },
        };
      }
    }

    if (!lastResult) return null;
    return {
      ...lastResult,
      drafted: {
        ...lastResult.drafted,
        nodes: [...combinedNodes.values()],
        edges: [...combinedEdges.values()],
        issues: combinedIssues,
        shards: combinedShards,
        ccrProposals: combinedCcrs,
      },
    };
  }

  private async synthesizeSingleWaveArchitecture(
    waveIndex: number,
    waveSpecs: readonly PlanningFeatureSpec[],
    priorFeatureIds: readonly string[],
    requirements: readonly PlanningRequirementSpec[],
    contracts: readonly PlanningContractSpec[],
    architecture: LockedArchitectureSummary | undefined,
    waveTokenBudget: number,
  ): Promise<FeatureArchitecturePersistResult | null> {
    if (waveSpecs.length === 0) return null;
    const synth = new FeatureArchitectureSynthesizer(this.stateDb);
    const waveIds = new Set(waveSpecs.map((f) => f.id));
    const features: FeatureArchFeatureInput[] = waveSpecs.map((feature) => {
      const slug = (feature.slug ?? feature.id.replace(/^F-/, "")).toLowerCase();
      const featReqs = requirements.filter((req) => req.featureId === feature.id);
      const featContracts = contracts.filter((c) => c.featureId === feature.id);
      const surface = feature.surface ?? "web";
      const endpoints: FeatureArchFeatureInput["endpoints"] =
        feature.endpoints && feature.endpoints.length > 0
          ? [...feature.endpoints]
          : featContracts.length > 0
            ? featContracts.map((c) => ({
                id: c.id,
                method: "POST" as const,
                path: c.route,
                request: `${c.schemaName}Request`,
                response: `${c.schemaName}Response`,
                errors: ["400", "422"],
              }))
            : [
                {
                  id: `EP-${slug}`,
                  method: "GET" as const,
                  path: `/api/${slug}`,
                  request: "{ }",
                  response: `{ ${slug}: unknown }`,
                  errors: ["400", "500"],
                },
              ];
      const seams: FeatureArchFeatureInput["seams"] =
        feature.seams && feature.seams.length > 0
          ? [...feature.seams]
          : [
              {
                templateId: "S-02",
                sharedName: `${endpoints[0]?.method ?? "GET"} ${endpoints[0]?.path ?? `/api/${slug}`}`,
                peer: PHASE0_FOUNDATION,
              },
            ];
      const tags = [...(feature.tags ?? (surface === "api" ? ["route"] : ["interactive_ui", "form_input"]))];
      const screenRoute = feature.routeHints?.[0] ?? `/${slug}`;
      const screens: readonly unknown[] =
        feature.screens && feature.screens.length > 0
          ? [...feature.screens]
          : surface === "web"
            ? [
                {
                  slug: `${slug}-view`,
                  title: feature.title,
                  route: screenRoute,
                  roles: ["User"],
                  templateId: "list-detail",
                  components: [
                    {
                      id: "header",
                      primitive: "PageHeader",
                      label: feature.title,
                      children: [{ id: "action", primitive: "Button", label: "Continue", variant: "primary" }],
                    },
                    { id: "empty", primitive: "EmptyState", label: "Nothing here yet" },
                    { id: "failed", primitive: "ErrorState", label: "Could not load view" },
                  ],
                  states: requiredScreenStates(tags),
                  labels: [
                    { id: "header", text: feature.title },
                    { id: "action", text: "Continue" },
                    { id: "empty", text: "Nothing here yet" },
                    { id: "failed", text: "Could not load view" },
                  ],
                  copyConstraints: ["Empty copy is Nothing here yet."],
                  keyboardOrder: ["action"],
                  endpoints: [
                    {
                      id: `fetch-${slug}`,
                      kind: "fetch",
                      method: endpoints[0]?.method ?? "GET",
                      path: endpoints[0]?.path ?? `/api/${slug}`,
                    },
                  ],
                  tags,
                },
              ]
            : [];
      return {
        id: feature.id,
        slug,
        title: feature.title,
        surface,
        requirements: featReqs.map((r) => r.id),
        specItems: featReqs.map((r) => ({ id: specItemId(r.id), text: r.ears })),
        edgeCases: [],
        writePaths: [...(feature.writePaths ?? [`src/${slug}/index.ts`])],
        schemaDeltas: [...(feature.schemaDeltas ?? [])],
        endpoints,
        cliCommands: [...(feature.cliCommands ?? [])],
        seams,
        transitions: [...(feature.transitions ?? [{ from: "idle", to: "active", event: "submit" }])],
        failureModes: [...(feature.failureModes ?? ["validation_error"])],
        journey: [...(feature.journey ?? [`Open ${feature.title}`])],
        screens,
        tags,
        dependsOn: [...(feature.dependsOn ?? [])],
        references: [],
        sequenceMermaid:
          feature.sequenceMermaid ??
          `sequenceDiagram\n  User->>${slug}: interact\n  ${slug}-->>User: updated`,
        stateMermaid:
          feature.stateMermaid ??
          `stateDiagram-v2\n  [*] --> idle\n  idle --> active`,
        rules: [...(feature.rules ?? [])],
      };
    });

    const catalogRequirements = requirements
      .filter((req) => waveIds.has(req.featureId))
      .map((req) => ({ id: req.id, text: req.ears }));
    const request = {
      mergedWave: Math.max(0, waveIndex - 1),
      targetWave: waveIndex,
      preCodePlan: true,
      ...(priorFeatureIds.length > 0 ? { priorFeatureIds: [...priorFeatureIds] } : {}),
      waveTokenBudget,
      features,
      skeleton: {
        locked: architecture?.locked ?? false,
        tables: (architecture?.tables ?? []).map((table) => ({
          name: table.name,
          locked: table.locked,
          columns: table.columns.map((c) => ({ ...c })),
        })),
      },
      requirements: catalogRequirements,
      collisionPolicy: "hoist-shared" as const,
    };

    const preExistingEdges = this.snapshotFeatureEdges([...waveIds]);
    let result: FeatureArchitecturePersistResult;
    try {
      result = await synth.synthesize(request);
    } catch (error) {
      if (!(error instanceof DuplicateCurrentEdgeError) || preExistingEdges.length === 0) {
        throw error;
      }
      bindKnowledgeGraph(this.stateDb).commitChangeSet({
        origin: "planner",
        author: "planning-stage",
        summary: "refresh feature architecture edges",
        edges: preExistingEdges.map((edge) => ({ op: "retire" as const, ...edge })),
      });
      result = await synth.synthesize(request);
    } finally {
      this.restoreFeatureEdges(preExistingEdges);
    }

    if (result.conflict) {
      const drafted: FeatureArchSynthesisResult = {
        ...result.drafted,
        status: "rejected",
        persisted: false,
        issues: [...result.drafted.issues, { code: "name_collision", message: result.conflict }],
      };
      return { ...result, persisted: false, drafted };
    }
    return result;
  }

  private snapshotFeatureEdges(
    featureIds: readonly string[],
  ): Array<{ src: string; type: string; dst: string }> {
    const idSet = new Set(featureIds);
    const rows = this.stateDb.writer.all(
      "SELECT src, type, dst FROM edges WHERE valid_to_rev IS NULL",
    ) as readonly Record<string, unknown>[];
    const saved: Array<{ src: string; type: string; dst: string }> = [];
    for (const row of rows) {
      if (typeof row.src !== "string" || typeof row.type !== "string" || typeof row.dst !== "string") continue;
      if (idSet.has(row.src)) {
        saved.push({ src: row.src, type: row.type, dst: row.dst });
      }
    }
    return saved;
  }

  private restoreFeatureEdges(saved: readonly { src: string; type: string; dst: string }[]): void {
    if (saved.length === 0) return;
    const existing = new Set<string>();
    const rows = this.stateDb.writer.all(
      "SELECT src, type, dst FROM edges WHERE valid_to_rev IS NULL",
    ) as readonly Record<string, unknown>[];
    for (const row of rows) {
      if (typeof row.src === "string" && typeof row.type === "string" && typeof row.dst === "string") {
        existing.add(`${row.src}\u0000${row.type}\u0000${row.dst}`);
      }
    }
    const missing = saved.filter((edge) => !existing.has(`${edge.src}\u0000${edge.type}\u0000${edge.dst}`));
    if (missing.length === 0) return;
    bindKnowledgeGraph(this.stateDb).commitChangeSet({
      origin: "planner",
      author: "planning-stage",
      summary: "restore feature-level graph edges",
      edges: missing.map((edge) => ({ op: "create" as const, ...edge })),
    });
  }

  private buildCompilationInput(args: {
    readonly masterPlan: MasterPlan;
    readonly wave1Specs: readonly PlanningFeatureSpec[];
    readonly featurePlans: readonly FeaturePlanDocument[];
    readonly sealReceipts: readonly SealReceipt[];
    readonly featureDb: FeaturePlanDatabase;
    readonly requirementsInput: readonly PlanningRequirementSpec[];
    readonly totalBudgetMicroUsd: number;
    readonly platform: "windows" | "posix";
    readonly planEpoch: number;
    readonly compiledAt: string;
    readonly omittedChecks: ReadonlySet<string>;
    readonly requirementGroups: ReadonlyMap<string, readonly string[]>;
  }): CompilationInput {
    const wave1Ids = new Set(args.wave1Specs.map((f) => f.id));
    const features: PlanFeature[] = args.wave1Specs.map((f) => ({
      id: f.id,
      title: f.title,
      dependsOn: (f.dependsOn ?? []).filter((dep) => wave1Ids.has(dep)),
      active: true,
    }));

    const reqSpecById = new Map(args.requirementsInput.map((req) => [req.id, req]));
    const tasks: PlanTask[] = [];
    const checks: PlanCheck[] = [];

    for (const planDoc of args.featurePlans) {
      for (const task of [...planDoc.tasks, planDoc.integration]) {
        const isIntegration = task.taskType === "feature_integration";
        const level = task.level === "Senior" || task.level === "Principal" ? "senior" : "junior";
        const implementedRequirementIds = expandRequirementIds(task.requirementIds, args.requirementGroups);
        const matchedRules = matchingRules(task.touches, RULE_CATALOG)
          .map((rule) => rule.id)
          .filter((id) => /^X-\d+$/.test(id));
        const obeys = isIntegration && implementedRequirementIds.length === 0
          ? (matchedRules.length > 0 ? matchedRules : ["X-11"])
          : [];
        tasks.push({
          id: task.id,
          featureId: planDoc.featureId,
          title: task.goal,
          taskKind: isIntegration ? "integration" : "leaf",
          level,
          writeScope: task.writeScope,
          primaryFiles: task.files,
          responsibilities: [...task.behaviors],
          touches: task.touches,
          mustBandTokens: 400,
          mustTokenAttribution: implementedRequirementIds.map((reqId) => ({ nodeId: reqId, tokens: 200 })),
          mustBandRuleIds: matchedRules,
          implements: implementedRequirementIds,
          obeys,
          handlesEdgeCases: [],
          dependsOn: task.dependsOn,
          names: [],
          mutatesSharedContract: false,
          createsMigration: false,
          migrationIntentSlot: null,
          estimatedMinCostMicroUsd: 1_000,
          generatedScaffold: false,
        });

        for (const check of task.checks) {
          const checkRequirementIds = expandRequirementIds(check.requirementIds, args.requirementGroups);
          const filteredReqs = checkRequirementIds.filter((id) => !args.omittedChecks.has(id));
          if (checkRequirementIds.length > 0 && filteredReqs.length === 0) continue;
          checks.push({
            id: check.id,
            featureId: planDoc.featureId,
            requirementIds: filteredReqs,
            visibility: "visible",
          });
        }
      }

      for (const sealed of args.featureDb.listHidden(planDoc.featureId)) {
        const sealedRequirementIds = expandRequirementIds([sealed.requirementId], args.requirementGroups).filter(
          (id) => !args.omittedChecks.has(id),
        );
        if (sealedRequirementIds.length === 0) continue;
        checks.push({
          id: sealed.id,
          featureId: planDoc.featureId,
          requirementIds: sealedRequirementIds,
          visibility: "sealed",
        });
      }
    }

    const requirements: PlanRequirement[] = [];
    const seenReqs = new Set<string>();
    for (const req of args.requirementsInput) {
      if (!wave1Ids.has(req.featureId)) continue;
      seenReqs.add(req.id);
      requirements.push({
        id: req.id,
        featureId: req.featureId,
        title: req.title,
        kind: req.nodeKind ?? "spec_item",
        active: true,
        risk: req.risk ?? "low",
        sensitivities: [...(req.sensitivities ?? [])],
        waived: false,
        waiverApprovedBy: null,
        waiverReason: null,
      });
    }

    const dbReqRows = this.stateDb.writer.all(
      `SELECT id, kind, title, status, feature, fields FROM nodes
        WHERE kind IN ('spec_item', 'edge_case', 'rule', 'journey') AND status = 'active'`,
    ) as readonly Record<string, unknown>[];
    for (const row of dbReqRows) {
      const id = String(row.id);
      if (seenReqs.has(id)) continue;
      // Leaf-group requirement nodes are planner bookkeeping, not requirements of record: their
      // member specs are already in `requirements` above and carry the implementing tasks.
      if (isRequirementGroupId(id)) continue;
      const fields = parseJsonRecord(row.fields);
      if (row.kind === "rule" && fields.system_rule === true) continue;
      if (
        fields.role === "spec_item" ||
        fields.role === "edge_case" ||
        fields.role === "journey"
      ) {
        continue;
      }
      const featureId = typeof row.feature === "string" ? row.feature : typeof fields.feature === "string" ? fields.feature : "";
      if (!featureId || featureId === PHASE0_FOUNDATION) continue;
      if (!wave1Ids.has(featureId)) continue;
      seenReqs.add(id);
      const spec = reqSpecById.get(id);
      const kind =
        row.kind === "edge_case" || row.kind === "rule" || row.kind === "journey" ? row.kind : "spec_item";
      requirements.push({
        id,
        featureId,
        title: String(row.title),
        kind,
        active: true,
        risk: spec?.risk ?? "low",
        sensitivities: [...(spec?.sensitivities ?? [])],
        waived: false,
        waiverApprovedBy: null,
        waiverReason: null,
      });
    }

    return {
      tasks,
      features,
      requirements,
      checks,
      contradictions: [],
      brownfieldNames: [],
      mustAsk: [],
      budget: {
        remainingProjectMicroUsd: args.totalBudgetMicroUsd,
        remainingWaveMicroUsd: args.totalBudgetMicroUsd,
      },
      waivers: [],
      sharedContractOwnerTaskIds: [],
      platform: args.platform,
      planEpoch: args.planEpoch,
      compiledAt: args.compiledAt,
    };
  }

  private readSliceGraphBase(epoch: number): { readonly nodes: SliceNode[]; readonly edges: SliceEdge[] } {
    const nodeRows = this.stateDb.writer.all(
      `SELECT id, kind, version, content_hash, title, text, status, fields
         FROM nodes WHERE status = 'active' ORDER BY id`,
    ) as readonly Record<string, unknown>[];
    const nodes: SliceNode[] = nodeRows.map((row) => ({
      id: String(row.id),
      kind: String(row.kind),
      version: typeof row.version === "number" ? row.version : Number(row.version),
      contentHash: String(row.content_hash),
      title: String(row.title),
      text: typeof row.text === "string" ? row.text : "",
      status: String(row.status),
      fields: parseJsonRecord(row.fields) as SliceNode["fields"],
    }));

    const edgeRows = this.stateDb.writer.all(
      `SELECT src, type, dst, dst_version_pin
         FROM edges WHERE valid_to_rev IS NULL ORDER BY src, type, dst`,
    ) as readonly Record<string, unknown>[];
    const edges: SliceEdge[] = edgeRows.map((row) => ({
      src: String(row.src),
      type: String(row.type),
      dst: String(row.dst),
      dstVersionPin: typeof row.dst_version_pin === "number" ? row.dst_version_pin : null,
    }));
    void epoch;
    return { nodes, edges };
  }

  private workspaceHead(): string {
    try {
      const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: this.workspaceDir, encoding: "utf8" });
      const sha = (result.stdout ?? "").trim();
      if (result.status === 0 && /^[0-9a-f]{40}$/i.test(sha)) return sha;
    } catch (error) {
      this.warn("planning-stage.workspace_head.failed", error);
      return "HEAD";
    }
    return "HEAD";
  }

  private compileBriefSafe(
    base: { readonly nodes: SliceNode[]; readonly edges: SliceEdge[] },
    project: { readonly projectId: string; readonly stackOverview: string; readonly universalRules: readonly string[] },
    taskId: string,
    tier: WorkerTier,
    writeScope: readonly string[],
  ): CompiledTaskBrief | MustBandOversizeRefusal | null {
    const taskNode = base.nodes.find((node) => node.id === taskId);
    if (!taskNode) return null;
    const featureId = typeof taskNode.fields.feature === "string" ? taskNode.fields.feature : null;
    const graph: SliceGraph = {
      taskId,
      nodes: base.nodes,
      edges: base.edges,
      writeScope,
      readScope: ["src/**"],
      moduleCards: [],
      level: tier === "Principal" ? "principal" : tier === "Senior" ? "senior" : tier === "Mid" ? "mid" : "junior",
      featureId,
      baseBranch: "main",
      baseCommit: this.workspaceHead(),
      epoch: 1,
    };
    return this.slicer.compileTaskBrief({ graph, project, tier });
  }

  private persistCompiledTaskBrief(
    taskId: string,
    info: {
      readonly band: "phase0" | "wave1";
      readonly waveIndex?: number;
      readonly step: string | null;
      readonly level: WorkerTier;
      readonly writeScope: readonly string[];
      readonly briefText: string;
      readonly sliceSha256: string;
      readonly compiledAt: string;
      readonly planEpoch: number;
      readonly packet: unknown;
      readonly durationMinutes: number;
      readonly juniorCostMicroUsd: number;
      readonly criticalPath: boolean;
    },
  ): void {
    const kg = bindKnowledgeGraph(this.stateDb);
    const existing = kg.getNode(taskId);
    if (existing) {
      const nextFields: Record<string, unknown> = {
        ...parseJsonRecord(existing.fields),
        band: info.band,
        ...(info.waveIndex !== undefined ? { wave: info.waveIndex } : {}),
        ...(info.step ? { step: info.step } : {}),
        balanced_level: info.level,
        safety_floor: info.level,
        critical_path: info.criticalPath,
        junior_cost_micro_usd: info.juniorCostMicroUsd,
        duration_minutes: info.durationMinutes,
        write_scope: [...info.writeScope],
        compiled_slice_sha256: info.sliceSha256,
        compiled_at: info.compiledAt,
        plan_epoch: info.planEpoch,
        compiled_brief_text: info.briefText,
        ...(info.packet ? { brief_packet: info.packet } : {}),
      };
      kg.commitChangeSet({
        origin: "planner",
        author: "graph-compiler@1",
        summary: `compiled brief for ${taskId}`,
        nodes: [
          {
            op: "update",
            id: taskId,
            class: "compatible",
            title: existing.title,
            text: info.briefText,
            fields: nextFields,
          },
        ],
      });
    }

    const rev = kg.currentRevision();
    this.stateDb.writer.run(
      `UPDATE task_runtime SET state = 'READY', level = ?, updated_rev = ? WHERE task = ?`,
      [info.level, rev, taskId],
    );
  }

  private buildDependencyGraph(
    masterPlan: MasterPlan,
    compiledTasks: readonly CompiledTaskSummary[],
  ): DependencyGraphSummary {
    const taskIds = new Set(compiledTasks.map((t) => t.taskId));
    const edgeRows = this.stateDb.writer.all(
      "SELECT src, type, dst FROM edges WHERE valid_to_rev IS NULL ORDER BY src, type, dst",
    ) as readonly Record<string, unknown>[];
    const edges = edgeRows
      .filter((row) => typeof row.src === "string" && typeof row.type === "string" && typeof row.dst === "string")
      .map((row) => ({ src: String(row.src), type: String(row.type), dst: String(row.dst) }));

    return {
      features: masterPlan.features.map((f) => ({
        id: f.id,
        title: f.title,
        dependsOn: [...f.dependsOn],
      })),
      tasks: compiledTasks.map((t) => ({
        id: t.taskId,
        featureId: t.featureId,
        dependsOn: t.dependsOn.filter((dep) => taskIds.has(dep)),
      })),
      edges,
    };
  }

  private buildPlanPreview(
    masterPlan: MasterPlan,
    compiledTasks: readonly CompiledTaskSummary[],
    workItemId: string,
  ): PlanPreviewSummary {
    const builder = new PlanPreviewBuilder();
    const wave1Tasks = compiledTasks.filter((t) => t.band === "wave1");
    const extraWave1Tasks = wave1Tasks.map((task) => ({
      id: task.taskId,
      title: task.title,
      featureId: task.featureId,
      featureTitle: masterPlan.features.find((f) => f.id === task.featureId)?.title ?? task.featureId,
      phase: "wave1" as const,
      writeScope: task.writeScope,
      dependsOn: task.dependsOn,
      balancedLevel: task.level,
      safetyFloor: task.level,
      criticalPath: task.taskId.startsWith("integration-"),
      juniorCostMicroUsd: 30_000n,
      juniorCostPpm: 500,
      durationMinutes: task.taskId.startsWith("integration-") ? 25 : 20,
    }));

    const built = builder.build({
      ...planRequestFromMasterPlan(masterPlan, { workItemId, extraWave1Tasks }),
      pricingAtMs: this.now(),
    });
    const tokenRows = this.modelGateway?.tokenLedger?.byStage() ?? [];
    const preview = tokenRows.length > 0 ? { ...built, tokenSummary: tokenRows } : built;

    return {
      preset: preview.preset,
      estimatedCrewCounts: preview.crewCounts,
      peakWorkers: preview.heft.peakWorkers,
      plannedCostLabel: preview.plannedCostLabel,
      projectedCostLabel: preview.projectedCostLabel,
      wallClockLabel: preview.wallClockLabel,
      projectedWallClockLabel: preview.projectedWallClockLabel,
      criticalPathMinutes: preview.heft.criticalPathMinutes,
      sequentialMinutes: preview.heft.sequentialMinutes,
      parallelSpeedupFactor: preview.heft.parallelSpeedupFactor,
      paperworkCapPercent: Math.round(preview.paperwork.capPpm / 10_000),
      preview,
    };
  }

  private async exportPlanViews(args: {
    readonly masterPlan: MasterPlan;
    readonly compiledTasks: readonly CompiledTaskSummary[];
    readonly dependencyGraph: DependencyGraphSummary;
    readonly traceability: TraceabilityVerificationSummary;
    readonly planPreview: PlanPreviewSummary;
    readonly leafPlan: LeafTaskPlanSummary;
    readonly plansExportDir: string;
  }): Promise<ExportedPlanFiles> {
    const source = new MemoryKnowledgeViewSource();
    const nodeRows = this.stateDb.writer.all(
      `SELECT id, kind, version, content_hash, title, text, fields, status, feature, basis, owner_role, created_rev, updated_rev
         FROM nodes WHERE status IN ('draft', 'active') ORDER BY id`,
    ) as readonly Record<string, unknown>[];

    let maxRev = 0;
    for (const row of nodeRows) {
      const updatedRev = typeof row.updated_rev === "number" ? row.updated_rev : Number(row.updated_rev);
      const createdRev = typeof row.created_rev === "number" ? row.created_rev : Number(row.created_rev);
      maxRev = Math.max(maxRev, updatedRev, createdRev);
      const status =
        row.status === "draft" || row.status === "retired" || row.status === "superseded" ? row.status : "active";
      const viewNode: ViewNode = {
        id: String(row.id),
        kind: String(row.kind),
        version: typeof row.version === "number" ? row.version : Number(row.version),
        contentHash: String(row.content_hash),
        title: String(row.title),
        text: typeof row.text === "string" ? row.text : "",
        fields: parseJsonRecord(row.fields),
        status,
        feature: typeof row.feature === "string" ? row.feature : null,
        basis: typeof row.basis === "string" ? row.basis : null,
        ownerRole: typeof row.owner_role === "string" ? row.owner_role : null,
        createdRev,
        updatedRev,
      };
      source.upsertNode(viewNode);
    }

    const edgeRows = this.stateDb.writer.all(
      `SELECT src, type, dst, dst_version_pin, valid_from_rev, valid_to_rev
         FROM edges WHERE valid_to_rev IS NULL ORDER BY src, type, dst`,
    ) as readonly Record<string, unknown>[];
    const viewEdges: ViewEdge[] = edgeRows.map((row) => ({
      src: String(row.src),
      type: String(row.type),
      dst: String(row.dst),
      dstVersionPin: typeof row.dst_version_pin === "number" ? row.dst_version_pin : null,
      validFromRev: typeof row.valid_from_rev === "number" ? row.valid_from_rev : Number(row.valid_from_rev),
      validToRev: null,
    }));
    source.replaceEdges(viewEdges);
    source.setRevision(Math.max(1, maxRev));

    await mkdir(this.workspaceDir, { recursive: true });
    const hasGit = fs.existsSync(path.join(this.workspaceDir, ".git"));
    const exporter = new KnowledgeViewExporter({
      projectRoot: this.workspaceDir,
      source,
      ...(hasGit ? {} : { git: async () => path.join(".harness", ".git-exclude") }),
    });
    const exportResult = await exporter.exportAll();
    const viewsDir = path.join(this.workspaceDir, ".harness", "views");

    const savedPlans = readFeaturePlanFiles(path.join(args.plansExportDir, "features"), (event, error) => this.warn(event, error));
    fs.rmSync(args.plansExportDir, { recursive: true, force: true });
    await mkdir(args.plansExportDir, { recursive: true });
    const written = renderGoldPlanPack(args.plansExportDir, {
      nodes: nodeRows.map((row) => ({
        id: String(row.id),
        kind: String(row.kind),
        title: String(row.title),
        text: typeof row.text === "string" ? row.text : "",
        status: String(row.status),
        fields: parseJsonRecord(row.fields),
      })),
      draft: readCheckpointDraft(path.dirname(this.stateDb.databasePath), (event, error) => this.warn(event, error)),
      featurePlans: savedPlans,
      tasks: args.compiledTasks.map((task) => ({
        id: task.taskId,
        title: task.title,
        level: task.level,
        writeScope: [...task.writeScope],
        featureId: task.featureId,
        band: task.band,
        dependsOn: [...task.dependsOn],
      })),
      traceabilityPassed: args.traceability.passed,
      masterPlan: args.masterPlan,
    });
    for (const filePath of written) this.emitCreatedFile(filePath);

    const markdownFiles: string[] = [];
    const mermaidFiles: string[] = [];

    for (const filePath of [...exportResult.written, ...exportResult.unchanged]) {
      if (filePath === ".manifest.json") continue;
      const abs = path.join(viewsDir, filePath);
      if (exportResult.written.includes(filePath)) this.emitCreatedFile(abs);
      if (filePath.endsWith(".md")) markdownFiles.push(abs);
      else if (filePath.endsWith(".mmd")) mermaidFiles.push(abs);
    }
    for (const filePath of written) {
      if (filePath.endsWith(".md")) markdownFiles.push(filePath);
      else if (filePath.endsWith(".mmd")) mermaidFiles.push(filePath);
    }

    const uniqueMd = [...new Set(markdownFiles)].sort((a, b) => a.localeCompare(b));
    const uniqueMmd = [...new Set(mermaidFiles)].sort((a, b) => a.localeCompare(b));
    return {
      viewsDir,
      plansDir: args.plansExportDir,
      markdown: uniqueMd,
      mermaid: uniqueMmd,
      all: [...uniqueMd, ...uniqueMmd],
    };
  }

  private rehydrateHiddenChecks(featureDb: FeaturePlanDatabase, featureId: string, hiddenChecks: readonly unknown[] | undefined): void {
    if (!hiddenChecks || hiddenChecks.length === 0) return;
    if (featureDb.listHidden(featureId).length > 0) return;
    for (const item of hiddenChecks) {
      if (!isHeldBackCase(item)) continue;
      try {
        featureDb.upsertHidden(item, featureId, this.now());
      } catch {
        // A stored check that no longer matches the sealer stays out of the fresh database.
      }
    }
  }

  private writeFeaturePlanFile(featureId: string, plan: FeaturePlanDocument): void {
    try {
      const dir = path.join(this.workspaceDir, ".ef-harness", "plans", "features");
      fs.mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, `${featureId}.json`);
      fs.writeFileSync(filePath, JSON.stringify(plan, null, 2), "utf8");
      this.emitCreatedFile(filePath);
    } catch {
      // The checkpoint already holds the plan if the workspace file cannot be written.
    }
  }

  private emitCreatedFile(filePath: string): void {
    if (!this.onActivity) return;
    try {
      const absolute = path.resolve(filePath);
      const relativePath = path.relative(this.workspaceDir, absolute).replaceAll("\\", "/");
      const described = describePlanArtifact(relativePath);
      this.onActivity({
        type: "artifact.file_created",
        payload: {
          projectId: this.stateDb.projectId,
          stage: described.stage,
          kind: described.kind,
          filePath: absolute,
          relativePath,
          label: described.label,
          createdAt: this.now(),
        },
      });
    } catch {
      // A file-list listener must not fail plan export.
    }
  }
}

function formatPlanSummaryMarkdown(
  masterPlan: MasterPlan,
  compiledTasks: readonly CompiledTaskSummary[],
  traceability: TraceabilityVerificationSummary,
  preview: PlanPreviewSummary,
  leafPlan: LeafTaskPlanSummary,
): string {
    const phase0 = compiledTasks.filter((t) => t.band === "phase0");
  const waveTasks = compiledTasks.filter((t) => t.band !== "phase0");
  const waveNumbers = [...new Set(waveTasks.map((t) => t.waveIndex ?? 1))].sort((a, b) => a - b);
  const waveSections: string[] = [];
  for (const waveNum of waveNumbers) {
    const tasksInWave = waveTasks.filter((t) => (t.waveIndex ?? 1) === waveNum);
    waveSections.push(`## Wave ${String(waveNum)} Compiled Tasks`, "");
    for (const task of tasksInWave) {
      waveSections.push(
        `- **${task.taskId}** [${task.featureId}] (${task.level}): ${task.title} — sha: \`${task.sliceSha256.slice(0, 12)}\``,
      );
    }
    waveSections.push("");
  }
  const lines = [
    `# Master Plan (${masterPlan.planId})`,
    "",
    `- **Project:** ${masterPlan.projectId} (${masterPlan.projectKind})`,
    `- **Walking Skeleton:** ${masterPlan.walkingSkeletonFeatureId}`,
    `- **Crew Preset:** ${preview.preset} (peak workers: ${String(preview.peakWorkers)})`,
    `- **Estimated Planned Cost:** ${preview.plannedCostLabel}`,
    `- **Estimated Wall Clock:** ${preview.wallClockLabel} (critical path: ${String(preview.criticalPathMinutes)}m, speedup: ${String(preview.parallelSpeedupFactor)}x)`,
    `- **Traceability:** ${traceability.passed ? "PASSED" : "FAILED"} (visible checks: ${String(traceability.visibleCheckCount)}, sealed checks: ${String(traceability.sealedCheckCount)})`,
    "",
    "## Build Budget",
    "",
    `- **Leaf tasks:** ${String(leafPlan.leafTaskCount)} of a ${String(leafPlan.maxLeafTasksTotal)}-leaf wave ceiling (${String(leafPlan.maxLeafTasksPerFeature)} per feature); ${String(leafPlan.requirementSpecCount)} requirement specs traced through ${String(leafPlan.requirementGroupCount)} slice groups.`,
    `- **Merged slices:** ${String(leafPlan.mergedLeafCount)}${leafPlan.mergedLeafCount > 0 ? " (smallest slices rolled up to respect the ceiling; every requirement and check preserved)" : ""}`,
    `- **Planning time:** ${String(leafPlan.planningElapsedMs)} ms of a ${String(leafPlan.planningDeadlineMs)} ms deadline${leafPlan.deadlineExceeded ? " (EXCEEDED: task brief expansion stopped early, traceability intact)" : ""}`,
    ...leafPlan.features.map(
      (feature) =>
        `- **Slice plan ${feature.featureId}:** ${String(feature.sliceCount)} matrix slice(s) -> ${String(feature.sliceTaskCount)} slice task(s) -> ${String(feature.leafTaskCount)} leaf task(s) for ${String(feature.requirementCount)} requirement(s)`,
    ),
    ...leafPlan.warnings.map((warning) => `- **Warning:** ${warning}`),
    "",
    "## Phase 0 Foundation Recipes",
    "",
    ...phase0.map(
      (task) => `- **${task.taskId}** (${task.level}): ${task.title} — scope: \`${task.writeScope.join(", ")}\``,
    ),
    "",
    ...waveSections,
  ];
  return lines.join("\n");
}

function formatDependencyMermaid(graph: DependencyGraphSummary): string {
  const lines = ["flowchart LR"];
  for (const feature of graph.features) {
    const safeId = feature.id.replace(/[^A-Za-z0-9_]/g, "_");
    lines.push(`  ${safeId}["${feature.id}: ${feature.title.replaceAll('"', "'")}"]`);
  }
  for (const feature of graph.features) {
    const src = feature.id.replace(/[^A-Za-z0-9_]/g, "_");
    for (const dep of feature.dependsOn) {
      const dst = dep.replace(/[^A-Za-z0-9_]/g, "_");
      lines.push(`  ${src} -->|depends_on| ${dst}`);
    }
  }
  for (const task of graph.tasks) {
    const safeId = task.id.replace(/[^A-Za-z0-9_]/g, "_");
    lines.push(`  ${safeId}["${task.id}"]`);
    for (const dep of task.dependsOn) {
      const dst = dep.replace(/[^A-Za-z0-9_]/g, "_");
      lines.push(`  ${safeId} -->|depends_on| ${dst}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function toPlannerRequirementInput(
  req: PlanningRequirementSpec,
  feature: PlanningFeatureSpec,
): Parameters<FeaturePlanningSession["planAndSeal"]>[0]["requirements"][number] {
  const slug = (feature.slug ?? feature.id.replace(/^F-/, "")).toLowerCase();
  const touches = toTouchTags(req.touches ?? (req.kind === "api" ? ["route"] : ["interactive_ui", "form_input"]));
  return {
    id: req.id,
    title: req.title,
    ears: req.ears,
    oracleSketch: req.oracleSketch,
    touches,
    trivial: req.trivial ?? false,
    nodeKind: req.nodeKind ?? "spec_item",
    kind: req.kind ?? (feature.surface === "api" ? "api" : "ui"),
    entryPoint: req.entryPoint ?? (req.kind === "api" ? `POST /api/${slug}` : `role=button[name=Save]`),
    files: [...(req.files ?? [`src/${slug}/${safeToken(req.id)}.ts`])],
    contractId: req.contractId ?? null,
    entityId: req.entityId ?? null,
    ruleId: req.ruleId ?? null,
  };
}

function toTouchTags(
  raw: readonly string[],
): Parameters<FeaturePlanningSession["planAndSeal"]>[0]["requirements"][number]["touches"] {
  return raw as Parameters<FeaturePlanningSession["planAndSeal"]>[0]["requirements"][number]["touches"];
}

/** Prefix of planner-internal requirement group ids; never a requirement of record. */
const REQUIREMENT_GROUP_ID_PREFIX = "LEAFGROUP-";

function isRequirementGroupId(id: string): boolean {
  return id.startsWith(REQUIREMENT_GROUP_ID_PREFIX);
}

/**
 * Stage bound resolution. The bound is a safety valve, so an unusable value (0, negative, NaN)
 * falls back to the configured/parent bound instead of disabling the bound silently.
 */
function resolveLeafTaskBound(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  const bound = Math.floor(value);
  return bound >= 1 ? bound : fallback;
}

/** Explicit bound or `undefined`; unusable values fall through to the computed wave bound. */
function resolveOptionalLeafTaskBound(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  const bound = Math.floor(value);
  return bound >= 1 ? bound : undefined;
}

/** Time-box resolution; 0 is legal and means "deadline already blown" (fail closed). */
function resolvePlanningDeadlineMs(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

/**
 * Allocates globally unique, short, canonical group ids (`LEAFGROUP-001`). Uniqueness really
 * matters: the id becomes a state.db node id and feeds `task-<feature>-<requirement>` task ids,
 * which the feature planner caps at canonical-node-id length.
 */
function createRequirementGroupIdAllocator(taken: ReadonlySet<string>): () => string {
  let ordinal = 0;
  return () => {
    let candidate = "";
    do {
      ordinal += 1;
      candidate = `${REQUIREMENT_GROUP_ID_PREFIX}${String(ordinal).padStart(3, "0")}`;
    } while (taken.has(candidate));
    return candidate;
  };
}

/**
 * One synthesized leaf task: the requirement specs it implements plus how many slice tasks were
 * rolled into it. Group ids are allocated later, once the planner requirement is written.
 */
interface LeafRequirementGroup {
  readonly sliceKey: string;
  readonly requirements: readonly PlanningRequirementSpec[];
  readonly mergedFrom: number;
}

interface LeafTaskSynthesis {
  readonly leavesByFeature: ReadonlyMap<string, readonly LeafRequirementGroup[]>;
  readonly features: readonly LeafTaskFeatureSummary[];
  readonly sliceTaskCount: number;
  readonly leafTaskCount: number;
}

/**
 * Token cap for one leaf's MUST band, estimated from requirement text. The feature planner mixes
 * several requirements into one leaf requirement, so the estimate keeps that leaf inside the
 * slicer's MUST ceiling (Junior refuses above 3_000 tokens) instead of producing an oversized leaf.
 */
const LEAF_MUST_TOKEN_BUDGET = 1_500;

/**
 * Synthesizes one leaf per (feature × matrix/screen/flow) slice where the requirement cells carry
 * that grouping, then splits oversized slices and merges the smallest leaves until the wave fits
 * the total ceiling. Requirements are never dropped: every spec lands in exactly one leaf.
 */
function synthesizeLeafTasks(args: {
  readonly features: readonly PlanningFeatureSpec[];
  readonly requirements: readonly PlanningRequirementSpec[];
  readonly perFeatureLeafBound: number;
  readonly maxLeafTasksTotal: number;
}): LeafTaskSynthesis {
  const leavesByFeature = new Map<string, LeafRequirementGroup[]>();
  const bases = new Map<
    string,
    { readonly sliceCount: number; readonly sliceTaskCount: number; readonly requirementCount: number }
  >();

  for (const feature of args.features) {
    const own = args.requirements.filter((requirement) => requirement.featureId === feature.id);
    const slices = sliceFeatureRequirements(own);
    const candidates = slices.flatMap((slice) =>
      chunkSliceByMustBudget(slice.requirements).map((members) => ({
        sliceKey: slice.sliceKey,
        requirements: members,
        mergedFrom: 1,
      })),
    );
    const sliceTaskCount = candidates.length;
    mergeDownTo(candidates, args.perFeatureLeafBound);
    leavesByFeature.set(feature.id, candidates);
    bases.set(feature.id, { sliceCount: slices.length, sliceTaskCount, requirementCount: own.length });
  }

  mergeWaveToCeiling(leavesByFeature, args.maxLeafTasksTotal);

  const features: LeafTaskFeatureSummary[] = [...bases.entries()].map(([featureId, base]) => ({
    featureId,
    sliceCount: base.sliceCount,
    sliceTaskCount: base.sliceTaskCount,
    leafTaskCount: leavesByFeature.get(featureId)?.length ?? 0,
    requirementCount: base.requirementCount,
  }));
  return {
    leavesByFeature,
    features,
    sliceTaskCount: features.reduce((sum, feature) => sum + feature.sliceTaskCount, 0),
    leafTaskCount: features.reduce((sum, feature) => sum + feature.leafTaskCount, 0),
  };
}

/**
 * Buckets a feature's requirement specs by the slice they describe: the contract, entity, screen
 * or route entry point, rule, or owning directory — whichever the spec-expansion cells carry. When
 * cells carry no grouping (all specs share one key) this is a single bucket, and the slice falls
 * back to contiguous chunks of the requirement list.
 */
function sliceFeatureRequirements(
  requirements: readonly PlanningRequirementSpec[],
): readonly { readonly sliceKey: string; readonly requirements: readonly PlanningRequirementSpec[] }[] {
  const buckets = new Map<string, PlanningRequirementSpec[]>();
  for (const requirement of requirements) {
    const key = requirementSliceKey(requirement);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(requirement);
    else buckets.set(key, [requirement]);
  }
  return [...buckets.entries()].map(([sliceKey, members]) => ({ sliceKey, requirements: members }));
}

function requirementSliceKey(requirement: PlanningRequirementSpec): string {
  const contractId = (requirement.contractId ?? "").trim();
  if (contractId.length > 0) return `contract:${contractId}`;
  const entityId = (requirement.entityId ?? "").trim();
  if (entityId.length > 0) return `entity:${entityId}`;
  const entryPoint = (requirement.entryPoint ?? "").trim();
  if (entryPoint.length > 0) return `flow:${entryPoint}`;
  const ruleId = (requirement.ruleId ?? "").trim();
  if (ruleId.length > 0) return `rule:${ruleId}`;
  const directory = requirementDirectory(requirement);
  if (directory.length > 0) return `dir:${directory}`;
  return "feature";
}

function requirementDirectory(requirement: PlanningRequirementSpec): string {
  const file = requirement.files?.[0];
  if (!file) return "";
  const normalized = file.replaceAll("\\", "/");
  const slash = normalized.lastIndexOf("/");
  return slash > 0 ? normalized.slice(0, slash) : "";
}

/** Splits one slice so no leaf's MUST band estimate exceeds the per-leaf token budget. */
function chunkSliceByMustBudget(
  requirements: readonly PlanningRequirementSpec[],
): readonly (readonly PlanningRequirementSpec[])[] {
  const chunks: PlanningRequirementSpec[][] = [];
  let current: PlanningRequirementSpec[] = [];
  let tokens = 0;
  for (const requirement of requirements) {
    const cost = estimateRequirementMustTokens(requirement);
    if (current.length > 0 && tokens + cost > LEAF_MUST_TOKEN_BUDGET) {
      chunks.push(current);
      current = [];
      tokens = 0;
    }
    current.push(requirement);
    tokens += cost;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** Conservative MUST-band estimate: the grouped requirement's text is the requirement text. */
function estimateRequirementMustTokens(requirement: PlanningRequirementSpec): number {
  const characters = requirement.title.length + requirement.ears.length + requirement.oracleSketch.length;
  return Math.max(1, Math.ceil(characters / 4));
}

function mergeDownTo(candidates: LeafRequirementGroup[], target: number): void {
  const floor = Math.max(1, target);
  while (candidates.length > floor) {
    if (!mergeSmallestAdjacent(candidates)) return;
  }
}

function mergeSmallestAdjacent(candidates: LeafRequirementGroup[]): boolean {
  let bestIndex = -1;
  let bestSize = Number.POSITIVE_INFINITY;
  for (let index = 0; index < candidates.length - 1; index += 1) {
    const left = candidates[index];
    const right = candidates[index + 1];
    if (!left || !right) continue;
    const size = left.requirements.length + right.requirements.length;
    if (size < bestSize) {
      bestSize = size;
      bestIndex = index;
    }
  }
  if (bestIndex < 0) return false;
  const left = candidates[bestIndex];
  const right = candidates[bestIndex + 1];
  if (!left || !right) return false;
  candidates.splice(bestIndex, 2, mergeLeaves(left, right));
  return true;
}

/**
 * Hard wave ceiling: while the plan has more leaves than `maxLeafTasksTotal`, merge the smallest
 * adjacent pair inside a single feature. Requirements and checks survive a merge untouched; the
 * merge is reported in the plan summary.
 */
function mergeWaveToCeiling(
  leavesByFeature: Map<string, LeafRequirementGroup[]>,
  maxLeafTasksTotal: number,
): void {
  let total = [...leavesByFeature.values()].reduce((sum, leaves) => sum + leaves.length, 0);
  while (total > maxLeafTasksTotal) {
    let bestFeature: string | null = null;
    let bestIndex = -1;
    let bestSize = Number.POSITIVE_INFINITY;
    for (const [featureId, leaves] of leavesByFeature) {
      for (let index = 0; index < leaves.length - 1; index += 1) {
        const left = leaves[index];
        const right = leaves[index + 1];
        if (!left || !right) continue;
        const size = left.requirements.length + right.requirements.length;
        if (size < bestSize) {
          bestSize = size;
          bestFeature = featureId;
          bestIndex = index;
        }
      }
    }
    if (bestFeature === null || bestIndex < 0) break;
    const leaves = leavesByFeature.get(bestFeature);
    const left = leaves?.[bestIndex];
    const right = leaves?.[bestIndex + 1];
    if (!leaves || !left || !right) break;
    leaves.splice(bestIndex, 2, mergeLeaves(left, right));
    total -= 1;
  }
}

function mergeLeaves(left: LeafRequirementGroup, right: LeafRequirementGroup): LeafRequirementGroup {
  return {
    sliceKey: left.sliceKey === right.sliceKey ? left.sliceKey : `${left.sliceKey} + ${right.sliceKey}`,
    requirements: [...left.requirements, ...right.requirements],
    mergedFrom: left.mergedFrom + right.mergedFrom,
  };
}

/**
 * One planner requirement that stands for several specs. The ids stay recoverable through
 * `memberIdsByGroupId`, so the compiled graph maps each group task back onto every member
 * requirement (and onto each member's visible and sealed checks).
 */
function toGroupedRequirement(
  feature: PlanningFeatureSpec,
  groupId: string,
  groupIndex: number,
  groupCount: number,
  leaf: LeafRequirementGroup,
): PlanningRequirementSpec {
  const members = leaf.requirements;
  const first = members[0];
  const slug = (feature.slug ?? feature.id.replace(/^F-/, "")).toLowerCase();
  const defaultKind: "api" | "ui" =
    feature.surface === "api" || feature.surface === "cli" ? "api" : "ui";
  const kinds = new Set(members.map((member) => member.kind ?? defaultKind));
  const nodeKinds = new Set(members.map((member) => member.nodeKind ?? "spec_item"));
  const touches = [...new Set(members.flatMap((member) => member.touches ?? []))];
  const kind = kinds.size === 1 ? ([...kinds][0] ?? defaultKind) : defaultKind;
  return {
    id: groupId,
    featureId: feature.id,
    title: `${feature.title} slice ${String(groupIndex)}/${String(groupCount)}: ${String(members.length)} requirements${leaf.mergedFrom > 1 ? ` (${String(leaf.mergedFrom)} slices merged)` : ""}`,
    ears: members.map((member) => member.ears).join(" "),
    oracleSketch: `Verify the ${String(members.length)} grouped behaviors: ${members
      .map((member) => member.oracleSketch)
      .join(" ")}`,
    touches: touches.length > 0 ? touches : ["interactive_ui", "form_input"],
    trivial: members.every((member) => member.trivial === true),
    nodeKind: nodeKinds.size === 1 ? ([...nodeKinds][0] ?? "spec_item") : "spec_item",
    kind,
    entryPoint: first?.entryPoint ?? (kind === "api" ? `POST /api/${slug}` : "role=button[name=Save]"),
    files: [`src/${slug}/${groupId.toLowerCase()}.ts`],
    contractId: sharedMemberValue(members, (member) => member.contractId ?? null),
    entityId: sharedMemberValue(members, (member) => member.entityId ?? null),
    ruleId: sharedMemberValue(members, (member) => member.ruleId ?? null),
  };
}

/** Keeps a group's contract/entity/rule link only when every member agrees on it. */
function sharedMemberValue<T>(
  members: readonly PlanningRequirementSpec[],
  read: (member: PlanningRequirementSpec) => T,
): T | null {
  const first = members[0];
  if (!first) return null;
  const value = read(first);
  return members.every((member) => read(member) === value) ? value : null;
}

/**
 * Restores requirement-level traceability after grouping: a group id expands to its member specs,
 * a plain requirement id stays itself, and duplicates are dropped so one requirement cannot be
 * reported twice for the same task or check.
 */
function expandRequirementIds(
  requirementIds: readonly string[],
  memberIdsByGroupId: ReadonlyMap<string, readonly string[]>,
): string[] {
  const expanded: string[] = [];
  const seen = new Set<string>();
  for (const requirementId of requirementIds) {
    for (const memberId of memberIdsByGroupId.get(requirementId) ?? [requirementId]) {
      if (seen.has(memberId)) continue;
      seen.add(memberId);
      expanded.push(memberId);
    }
  }
  return expanded;
}

function isOversizeRefusal(
  value: CompiledTaskBrief | MustBandOversizeRefusal | null,
): value is MustBandOversizeRefusal {
  return value !== null && "code" in value && value.code === "MustBandOversizeRefusal";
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
function defaultWaveTokenBudget(requirementCount: number): number {
  const perRequirement = 8_000;
  return Math.max(200_000, Math.max(0, requirementCount) * perRequirement);
}

function toSafeMicroUsd(value: bigint): number {
  if (value <= 0n) return 0;
  if (value >= BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
  return Number(value);
}

function encodeBigInts(value: unknown): unknown {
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

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function parseJsonRecord(value: unknown): Record<string, unknown> {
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

export { MasterPlanError };

function verifyCrossWaveConsistency(args: {
  readonly plannedWaves: readonly { readonly index: number; readonly featureIds: readonly string[] }[];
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
        errors.push(`Cross-wave consistency: feature ${featureId} (wave ${String(wave.index)}) is missing a feature plan.`);
      }
      if (!receiptByFeature.has(featureId)) {
        errors.push(`Cross-wave consistency: feature ${featureId} (wave ${String(wave.index)}) is missing a sealed check receipt.`);
      }
      const featureTasks = tasksByFeature.get(featureId) ?? [];
      if (featureTasks.length === 0) {
        errors.push(`Cross-wave consistency: feature ${featureId} (wave ${String(wave.index)}) compiled zero tasks.`);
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
        errors.push(`Cross-wave consistency: feature ${spec.id} depends on unknown/unplanned feature ${dep}.`);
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

function isHeldBackCase(value: unknown): value is HeldBackCase {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as { checkId?: unknown; requirementIds?: unknown };
  return typeof record.checkId === "string" && Array.isArray(record.requirementIds);
}

function cachedFeatureStillMatches(cached: { readonly featurePlan: { readonly featureId: string } }): boolean {
  return cached.featurePlan.featureId.length > 0;
}

function specItemId(id: string): string {
  if (id.startsWith("SI-") || id.startsWith("rule:") || id.startsWith("spec:")) return id;
  return `SI-${id}`;
}

function readCheckpointDraft(projectDataDir: string, onWarn?: (event: string, error: unknown) => void): unknown {
  const file = path.join(projectDataDir, "dev-checkpoints", "WI-PROJECT.json");
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { stages?: { architecture?: { accepted?: { synthesis?: { lastDraftRaw?: string } } } } };
    const raw = parsed.stages?.architecture?.accepted?.synthesis?.lastDraftRaw;
    if (typeof raw !== "string" || raw.length === 0) return null;
    return JSON.parse(raw) as unknown;
  } catch (error) {
    onWarn?.("planning-stage.read_checkpoint_draft.failed", error);
    return null;
  }
}

function readFeaturePlanFiles(dir: string, onWarn?: (event: string, error: unknown) => void): unknown[] {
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
