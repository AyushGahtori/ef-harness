
import path from "node:path";
import { type ProjectStateDb } from "@ef-harness/db";
import { FlightRecorder } from "../diagnostics/flight-recorder.js";
import type { PipelineActivitySink } from "./pipeline-activity.js";
import type { AuthorDesignDocumentsInput } from "./planning-doc-author.js";
import {
  FeaturePlanDatabase,
  FeaturePlanningSession,
  KnowledgePacketSlicer,
  MasterPlanError,
  type TaskAuthorPort,
  type BrownfieldName,
  type CompilationInput,
  type CompilationResult,
  type CompiledTaskBrief,
  type CurrencyKind,
  type FeatureArchitecturePersistResult,
  type FeatureInput as FeatureArchFeatureInput,
  type EntityColumnInput,
  type FeaturePlanDocument,
  type MasterPlan,
  type MustBandOversizeRefusal,
  type OwnershipMap,
  type Phase0Recipe,
  type PlanPreview,
  type PlannerOracleModel,
  type ProjectKind,
  type SealReceipt,
  type SliceEdge,
  type SliceNode,
  type WorkerTier,
  type GoldPlanInput,
} from "@ef-harness/planner";

export type WorkerBrief = ReturnType<FeaturePlanningSession["authorizeWorker"]>;
import { type LiveActivityEvent } from "../diagnostics/live-activity.js";
import type { ModelGateway } from "../models/model-gateway.js";
import { describeError } from "../diagnostics/describe-error.js";
import type { LockedArchitectureSummary } from "./architecture-stage.js";
import {
  type ArchitectureFacts,
  DEFAULT_MAX_LEAF_TASKS_TOTAL,
  DEFAULT_PLANNING_DEADLINE_MS,
  type FeatureSessionFactory,
  resolveLeafTaskBound,
  resolveOptionalLeafTaskBound,
  inMinutes,
  resolvePlanningDeadlineMs,
} from "./planning-stage-support.js";
import { run } from "./planning-stage-run.js";
import {
  authorTaskDetails,
  featureSessionFactory,
  guardFeatureModel,
  readArchitectureFacts,
  resolveFeatureModel,
  taskAuthorPort,
  type TaskAuthorPortOptions,
} from "./planning-feature-model.js";
import {
  buildCompilationInput,
  buildDependencyGraph,
  commitMasterPlanIdempotent,
  compileBriefSafe,
  persistCompiledTaskBrief,
  readSliceGraphBase,
  storeOwnershipNode,
  workspaceHead,
} from "./planning-master-plan.js";
import {
  restoreFeatureEdges,
  snapshotFeatureEdges,
  synthesizeSingleWaveArchitecture,
  synthesizeWaveArchitectures,
} from "./planning-wave-architecture.js";
import {
  buildPlanPreview,
  emitCreatedFile,
  exportPlanViews,
  writeDesignDocuments,
  rehydrateHiddenChecks,
  writeFeaturePlanFile,
} from "./planning-plan-views.js";
export {
  DEFAULT_MAX_LEAF_TASKS_TOTAL,
  DEFAULT_PLANNING_DEADLINE_MS,
  FEATURE_PLANNER_SCHEMA_GUIDE,
  MIN_LEAF_TASKS,
  ORACLE_AUTHOR_SCHEMA_GUIDE,
  SPECS_PER_LEAF_TASK,
  adaptiveLeafTaskBudget,
  collectSettled,
  featureRootOf,
} from "./planning-stage-support.js";
import type { PlanCompletenessOutcome, ReviewBlocker } from "./planning-plan-gate.js";
import { parseReviewBlockers } from "./planning-plan-gate.js";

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
  /** Architecture `names` of kind page_route or http_route. Same rows the completeness gate reads. */
  readonly names?: readonly {
    readonly kind: "page_route" | "http_route";
    readonly value: string;
    readonly method?: string | null;
  }[];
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
  /** Set on a stub contract whose request and response shapes are decided by the feature plan. */
  readonly origin?: "derived";
}

export interface PlanningEntitySpec {
  readonly id: string;
  readonly featureId: string;
  readonly title: string;
  readonly touches?: readonly string[];
  readonly table?: string;
  /** How its first row comes to exist, as the design says it. */
  readonly firstRow?: string;
  readonly columns?: readonly EntityColumnInput[];
  readonly relations?: readonly unknown[];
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
  /** Plain-English progress lines for the owner: each feature, each task, each check, each file written. */
  readonly onPipelineActivity?: PipelineActivitySink;
  /**
   * Offline and test runs only: a feature the model cannot plan within its repairs becomes the deterministic stand-in plan.
   * Default false: the feature fails visibly, and Retry plans it again.
   */
  readonly allowDeterministicFallback?: boolean;
  /** Waits between network retries of a model call. Defaults to the production delays, capped so one call retries at most 3 times in all. */
  readonly networkRetryDelaysMs?: readonly number[];
  /** `planning.secondModelReview`. Off by default. */
  readonly secondModelReview?: boolean;
  /**
   * After the rich plan pack is written, have the model author the human design documents (architecture,
   * each feature, the plan) from the same facts. Off by default so direct stage callers and tests keep the
   * deterministic pack; the pipeline turns it on for real runs and calls writeDesignDocuments once the plan is final.
   */
  readonly authorDesignDocs?: boolean;
}

export interface PlanningStageInput {
  readonly projectId?: string;
  readonly workItemId?: string;
  readonly projectKind?: ProjectKind;
  /**
   * Set when the project folder already held code. Phase 0 then plans only the additive brownfield
   * prep (never a scaffold) and `names` are checked against what the repo already uses.
   */
  readonly existingRepo?: { readonly names: readonly BrownfieldName[] };
  readonly architecture?: LockedArchitectureSummary;
  readonly features: readonly PlanningFeatureSpec[];
  readonly requirements: readonly PlanningRequirementSpec[];
  readonly contracts?: readonly PlanningContractSpec[];
  readonly entities?: readonly PlanningEntitySpec[];
  readonly stackOverview?: string;
  readonly universalRules?: readonly string[];
  /** The product plan and the owner's words; each feature planner is given its own part. */
  readonly product?: { readonly plan: import("@ef-harness/planner").ProductPlan; readonly ownerBrief: string };
  /** What the settled answers say about spaces and sign-in (see settled-access.ts). */
  readonly access?: { readonly oneSpace?: boolean; readonly noSignIn?: boolean; readonly featureSignIn?: boolean };
  readonly currency?: CurrencyKind;
  readonly totalBudgetUnits?: bigint;
  readonly plannedPaperworkUnits?: bigint;
  readonly waveTokenBudget?: number;
  readonly cachedPlanning?: import("../resume/checkpoint-store.js").DevPlanningCheckpoint;
  readonly onFeatureCompleted?: (
    featureId: string,
    data: import("../resume/checkpoint-store.js").DevCompletedFeature,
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
  /** Test seam: skip the optional task-author pass (deterministic briefs still compile). */
  readonly skipTaskAuthor?: boolean;
  /** Run every check that needs no task text and stop there: no text is written and no model is asked. */
  readonly checkOnly?: boolean;
  /** Repair run only: the completeness messages per feature, given to that feature's re-plan as its hint. */
  readonly gateRepairNotes?: Readonly<Record<string, readonly string[]>>;
  /** Repair run only: non-final attempts ask every requirement to have a leaf task (validateFeaturePlan). */
  readonly requireLeafRequirements?: boolean;
  /** Repair run only, the final attempt: unknown G5 entry points are warnings now, not a repair trigger. */
  readonly finalGateRepair?: boolean;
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
    | "planning_deadline_exceeded"
    | "feature_plans_failed"
    | "provider_key_unavailable"
    | "spending_cap_reached"
    | "plan_incomplete"
    /** `checkOnly` was asked and nothing is wrong. */
    | "checks_passed"
    | "cancelled";
  readonly message: string;
  readonly masterPlan: MasterPlan | null;
  readonly phase0Recipes: readonly Phase0Recipe[];
  readonly featureArchitectures: FeatureArchitecturePersistResult | null;
  readonly traceability: TraceabilityVerificationSummary | null;
  readonly compilation: CompilationResult | null;
  readonly errors: readonly string[];
  /** Plan-completeness (WP8) blocking failures, with the features to re-plan and the owner-facing list. */
  readonly completeness?: PlanCompletenessOutcome;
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
  readonly stateDb: ProjectStateDb;
  readonly workspaceDir: string;
  readonly modelGateway: ModelGateway | undefined;
  readonly defaultFeatureModel: PlannerOracleModel | undefined;
  /** The features of the current run, in order, so a call can say which one of how many it is. */
  featureOrder: readonly string[] = [];
  readonly slicer: KnowledgePacketSlicer;
  readonly now: () => number;
  readonly maxLeafTasksPerFeature: number | undefined;
  readonly maxLeafTasksTotal: number;
  readonly planningDeadlineMs: number;
  readonly onLog: ((level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void) | undefined;
  readonly flightRecorder: FlightRecorder | undefined;
  private planningStartedAt: number | null = null;
  /** Set by `run`; carries `ownedEndpoints`, `ownedEntities` and `upstreamFeatures` to feature planning. */
  ownershipMap: OwnershipMap | null = null;
  deterministicFallbackCount = 0;
  planningAbort: AbortController | null = null;

  /** Stops the run's model calls (the feature batch and the task author). Used when the stage is judged stalled. */
  cancel(): void {
    this.planningAbort?.abort();
  }
  readonly onActivity: PlanningStageOptions["onActivity"];
  readonly onPipelineActivity: PipelineActivitySink | undefined;
  readonly allowDeterministicFallback: boolean;
  readonly networkRetryDelaysMs: readonly number[] | undefined;
  /** True when the caller set the deadline; otherwise the run's deadline follows its task count (BUG-017). */
  readonly planningDeadlineExplicit: boolean;
  /** `planning.secondModelReview`: a second model reviews the plan before it is shown. Off by default; zero calls when off. */
  readonly secondModelReview: boolean;
  /** Write the architecture, feature and plan documents from the accepted plan with the model. */
  readonly authorDesignDocs: boolean;
  /** What writeDesignDocuments has to write: set by the last plan that reached its files. */
  designDocsDue: Pick<AuthorDesignDocumentsInput, "plansDir" | "input" | "revision"> | null = null;

  /** What the last written plan was rendered from: the check for contradictions reads it. */
  planInput: GoldPlanInput | null = null;
  /** Features of the current run whose plan is a deterministic stand-in (only with the flag). Never checkpointed. */
  readonly featureFallbackIds = new Set<string>();
  /** Set per run from the input: the completeness messages each feature must fix. */
  gateRepairNotes: Readonly<Record<string, readonly string[]>> = {};
  requireLeafRequirements = false;

  /**
   * WP17: one call to the architect role with the review prompt. The blockers it names come back; an answer that does not
   * fit names none. Called only when `secondModelReview` is on.
   */
  async runSecondModelReview(prompt: { readonly system: string; readonly user: string }): Promise<ReviewBlocker[]> {
    const adapter = this.modelGateway?.adapterForRole("architect") ?? null;
    if (adapter === null) {
      this.onLog?.("warn", "planning.second_model_review.unavailable", {});
      return [];
    }
    const result = await adapter.completeJson({
      systemPrompt: prompt.system,
      messages: [{ role: "user", text: prompt.user }],
      stage: "planning",
      activityLabel: "plan review",
      taskProfile: { kind: "planning", criticality: "critical", retryAttempt: 0 },
    });
    return parseReviewBlockers(result.parsed);
  }

  constructor(options: PlanningStageOptions) {
    this.allowDeterministicFallback = options.allowDeterministicFallback ?? false;
    this.networkRetryDelaysMs = options.networkRetryDelaysMs;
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
    this.planningDeadlineExplicit = options.planningDeadlineMs !== undefined;
    this.planningDeadlineMs = resolvePlanningDeadlineMs(
      options.planningDeadlineMs,
      DEFAULT_PLANNING_DEADLINE_MS,
    );
    this.secondModelReview = options.secondModelReview ?? false;
    this.authorDesignDocs = options.authorDesignDocs ?? false;
    this.onActivity = options.onActivity;
    this.onPipelineActivity = options.onPipelineActivity;
  }

  run(input: PlanningStageInput): Promise<PlanningStageResult> {
    return run(this, input);
  }

  deadlineReached(deadlineAt: number): boolean {
    return this.now() >= deadlineAt;
  }

  /**
   * Fail closed: without a passed `TraceabilitySqlGate` there is no honest plan to emit, so a blown
   * deadline before the gate refuses instead of writing a partial plan preview.
   */
  deadlineFailure(args: {
    readonly projectId: string;
    readonly masterPlan: MasterPlan;
    readonly phase0Recipes: readonly Phase0Recipe[];
    readonly featureArchitectures: FeatureArchitecturePersistResult | null;
    readonly planningDeadlineMs: number;
    readonly stage: string;
  }): PlanningStageFailure {
    const message = `Planning went past its deadline of ${inMinutes(args.planningDeadlineMs)} without finishing (${args.stage}). What is planned so far is kept: Retry goes on from there.`;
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

  resolveFeatureModel(
    override?: PlannerOracleModel,
    projectSnapshot?: unknown,
    signal?: AbortSignal,
  ): PlannerOracleModel {
    return resolveFeatureModel(this, override, projectSnapshot, signal);
  }

  guardFeatureModel(
    inner: PlannerOracleModel | null,
    projectSnapshot?: unknown,
    signal?: AbortSignal,
  ): PlannerOracleModel {
    return guardFeatureModel(this, inner, projectSnapshot, signal);
  }

  featureSessionFactory(projectSnapshot: unknown): FeatureSessionFactory | undefined {
    return featureSessionFactory(this, projectSnapshot);
  }

  readArchitectureFacts(): ArchitectureFacts {
    return readArchitectureFacts(this);
  }

  authorTaskDetails(
    featurePlans: readonly FeaturePlanDocument[],
    masterPlan: MasterPlan,
    options: { readonly useModel: boolean; readonly parallelism: number; readonly signal?: AbortSignal },
  ): Promise<string | undefined> {
    return authorTaskDetails(this, featurePlans, masterPlan, options);
  }

  /** Counts from the last task-author pass, for tests and the run report. */
  taskAuthorStats: { tasks: number; cached: number; model: number; calls: number } = { tasks: 0, cached: 0, model: 0, calls: 0 };

  taskAuthorPort(signal?: AbortSignal, options?: TaskAuthorPortOptions): TaskAuthorPort | undefined {
    return taskAuthorPort(this, signal, options);
  }

  /** Logs a swallowed failure at warn level with a redacted description of the error. */
  warn(event: string, error: unknown, extra: Record<string, unknown> = {}): void {
    this.onLog?.("warn", event, { ...extra, ...describeError(error) });
  }

  storeOwnershipNode(map: OwnershipMap, plan: MasterPlan): void {
    return storeOwnershipNode(this, map, plan);
  }

  commitMasterPlanIdempotent(plan: MasterPlan): void {
    return commitMasterPlanIdempotent(this, plan);
  }

  synthesizeWaveArchitectures(
    plannedWaves: readonly { readonly index: number; readonly featureIds: readonly string[] }[],
    allSpecs: readonly PlanningFeatureSpec[],
    requirements: readonly PlanningRequirementSpec[],
    contracts: readonly PlanningContractSpec[],
    architecture: LockedArchitectureSummary | undefined,
    waveTokenBudget: number,
  ): Promise<FeatureArchitecturePersistResult | null> {
    return synthesizeWaveArchitectures(
      this,
      plannedWaves,
      allSpecs,
      requirements,
      contracts,
      architecture,
      waveTokenBudget,
    );
  }

  synthesizeSingleWaveArchitecture(
    waveIndex: number,
    waveSpecs: readonly PlanningFeatureSpec[],
    priorFeatureIds: readonly string[],
    requirements: readonly PlanningRequirementSpec[],
    contracts: readonly PlanningContractSpec[],
    architecture: LockedArchitectureSummary | undefined,
    waveTokenBudget: number,
  ): Promise<FeatureArchitecturePersistResult | null> {
    return synthesizeSingleWaveArchitecture(
      this,
      waveIndex,
      waveSpecs,
      priorFeatureIds,
      requirements,
      contracts,
      architecture,
      waveTokenBudget,
    );
  }

  snapshotFeatureEdges(
    featureIds: readonly string[],
  ): Array<{ src: string; type: string; dst: string }> {
    return snapshotFeatureEdges(this, featureIds);
  }

  restoreFeatureEdges(saved: readonly { src: string; type: string; dst: string }[]): void {
    return restoreFeatureEdges(this, saved);
  }

  buildCompilationInput(
    args: { readonly masterPlan: MasterPlan; readonly wave1Specs: readonly PlanningFeatureSpec[]; readonly featurePlans: readonly FeaturePlanDocument[]; readonly sealReceipts: readonly SealReceipt[]; readonly featureDb: FeaturePlanDatabase; readonly requirementsInput: readonly PlanningRequirementSpec[]; readonly totalBudgetMicroUsd: number; readonly platform: "windows" | "posix"; readonly planEpoch: number; readonly compiledAt: string; readonly omittedChecks: ReadonlySet<string>; readonly requirementGroups: ReadonlyMap<string, readonly string[]>; readonly brownfieldNames: readonly BrownfieldName[]; },
  ): CompilationInput {
    return buildCompilationInput(this, args);
  }

  readSliceGraphBase(epoch: number): { readonly nodes: SliceNode[]; readonly edges: SliceEdge[] } {
    return readSliceGraphBase(this, epoch);
  }

  /** Asked once per planning run: every brief names the same commit, and a big plan has a hundred briefs. */
  headOfRun: Promise<string> | undefined;
  workspaceHead(): Promise<string> {
    return (this.headOfRun ??= workspaceHead(this));
  }

  compileBriefSafe(
    base: { readonly nodes: SliceNode[]; readonly edges: SliceEdge[] },
    project: { readonly projectId: string; readonly stackOverview: string; readonly universalRules: readonly string[] },
    taskId: string,
    tier: WorkerTier,
    writeScope: readonly string[],
  ): Promise<CompiledTaskBrief | MustBandOversizeRefusal | null> {
    return compileBriefSafe(this, base, project, taskId, tier, writeScope);
  }

  persistCompiledTaskBrief(
    taskId: string,
    info: { readonly band: "phase0" | "wave1"; readonly waveIndex?: number; readonly step: string | null; readonly goal: string; readonly level: WorkerTier; readonly writeScope: readonly string[]; readonly briefText: string; readonly sliceSha256: string; readonly compiledAt: string; readonly planEpoch: number; readonly packet: unknown; readonly durationMinutes: number; readonly juniorCostMicroUsd: number; readonly criticalPath: boolean; },
  ): void {
    return persistCompiledTaskBrief(this, taskId, info);
  }

  buildDependencyGraph(
    masterPlan: MasterPlan,
    compiledTasks: readonly CompiledTaskSummary[],
  ): DependencyGraphSummary {
    return buildDependencyGraph(this, masterPlan, compiledTasks);
  }

  buildPlanPreview(
    masterPlan: MasterPlan,
    compiledTasks: readonly CompiledTaskSummary[],
    workItemId: string,
  ): PlanPreviewSummary {
    return buildPlanPreview(this, masterPlan, compiledTasks, workItemId);
  }

  exportPlanViews(
    args: { readonly masterPlan: MasterPlan; readonly compiledTasks: readonly CompiledTaskSummary[]; readonly dependencyGraph: DependencyGraphSummary; readonly traceability: TraceabilityVerificationSummary; readonly planPreview: PlanPreviewSummary; readonly leafPlan: LeafTaskPlanSummary; readonly plansExportDir: string; },
  ): Promise<ExportedPlanFiles> {
    return exportPlanViews(this, args);
  }

  writeDesignDocuments(signal?: AbortSignal): Promise<void> {
    return writeDesignDocuments(this, signal);
  }

  rehydrateHiddenChecks(
    featureDb: FeaturePlanDatabase,
    featureId: string,
    hiddenChecks: readonly unknown[] | undefined,
  ): void {
    return rehydrateHiddenChecks(this, featureDb, featureId, hiddenChecks);
  }

  writeFeaturePlanFile(featureId: string, plan: FeaturePlanDocument): void {
    return writeFeaturePlanFile(this, featureId, plan);
  }

  emitCreatedFile(filePath: string): void {
    return emitCreatedFile(this, filePath);
  }
}

export { MasterPlanError };
