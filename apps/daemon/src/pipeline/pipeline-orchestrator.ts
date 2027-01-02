
import { failureKind, failureSignature } from "./failure-kind.js";
import type { BuildCostForecast } from "./pipeline-orchestrator-execute.js";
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
import type { FlightRecorder } from "../diagnostics/flight-recorder.js";
import {
  clearCheckpoint,
  swapCheckpointForAnswers,
  carryFeaturePlans,
  computeDecisionsHash,
  loadCheckpoint,
  patchStage,
  saveAtomic,
  shouldReuseStage,
  type DevPipelineCheckpoint,
  type ResumeStage,
} from "../resume/checkpoint-store.js";
import { answerMarks, applyLookChange, lookOnlyChange, readSettledAnswers, replanNotice } from "../resume/answer-change.js";
import type { RouteTarget } from "../connections/routing-settings.js";
import { encodePlanBigInts, META_LEFT_OUT_FEATURES, readLeftOutFeatures } from "./pipeline-planning-inputs.js";
import { markPlanChangesUsed, readPlanChanges } from "../chat/plan-revision.js";
import { warningsAcceptable } from "./planning-repair.js";
import {
  emptyPlanPreviewSection,
  emptyPlanSection,
  META_PIPELINE_PLAN,
  META_PIPELINE_THREAD,
  readPersistedPlan,
} from "./pipeline-plan-snapshot.js";
import { runStoppable } from "./run-stop.js";
import { failPipeline, reopenDiscovery } from "./pipeline-orchestrator-reopen.js";
import { DEFAULT_STAGE_STALL_MS } from "./stage-watchdog.js";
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
    | "pipeline.activity"
    | "canvas.architecture.published"
    | "discovery.card"
    | "planning.repair.pass"
    | "planning.gap"
    | "planning.files_changed";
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
  /**
   * A stage with no progress (no model activity, no checkpoint) for this long fails visibly with a Retry.
   * Default `DEFAULT_STAGE_STALL_MS` (10 minutes).
   */
  readonly stageStallMs?: number;
  readonly onLog?: (level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void;
  readonly flightRecorder?: FlightRecorder;
  readonly onActivity?: (event: LiveActivityEvent, opts?: { readonly ephemeral?: boolean }) => void;
  /**
   * Offline and test runs only: a feature the model cannot plan becomes the deterministic stand-in plan. Default false,
   * so a real run fails visibly and Retry plans the feature again.
   */
  readonly allowDeterministicFallback?: boolean;
  /**
   * Automatic retries from saved checkpoints before stopping and asking the user to press Retry.
   * Default 0 in direct unit tests; production daemon sets 3.
   */
  readonly maxAutoRetries?: number;
  /**
   * Write-ahead claim around a pipeline run: `begin` runs before any model work and `end` when the run finishes.
   * A crash leaves the claim open, which is how startup recovery knows to resume the run from its last checkpoint.
   */
  readonly runClaims?: PipelineRunClaims;
}

export interface PipelineRunClaims {
  begin(runtime: ActiveProjectRuntime): string | null;
  end(token: string | null, outcome: "complete" | "failed"): void;
  /** EF is closing in good order: the claim stays open for the next start, and this was no failed attempt. */
  keep?(token: string | null): void;
}

export interface PersistedPlanSnapshot {
  /** What the planned features need connected in shared files. */
  readonly wiringNeeds?: readonly import("../execution/merge-agent.js").WiringEntry[];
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
  readonly product?: import("@ef-harness/shared-contracts").PlanProductSummary;
  /** What the two walk-throughs still found, in plain words. */
  readonly reviewNotes?: readonly string[];
  readonly error: string | null;
  readonly updatedAt: number | null;
  readonly failurePacketPath?: string | null;
  /** Gaps left when planning stopped. Kept after Accept so G4 and G5 stay visible. */
  readonly repairGaps?: readonly {
    readonly gapId: string;
    readonly rule: string;
    readonly featureId: string;
    readonly label: string;
    readonly state: "left";
  }[];
  /** True only when every remaining gap rule is G4 or G5. */
  readonly acceptAllowed?: boolean;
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
      /** Gaps still open after repair. Accept is valid only when every rule is G4 or G5. */
      readonly gaps?: readonly {
        readonly gapId: string;
        readonly rule: string;
        readonly featureId: string;
        readonly label: string;
        readonly state: "left";
      }[];
      readonly acceptAllowed?: boolean;
    };

/** Rejection reasons that are deterministic or already exhausted repair: auto-retrying them only burns tokens. */
export const NON_AUTO_RETRYABLE_REASONS: ReadonlySet<string> = new Set([
  "daemon_stopped",
  "cancelled",
  "plan_incomplete",
  "ownership_conflict",
  "paperwork_budget_exceeded",
  "oversized_must_task",
  "provider_key_unavailable",
  "spending_cap_reached",
]);

/** True when a failed stage can be retried automatically without asking the user first. */
export function isAutoRetryableFailure(stage: string, message: string, reason?: string): boolean {
  if (stage === "discovery") return false;
  if (failureKind(message) === "account") return false;
  if (reason !== undefined && NON_AUTO_RETRYABLE_REASONS.has(reason)) return false;
  if (
    /no enabled provider key|add a provider key|budget|spend cap|parked|daemon is stopping|daemon stopped|cancelled|aborted|plan_incomplete|press retry to plan those features again|two features own the same thing/i.test(
      message,
    )
  ) {
    return false;
  }
  return true;
}

const STOPPED_BY_USER = "You stopped planning. Finished work is kept; press Retry to carry on.";

/** Longest a shutdown waits for an in-flight pipeline run after it has been stopped (plan 24 add-on: exit within 15 s). */
export const SHUTDOWN_STAGE_WAIT_MS = 10_000;

/** Resolves true when `settled` settles, false when `ms` passes first. The timer is always cleared. */
export async function boundedWait(settled: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([settled.then(() => true), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
function routeName(route: RouteTarget): string {
  return route.model && route.model !== "default" ? `${route.id} (${route.model})` : route.id;
}

function spentSoFarMicroUsd(gateway: ModelGateway | undefined): number {
  try {
    return gateway?.spentMicroUsd() ?? 0;
  } catch {
    return 0;
  }
}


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
  readonly stageStallMs: number;
  readonly onLog:
    | ((level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void)
    | undefined;
  readonly flightRecorder: FlightRecorder | undefined;
  readonly onActivity: PipelineOrchestratorOptions["onActivity"];
  readonly allowDeterministicFallback: boolean;
  readonly maxAutoRetries: number;
  private readonly runClaims: PipelineRunClaims | undefined;
  private readonly stageStartedAt = new Map<string, number>();
  private inFlight: Promise<PipelineRunOutcome | null> | null = null;
  private pendingTimer: ReturnType<typeof setImmediate> | null = null;
  private autoRetryRemaining = 0;
  /** What the previous attempt of this run failed with; the same again means the same model will not do better. */
  private lastFailure: string | null = null;
  private switchedModel = false;
  /** Set per run by the execute path: stops the run's active stage (its model calls), used at shutdown. */
  stopActiveStage: (() => void) | null = null;
  disposed = false;
  /** S3: the person stopped the run in flight. */
  stopRequested = false;
  private runAbort: AbortController | null = null;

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
    this.stageStallMs = options.stageStallMs ?? DEFAULT_STAGE_STALL_MS;
    this.onLog = options.onLog;
    this.flightRecorder = options.flightRecorder;
    this.onActivity = options.onActivity;
    this.allowDeterministicFallback = options.allowDeterministicFallback ?? false;
    this.maxAutoRetries = Math.max(0, options.maxAutoRetries ?? 0);
    this.runClaims = options.runClaims;
  }

  /**
   * Schedules a run once discovery is ready. `threadId` is the chat thread that made discovery ready: its developer turns
   * feed the product brief, and it is kept on the project so a Retry after a restart reads the same thread.
   */
  triggerAutoIfReady(readiness: DiscoveryReadiness, threadId: string | null = null): void {
    if (this.disposed || !readiness.canStart.ready) return;
    const active = this.projectRuntime.activeProject();
    if (!active || (active.phase !== "discovering" && active.phase !== "stopped")) return;
    if (this.inFlight || this.pendingTimer) return;
    if (threadId !== null) active.stateDb.setMeta(META_PIPELINE_THREAD, threadId);
    this.pendingTimer = setImmediate(() => {
      this.pendingTimer = null;
      if (this.disposed) return;
      void this.runIfReady(readiness).catch((error: unknown) => this.logDetachedRunError(error));
    });
  }

  async waitForIdle(): Promise<void> {
    if (this.pendingTimer) {
      clearImmediate(this.pendingTimer);
      this.pendingTimer = null;
      if (!this.disposed) {
        await this.runIfReady().catch((error: unknown) => this.logDetachedRunError(error));
      }
    }
    if (this.inFlight) {
      await this.inFlight.catch(() => undefined);
    }
  }

  /**
   * Shutdown. The run in flight is stopped, not waited for: its active stage is cancelled, so its model calls end. A planning
   * run then ends as "cancelled", which saves its plan as rejected and sets the project "stopped". The wait is bounded by
   * `waitMs`; after that the caller carries on, because the checkpoint is already saved and recovery resumes on the next start.
   */
  async abortAndAwait(waitMs = SHUTDOWN_STAGE_WAIT_MS): Promise<void> {
    this.disposed = true;
    if (this.pendingTimer) {
      clearImmediate(this.pendingTimer);
      this.pendingTimer = null;
    }
    const run = this.inFlight;
    if (!run) return;
    // Every step of the run reads this signal, also one between two stages that the stage's own stop does not reach.
    this.runAbort?.abort(new Error("EF is closing."));
    this.stopActiveStage?.();
    await boundedWait(run.catch(() => undefined), waitMs);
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

  /**
   * `pipeline.stop` (S3): ends the run in flight. Its model calls are cancelled and no new one is made; finished stages,
   * feature plans and written tasks stay saved, so Retry carries on from them.
   */
  async stop(waitMs = SHUTDOWN_STAGE_WAIT_MS): Promise<{ readonly stopped: boolean }> {
    if (this.pendingTimer) {
      clearImmediate(this.pendingTimer);
      this.pendingTimer = null;
    }
    const run = this.inFlight;
    if (!run) return { stopped: false };
    this.stopRequested = true;
    this.runAbort?.abort(new Error("Planning was stopped."));
    this.stopActiveStage?.();
    await boundedWait(run.catch(() => undefined), waitMs);
    // A run that did not exit in time is left behind; it can make no more calls, and a new run may start.
    if (this.inFlight === run) this.inFlight = null;
    return { stopped: true };
  }

  async runIfReady(discoveryReadiness?: DiscoveryReadiness): Promise<PipelineRunOutcome | null> {
    if (this.disposed) return null;
    if (this.inFlight) return this.inFlight;
    const active = this.projectRuntime.activeProject();
    if (!active) return null;
    if (active.phase !== "discovering" && active.phase !== "spec_expansion" && active.phase !== "stopped") {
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

  /** P5 "Leave it out": this feature is not planned again. The caller retries planning afterwards. */
  leaveOutFeature(featureId: string): { readonly leftOut: readonly string[] } {
    const runtime = this.projectRuntime.activeProject();
    if (!runtime) throw new Error("Open a project first.");
    const loaded = loadCheckpoint(path.dirname(runtime.stateDbPath), runtime.workItemId);
    const features = (loaded.ok ? (loaded.checkpoint.stages.architecture?.accepted?.nodes ?? []) : []).filter((node) => node.kind === "feature");
    const found = features.find((node) => node.id === featureId);
    if (!found) throw new Error(`There is no feature "${featureId}" in this plan.`);
    const leftOut = [...new Set([...readLeftOutFeatures(runtime.stateDb), featureId])];
    if (features.every((node) => leftOut.includes(node.id))) throw new Error("That is the only feature left, so it cannot be left out.");
    runtime.stateDb.setMeta(META_LEFT_OUT_FEATURES, JSON.stringify(leftOut));
    this.projectRuntime.appendTurn({ role: "assistant", text: `Leaving "${found.title}" out of the plan. The other features are kept.` });
    return { leftOut };
  }

  /** P5 "Change model": the next retry uses another connection the user has set up. Returns its name, or null when there is none. */
  useOtherModel(options: { readonly always?: boolean } = {}): string | null {
    const other = this.otherModelFor("planning");
    if (!other) return null;
    if (options.always === true) this.modelGateway.allowSwitchOnRepeat(true);
    this.modelGateway.useRunRoute(other);
    return routeName(other);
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

  /**
   * `plan.acceptWarnings`: leave a warning-only planning stop (every remaining gap is G4 or G5).
   * Checkpoints stay. Planning is not run again. The phase becomes `plan_preview`, the same step a
   * clean plan reaches before the owner starts the build.
   */
  acceptWarnings(): { readonly accepted: true; readonly status: "plan_preview"; readonly message: string } {
    if (this.disposed) throw new Error("Daemon is stopping.");
    if (this.inFlight) throw new Error("Planning is still running.");
    const runtime = this.projectRuntime.activeProject();
    if (!runtime) throw new Error("No active project is open.");
    if (runtime.phase !== "stopped") throw new Error("Planning is not stopped.");
    const stored = readPersistedPlan(runtime.stateDb);
    if (stored.status !== "rejected" || stored.stage !== "planning") {
      throw new Error("The latest stop is not a planning failure.");
    }
    const gaps = stored.repairGaps ?? [];
    if (!warningsAcceptable(gaps, stored.acceptAllowed)) {
      throw new Error("Accept with warnings is only valid when every remaining gap is G4 or G5.");
    }
    const dir = path.dirname(runtime.stateDbPath);
    const hash = computeDecisionsHash(runtime.stateDb);
    const loaded = loadCheckpoint(dir, runtime.workItemId);
    if (loaded.ok && loaded.checkpoint.decisionsHash === hash) {
      const planning = loaded.checkpoint.stages.planning;
      if (planning) {
        patchStage(dir, { projectId: runtime.projectId, workItemId: runtime.workItemId, decisionsHash: hash }, {
          stage: "planning",
          value: { ...planning, completedAt: planning.completedAt ?? this.now() },
          now: this.now(),
          lastFailedStage: null,
          lastError: null,
        });
      }
    }
    const planId = stored.planId;
    const cost = BigInt(stored.estimatedCostMicroUsd || "0");
    const approval =
      planId !== null && planId.length > 0
        ? new ApprovalGateStore(runtime.stateDb, this.now).prepareForPreview({
            planId,
            planEpoch: 1,
            taskCount: stored.tasks.length,
            estimatedCostMicroUsd: cost,
            ...(stored.planPreview?.preset ? { preset: stored.planPreview.preset } : {}),
          })
        : null;
    const next = {
      ...stored,
      status: "ready" as const,
      stage: "plan_preview",
      updatedAt: this.now(),
    };
    this.savePlanSnapshot(runtime.stateDb, next);
    markPlanChangesUsed(runtime.stateDb, readPlanChanges(runtime.stateDb).map((change) => change.id));
    markPlanChangesUsed(runtime.stateDb, readPlanChanges(runtime.stateDb).map((change) => change.id));
    this.setPhaseSafe("plan_preview");
    this.emit([
      {
        type: "pipeline.stage",
        payload: {
          projectId: runtime.projectId,
          workItemId: runtime.workItemId,
          stage: "planning",
          status: "complete",
        },
      },
      {
        type: "pipeline.stage",
        payload: {
          projectId: runtime.projectId,
          workItemId: runtime.workItemId,
          stage: "plan_preview",
          status: "complete",
        },
      },
      {
        type: "pipeline.plan_preview",
        payload: {
          projectId: runtime.projectId,
          workItemId: runtime.workItemId,
          planId,
          taskCount: stored.tasks.length,
          waitingForExplicitStart: approval?.decision.waitingForExplicitStart ?? true,
        },
      },
    ]);
    return {
      accepted: true,
      status: "plan_preview",
      message: "Accepted with warnings. Review the plan, then start the build when you are ready.",
    };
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
      ...(runtime.phase === "stopped" && stored.status === "rejected" && stored.stage === "planning" && warningsAcceptable(stored.repairGaps ?? [], stored.acceptAllowed)
        ? { acceptWarnings: (stored.repairGaps ?? []).map((gap) => `${gap.rule} · ${gap.featureId}: ${gap.label}`.slice(0, 400)) }
        : {}),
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
      ...(stored.product ? { product: stored.product } : {}),
      ...(stored.reviewNotes ? { reviewNotes: [...stored.reviewNotes] } : {}),
    };
  }

  /**
   * `noWait`: answer from the stored plan rows now. Without it the read waits for any in-flight pipeline run to idle, which a
   * build holds for its whole length; a status read must not stall behind that.
   */
  async getPlanDetails(
    runtime: ActiveProjectRuntime,
    options: { readonly noWait?: boolean } = {},
  ): Promise<{
    readonly plan: PlanSnapshotSection;
    readonly planPreview: PlanPreviewSnapshotSection;
    readonly approval: PersistedApprovalState;
    /** Null until there is a plan to price. */
    readonly forecast: BuildCostForecast | null;
  }> {
    if (options.noWait !== true) await this.waitForIdle();
    const fresh = this.projectRuntime.activeProject() ?? runtime;
    const plan = this.planSnapshotSection(fresh);
    const planPreview = this.planPreviewSnapshotSection(fresh);
    const approval = new ApprovalGateStore(fresh.stateDb, this.now).readState();
    let forecast: BuildCostForecast | null = null;
    if (approval.taskCount > 0) {
      const { buildCostForecast } = await import("./pipeline-orchestrator-execute.js");
      forecast = buildCostForecast(this.modelGateway, approval.taskCount);
    }
    return { plan, planPreview, approval, forecast };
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

  /**
   * A run that throws outside its stage guards (a bug, a read that fails for a new project) must not vanish: it is
   * recorded as a failed pipeline, so the window shows the error with a Retry instead of a stage that never moves.
   */
  surfaceRunFailure(runtime: ActiveProjectRuntime, error: unknown): PipelineRunOutcome {
    const stage = this.projectRuntime.activeProject()?.phase ?? "pipeline";
    if (this.disposed || runtime.stateDb.isClosed()) {
      return {
        status: "rejected",
        stage,
        reason: "daemon_stopped",
        errors: ["Daemon is stopping."],
      };
    }
    return this.failPipeline(runtime.stateDb, runtime.projectId, runtime.workItemId, stage, error);
  }

  /** After a stopped run: the project says "stopped", with what to do next. A run that finished anyway is left alone. */
  private noteStopped(runtime: ActiveProjectRuntime, outcome: PipelineRunOutcome): PipelineRunOutcome {
    if (outcome.status !== "rejected" || runtime.stateDb.isClosed()) return outcome;
    const stored = readPersistedPlan(runtime.stateDb);
    const stage = outcome.stage;
    this.savePlanSnapshot(runtime.stateDb, { ...stored, status: "rejected", stage, error: STOPPED_BY_USER, updatedAt: this.now() });
    this.setPhaseSafe("stopped");
    this.emit([{ type: "pipeline.stage", payload: { projectId: runtime.projectId, workItemId: runtime.workItemId, stage, status: "failed", message: STOPPED_BY_USER } }]);
    return { status: "rejected", stage, reason: "cancelled", errors: [STOPPED_BY_USER] };
  }

  private logDetachedRunError(error: unknown): void {
    this.onLog?.("error", "pipeline.run.unhandled", {
      message: error instanceof Error ? error.message : String(error),
    });
  }

  /** True when the current run still has automatic retries left for this stage/error (suppresses premature stop/card). */
  willAutoRetry(stage: string, error: unknown, reason?: string): boolean {
    if (this.disposed || this.stopRequested || this.autoRetryRemaining <= 0) return false;
    const message = error instanceof Error ? error.message : String(error ?? "");
    if (!isAutoRetryableFailure(stage, message, reason)) return false;
    if (!this.isRepeat(stage, message)) return true;
    return !this.switchedModel && this.otherModelFor(stage) !== null && this.modelGateway.switchOnRepeatAllowed?.() === true;
  }

  private isRepeat(stage: string, message: string): boolean {
    return failureKind(message) !== "transient" && this.lastFailure === failureSignature(stage, message);
  }

  private otherModelFor(stage: string): RouteTarget | null {
    const role = stage === "architecture" ? "architect" : stage === "planning" ? "featurePlanner" : "planner";
    return this.modelGateway.otherConfiguredRoute?.(role) ?? null;
  }

  /** P3: said when automatic retries stop because the same model made the same mistake twice. */
  private noteRepeatedFailure(stage: string): void {
    const other = this.otherModelFor(stage);
    const step = stage.replaceAll("_", " ");
    this.projectRuntime.appendTurn?.({
      role: "assistant",
      text: other
        ? `The same model failed the same way twice at the ${step} step, so I stopped instead of trying the same thing again. ${routeName(other)} is also set up: choose "Change model" to retry with it.`
        : `The same model failed the same way twice at the ${step} step, so I stopped instead of trying the same thing again. No other model is set up: add one in EF Center, then press Retry.`,
    });
  }

  private executePipeline(
    runtime: ActiveProjectRuntime,
    discoveryReadiness?: DiscoveryReadiness,
    resumeOptions?: DevResumeRunOptions,
  ): Promise<PipelineRunOutcome> {
    const token = this.runClaims?.begin(runtime) ?? null;
    const abort = new AbortController();
    this.runAbort = abort;
    this.stopRequested = false;
    const run = runStoppable(abort.signal, async (): Promise<PipelineRunOutcome> => {
      const maxRetries = this.maxAutoRetries;
      let currentResumeOptions = resumeOptions;
      try {
        for (let attempt = 0; ; attempt += 1) {
          const canRetryAgain = attempt < maxRetries;
          this.autoRetryRemaining = canRetryAgain ? maxRetries - attempt : 0;
          if (attempt === 0) {
            this.lastFailure = null;
            this.switchedModel = false;
          }
          let outcome: PipelineRunOutcome;
          try {
            const { executePipeline: runPipeline } = await import("./pipeline-orchestrator-execute.js");
            outcome = await runPipeline(this, runtime, discoveryReadiness, currentResumeOptions);
          } catch (error) {
            outcome = this.surfaceRunFailure(runtime, error);
          }
          const failureText = outcome.status === "rejected" ? (outcome.errors[0] ?? outcome.reason) : "";
          if (outcome.status === "rejected") {
            this.flightRecorder?.writeFailurePacket({
              projectId: runtime.projectId,
              stage: outcome.stage,
              role: outcome.stage,
              errorCode: outcome.reason,
              errorMessage: failureText,
              issues: outcome.errors,
              attempt: attempt + 1,
            });
          }
          const acceptWarningsStop = outcome.status === "rejected" && outcome.acceptAllowed === true;
          if (
            !canRetryAgain ||
            outcome.status !== "rejected" ||
            NON_AUTO_RETRYABLE_REASONS.has(outcome.reason) ||
            acceptWarningsStop ||
            this.disposed ||
            runtime.stateDb.isClosed() ||
            !this.willAutoRetry(outcome.stage, failureText, outcome.reason)
          ) {
            if (outcome.status === "rejected" && !this.disposed && this.isRepeat(outcome.stage, failureText)) this.noteRepeatedFailure(outcome.stage);
            return outcome;
          }
          if (this.isRepeat(outcome.stage, failureText)) {
            const other = this.otherModelFor(outcome.stage)!;
            this.switchedModel = true;
            this.modelGateway.useRunRoute(other);
            this.projectRuntime.appendTurn?.({ role: "assistant", text: `The same model failed the same way twice, so I am switching to ${routeName(other)} for this run, as you allowed.` });
          }
          this.lastFailure = failureSignature(outcome.stage, failureText);
          const retryNumber = attempt + 1;
          // The advice to retry by hand does not apply while it retries by itself.
          const shortReason = failureText.replace(/Click Retry[^.]*\.?/g, "").replace(/\s+/g, " ").trim().slice(0, 160);
          const stageLabel = outcome.stage.replaceAll("_", " ");
          this.onLog?.("warn", "pipeline.stage.auto_retry", {
            projectId: runtime.projectId,
            workItemId: runtime.workItemId,
            stage: outcome.stage,
            attempt: retryNumber,
            maxAutoRetries: maxRetries,
            reason: shortReason,
          });
          this.emit([
            {
              type: "pipeline.stage",
              payload: {
                projectId: runtime.projectId,
                workItemId: runtime.workItemId,
                stage: outcome.stage,
                status: "retrying",
                attempt: retryNumber,
                maxAttempts: maxRetries,
                message: `The ${stageLabel} step failed. Retrying automatically (${String(retryNumber)}/${String(maxRetries)}) from where it left off; finished work is kept. Reason: ${shortReason}`,
              },
            },
          ]);
          // On a second architecture auto-retry, generate fresh instead of repeating a failing draft repair.
          if (outcome.stage === "architecture" && retryNumber >= 2) {
            currentResumeOptions = { ...currentResumeOptions, useArchitectureDraftRepair: false };
          }
        }
      } finally {
        this.autoRetryRemaining = 0;
        this.lastFailure = null;
        this.modelGateway.useRunRoute?.(null);
      }
    }).then((outcome) => (abort.signal.aborted && !this.disposed ? this.noteStopped(runtime, outcome) : outcome));
    if (!this.runClaims) return run;
    return run.then(
      (outcome) => {
        // A daemon that is stopping leaves the claim open so the next start resumes the run.
        if (this.disposed) this.keepClaim(token);
        else this.runClaims?.end(token, outcome.status === "rejected" ? "failed" : "complete");
        return outcome;
      },
      (error: unknown) => {
        if (this.disposed) this.keepClaim(token);
        else this.runClaims?.end(token, "failed");
        throw error;
      },
    );
  }

  private keepClaim(token: string | null): void {
    try {
      this.runClaims?.keep?.(token);
    } catch {
      // The run ended after the wait for it: the project is closed already and the claim stays as it was.
    }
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
    // A call cancelled by Stop is not a failure to show or retry.
    if (this.stopRequested) return { status: "rejected", stage, reason: "cancelled", errors: [STOPPED_BY_USER] };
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
    readonly answers: ReturnType<typeof answerMarks>;
    readonly checkpoint: DevPipelineCheckpoint | null;
    readonly reuseSpec: boolean;
    readonly reuseResearch: boolean;
    readonly reuseArchitecture: boolean;
    readonly useDraftRepair: boolean;
    readonly bundleText: string;
  } {
    const dir = path.dirname(runtime.stateDbPath);
    const hash = computeDecisionsHash(runtime.stateDb);
    const resetFrom = resume?.resetFromStage === true ? resume.fromStage : undefined;
    if (resetFrom) clearCheckpoint(dir, runtime.workItemId, resetFrom);
    const loaded = loadCheckpoint(dir, runtime.workItemId);
    let checkpoint = loaded.ok ? loaded.checkpoint : null;
    const answers = readSettledAnswers(runtime.stateDb);
    if (checkpoint && checkpoint.decisionsHash !== hash) {
      const old = checkpoint;
      const features = Object.keys(old.stages.planning?.completedFeatures ?? {}).length;
      const change = lookOnlyChange(old, answers);
      checkpoint = swapCheckpointForAnswers(dir, runtime.workItemId, old, hash);
      const restored = checkpoint !== null;
      if (!restored) {
        if (change) {
          saveAtomic(dir, applyLookChange(old, change, hash, answers));
          const saved = loadCheckpoint(dir, runtime.workItemId);
          checkpoint = saved.ok ? saved.checkpoint : null;
        } else {
          checkpoint = carryFeaturePlans(dir, old, { decisionsHash: hash, answers: answerMarks(answers) });
        }
        if (old.stages.spec_expansion) {
          this.projectRuntime.appendTurn?.({ role: "assistant", text: replanNotice({ change, features, spentMicroUsd: spentSoFarMicroUsd(this.modelGateway) }) });
        }
      }
      this.onLog?.("info", "pipeline.answers_changed", { projectId: runtime.projectId, earlierWorkRestored: restored, redoneFeatures: change?.redo.length ?? features });
    }
    // Automatic runs and plain Retry pass no resume options. They must still reuse stages whose
    // decisions hash matches, otherwise every app restart re-spends the spec/research/architecture calls.
    const use = resume === undefined ? true : resume.useCheckpoints === true;
    return {
      enabled: true,
      dir,
      hash,
      answers: answerMarks(answers),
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
    patchStage(dev.dir, { projectId: runtime.projectId, workItemId: runtime.workItemId, decisionsHash: dev.hash, answers: dev.answers }, {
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
    patchStage(dev.dir, { projectId: runtime.projectId, workItemId: runtime.workItemId, decisionsHash: dev.hash, answers: dev.answers }, {
      stage: "planning",
      featureId,
      feature,
      now: this.now(),
    });
  }

  dropDevFeature(dev: ReturnType<PipelineOrchestrator["prepareDevResume"]>, featureId: string): void {
    if (!dev.enabled || dev.dir.length === 0) return;
    const runtime = this.projectRuntime.activeProject();
    if (!runtime) return;
    patchStage(dev.dir, { projectId: runtime.projectId, workItemId: runtime.workItemId, decisionsHash: dev.hash, answers: dev.answers }, {
      stage: "planning",
      featureId,
      removeFeature: true,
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
    patchStage(dev.dir, { projectId: runtime.projectId, workItemId: runtime.workItemId, decisionsHash: dev.hash, answers: dev.answers }, {
      stage: stage === "research" || stage === "architecture" || stage === "planning" || stage === "spec_expansion" ? stage : "planning",
      lastFailedStage: stage,
      lastError: message,
      now: this.now(),
    });
  }

  emit(events: readonly PipelineBusEvent[]): void {
    if (this.disposed || !this.onEvents || events.length === 0) return;
    const stamped = events.map((event) => this.stampStageElapsed(event));
    for (const event of stamped) this.logStageEvent(event);
    this.onEvents(stamped);
  }

  /**
   * Writes one line per stage start, completion or failure to harnessd.jsonl, so a stalled run can be diagnosed after
   * the fact. Only the stage, project, duration and error code go in: never an error message, which can carry text
   * from a provider or a file.
   */
  private logStageEvent(event: PipelineBusEvent): void {
    if (event.type !== "pipeline.stage") return;
    const { projectId, stage, status, elapsedMs } = event.payload;
    if (typeof stage !== "string" || typeof status !== "string") return;
    if (status !== "started" && status !== "complete" && status !== "failed") return;
    const errorCode =
      status === "failed"
        ? typeof event.payload.errorCode === "string"
          ? event.payload.errorCode
          : "pipeline_stage_failed"
        : undefined;
    this.onLog?.(status === "failed" ? "error" : "info", `pipeline.stage.${status}`, {
      projectId: typeof projectId === "string" ? projectId : null,
      stage,
      ...(typeof elapsedMs === "number" ? { durationMs: elapsedMs } : {}),
      ...(errorCode !== undefined ? { errorCode } : {}),
    });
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
