
import path from "node:path";
import type { ProjectStateDb } from "@ef-harness/db";
import { type ArchitectModelPort, type PlannerOracleModel } from "@ef-harness/planner";
import type { FeatureResearcherModel, SecureDocFetcherPort } from "@ef-harness/research-engine";
import type {
  DiscoveryQuestionCard,
  DiscoveryReadiness,
  PlanApproveStartParams,
  PlanFeatureSummary,
  PlanPreviewSnapshotSection,
  PlanSnapshotSection,
  PlanTaskSummary,
} from "@ef-harness/shared-contracts";
import type { SpecExpanderModel } from "@ef-harness/spec-expansion";
import type { CanvasDaemonSession } from "../canvas/session.js";
import type { ModelGateway } from "../models/model-gateway.js";
import type { ActiveProjectRuntime, ProjectRuntimeManager } from "../project/project-runtime.js";
import { ApprovalGateStore, type PersistedApprovalState } from "./approval-gate.js";
import { type PlanPreviewSummary } from "./planning-stage.js";
import type { LiveActivityEvent } from "../diagnostics/live-activity.js";
import { FlightRecorder } from "../diagnostics/flight-recorder.js";
import {
  clearCheckpoint,
  computeDecisionsHash,
  loadCheckpoint,
  patchStage,
  shouldReuseStage,
  type DevPipelineCheckpoint,
  type ResumeStage,
} from "../dev-resume/checkpoint-store.js";
import { isDevResumeEnabled } from "../dev-resume/feature-flag.js";
import { encodePlanBigInts } from "./pipeline-planning-inputs.js";
import {
  emptyPlanPreviewSection,
  emptyPlanSection,
  META_PIPELINE_PLAN,
  readPersistedPlan,
} from "./pipeline-plan-snapshot.js";
import { executePipeline } from "./pipeline-orchestrator-execute.js";
import { failPipeline, reopenDiscovery } from "./pipeline-orchestrator-reopen.js";
export {
  buildArchitectureRequirements,
  buildPlanningInputs,
  deriveEntityTouches,
  featureRootFor,
  planningContractFromNode,
  planningEntityFromNode,
} from "./pipeline-planning-inputs.js";

export interface PipelineBusEvent {
  readonly type:
    | "pipeline.stage"
    | "pipeline.reopen_discovery"
    | "pipeline.plan_preview"
    | "pipeline.failed"
    | "discovery.card";
  readonly payload: Record<string, unknown>;
}

export interface PipelineOrchestratorOptions {
  readonly projectRuntime: ProjectRuntimeManager;
  readonly modelGateway: ModelGateway;
  readonly canvasSessionFor: (runtime: ActiveProjectRuntime) => CanvasDaemonSession;
  readonly now?: () => number;
  readonly onEvents?: (events: readonly PipelineBusEvent[]) => void;
  readonly specExpanderModel?: SpecExpanderModel;
  readonly disableZ3Wasm?: boolean;
  readonly researchFetcher?: SecureDocFetcherPort;
  readonly researchModel?: FeatureResearcherModel;
  readonly researchNetwork?: "enabled" | "denied";
  readonly architectModel?: ArchitectModelPort;
  readonly planningFeatureModel?: PlannerOracleModel;
  /**
   * Explicit per-feature leaf-task bound. Omitting it keeps the planning stage's wave ceiling
   * divided across features, so a settled interview can never fan out into one session per spec.
   */
  readonly maxLeafTasksPerFeature?: number;
  /** Hard ceiling on compiled wave-1 leaf tasks across every feature. Default 16. */
  readonly maxLeafTasksTotal?: number;
  /** Planning time-box in milliseconds. Default 60_000. */
  readonly planningDeadlineMs?: number;
  readonly onLog?: (level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void;
  readonly flightRecorder?: FlightRecorder;
  readonly onActivity?: (event: LiveActivityEvent, opts?: { readonly ephemeral?: boolean }) => void;
  /**
   * Write-ahead claim around a pipeline run: `begin` runs before any model work and `end` when the run finishes.
   * A crash leaves the claim open, which is how startup recovery knows to resume the run from its last checkpoint.
   */
  readonly runClaims?: PipelineRunClaims;
}

export interface PipelineRunClaims {
  begin(runtime: ActiveProjectRuntime): string | null;
  end(token: string | null, outcome: "complete" | "failed"): void;
}

export interface PersistedPlanSnapshot {
  readonly status: "idle" | "running" | "ready" | "reopen_discovery" | "rejected";
  readonly planId: string | null;
  readonly workItemId: string | null;
  readonly projectKind: string | null;
  readonly stage: string;
  readonly features: readonly PlanFeatureSummary[];
  readonly tasks: readonly PlanTaskSummary[];
  readonly traceabilityPassed: boolean | null;
  readonly exportedFiles: readonly string[];
  readonly planPreview: PlanPreviewSummary | null;
  readonly estimatedCostMicroUsd: string;
  readonly error: string | null;
  readonly updatedAt: number | null;
  readonly failurePacketPath?: string | null;
}

export interface DevResumeRunOptions {
  readonly useCheckpoints?: boolean;
  readonly fromStage?: ResumeStage;
  readonly resetFromStage?: boolean;
  readonly useArchitectureDraftRepair?: boolean;
  readonly contextBundleInjection?: string;
}

export type PipelineRunOutcome =
  | {
      readonly status: "plan_preview";
      readonly plan: PersistedPlanSnapshot;
      readonly approval: PersistedApprovalState;
    }
  | {
      readonly status: "reopen_discovery";
      readonly stage: "spec_expansion" | "architecture";
      readonly criterionId: string;
      readonly reason: string;
      readonly questionCard: DiscoveryQuestionCard;
    }
  | {
      readonly status: "rejected";
      readonly stage: string;
      readonly reason: string;
      readonly errors: readonly string[];
    };

/**
 * Coordinates the post-discovery pipeline:
 * `SpecExpansionStage` -> `ResearchStage` -> `ArchitectureStage` -> `PlanningStage` -> `ApprovalGateStore`.
 * Reopens discovery automatically if spec expansion or architecture returns `reopen_discovery`.
 */
export class PipelineOrchestrator {
  readonly projectRuntime: ProjectRuntimeManager;
  readonly modelGateway: ModelGateway;
  readonly canvasSessionFor: (runtime: ActiveProjectRuntime) => CanvasDaemonSession;
  readonly now: () => number;
  private readonly onEvents: ((events: readonly PipelineBusEvent[]) => void) | undefined;
  readonly specExpanderModel: SpecExpanderModel | undefined;
  readonly disableZ3Wasm: boolean;
  readonly researchFetcher: SecureDocFetcherPort | undefined;
  readonly researchModel: FeatureResearcherModel | undefined;
  readonly researchNetwork: "enabled" | "denied";
  readonly architectModel: ArchitectModelPort | undefined;
  readonly planningFeatureModel: PlannerOracleModel | undefined;
  readonly maxLeafTasksPerFeature: number | undefined;
  readonly maxLeafTasksTotal: number | undefined;
  readonly planningDeadlineMs: number | undefined;
  readonly onLog:
    | ((level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void)
    | undefined;
  readonly flightRecorder: FlightRecorder | undefined;
  readonly onActivity: PipelineOrchestratorOptions["onActivity"];
  private readonly runClaims: PipelineRunClaims | undefined;
  private readonly stageStartedAt = new Map<string, number>();
  private inFlight: Promise<PipelineRunOutcome | null> | null = null;
  private pendingTimer: ReturnType<typeof setImmediate> | null = null;
  disposed = false;

  constructor(options: PipelineOrchestratorOptions) {
    this.projectRuntime = options.projectRuntime;
    this.modelGateway = options.modelGateway;
    this.canvasSessionFor = options.canvasSessionFor;
    this.now = options.now ?? (() => Date.now());
    this.onEvents = options.onEvents;
    this.specExpanderModel = options.specExpanderModel;
    this.disableZ3Wasm = options.disableZ3Wasm ?? false;
    this.researchFetcher = options.researchFetcher;
    this.researchModel = options.researchModel;
    this.researchNetwork = options.researchNetwork ?? "enabled";
    this.architectModel = options.architectModel;
    this.planningFeatureModel = options.planningFeatureModel;
    this.maxLeafTasksPerFeature = options.maxLeafTasksPerFeature;
    this.maxLeafTasksTotal = options.maxLeafTasksTotal;
    this.planningDeadlineMs = options.planningDeadlineMs;
    this.onLog = options.onLog;
    this.flightRecorder = options.flightRecorder;
    this.onActivity = options.onActivity;
    this.runClaims = options.runClaims;
  }

  triggerAutoIfReady(readiness: DiscoveryReadiness): void {
    if (this.disposed || !readiness.canStart.ready) return;
    const active = this.projectRuntime.activeProject();
    if (!active || active.phase !== "discovering") return;
    if (this.inFlight || this.pendingTimer) return;
    this.pendingTimer = setImmediate(() => {
      this.pendingTimer = null;
      if (this.disposed) return;
      void this.runIfReady(readiness).catch(() => undefined);
    });
  }

  async waitForIdle(): Promise<void> {
    if (this.pendingTimer) {
      clearImmediate(this.pendingTimer);
      this.pendingTimer = null;
      if (!this.disposed) {
        await this.runIfReady().catch(() => undefined);
      }
    }
    if (this.inFlight) {
      await this.inFlight.catch(() => undefined);
    }
  }

  async abortAndAwait(): Promise<void> {
    this.disposed = true;
    if (this.pendingTimer) {
      clearImmediate(this.pendingTimer);
      this.pendingTimer = null;
    }
    if (this.inFlight) {
      await this.inFlight.catch(() => undefined);
    }
  }

  /** Cancel any queued pipeline tick and wait for an in-flight run without disposing the orchestrator. */
  async cancelPendingAndWait(): Promise<void> {
    if (this.pendingTimer) {
      clearImmediate(this.pendingTimer);
      this.pendingTimer = null;
    }
    if (this.inFlight) {
      await this.inFlight.catch(() => undefined);
    }
  }

  async runIfReady(discoveryReadiness?: DiscoveryReadiness): Promise<PipelineRunOutcome | null> {
    if (this.disposed) return null;
    if (this.inFlight) return this.inFlight;
    const active = this.projectRuntime.activeProject();
    if (!active) return null;
    if (active.phase !== "discovering" && active.phase !== "spec_expansion") {
      return null;
    }
    const promise = this.executePipeline(active, discoveryReadiness).finally(() => {
      if (this.inFlight === promise) this.inFlight = null;
    });
    this.inFlight = promise;
    return promise;
  }

  isRunning(): boolean {
    return this.inFlight !== null;
  }

  async resumeFromCheckpoint(options: DevResumeRunOptions = {}): Promise<PipelineRunOutcome> {
    return this.run({ resume: { useCheckpoints: true, useArchitectureDraftRepair: true, ...options } });
  }

  async run(input: {
    readonly discoveryReadiness?: DiscoveryReadiness;
    readonly resume?: DevResumeRunOptions;
  } = {}): Promise<PipelineRunOutcome> {
    if (this.inFlight) {
      const existing = await this.inFlight;
      if (existing) return existing;
    }
    const active = this.projectRuntime.activeProject();
    if (!active) {
      throw new Error("No active project is open for pipeline orchestration.");
    }
    const promise = this.executePipeline(active, input.discoveryReadiness, input.resume).finally(() => {
      if (this.inFlight === promise) this.inFlight = null;
    });
    this.inFlight = promise;
    return promise;
  }

  async retry(options: { readonly wait?: boolean; readonly discoveryReadiness?: DiscoveryReadiness } = {}): Promise<
    | PipelineRunOutcome
    | { readonly started: true; readonly status: "running" }
    | { readonly started: false; readonly alreadyRunning: true }
  > {
    if (this.disposed) {
      return {
        status: "rejected",
        stage: "spec_expansion",
        reason: "daemon_stopped",
        errors: ["Daemon is stopping."],
      };
    }
    if (this.inFlight) {
      if (options.wait) {
        const existing = await this.inFlight;
        if (existing) return existing;
      }
      return { started: false, alreadyRunning: true };
    }
    const active = this.projectRuntime.activeProject();
    if (!active) {
      throw new Error("No active project is open for pipeline retry.");
    }
    if (options.wait) {
      return this.run(options.discoveryReadiness ? { discoveryReadiness: options.discoveryReadiness } : {});
    }
    const promise = this.executePipeline(active, options.discoveryReadiness).finally(() => {
      if (this.inFlight === promise) this.inFlight = null;
    });
    this.inFlight = promise;
    void promise.catch(() => undefined);
    return { started: true, status: "running" };
  }

  planSnapshotSection(runtime: ActiveProjectRuntime | null): PlanSnapshotSection {
    if (!runtime || runtime.stateDb.isClosed()) {
      return emptyPlanSection();
    }
    const stored = readPersistedPlan(runtime.stateDb);
    const approval = new ApprovalGateStore(runtime.stateDb, this.now).readState();
    return {
      status: stored.status,
      planId: stored.planId,
      workItemId: stored.workItemId,
      projectKind: stored.projectKind,
      approved: approval.approved,
      approvedAt: approval.approvedAt,
      stage: stored.stage,
      features: stored.features.map((f) => ({ ...f, dependsOn: [...f.dependsOn] })),
      tasks: stored.tasks.map((t) => ({
        ...t,
        writeScope: [...t.writeScope],
        dependsOn: [...t.dependsOn],
        implementsRequirementIds: [...t.implementsRequirementIds],
      })),
      traceabilityPassed: stored.traceabilityPassed,
      exportedFiles: [...stored.exportedFiles],
      error: stored.error,
      updatedAt: stored.updatedAt,
      ...(stored.failurePacketPath ? { failurePacketPath: stored.failurePacketPath } : {}),
    };
  }

  readPlanSnapshot(stateDb: ProjectStateDb): PersistedPlanSnapshot {
    return readPersistedPlan(stateDb);
  }

  planPreviewSnapshotSection(runtime: ActiveProjectRuntime | null): PlanPreviewSnapshotSection {
    if (!runtime || runtime.stateDb.isClosed()) {
      return emptyPlanPreviewSection();
    }
    const stored = readPersistedPlan(runtime.stateDb);
    const approval = new ApprovalGateStore(runtime.stateDb, this.now).readState();
    const preview = stored.planPreview;
    return {
      available: preview !== null,
      approved: approval.approved,
      waitingForExplicitStart: approval.isFirstBuild && !approval.approved,
      isFirstBuild: approval.isFirstBuild,
      message: approval.decision.message,
      preset: approval.preset ?? preview?.preset ?? null,
      peakWorkers: preview?.peakWorkers ?? null,
      plannedCostLabel: preview?.plannedCostLabel ?? null,
      projectedCostLabel: preview?.projectedCostLabel ?? null,
      wallClockLabel: preview?.wallClockLabel ?? null,
      criticalPathMinutes: preview?.criticalPathMinutes ?? null,
      sequentialMinutes: preview?.sequentialMinutes ?? null,
      parallelSpeedupFactor: preview?.parallelSpeedupFactor ?? null,
      paperworkCapPercent: preview?.paperworkCapPercent ?? null,
      estimatedCrewCounts: preview?.estimatedCrewCounts ?? {},
      taskCount: stored.tasks.length,
      estimatedCostMicroUsd: stored.estimatedCostMicroUsd,
      preview: preview ? (preview.preview as unknown as PlanPreviewSnapshotSection["preview"]) : null,
    };
  }

  async getPlanDetails(runtime: ActiveProjectRuntime): Promise<{
    readonly plan: PlanSnapshotSection;
    readonly planPreview: PlanPreviewSnapshotSection;
    readonly approval: PersistedApprovalState;
  }> {
    await this.waitForIdle();
    const fresh = this.projectRuntime.activeProject() ?? runtime;
    return {
      plan: this.planSnapshotSection(fresh),
      planPreview: this.planPreviewSnapshotSection(fresh),
      approval: new ApprovalGateStore(fresh.stateDb, this.now).readState(),
    };
  }

  approveStart(
    runtime: ActiveProjectRuntime,
    params: PlanApproveStartParams,
  ): {
    readonly approved: boolean;
    readonly approval: PersistedApprovalState;
    readonly plan: PlanSnapshotSection;
    readonly planPreview: PlanPreviewSnapshotSection;
  } {
    const gate = new ApprovalGateStore(runtime.stateDb, this.now);
    const approval = gate.approveStart({
      ...(params.planId !== undefined ? { planId: params.planId } : {}),
      ...(params.planEpoch !== undefined ? { planEpoch: params.planEpoch } : {}),
      ...(params.preset !== undefined ? { preset: params.preset } : {}),
      explicitStartBuildClick: params.explicitStartBuildClick,
    });
    return {
      approved: approval.approved,
      approval,
      plan: this.planSnapshotSection(runtime),
      planPreview: this.planPreviewSnapshotSection(runtime),
    };
  }

  private executePipeline(
    runtime: ActiveProjectRuntime,
    discoveryReadiness?: DiscoveryReadiness,
    resumeOptions?: DevResumeRunOptions,
  ): Promise<PipelineRunOutcome> {
    const token = this.runClaims?.begin(runtime) ?? null;
    const run = executePipeline(this, runtime, discoveryReadiness, resumeOptions);
    if (!this.runClaims) return run;
    return run.then(
      (outcome) => {
        // A daemon that is stopping leaves the claim open so the next start resumes the run.
        if (!this.disposed) this.runClaims?.end(token, outcome.status === "rejected" ? "failed" : "complete");
        return outcome;
      },
      (error: unknown) => {
        if (!this.disposed) this.runClaims?.end(token, "failed");
        throw error;
      },
    );
  }

  reopenDiscovery(
    runtime: ActiveProjectRuntime,
    stage: "spec_expansion" | "architecture",
    criterionId: string,
    reason: string,
    questionCard: DiscoveryQuestionCard,
    explicitDecisionId?: string,
  ): PipelineRunOutcome {
    return reopenDiscovery(
      this,
      runtime,
      stage,
      criterionId,
      reason,
      questionCard,
      explicitDecisionId,
    );
  }

  failPipeline(
    stateDb: ProjectStateDb,
    projectId: string,
    workItemId: string,
    stage: string,
    error: unknown,
  ): PipelineRunOutcome {
    return failPipeline(this, stateDb, projectId, workItemId, stage, error);
  }

  noteDiscoveryRunning(runtime: ActiveProjectRuntime): void {
    this.emit([
      {
        type: "pipeline.stage",
        payload: {
          projectId: runtime.projectId,
          workItemId: runtime.workItemId,
          stage: "discovery",
          status: "started",
        },
      },
    ]);
  }

  setPhaseSafe(phase: Parameters<ProjectRuntimeManager["setPhase"]>[0]): void {
    try {
      if (this.projectRuntime.activeProject()) {
        this.projectRuntime.setPhase(phase);
      }
    } catch (error) {
      this.onLog?.("warn", "pipeline.phase_update_failed", {
        phase,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    }
  }

  writeStageFailure(projectId: string, stage: string, error: unknown): string | null {
    const message = error instanceof Error ? error.message : String(error);
    return (
      this.flightRecorder?.writeFailurePacket({
        projectId,
        stage,
        role: stage,
        errorCode: "pipeline_stage_failed",
        errorMessage: message,
        stack: error instanceof Error ? error.stack : undefined,
      }) ?? null
    );
  }

  savePlanSnapshot(stateDb: ProjectStateDb, snapshot: PersistedPlanSnapshot): void {
    if (stateDb.isClosed()) return;
    // `planPreview.preview` is a planner payload that carries bigint budget units; meta rows are
    // JSON text, so bigints are encoded as `{ $u: "<decimal>" }` (same shape PlanningStage uses).
    stateDb.setMeta(META_PIPELINE_PLAN, JSON.stringify(encodePlanBigInts(snapshot)));
  }

  prepareDevResume(runtime: ActiveProjectRuntime, resume: DevResumeRunOptions | undefined): {
    readonly enabled: boolean;
    readonly dir: string;
    readonly hash: string;
    readonly checkpoint: DevPipelineCheckpoint | null;
    readonly reuseSpec: boolean;
    readonly reuseResearch: boolean;
    readonly reuseArchitecture: boolean;
    readonly useDraftRepair: boolean;
    readonly bundleText: string;
  } {
    const empty = {
      enabled: false,
      dir: "",
      hash: "",
      checkpoint: null,
      reuseSpec: false,
      reuseResearch: false,
      reuseArchitecture: false,
      useDraftRepair: false,
      bundleText: "",
    };
    if (!isDevResumeEnabled()) return empty;
    const dir = path.dirname(runtime.stateDbPath);
    const hash = computeDecisionsHash(
      runtime.stateDb,
      this.projectRuntime.listTurns().filter((turn) => turn.role === "user").map((turn) => turn.text),
    );
    const resetFrom = resume?.resetFromStage === true ? resume.fromStage : undefined;
    if (resetFrom) clearCheckpoint(dir, runtime.workItemId, resetFrom);
    const loaded = loadCheckpoint(dir, runtime.workItemId);
    let checkpoint = loaded.ok ? loaded.checkpoint : null;
    if (checkpoint && checkpoint.decisionsHash !== hash) {
      clearCheckpoint(dir, runtime.workItemId, "spec_expansion");
      checkpoint = null;
    }
    // Automatic runs and plain Retry pass no resume options. They must still reuse stages whose
    // decisions hash matches, otherwise every app restart re-spends the spec/research/architecture calls.
    const use = resume === undefined ? true : resume.useCheckpoints === true;
    return {
      enabled: true,
      dir,
      hash,
      checkpoint,
      reuseSpec: use && shouldReuseStage("spec_expansion", resetFrom, checkpoint),
      reuseResearch: use && shouldReuseStage("research", resetFrom, checkpoint),
      reuseArchitecture: use && shouldReuseStage("architecture", resetFrom, checkpoint),
      useDraftRepair: resume?.useArchitectureDraftRepair !== false,
      bundleText: resume?.contextBundleInjection ?? "",
    };
  }

  noteDevStage(
    dev: ReturnType<PipelineOrchestrator["prepareDevResume"]>,
    stage: "spec_expansion" | "research" | "architecture" | "planning",
    value: NonNullable<DevPipelineCheckpoint["stages"][typeof stage]>,
  ): void {
    if (!dev.enabled || dev.dir.length === 0) return;
    const runtime = this.projectRuntime.activeProject();
    if (!runtime) return;
    patchStage(dev.dir, { projectId: runtime.projectId, workItemId: runtime.workItemId, decisionsHash: dev.hash }, {
      stage,
      value,
      now: this.now(),
      lastFailedStage: null,
      lastError: null,
    });
  }

  noteDevFeature(
    dev: ReturnType<PipelineOrchestrator["prepareDevResume"]>,
    featureId: string,
    feature: NonNullable<NonNullable<DevPipelineCheckpoint["stages"]["planning"]>["completedFeatures"]>[string],
  ): void {
    if (!dev.enabled || dev.dir.length === 0) return;
    const runtime = this.projectRuntime.activeProject();
    if (!runtime) return;
    patchStage(dev.dir, { projectId: runtime.projectId, workItemId: runtime.workItemId, decisionsHash: dev.hash }, {
      stage: "planning",
      featureId,
      feature,
      now: this.now(),
    });
  }

  noteDevFailure(
    dev: ReturnType<PipelineOrchestrator["prepareDevResume"]>,
    stage: ResumeStage,
    error: unknown,
  ): void {
    if (!dev.enabled || dev.dir.length === 0) return;
    const runtime = this.projectRuntime.activeProject();
    if (!runtime) return;
    const message = error instanceof Error ? error.message : String(error);
    patchStage(dev.dir, { projectId: runtime.projectId, workItemId: runtime.workItemId, decisionsHash: dev.hash }, {
      stage: stage === "research" || stage === "architecture" || stage === "planning" || stage === "spec_expansion" ? stage : "planning",
      lastFailedStage: stage,
      lastError: message,
      now: this.now(),
    });
  }

  emit(events: readonly PipelineBusEvent[]): void {
    if (this.disposed || !this.onEvents || events.length === 0) return;
    const stamped = events.map((event) => this.stampStageElapsed(event));
    this.onEvents(stamped);
  }

  private stampStageElapsed(event: PipelineBusEvent): PipelineBusEvent {
    if (event.type !== "pipeline.stage") return event;
    const stage = typeof event.payload.stage === "string" ? event.payload.stage : "";
    const status = typeof event.payload.status === "string" ? event.payload.status : "";
    const projectId = typeof event.payload.projectId === "string" ? event.payload.projectId : "";
    if (stage.length === 0) return event;
    if (status === "complete" && event.payload.resumedFromCheckpoint !== true) {
      // One `model.stage_tokens` log line per finished stage (a no-op when the stage made no model call).
      (this.modelGateway as { endStage?: (stage: string) => unknown }).endStage?.(stage);
    }
    const key = `${projectId}:${stage}`;
    if (status === "started") {
      if (!this.stageStartedAt.has(key)) this.stageStartedAt.set(key, this.now());
      return { ...event, payload: { ...event.payload, elapsedMs: 0 } };
    }
    if (!this.stageStartedAt.has(key)) this.stageStartedAt.set(key, this.now());
    const startedAt = this.stageStartedAt.get(key) ?? this.now();
    const elapsedMs =
      typeof event.payload.elapsedMs === "number" ? event.payload.elapsedMs : Math.max(0, this.now() - startedAt);
    return { ...event, payload: { ...event.payload, elapsedMs } };
  }
}
