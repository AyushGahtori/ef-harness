import crypto from "node:crypto";
import path from "node:path";
import type { ProjectStateDb } from "@ef-harness/db";
import {
  PHASE0_FOUNDATION,
  type ArchitectModelPort,
  type PlannerOracleModel,
  type ProjectKind,
} from "@ef-harness/planner";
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
import {
  ArchitectureStage,
  type ArchitectureStageAccepted,
  type ArchitectureStageFailed,
  type ArchitectureStageReopen,
} from "./architecture-stage.js";
import {
  adaptiveLeafTaskBudget,
  PlanningStage,
  type PlanPreviewSummary,
  type PlanningContractSpec,
  type PlanningEntitySpec,
  type PlanningFeatureSpec,
  type PlanningRequirementSpec,
  type PlanningStageSuccess,
} from "./planning-stage.js";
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
import { ResearchStage } from "./research-stage.js";
import {
  SpecExpansionStage,
  type ExpandedSpecArtifact,
  type SpecExpansionResult,
} from "./spec-expansion-stage.js";

const META_PIPELINE_PLAN = "pipeline_plan_snapshot";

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
  private readonly projectRuntime: ProjectRuntimeManager;
  private readonly modelGateway: ModelGateway;
  private readonly canvasSessionFor: (runtime: ActiveProjectRuntime) => CanvasDaemonSession;
  private readonly now: () => number;
  private readonly onEvents: ((events: readonly PipelineBusEvent[]) => void) | undefined;
  private readonly specExpanderModel: SpecExpanderModel | undefined;
  private readonly disableZ3Wasm: boolean;
  private readonly researchFetcher: SecureDocFetcherPort | undefined;
  private readonly researchModel: FeatureResearcherModel | undefined;
  private readonly researchNetwork: "enabled" | "denied";
  private readonly architectModel: ArchitectModelPort | undefined;
  private readonly planningFeatureModel: PlannerOracleModel | undefined;
  private readonly maxLeafTasksPerFeature: number | undefined;
  private readonly maxLeafTasksTotal: number | undefined;
  private readonly planningDeadlineMs: number | undefined;
  private readonly onLog:
    | ((level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void)
    | undefined;
  private readonly flightRecorder: FlightRecorder | undefined;
  private readonly onActivity: PipelineOrchestratorOptions["onActivity"];
  private readonly stageStartedAt = new Map<string, number>();
  private inFlight: Promise<PipelineRunOutcome | null> | null = null;
  private pendingTimer: ReturnType<typeof setImmediate> | null = null;
  private disposed = false;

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

  private async executePipeline(
    runtime: ActiveProjectRuntime,
    discoveryReadiness?: DiscoveryReadiness,
    resumeOptions?: DevResumeRunOptions,
  ): Promise<PipelineRunOutcome> {
    const stateDb = runtime.stateDb;
    if (this.disposed || stateDb.isClosed()) {
      return {
        status: "rejected",
        stage: "spec_expansion",
        reason: "daemon_stopped",
        errors: ["Daemon is stopping."],
      };
    }

    const workItemId = runtime.workItemId;
    const projectId = runtime.projectId;
    const startedAt = this.now();
    const dev = this.prepareDevResume(runtime, resumeOptions);

    this.savePlanSnapshot(stateDb, {
      ...emptyPlanSnapshot(),
      status: "running",
      workItemId,
      stage: "spec_expansion",
      updatedAt: startedAt,
    });

    this.emit([
      {
        type: "pipeline.stage",
        payload: { projectId, workItemId, stage: "discovery", status: "complete" },
      },
    ]);
    this.setPhaseSafe("spec_expansion");
    this.onLog?.("info", "pipeline.stage.start", { projectId, workItemId, stage: "spec_expansion" });
    this.emit([
      {
        type: "pipeline.stage",
        payload: { projectId, workItemId, stage: "spec_expansion", status: "started" },
      },
    ]);

    const specStage = new SpecExpansionStage({
      disableZ3Wasm: this.disableZ3Wasm,
      ...(this.specExpanderModel ? { model: this.specExpanderModel } : {}),
      ...(this.onActivity ? { onActivity: this.onActivity } : {}),
      modelGateway: this.modelGateway,
      now: this.now,
    });

    let specResult: SpecExpansionResult;
    if (dev.reuseSpec && dev.checkpoint?.stages.spec_expansion) {
      specResult = {
        status: "complete",
        expandedSpec: dev.checkpoint.stages.spec_expansion.expandedSpec,
        matrices: [],
        readiness: { knownSettled: 0, openMustAsk: 0 },
      } as unknown as SpecExpansionResult;
      this.emit([
        {
          type: "pipeline.stage",
          payload: { projectId, workItemId, stage: "spec_expansion", status: "complete", resumedFromCheckpoint: true, elapsedMs: 0 },
        },
      ]);
    } else {
      try {
        specResult = await specStage.run({
          stateDb,
          workItemId,
          projectId,
          title: runtime.title,
          ...(discoveryReadiness ? { discoveryReadiness } : {}),
        });
      } catch (error) {
        this.noteDevFailure(dev, "spec_expansion", error);
        return this.failPipeline(stateDb, projectId, workItemId, "spec_expansion", error);
      }
    }

    if (this.disposed || stateDb.isClosed()) {
      return {
        status: "rejected",
        stage: "spec_expansion",
        reason: "daemon_stopped",
        errors: ["Daemon stopped during spec expansion."],
      };
    }

    if (specResult.status === "reopen_discovery") {
      return this.reopenDiscovery(
        runtime,
        "spec_expansion",
        specResult.criterionId,
        specResult.reason,
        specResult.questionCard,
      );
    }

    const specElapsedMs = Math.max(0, this.now() - startedAt);
    this.onLog?.("info", "pipeline.stage.complete", {
      projectId,
      workItemId,
      stage: "spec_expansion",
      elapsedMs: specElapsedMs,
      requirements: specResult.expandedSpec.requirements.length,
    });
    if (!dev.reuseSpec) {
      this.noteDevStage(dev, "spec_expansion", { completedAt: this.now(), expandedSpec: specResult.expandedSpec });
    }
    this.emit([
      {
        type: "pipeline.stage",
        payload: { projectId, workItemId, stage: "spec_expansion", status: "complete", elapsedMs: specElapsedMs },
      },
    ]);
    this.setPhaseSafe("research");
    const researchStartedAt = this.now();
    this.onLog?.("info", "pipeline.stage.start", { projectId, workItemId, stage: "research" });
    this.emit([
      {
        type: "pipeline.stage",
        payload: { projectId, workItemId, stage: "research", status: "started" },
      },
    ]);

    const researchStage = new ResearchStage({
      ...(this.researchFetcher ? { fetcher: this.researchFetcher } : {}),
      ...(this.researchModel ? { model: this.researchModel } : {}),
      ...(this.onActivity ? { onActivity: this.onActivity } : {}),
      modelGateway: this.modelGateway,
      network: this.researchNetwork,
      now: this.now,
    });

    let researchCitations: readonly { readonly id: string; readonly title: string; readonly text: string }[] = [];
    if (dev.reuseResearch && dev.checkpoint?.stages.research) {
      researchCitations = dev.checkpoint.stages.research.citations;
      this.emit([
        {
          type: "pipeline.stage",
          payload: { projectId, workItemId, stage: "research", status: "complete", resumedFromCheckpoint: true, elapsedMs: 0 },
        },
      ]);
    } else try {
      const researchResult = await researchStage.run({
        stateDb,
        workItemId,
        projectId,
        expandedSpec: specResult.expandedSpec,
        network: this.researchNetwork,
      });
      if (researchResult.status === "complete") {
        researchCitations = researchResult.citations.map((citation) => ({
          id: citation.nodeId,
          title: citation.topicId,
          text: `${citation.claim} (quote: "${citation.exactQuote}")`,
        }));
      }
      const researchElapsedMs = Math.max(0, this.now() - researchStartedAt);
      this.onLog?.("info", "pipeline.stage.complete", {
        projectId,
        workItemId,
        stage: "research",
        elapsedMs: researchElapsedMs,
        citations: researchCitations.length,
      });
      if (!dev.reuseResearch) {
        this.noteDevStage(dev, "research", { completedAt: this.now(), citations: researchCitations });
      }
      this.emit([
        {
          type: "pipeline.stage",
          payload: { projectId, workItemId, stage: "research", status: "complete", elapsedMs: researchElapsedMs },
        },
      ]);
    } catch (error) {
      this.onLog?.("warn", "pipeline.stage.failed", {
        projectId,
        workItemId,
        stage: "research",
        message: error instanceof Error ? error.message : String(error),
        failurePacketPath: this.writeStageFailure(projectId, "research", error),
      });
      researchCitations = [];
    }

    if (this.disposed || stateDb.isClosed()) {
      return {
        status: "rejected",
        stage: "research",
        reason: "daemon_stopped",
        errors: ["Daemon stopped during research."],
      };
    }

    this.setPhaseSafe("architecture");
    const architectureStartedAt = this.now();
    this.onLog?.("info", "pipeline.stage.start", { projectId, workItemId, stage: "architecture" });
    this.emit([
      {
        type: "pipeline.stage",
        payload: { projectId, workItemId, stage: "architecture", status: "started" },
      },
    ]);

    const canvasSession = this.canvasSessionFor(runtime);
    const projectKind = toProjectKind(specResult.expandedSpec.profile);
    const archStage = new ArchitectureStage({
      stateDb,
      canvasSession,
      modelGateway: this.modelGateway,
      ...(this.architectModel ? { model: this.architectModel } : {}),
      ...(this.onActivity ? { onActivity: this.onActivity } : {}),
      ...(this.onLog ? { onLog: this.onLog } : {}),
      ...(this.flightRecorder ? { flightRecorder: this.flightRecorder } : {}),
      now: this.now,
    });

    let archResult: ArchitectureStageAccepted | ArchitectureStageReopen | ArchitectureStageFailed;
    const cachedArchitecture = dev.checkpoint?.stages.architecture;
    if (
      dev.reuseArchitecture &&
      cachedArchitecture?.accepted &&
      stateDb.getMeta("skeleton_locked") === "true"
    ) {
      archResult = cachedArchitecture.accepted;
      this.emit([
        {
          type: "pipeline.stage",
          payload: { projectId, workItemId, stage: "architecture", status: "complete", resumedFromCheckpoint: true, elapsedMs: 0 },
        },
      ]);
    } else try {
      const negativeConstraints = readNegativeConstraints(stateDb).filter((item) => item === "no_payments" || item === "no_paid_services");
      const userBrief = this.projectRuntime
        .listTurns()
        .filter((turn) => turn.role === "user")
        .map((turn) => turn.text)
        .join("\n")
        .slice(0, 4_000);
      const mappedDecisions = specResult.expandedSpec.decisions.map((decision) => ({
        id: decision.id,
        title: decision.title,
        text: decision.value,
        basis: decision.basis,
      }));
      archResult = await archStage.run({
        projectId,
        projectKind,
        revisionId: `arch-${workItemId}-${String(this.now())}`,
        decisions: [
          ...(userBrief.trim().length > 0 && !mappedDecisions.some((item) => item.id === "D-user-product-brief")
            ? [
                {
                  id: "D-user-product-brief",
                  title: "Original user product brief",
                  text: userBrief,
                  basis: "explicit" as const,
                },
              ]
            : []),
          ...mappedDecisions,
          ...(negativeConstraints.length > 0
            ? [
                {
                  id: "D-negative-scope-constraints",
                  title: "Excluded features / negative scope constraints",
                  text: `STRICTLY EXCLUDED because the user said so: ${negativeConstraints.join(", ")}.`,
                  basis: "explicit" as const,
                },
              ]
            : []),
          ...(dev.bundleText
            ? [
                {
                  id: "D-dev-context-bundle",
                  title: "Dev resume context bundle",
                  text: dev.bundleText.slice(0, 4_000),
                  basis: "explicit" as const,
                },
              ]
            : []),
        ],
        requirements: buildArchitectureRequirements(specResult.expandedSpec, negativeConstraints),
        ...(dev.useDraftRepair && cachedArchitecture?.lastDraftRaw
          ? {
              initialDraftRaw: cachedArchitecture.lastDraftRaw,
              ...(cachedArchitecture.lastViolations ? { initialViolations: cachedArchitecture.lastViolations } : {}),
            }
          : {}),
        researchFacts: researchCitations,
        crossCuttingRules: specResult.expandedSpec.rules.map((rule) => ({
          id: rule.id,
          text: rule.text,
          scope: { any: [] as string[], all: [] as string[] },
          checkKind: "rule",
        })),
      });
    } catch (error) {
      return this.failPipeline(stateDb, projectId, workItemId, "architecture", error);
    }

    if (this.disposed || stateDb.isClosed()) {
      return {
        status: "rejected",
        stage: "architecture",
        reason: "daemon_stopped",
        errors: ["Daemon stopped during architecture synthesis."],
      };
    }

    if (archResult.status === "failed") {
      this.noteDevStage(dev, "architecture", {
        ...(archResult.lastDraftRaw ? { lastDraftRaw: archResult.lastDraftRaw } : {}),
        lastViolations: archResult.violations,
      });
      this.noteDevFailure(dev, "architecture", archResult.message);
      return this.failPipeline(stateDb, projectId, workItemId, "architecture", archResult.message);
    }

    if (archResult.status === "reopen_discovery") {
      const target = resolveArchReopenTarget(runtime, archResult, specResult.expandedSpec);
      if (target.kind === "internal_failure") {
        return this.failPipeline(stateDb, projectId, workItemId, "architecture", target.message);
      }
      const reason = summarizeIssueMessage(
        archResult.issues[0]?.message ?? `Architecture check reopened discovery (${archResult.reason}).`,
      );
      const card = buildArchReopenQuestionCard(target.decisionId, target.criterionId, reason, this.now());
      return this.reopenDiscovery(runtime, "architecture", target.criterionId, reason, card, target.decisionId);
    }

    const negativeConstraints = readNegativeConstraints(stateDb);
    const planningInputs = buildPlanningInputs(specResult.expandedSpec, archResult, negativeConstraints);
    const architectureElapsedMs = Math.max(0, this.now() - architectureStartedAt);
    this.onLog?.("info", "pipeline.stage.complete", {
      projectId,
      workItemId,
      stage: "architecture",
      elapsedMs: architectureElapsedMs,
      requirements: planningInputs.requirements.length,
      features: planningInputs.features.length,
    });
    if (!dev.reuseArchitecture && archResult.status === "accepted") {
      this.noteDevStage(dev, "architecture", { completedAt: this.now(), accepted: archResult });
    }
    this.emit([
      {
        type: "pipeline.stage",
        payload: {
          projectId,
          workItemId,
          stage: "architecture",
          status: "complete",
          elapsedMs: architectureElapsedMs,
        },
      },
    ]);
    this.setPhaseSafe("planning");
    const planningStartedAt = this.now();
    this.onLog?.("info", "pipeline.stage.start", { projectId, workItemId, stage: "planning" });
    this.emit([
      {
        type: "pipeline.stage",
        payload: { projectId, workItemId, stage: "planning", status: "started" },
      },
    ]);
    // The wave size follows the project: a small site plans a handful of tasks, a large product
    // plans hundreds, and the stage only merges against this context-derived budget.
    const adaptiveLeafBudget = adaptiveLeafTaskBudget(
      planningInputs.requirements.length,
      planningInputs.features.length,
    );
    const planningStage = new PlanningStage({
      stateDb,
      workspaceDir: runtime.workspaceDir,
      modelGateway: this.modelGateway,
      ...(this.onLog ? { onLog: this.onLog } : {}),
      ...(this.flightRecorder ? { flightRecorder: this.flightRecorder } : {}),
      ...(this.onActivity ? { onActivity: this.onActivity } : {}),
      ...(this.planningFeatureModel ? { featureModel: this.planningFeatureModel } : {}),
      ...(this.maxLeafTasksPerFeature !== undefined
        ? { maxLeafTasksPerFeature: this.maxLeafTasksPerFeature }
        : {}),
      maxLeafTasksTotal: this.maxLeafTasksTotal ?? adaptiveLeafBudget,
      ...(this.planningDeadlineMs !== undefined ? { planningDeadlineMs: this.planningDeadlineMs } : {}),
      now: this.now,
    });

    let planResult: Awaited<ReturnType<PlanningStage["run"]>>;
    try {
      planResult = await planningStage.run({
        projectId,
        workItemId,
        projectKind,
        architecture: archResult.lockedSkeleton,
        features: planningInputs.features,
        requirements: planningInputs.requirements,
        contracts: planningInputs.contracts,
        entities: planningInputs.entities,
        stackOverview: `${runtime.title} (${projectKind})`,
        universalRules: [
          ...specResult.expandedSpec.rules
            .filter((rule) => !/=>\s*(?:not_applicable|open_[a-z_]+)\b/i.test(rule.text) && !rule.id.includes(":not_applicable"))
            .map((rule) => `${rule.id}: ${rule.text}`),
          ...archResult.nodes
            .filter((node) => node.kind === "rule" && node.status === "active")
            .map((node) => `${node.id}: ${node.text}`),
        ],
        ...(dev.checkpoint?.stages.planning ? { cachedPlanning: dev.checkpoint.stages.planning } : {}),
        onFeatureCompleted: (featureId, data) => {
          this.noteDevFeature(dev, featureId, data);
        },
      });
    } catch (error) {
      return this.failPipeline(stateDb, projectId, workItemId, "planning", error);
    }

    if (!planResult.ok) {
      const snapshot: PersistedPlanSnapshot = {
        status: "rejected",
        planId: planResult.masterPlan?.planId ?? null,
        workItemId,
        projectKind,
        stage: "planning",
        features: [],
        tasks: [],
        traceabilityPassed: planResult.traceability?.passed ?? false,
        exportedFiles: [],
        planPreview: null,
        estimatedCostMicroUsd: "0",
        error: planResult.message,
        updatedAt: this.now(),
      };
      const failurePacketPath = this.writeStageFailure(projectId, "planning", planResult.message);
      this.savePlanSnapshot(stateDb, { ...snapshot, failurePacketPath });
      this.onLog?.("error", "pipeline.stage.failed", {
        projectId,
        workItemId,
        stage: "planning",
        reason: planResult.reason,
        message: planResult.message,
        errors: planResult.errors.slice(0, 5),
        failurePacketPath,
        elapsedMs: Math.max(0, this.now() - planningStartedAt),
      });
      this.setPhaseSafe("discovering");
      this.emit([
        {
          type: "pipeline.stage",
          payload: {
            projectId,
            workItemId,
            stage: "planning",
            status: "failed",
            elapsedMs: Math.max(0, this.now() - planningStartedAt),
          },
        },
        {
          type: "pipeline.failed",
          payload: {
            projectId,
            workItemId,
            stage: "planning",
            reason: planResult.reason,
            message: planResult.message,
            ...(failurePacketPath ? { failurePacketPath } : {}),
          },
        },
      ]);
      return {
        status: "rejected",
        stage: "planning",
        reason: planResult.reason,
        errors: planResult.errors,
      };
    }

    const planSummary = toPersistedPlanSnapshot(planResult, workItemId, projectKind, this.now());
    const estimatedCostMicroUsd = estimateCostMicroUsd(planResult);
    const approval = new ApprovalGateStore(stateDb, this.now).prepareForPreview({
      planId: planResult.masterPlan.planId,
      planEpoch: 1,
      taskCount: planResult.compiledTasks.length,
      estimatedCostMicroUsd,
      preset: planResult.planPreview.preset,
    });

    this.noteDevStage(dev, "planning", {
      ...(dev.checkpoint?.stages.planning ?? {}),
      completedAt: this.now(),
    });
    this.savePlanSnapshot(stateDb, planSummary);
    this.onLog?.("info", "pipeline.stage.complete", {
      projectId,
      workItemId,
      stage: "planning",
      elapsedMs: Math.max(0, this.now() - planningStartedAt),
      features: planResult.masterPlan.features.length,
      tasks: planResult.compiledTasks.length,
    });
    this.setPhaseSafe("plan_preview");
    if (approval.decision.waitingForExplicitStart) {
      const promptText =
        `All plan, architecture, and task files are ready (${String(planResult.compiledTasks.length)} tasks across ${String(planResult.planPreview.peakWorkers ?? 1)} max workers). ` +
        `Coding will not start until you grant permission — review the plan in Spec / Plan and click "Approve & Start Build" (or "Start build").`;
      const turns = this.projectRuntime.listTurns();
      const lastAssistant = [...turns].reverse().find((t) => t.role === "assistant");
      if (!lastAssistant || lastAssistant.text !== promptText) {
        this.projectRuntime.appendTurn({ role: "assistant", text: promptText });
      }
    }
    this.emit([
      {
        type: "pipeline.stage",
        payload: {
          projectId,
          workItemId,
          stage: "planning",
          status: "complete",
          elapsedMs: Math.max(0, this.now() - planningStartedAt),
        },
      },
      {
        type: "pipeline.stage",
        payload: { projectId, workItemId, stage: "plan_preview", status: "complete" },
      },
      {
        type: "pipeline.plan_preview",
        payload: {
          projectId,
          workItemId,
          planId: planResult.masterPlan.planId,
          taskCount: planResult.compiledTasks.length,
          peakWorkers: planResult.planPreview.peakWorkers,
          waitingForExplicitStart: approval.decision.waitingForExplicitStart,
        },
      },
    ]);

    return {
      status: "plan_preview",
      plan: planSummary,
      approval,
    };
  }

  private reopenDiscovery(
    runtime: ActiveProjectRuntime,
    stage: "spec_expansion" | "architecture",
    criterionId: string,
    reason: string,
    questionCard: DiscoveryQuestionCard,
    explicitDecisionId?: string,
  ): PipelineRunOutcome {
    const decision =
      (explicitDecisionId ? runtime.discovery.repo.getDecision(explicitDecisionId) : null) ??
      runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, criterionId);
    if (decision && decision.fields.status === "settled") {
      const change = runtime.discovery.repo.allocateChangeSet({
        origin: "planner",
        author: stage,
        summary: `Reopen ${criterionId} from ${stage}`,
      });
      const nextFields = { ...decision.fields };
      delete (nextFields as Record<string, unknown>).basis;
      runtime.discovery.repo.updateDecision({
        id: decision.id,
        title: decision.title,
        text: decision.text,
        fields: {
          ...nextFields,
          status: questionCard.questions[0]?.status === "conflict" ? "conflict" : "open",
          value: null,
        },
        changeSetId: change.id,
        rev: change.rev,
        expectedVersion: decision.version,
      });
    } else if (!decision) {
      const item = questionCard.questions[0];
      const newDecisionId = explicitDecisionId ?? item?.decisionId ?? `D-${criterionId.replaceAll(".", "-")}`;
      const change = runtime.discovery.repo.allocateChangeSet({
        origin: "planner",
        author: stage,
        summary: `Add missing criterion ${criterionId} from ${stage}`,
      });
      runtime.discovery.repo.insertDecision({
        id: newDecisionId,
        title: criterionId,
        text: "",
        fields: {
          criterion: criterionId,
          status: item?.status === "conflict" ? "conflict" : "open",
          value: null,
          must_ask: true,
          work_item: runtime.workItemId,
          question_id: item?.questionId ?? `Q-ARCH-${criterionId.replaceAll(".", "-")}`,
        },
        changeSetId: change.id,
        rev: change.rev,
      });
      const latestScope = runtime.discovery.repo.latestScope(runtime.workItemId);
      if (latestScope) {
        const nextRev = latestScope.scope.scopeRev + 1;
        runtime.discovery.repo.insertScope({
          workItemId: runtime.workItemId,
          scopeRev: nextRev,
          createdRev: change.rev,
          reason: `Reopen ${stage} for ${criterionId}`,
        });
        for (const existingCrit of latestScope.criteria) {
          runtime.discovery.repo.insertScopeCriterion({
            workItemId: runtime.workItemId,
            scopeRev: nextRev,
            decisionId: existingCrit.decisionId,
            neededForPlanning: existingCrit.neededForPlanning,
            critical: existingCrit.critical,
          });
        }
        runtime.discovery.repo.insertScopeCriterion({
          workItemId: runtime.workItemId,
          scopeRev: nextRev,
          decisionId: newDecisionId,
          neededForPlanning: true,
          critical: true,
        });
      }
    }

    this.onLog?.("warn", "pipeline reopened discovery", {
      projectId: runtime.projectId,
      workItemId: runtime.workItemId,
      stage,
      criterionId,
      reason: summarizeIssueMessage(reason),
    });

    this.projectRuntime.saveActiveCard(questionCard);
    this.setPhaseSafe("discovering");

    this.savePlanSnapshot(runtime.stateDb, {
      ...emptyPlanSnapshot(),
      status: "reopen_discovery",
      workItemId: runtime.workItemId,
      stage,
      error: reason,
      updatedAt: this.now(),
    });

    this.emit([
      {
        type: "pipeline.reopen_discovery",
        payload: {
          projectId: runtime.projectId,
          workItemId: runtime.workItemId,
          stage,
          criterionId,
          reason,
        },
      },
      {
        type: "discovery.card",
        payload: {
          workItemId: runtime.workItemId,
          card: questionCard,
        },
      },
    ]);

    return {
      status: "reopen_discovery",
      stage,
      criterionId,
      reason,
      questionCard,
    };
  }

  private failPipeline(
    stateDb: ProjectStateDb,
    projectId: string,
    workItemId: string,
    stage: string,
    error: unknown,
  ): PipelineRunOutcome {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const message = summarizeIssueMessage(rawMessage);
    const failurePacketPath = this.writeStageFailure(projectId, stage, error);
    this.onLog?.("error", "pipeline.stage.failed", {
      projectId,
      workItemId,
      stage,
      message,
      failurePacketPath,
    });
    if (!stateDb.isClosed()) {
      this.savePlanSnapshot(stateDb, {
        ...emptyPlanSnapshot(),
        status: "rejected",
        workItemId,
        stage,
        error: message,
        failurePacketPath,
        updatedAt: this.now(),
      });
      this.setPhaseSafe("discovering");
    }
    this.emit([
      {
        type: "pipeline.stage",
        payload: { projectId, workItemId, stage, status: "failed" },
      },
      {
        type: "pipeline.failed",
        payload: {
          projectId,
          workItemId,
          stage,
          reason: "stage_error",
          message,
          ...(failurePacketPath ? { failurePacketPath } : {}),
        },
      },
    ]);
    return {
      status: "rejected",
      stage,
      reason: "stage_error",
      errors: [message],
    };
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

  private setPhaseSafe(phase: Parameters<ProjectRuntimeManager["setPhase"]>[0]): void {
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

  private writeStageFailure(projectId: string, stage: string, error: unknown): string | null {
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

  private savePlanSnapshot(stateDb: ProjectStateDb, snapshot: PersistedPlanSnapshot): void {
    if (stateDb.isClosed()) return;
    // `planPreview.preview` is a planner payload that carries bigint budget units; meta rows are
    // JSON text, so bigints are encoded as `{ $u: "<decimal>" }` (same shape PlanningStage uses).
    stateDb.setMeta(META_PIPELINE_PLAN, JSON.stringify(encodePlanBigInts(snapshot)));
  }

  private prepareDevResume(runtime: ActiveProjectRuntime, resume: DevResumeRunOptions | undefined): {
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
    const use = resume?.useCheckpoints === true;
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

  private noteDevStage(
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

  private noteDevFeature(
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

  private noteDevFailure(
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

  private emit(events: readonly PipelineBusEvent[]): void {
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

function toProjectKind(profile: ExpandedSpecArtifact["profile"]): ProjectKind {
  if (profile === "headless_cli") return "cli_tool";
  if (profile === "backend_api") return "api_service";
  return "web_saas";
}

function toArchBasis(
  basis: string,
): "explicit" | "derived" | "delegated" | "defaulted" | "proposed" | "observed" {
  if (
    basis === "explicit" ||
    basis === "derived" ||
    basis === "delegated" ||
    basis === "defaulted" ||
    basis === "proposed" ||
    basis === "observed"
  ) {
    return basis;
  }
  return "derived";
}

const MAX_GROUPED_CELL_REQUIREMENTS = 64;

function isExcludedByNegativeConstraints(text: string, negativeConstraints: readonly string[]): boolean {
  if (!negativeConstraints.includes("no_payments")) return false;
  return /\b(?:payment|billing|subscription|stripe|checkout|invoice|monetiz)\b/i.test(text);
}

function readNegativeConstraints(stateDb: ProjectStateDb): string[] {
  try {
    const raw = stateDb.getMeta("discovery_negative_constraints");
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch (error) {
    if (error instanceof SyntaxError) return [];
    throw error;
  }
}

export function buildArchitectureRequirements(
  expandedSpec: ExpandedSpecArtifact,
  negativeConstraints: readonly string[] = [],
): Array<{
  readonly id: string;
  readonly kind: "spec_item" | "edge_case" | "rule" | "journey";
  readonly title: string;
  readonly text: string;
  readonly basis: "explicit" | "derived" | "delegated" | "defaulted" | "proposed" | "observed";
}> {
  const out: Array<{
    readonly id: string;
    readonly kind: "spec_item" | "edge_case" | "rule" | "journey";
    readonly title: string;
    readonly text: string;
    readonly basis: "explicit" | "derived" | "delegated" | "defaulted" | "proposed" | "observed";
  }> = [];
  const seen = new Set<string>();
  const claimId = planNodeIdAllocator();

  for (const req of expandedSpec.requirements) {
    if (req.id.startsWith("cell:") || req.id.startsWith("expanded:")) continue;
    const body = req.earsText || req.text;
    if (isExcludedByNegativeConstraints(`${req.id} ${body}`, negativeConstraints)) continue;
    const id = claimId(req.id);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      kind: "spec_item",
      title: body.slice(0, 80) || id,
      text: body,
      basis: toArchBasis(req.basis),
    });
  }

  // Group repetitive expanded matrix cells by (matrixId, axisSubject) to prevent
  // 700+ duplicate matrix cells from blowing up prompt tokens (~20K -> ~3-4K tokens).
  const groupedCells = new Map<
    string,
    {
      readonly firstCell: ExpandedSpecArtifact["cells"][number];
      readonly titles: string[];
      readonly sampleStatements: string[];
    }
  >();

  for (const cell of expandedSpec.cells) {
    if (cell.disposition !== "filled" || !cell.earsText || !cell.basis) continue;
    if (isExcludedByNegativeConstraints(`${cell.cellId} ${cell.title} ${cell.earsText}`, negativeConstraints)) {
      continue;
    }
    const groupKey = `${cell.matrixId}:${cell.title.split(":")[0]?.trim() || cell.matrixId}`;
    const existing = groupedCells.get(groupKey);
    if (existing) {
      if (!existing.titles.includes(cell.title) && existing.titles.length < 4) {
        existing.titles.push(cell.title);
      }
      if (existing.sampleStatements.length < 4 && !existing.sampleStatements.includes(cell.earsText)) {
        existing.sampleStatements.push(cell.earsText);
      }
      continue;
    }
    groupedCells.set(groupKey, {
      firstCell: cell,
      titles: [cell.title],
      sampleStatements: [cell.earsText],
    });
  }

  const byMatrix = new Map<string, Array<(typeof groupedCells extends Map<string, infer V> ? V : never)>>();
  for (const group of groupedCells.values()) {
    const matrixId = group.firstCell.matrixId;
    const list = byMatrix.get(matrixId) ?? [];
    list.push(group);
    byMatrix.set(matrixId, list);
  }
  const queues = [...byMatrix.values()];
  const picked: Array<(typeof queues)[number][number]> = [];
  while (picked.length < MAX_GROUPED_CELL_REQUIREMENTS && queues.some((queue) => queue.length > 0)) {
    for (const queue of queues) {
      const next = queue.shift();
      if (!next) continue;
      picked.push(next);
      if (picked.length >= MAX_GROUPED_CELL_REQUIREMENTS) break;
    }
  }
  let groupedCount = 0;
  for (const group of picked) {
    if (groupedCount >= MAX_GROUPED_CELL_REQUIREMENTS) break;
    const cell = group.firstCell;
    const id = claimId(cell.requirementId ?? `expanded:${expandedSpec.workItemId}:${cell.cellId}`);
    if (seen.has(id)) continue;
    seen.add(id);
    groupedCount += 1;
    const text =
      group.titles.length > 1
        ? `${group.sampleStatements.join(" ")} [Grouped matrix ${cell.matrixId} cases: ${group.titles.join(", ")}]`
        : cell.earsText!;
    out.push({
      id,
      kind: "spec_item",
      title: cell.title,
      text,
      basis: cell.basis!,
    });
  }

  return out;
}

const PLAN_NODE_ID_MAX_CHARS = 56;

/**
 * Spec-expansion ids are state.db node ids and may carry `/` (entity-action and screen-state
 * matrix axes render as `ea/<entity>/<action>` and `ui/<screen>/<state>`). The planner's
 * `system-architect@1`/`feature-planner@1` contracts only accept canonical node ids
 * (`^[A-Za-z0-9][A-Za-z0-9._:-]{0,80}$`), so the requirement ids that cross that boundary are
 * rewritten deterministically: invalid characters are replaced, and long ids are truncated with a
 * stable digest suffix so every id stays short enough for the planner to derive its own
 * `task-<feature>-<requirement>` / `visible-<requirement>` ids inside the same budget.
 */
function planNodeIdAllocator(): (raw: string) => string {
  const claimed = new Map<string, string>();
  return (raw: string): string => {
    const canonical = canonicalPlanNodeId(raw);
    const holder = claimed.get(canonical);
    if (holder === undefined || holder === raw) {
      claimed.set(canonical, raw);
      return canonical;
    }
    const disambiguated = `${canonical.slice(0, PLAN_NODE_ID_MAX_CHARS - 9)}-${shortDigest(raw)}`;
    claimed.set(disambiguated, raw);
    return disambiguated;
  };
}

function canonicalPlanNodeId(raw: string): string {
  const trimmed = raw.trim();
  const cleaned = trimmed.replace(/[^A-Za-z0-9._:-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "");
  const base = cleaned.length > 0 ? cleaned : "requirement";
  if (base.length <= PLAN_NODE_ID_MAX_CHARS) return base;
  return `${base.slice(0, PLAN_NODE_ID_MAX_CHARS - 9)}-${shortDigest(trimmed)}`;
}

function shortDigest(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 8);
}

/** Filesystem-safe module token for a requirement: `cell:M01:role.admin` -> `cell-M01-role.admin`. */
function requirementFileToken(requirementId: string): string {
  const cleaned = requirementId.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned : "requirement";
}

/** JSON-safe clone: bigint units become `{ $u: "<decimal>" }` so meta rows stay serializable. */
function encodePlanBigInts(value: unknown): unknown {
  if (typeof value === "bigint") return { $u: value.toString() };
  if (Array.isArray(value)) return value.map((item) => encodePlanBigInts(item));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = encodePlanBigInts(item);
    }
    return out;
  }
  return value;
}

export function buildPlanningInputs(
  expandedSpec: ExpandedSpecArtifact,
  arch: ArchitectureStageAccepted,
  negativeConstraints: readonly string[] = [],
): {
  readonly features: PlanningFeatureSpec[];
  readonly requirements: PlanningRequirementSpec[];
  readonly contracts: PlanningContractSpec[];
  readonly entities: PlanningEntitySpec[];
} {
  const surface: PlanningFeatureSpec["surface"] =
    expandedSpec.profile === "headless_cli"
      ? "cli"
      : expandedSpec.profile === "backend_api"
        ? "api"
        : "web";

  const featureNodes = arch.nodes.filter(
    (node) => node.kind === "feature" && node.id !== PHASE0_FOUNDATION && node.status === "active",
  );

  const dependsMap = new Map<string, string[]>();
  const implementsMap = new Map<string, string[]>();
  const featureIdSet = new Set(featureNodes.map((n) => n.id));
  for (const edge of arch.edges) {
    if (edge.type === "depends_on" && featureIdSet.has(edge.src) && featureIdSet.has(edge.dst)) {
      const list = dependsMap.get(edge.src) ?? [];
      list.push(edge.dst);
      dependsMap.set(edge.src, list);
    } else if (edge.type === "implements" && featureIdSet.has(edge.src)) {
      const list = implementsMap.get(edge.src) ?? [];
      list.push(edge.dst);
      implementsMap.set(edge.src, list);
    }
  }

  // Mark every root feature with dependsOn.length === 0 as a verticalSlice so alphabetical
  // sorting (e.g. F-Auth before F-Core) never leaves Wave 1 with zero buildable slices.
  const rootFeatureIds = new Set(
    featureNodes
      .filter((node) => (dependsMap.get(node.id) ?? []).length === 0)
      .map((node) => node.id),
  );

  const topologyDirs = readTopologyDirectories(arch);
  const routesByFeature = collectRoutesByFeature(arch, expandedSpec);

  const features: PlanningFeatureSpec[] =
    featureNodes.length > 0
      ? featureNodes.map((node, index) => {
          const slug = node.id.replace(/^F-/, "").toLowerCase().replace(/[^a-z0-9-]+/g, "-") || `feat-${index + 1}`;
          const featureRoutes = routesByFeature.get(node.id);
          const endpoints = (featureRoutes?.endpoints ?? []).map((route, epIdx) =>
            buildPlannedEndpoint(slug, route, epIdx),
          );
          const screenPaths = featureRoutes?.screens ?? [];
          const writePaths = buildFeatureWritePaths(
            slug,
            topologyDirs,
            endpoints.map((ep) => ep.path),
          );
          return {
            id: node.id,
            slug,
            title: node.title,
            dependsOn: dependsMap.get(node.id) ?? [],
            verticalSlice: rootFeatureIds.size > 0 ? rootFeatureIds.has(node.id) : index === 0,
            surface,
            ...(endpoints.length > 0 ? { endpoints } : {}),
            ...(screenPaths.length > 0 ? { routeHints: screenPaths } : {}),
            writePaths,
          };
        })
      : [
          {
            id: "F-Core",
            slug: "core",
            title: expandedSpec.title,
            dependsOn: [],
            verticalSlice: true,
            surface,
            writePaths: buildFeatureWritePaths("core", topologyDirs, []),
          },
        ];

  const defaultFeature = features[0]!;
  const ownerByReq = new Map<string, string>();
  for (const [featureId, reqIds] of implementsMap.entries()) {
    for (const reqId of reqIds) ownerByReq.set(reqId, featureId);
  }

  const archReqs = buildArchitectureRequirements(expandedSpec, negativeConstraints);
  const requirements: PlanningRequirementSpec[] = archReqs.map((req, index) => {
    const featureId = ownerByReq.get(req.id) ?? features[index % features.length]!.id;
    const featSlug = features.find((f) => f.id === featureId)?.slug ?? defaultFeature.slug ?? "core";
    return {
      id: req.id,
      featureId,
      title: req.title,
      ears: req.text,
      oracleSketch: `Verify ${req.title} succeeds under ${req.id}.`,
      touches: expandedSpec.touches.length > 0 ? [...expandedSpec.touches] : ["interactive_ui"],
      kind: surface === "cli" || surface === "api" ? "api" : "ui",
      entryPoint: surface === "cli" ? `cli:${featSlug}` : `role=main[name=${featSlug}]`,
      // Each requirement becomes its own leaf task, so each one needs its own file: sibling leaves
      // that share a write scope are rejected by the feature planner's collision policy.
      files: [`src/${featSlug}/${requirementFileToken(req.id)}.ts`],
    };
  });

  // Ensure every active feature has at least one requirement so FeaturePlanningSession succeeds cleanly.
  for (const feature of features) {
    if (!requirements.some((r) => r.featureId === feature.id)) {
      const slug = feature.slug ?? "core";
      requirements.push({
        id: `REQ-${feature.id}`,
        featureId: feature.id,
        title: `${feature.title} primary behavior`,
        ears: `When ${feature.title} is invoked, the system shall complete the operation and surface status.`,
        oracleSketch: `Verify ${feature.title} primary behavior passes.`,
        touches: expandedSpec.touches.length > 0 ? [...expandedSpec.touches] : ["interactive_ui"],
        kind: surface === "cli" || surface === "api" ? "api" : "ui",
        entryPoint: surface === "cli" ? `cli:${slug}` : `role=main[name=${slug}]`,
        files: [`src/${slug}/index.ts`],
      });
    }
  }

  const contracts: PlanningContractSpec[] = arch.nodes
    .filter((node) => node.kind === "contract" && node.status === "active")
    .map((node) => planningContractFromNode(node, featureIdSet, defaultFeature.id, features, topologyDirs));

  const entities: PlanningEntitySpec[] = arch.nodes
    .filter((node) => node.kind === "arch_node" && node.fields.arch_role === "entity" && node.status === "active")
    .map((node) => planningEntityFromNode(node, featureIdSet, defaultFeature.id));

  return { features, requirements, contracts, entities };
}

type ArchReopenTarget =
  | { readonly kind: "existing"; readonly decisionId: string; readonly criterionId: string }
  | { readonly kind: "new_criterion"; readonly decisionId: string; readonly criterionId: string }
  | { readonly kind: "internal_failure"; readonly message: string };

function resolveArchReopenTarget(
  runtime: ActiveProjectRuntime,
  reopen: ArchitectureStageReopen,
  expandedSpec: ExpandedSpecArtifact,
): ArchReopenTarget {
  const candidateIds: string[] = [];
  for (const issue of reopen.issues) {
    for (const id of issue.ids) {
      if (id && !candidateIds.includes(id)) candidateIds.push(id);
    }
  }
  for (const violation of reopen.violations) {
    for (const id of violation.ids) {
      if (id && !candidateIds.includes(id)) candidateIds.push(id);
    }
  }

  for (const rawId of candidateIds) {
    const fromExpanded = expandedSpec.decisions.find(
      (d) =>
        d.id === rawId ||
        d.specNodeId === rawId ||
        d.criterionId === rawId ||
        rawId === `decision:${runtime.workItemId}:${d.criterionId}`,
    );
    if (fromExpanded) {
      const stored =
        runtime.discovery.repo.getDecision(fromExpanded.id) ??
        runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, fromExpanded.criterionId);
      return {
        kind: "existing",
        decisionId: stored?.id ?? fromExpanded.id,
        criterionId: stored?.fields.criterion ?? fromExpanded.criterionId,
      };
    }

    const byNode = runtime.discovery.repo.getDecision(rawId);
    if (byNode) {
      return {
        kind: "existing",
        decisionId: byNode.id,
        criterionId: byNode.fields.criterion,
      };
    }
    const byCrit = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, rawId);
    if (byCrit) {
      return {
        kind: "existing",
        decisionId: byCrit.id,
        criterionId: byCrit.fields.criterion,
      };
    }
  }

  if (reopen.reason === "missing_decision" && candidateIds.length > 0) {
    const rawMissing = candidateIds[0]!;
    const cleanCriterion = rawMissing
      .replace(/^(?:decision|D)[:_-]/, "")
      .replace(/[^A-Za-z0-9._-]+/g, ".")
      .replace(/^\.+|\.+$/g, "") || "architecture.clarification";
    return {
      kind: "new_criterion",
      decisionId: `D-${cleanCriterion.replaceAll(".", "-")}`,
      criterionId: cleanCriterion,
    };
  }

  const firstMsg = reopen.issues[0]?.message ?? `Architecture synthesis failed (${reopen.reason}).`;
  return {
    kind: "internal_failure",
    message: summarizeIssueMessage(firstMsg),
  };
}

function summarizeIssueMessage(raw: string): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length <= 360) return collapsed;
  return `${collapsed.slice(0, 357)}...`;
}

function buildArchReopenQuestionCard(
  decisionId: string,
  criterionId: string,
  reason: string,
  nowMs: number,
): DiscoveryQuestionCard {
  return {
    batchId: `reopen-arch-${String(nowMs)}-${crypto.randomUUID().slice(0, 6)}`,
    cursor: 0,
    status: "open",
    questions: [
      {
        decisionId,
        questionId: `Q-ARCH-${criterionId.replaceAll(".", "-")}`,
        criterionId,
        text: reason,
        whyAsking: "Architecture synthesis detected an unresolved decision or consistency issue.",
        status: "conflict",
        options: [
          { id: "clarify_explicit", label: "Provide clarification", recommended: true },
          { id: "use_recommended_default", label: "Use recommended architecture default", recommended: false },
        ],
        optionsVersion: 1,
        rephrased: false,
        offerDefaultOrDefer: false,
        mustAsk: true,
      },
    ],
  };
}

function toPersistedPlanSnapshot(
  plan: PlanningStageSuccess,
  workItemId: string,
  projectKind: string,
  updatedAt: number,
): PersistedPlanSnapshot {
  const cost = estimateCostMicroUsd(plan);
  return {
    status: "ready",
    planId: plan.masterPlan.planId,
    workItemId,
    projectKind,
    stage: "plan_preview",
    features: plan.dependencyGraph.features.map((f) => ({
      id: f.id,
      title: f.title,
      dependsOn: [...f.dependsOn],
    })),
    tasks: plan.compiledTasks.map((t) => ({
      taskId: t.taskId,
      featureId: t.featureId,
      title: t.title,
      band: t.band,
      level: t.level,
      writeScope: [...t.writeScope],
      dependsOn: [...t.dependsOn],
      implementsRequirementIds: [...t.implementsRequirementIds],
      sliceSha256: t.sliceSha256,
    })),
    traceabilityPassed: plan.traceability.passed,
    exportedFiles: [...plan.exportedFiles.all],
    planPreview: plan.planPreview,
    estimatedCostMicroUsd: cost.toString(),
    error: null,
    updatedAt,
  };
}

function estimateCostMicroUsd(plan: PlanningStageSuccess): bigint {
  const perTask = BigInt(plan.compiledTasks.length) * 30_000n;
  return perTask > 0n ? perTask : 30_000n;
}

function readPersistedPlan(stateDb: ProjectStateDb): PersistedPlanSnapshot {
  const raw = stateDb.getMeta(META_PIPELINE_PLAN);
  if (!raw) return emptyPlanSnapshot();
  try {
    return JSON.parse(raw) as PersistedPlanSnapshot;
  } catch (error) {
    if (error instanceof SyntaxError) return emptyPlanSnapshot();
    throw error;
  }
}

function emptyPlanSnapshot(): PersistedPlanSnapshot {
  return {
    status: "idle",
    planId: null,
    workItemId: null,
    projectKind: null,
    stage: "discovering",
    features: [],
    tasks: [],
    traceabilityPassed: null,
    exportedFiles: [],
    planPreview: null,
    estimatedCostMicroUsd: "0",
    error: null,
    updatedAt: null,
  };
}

function emptyPlanSection(): PlanSnapshotSection {
  return {
    status: "idle",
    planId: null,
    workItemId: null,
    projectKind: null,
    approved: false,
    approvedAt: null,
    stage: "discovering",
    features: [],
    tasks: [],
    traceabilityPassed: null,
    exportedFiles: [],
    error: null,
    updatedAt: null,
  };
}

function emptyPlanPreviewSection(): PlanPreviewSnapshotSection {
  return {
    available: false,
    approved: false,
    waitingForExplicitStart: true,
    isFirstBuild: true,
    message: "Needs approval: first build waits for Start build",
    preset: null,
    peakWorkers: null,
    plannedCostLabel: null,
    projectedCostLabel: null,
    wallClockLabel: null,
    criticalPathMinutes: null,
    sequentialMinutes: null,
    parallelSpeedupFactor: null,
    paperworkCapPercent: null,
    estimatedCrewCounts: {},
    taskCount: 0,
    estimatedCostMicroUsd: "0",
    preview: null,
  };
}

function toPascalCase(raw: string): string {
  return raw
    .split(/[^a-zA-Z0-9]+/)
    .filter((p) => p.length > 0)
    .map((p) => `${p.slice(0, 1).toUpperCase()}${p.slice(1)}`)
    .join("");
}

function readTopologyDirectories(arch: ArchitectureStageAccepted): readonly string[] {
  const dirs: string[] = [];
  const topologyNode = arch.nodes.find(
    (node) => node.kind === "arch_node" && (node.id === "arch:topology" || node.fields.arch_role === "topology"),
  );
  const rawDirs = topologyNode?.fields.directories;
  if (Array.isArray(rawDirs)) {
    for (const entry of rawDirs) {
      if (typeof entry === "string" && entry.trim().length > 0) dirs.push(entry.trim());
    }
  }
  const skeleton = (arch.synthesis as { skeleton?: { topology?: { directories?: unknown } } } | undefined)?.skeleton;
  if (Array.isArray(skeleton?.topology?.directories)) {
    for (const entry of skeleton.topology.directories) {
      if (typeof entry === "string" && entry.trim().length > 0 && !dirs.includes(entry.trim())) {
        dirs.push(entry.trim());
      }
    }
  }
  return dirs;
}

function collectRoutesByFeature(
  arch: ArchitectureStageAccepted,
  expandedSpec: ExpandedSpecArtifact,
): Map<string, { readonly endpoints: string[]; readonly screens: string[] }> {
  const result = new Map<string, { endpoints: string[]; screens: string[] }>();
  const ensure = (featureId: string): { endpoints: string[]; screens: string[] } => {
    let bucket = result.get(featureId);
    if (!bucket) {
      bucket = { endpoints: [], screens: [] };
      result.set(featureId, bucket);
    }
    return bucket;
  };
  const pushRoute = (featureId: string, kind: string, value: string): void => {
    const cleaned = value.trim();
    if (!cleaned) return;
    const bucket = ensure(featureId);
    const isApi = /api_route|http_route|endpoint/i.test(kind) || /^\/?api\b/i.test(cleaned);
    if (isApi) {
      if (!bucket.endpoints.includes(cleaned)) bucket.endpoints.push(cleaned);
    } else if (!bucket.screens.includes(cleaned)) {
      bucket.screens.push(cleaned);
    }
  };

  for (const node of arch.nodes) {
    if (node.kind !== "feature" || node.status !== "active") continue;
    const names = node.fields.names;
    if (Array.isArray(names)) {
      for (const entry of names) {
        if (!entry || typeof entry !== "object") continue;
        const kind = typeof (entry as { kind?: unknown }).kind === "string" ? (entry as { kind: string }).kind : "";
        const value = typeof (entry as { value?: unknown }).value === "string" ? (entry as { value: string }).value : "";
        pushRoute(node.id, kind, value);
      }
    }
  }

  const skeleton = (
    arch.synthesis as { skeleton?: { routes?: readonly { owner?: string; kind?: string; value?: string }[] } } | undefined
  )?.skeleton;
  if (Array.isArray(skeleton?.routes)) {
    for (const route of skeleton.routes) {
      if (typeof route.owner === "string" && typeof route.value === "string") {
        pushRoute(route.owner, typeof route.kind === "string" ? route.kind : "", route.value);
      }
    }
  }

  const firstFeatureId = arch.nodes.find((n) => n.kind === "feature" && n.status === "active")?.id ?? "F-Core";
  for (const decision of expandedSpec.decisions) {
    if (decision.criterionId.startsWith("endpoint.")) {
      pushRoute(firstFeatureId, "endpoint", decision.value);
    } else if (decision.criterionId.startsWith("screen.")) {
      pushRoute(firstFeatureId, "ui_route", decision.value);
    }
  }

  return result;
}

/** The one directory a feature writes under, decided by the locked `arch:topology` directories. */
export function featureRootFor(slug: string, topologyDirs: readonly string[]): string {
  const normalized = topologyDirs.map((dir) => dir.replace(/\\/g, "/"));
  return normalized.find((dir) => dir.includes("src/features")) ? `src/features/${slug}` : `src/${slug}`;
}

function buildFeatureWritePaths(
  slug: string,
  topologyDirs: readonly string[],
  _endpoints: readonly string[],
): string[] {
  return [`${featureRootFor(slug, topologyDirs)}/**`];
}

export function planningContractFromNode(
  node: { readonly id: string; readonly title: string; readonly text: string; readonly fields: Record<string, unknown> },
  featureIdSet: ReadonlySet<string>,
  fallbackFeatureId: string,
  features: readonly { readonly id: string; readonly slug?: string }[],
  topologyDirs: readonly string[],
): PlanningContractSpec {
  const owner =
    typeof node.fields.owner === "string" && featureIdSet.has(node.fields.owner) ? node.fields.owner : fallbackFeatureId;
  const slug = node.id.replace(/^contract:/, "").replace(/[^a-z0-9-]+/gi, "-").toLowerCase();
  const ownerSlug = (features.find((feature) => feature.id === owner)?.slug ?? owner.replace(/^F-/, "")).toLowerCase();
  const schemaText = typeof node.fields.schema_text === "string" && node.fields.schema_text.length > 0 ? node.fields.schema_text : node.text;
  const route = realHttpRoute(node.fields, schemaText);
  const declaredMethod = typeof node.fields.method === "string" ? node.fields.method.toUpperCase() : undefined;
  const method = declaredMethod ?? route.match(/^(GET|POST|PUT|PATCH|DELETE)\b/)?.[1] ?? schemaText.match(/\b(GET|POST|PUT|PATCH|DELETE)\s+\//)?.[1];
  const usesFeatures = topologyDirs.some((dir) => dir.replace(/\\/g, "/").includes("src/features"));
  const platform = owner === "phase0-foundation" || owner === "F-Platform";
  const entryPoint = platform
    ? `src/core/contracts/${slug}.ts`
    : usesFeatures
      ? `src/features/${ownerSlug}/contracts/${slug}.ts`
      : `src/${ownerSlug}/contracts/${slug}.ts`;
  return {
    id: node.id,
    featureId: owner,
    title: node.title,
    entryPoint,
    schemaName: toPascalCase(slug || "Contract"),
    route,
    schemaText,
    ...(method ? { method } : {}),
    ...(Array.isArray(node.fields.consumers) ? { consumers: node.fields.consumers.filter((item): item is string => typeof item === "string") } : {}),
    ...(typeof node.fields.response_type === "string" ? { responseType: node.fields.response_type } : {}),
    ...(typeof node.fields.request_type === "string" ? { requestType: node.fields.request_type } : {}),
    ...(readContractStatuses(node.fields.statuses).length > 0 ? { statuses: readContractStatuses(node.fields.statuses) } : {}),
  };
}

function readContractStatuses(value: unknown): { code: number; errorCode?: string; when: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    if (typeof record.code !== "number" || typeof record.when !== "string") return [];
    return [
      {
        code: record.code,
        ...(typeof record.error_code === "string" ? { errorCode: record.error_code } : {}),
        when: record.when,
      },
    ];
  });
}

export function planningEntityFromNode(
  node: { readonly id: string; readonly title: string; readonly fields: Record<string, unknown> },
  featureIdSet: ReadonlySet<string>,
  fallbackFeatureId: string,
): PlanningEntitySpec {
  const owner =
    typeof node.fields.owner === "string" && featureIdSet.has(node.fields.owner) ? node.fields.owner : fallbackFeatureId;
  const columns = Array.isArray(node.fields.columns)
    ? node.fields.columns.flatMap((column) => {
        if (!column || typeof column !== "object") return [];
        const record = column as Record<string, unknown>;
        if (typeof record.name !== "string" || typeof record.type !== "string") return [];
        return [{ name: record.name, type: record.type, nullable: record.nullable !== false }];
      })
    : [];
  return {
    id: node.id,
    featureId: owner,
    title: typeof node.fields.table === "string" ? node.fields.table : node.title,
    touches: deriveEntityTouches(typeof node.fields.table === "string" ? node.fields.table : node.title, columns),
    ...(typeof node.fields.table === "string" ? { table: node.fields.table } : {}),
    ...(columns.length > 0 ? { columns } : {}),
    ...(Array.isArray(node.fields.relations) ? { relations: node.fields.relations } : {}),
  };
}

export function deriveEntityTouches(table: string, columns: readonly { readonly name: string }[]): string[] {
  const haystack = `${table} ${columns.map((column) => column.name).join(" ")}`.toLowerCase();
  const tags = new Set<string>(["migration"]);
  if (/email|address|phone|name|ip\b/.test(haystack)) tags.add("personal_data");
  if (/token|password|secret|hash|session/.test(haystack)) {
    tags.add("credentials");
    tags.add("authn");
  }
  if (/cents|price|order|refund|payment|stripe|budget/.test(haystack)) tags.add("money");
  if (/user|owner|shopper/.test(haystack)) tags.add("user_content");
  return [...tags];
}

function realHttpRoute(fields: Record<string, unknown>, schemaText: string): string {
  const names = Array.isArray(fields.names) ? fields.names : [];
  for (const name of names) {
    if (!name || typeof name !== "object") continue;
    const record = name as Record<string, unknown>;
    if (record.kind === "http_route" && typeof record.value === "string" && record.value.startsWith("/")) return record.value;
  }
  if (typeof fields.route === "string" && fields.route.startsWith("/")) return fields.route;
  const match = schemaText.match(/\b(?:GET|POST|PUT|PATCH|DELETE)\s+(\/\S+)/);
  return match?.[1] ?? "";
}

function buildPlannedEndpoint(
  slug: string,
  rawRoute: string,
  index: number,
): NonNullable<PlanningFeatureSpec["endpoints"]>[number] {
  const cleaned = rawRoute.trim();
  const methodMatch = /^(GET|POST|PUT|PATCH|DELETE)\s+(.+)$/i.exec(cleaned);
  const method = (methodMatch?.[1]?.toUpperCase() ?? "GET") as "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  const routePath = (methodMatch?.[2] ?? cleaned).trim();
  const normalizedPath = routePath.startsWith("/") ? routePath : `/${routePath}`;
  return {
    id: `EP-${slug}-${String(index + 1)}`,
    method,
    path: normalizedPath,
    request: method === "GET" ? "{ }" : `${toPascalCase(slug || "Feature")}Request`,
    response: `${toPascalCase(slug || "Feature")}Response`,
    errors: ["400", "500"],
  };
}
