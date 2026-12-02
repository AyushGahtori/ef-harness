import crypto from "node:crypto";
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

  async run(input: { readonly discoveryReadiness?: DiscoveryReadiness } = {}): Promise<PipelineRunOutcome> {
    if (this.inFlight) {
      const existing = await this.inFlight;
      if (existing) return existing;
    }
    const active = this.projectRuntime.activeProject();
    if (!active) {
      throw new Error("No active project is open for pipeline orchestration.");
    }
    const promise = this.executePipeline(active, input.discoveryReadiness).finally(() => {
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

    this.savePlanSnapshot(stateDb, {
      ...emptyPlanSnapshot(),
      status: "running",
      workItemId,
      stage: "spec_expansion",
      updatedAt: startedAt,
    });

    this.setPhaseSafe("spec_expansion");
    this.emit([
      {
        type: "pipeline.stage",
        payload: { projectId, workItemId, stage: "spec_expansion", status: "started" },
      },
    ]);

    const specStage = new SpecExpansionStage({
      disableZ3Wasm: this.disableZ3Wasm,
      ...(this.specExpanderModel ? { model: this.specExpanderModel } : {}),
      modelGateway: this.modelGateway,
      now: this.now,
    });

    let specResult: SpecExpansionResult;
    try {
      specResult = await specStage.run({
        stateDb,
        workItemId,
        projectId,
        title: runtime.title,
        ...(discoveryReadiness ? { discoveryReadiness } : {}),
      });
    } catch (error) {
      return this.failPipeline(stateDb, projectId, workItemId, "spec_expansion", error);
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

    this.setPhaseSafe("research");
    this.emit([
      {
        type: "pipeline.stage",
        payload: { projectId, workItemId, stage: "research", status: "started" },
      },
    ]);

    const researchStage = new ResearchStage({
      ...(this.researchFetcher ? { fetcher: this.researchFetcher } : {}),
      ...(this.researchModel ? { model: this.researchModel } : {}),
      modelGateway: this.modelGateway,
      network: this.researchNetwork,
      now: this.now,
    });

    let researchCitations: readonly { readonly id: string; readonly title: string; readonly text: string }[] = [];
    try {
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
    } catch {
      // Research failures should not hard-block offline local architecture unless required; continue with available facts.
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
      ...(this.onLog ? { onLog: this.onLog } : {}),
      now: this.now,
    });

    let archResult: ArchitectureStageAccepted | ArchitectureStageReopen | ArchitectureStageFailed;
    try {
      archResult = await archStage.run({
        projectId,
        projectKind,
        revisionId: `arch-${workItemId}-${String(this.now())}`,
        decisions: specResult.expandedSpec.decisions.map((decision) => ({
          id: decision.id,
          title: decision.title,
          text: decision.value,
          basis: decision.basis,
        })),
        requirements: buildArchitectureRequirements(specResult.expandedSpec),
        researchFacts: researchCitations,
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

    this.setPhaseSafe("planning");
    this.emit([
      {
        type: "pipeline.stage",
        payload: { projectId, workItemId, stage: "planning", status: "started" },
      },
    ]);

    const planningInputs = buildPlanningInputs(specResult.expandedSpec, archResult);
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
        universalRules: specResult.expandedSpec.rules.map((rule) => `${rule.id}: ${rule.text}`),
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
      this.savePlanSnapshot(stateDb, snapshot);
      this.emit([
        {
          type: "pipeline.failed",
          payload: {
            projectId,
            workItemId,
            stage: "planning",
            reason: planResult.reason,
            message: planResult.message,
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

    this.savePlanSnapshot(stateDb, planSummary);
    this.setPhaseSafe("plan_preview");
    this.emit([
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
    this.onLog?.("error", "pipeline stage failed", {
      projectId,
      workItemId,
      stage,
      message,
    });
    if (!stateDb.isClosed()) {
      this.savePlanSnapshot(stateDb, {
        ...emptyPlanSnapshot(),
        status: "rejected",
        workItemId,
        stage,
        error: message,
        updatedAt: this.now(),
      });
      this.setPhaseSafe("discovering");
    }
    this.emit([
      {
        type: "pipeline.failed",
        payload: { projectId, workItemId, stage, reason: "stage_error", message },
      },
    ]);
    return {
      status: "rejected",
      stage,
      reason: "stage_error",
      errors: [message],
    };
  }

  private setPhaseSafe(phase: Parameters<ProjectRuntimeManager["setPhase"]>[0]): void {
    try {
      if (this.projectRuntime.activeProject()) {
        this.projectRuntime.setPhase(phase);
      }
    } catch {
      // Ignore if project runtime closed during teardown.
    }
  }

  private savePlanSnapshot(stateDb: ProjectStateDb, snapshot: PersistedPlanSnapshot): void {
    if (stateDb.isClosed()) return;
    // `planPreview.preview` is a planner payload that carries bigint budget units; meta rows are
    // JSON text, so bigints are encoded as `{ $u: "<decimal>" }` (same shape PlanningStage uses).
    stateDb.setMeta(META_PIPELINE_PLAN, JSON.stringify(encodePlanBigInts(snapshot)));
  }

  private emit(events: readonly PipelineBusEvent[]): void {
    if (this.disposed || !this.onEvents || events.length === 0) return;
    this.onEvents(events);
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

function buildArchitectureRequirements(
  expandedSpec: ExpandedSpecArtifact,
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
    const id = claimId(req.id);
    if (seen.has(id)) continue;
    seen.add(id);
    const body = req.earsText || req.text;
    out.push({
      id,
      kind: "spec_item",
      title: body.slice(0, 80) || id,
      text: body,
      basis: toArchBasis(req.basis),
    });
  }

  for (const cell of expandedSpec.cells) {
    if (cell.disposition !== "filled" || !cell.earsText || !cell.basis) continue;
    const id = claimId(cell.requirementId ?? `expanded:${expandedSpec.workItemId}:${cell.cellId}`);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      kind: "spec_item",
      title: cell.title,
      text: cell.earsText,
      basis: cell.basis,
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

function buildPlanningInputs(
  expandedSpec: ExpandedSpecArtifact,
  arch: ArchitectureStageAccepted,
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

  const features: PlanningFeatureSpec[] =
    featureNodes.length > 0
      ? featureNodes.map((node, index) => {
          const slug = node.id.replace(/^F-/, "").toLowerCase().replace(/[^a-z0-9-]+/g, "-") || `feat-${index + 1}`;
          return {
            id: node.id,
            slug,
            title: node.title,
            dependsOn: dependsMap.get(node.id) ?? [],
            verticalSlice: index === 0,
            surface,
            writePaths: [`src/${slug}/index.ts`],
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
            writePaths: ["src/core/index.ts"],
          },
        ];

  const defaultFeature = features[0]!;
  const ownerByReq = new Map<string, string>();
  for (const [featureId, reqIds] of implementsMap.entries()) {
    for (const reqId of reqIds) ownerByReq.set(reqId, featureId);
  }

  const archReqs = buildArchitectureRequirements(expandedSpec);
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
    .map((node) => {
      const owner =
        typeof node.fields.owner === "string" && featureIdSet.has(node.fields.owner)
          ? node.fields.owner
          : defaultFeature.id;
      const slug = node.id.replace(/^contract:/, "").replace(/[^a-z0-9-]+/gi, "-").toLowerCase();
      return {
        id: node.id,
        featureId: owner,
        title: node.title,
        entryPoint: `src/${slug}/contract.ts`,
        schemaName: toPascalCase(slug || "Contract"),
        route: `/api/${slug || "contract"}`,
      };
    });

  const entities: PlanningEntitySpec[] = arch.nodes
    .filter((node) => node.kind === "arch_node" && node.fields.arch_role === "entity" && node.status === "active")
    .map((node) => {
      const owner =
        typeof node.fields.owner === "string" && featureIdSet.has(node.fields.owner)
          ? node.fields.owner
          : defaultFeature.id;
      return {
        id: node.id,
        featureId: owner,
        title: node.title,
        touches: ["user_content"],
      };
    });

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
  } catch {
    return emptyPlanSnapshot();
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
