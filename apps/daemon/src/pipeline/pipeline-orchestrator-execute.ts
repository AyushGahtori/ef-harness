/** PipelineOrchestrator: the stage-by-stage pipeline run. */

import type { DiscoveryReadiness } from "@ef-harness/shared-contracts";
import { repoProfile } from "@ef-harness/brownfield";
import { existingRepoInputs } from "../brownfield/repo-profile-inputs.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { ApprovalGateStore } from "./approval-gate.js";
import {
  ArchitectureStage,
  type ArchitectureStageAccepted,
  type ArchitectureStageFailed,
  type ArchitectureStageReopen,
} from "./architecture-stage.js";
import { adaptiveLeafTaskBudget, PlanningStage } from "./planning-stage.js";
import { ResearchStage } from "./research-stage.js";
import { SpecExpansionStage, type SpecExpansionResult } from "./spec-expansion-stage.js";
import type {
  DevResumeRunOptions,
  PersistedPlanSnapshot,
  PipelineOrchestrator,
  PipelineRunOutcome,
} from "./pipeline-orchestrator.js";
import {
  buildArchitectureRequirements,
  buildPlanningInputs,
  readNegativeConstraints,
  toProjectKind,
} from "./pipeline-planning-inputs.js";
import {
  emptyPlanSnapshot,
  estimateCostMicroUsd,
  toPersistedPlanSnapshot,
} from "./pipeline-plan-snapshot.js";
import {
  buildArchReopenQuestionCard,
  resolveArchReopenTarget,
  summarizeIssueMessage,
} from "./pipeline-orchestrator-reopen.js";

export async function executePipeline(
  self: PipelineOrchestrator,
  runtime: ActiveProjectRuntime,
  discoveryReadiness?: DiscoveryReadiness,
  resumeOptions?: DevResumeRunOptions,
): Promise<PipelineRunOutcome> {
  const stateDb = runtime.stateDb;
  if (self.disposed || stateDb.isClosed()) {
    return {
      status: "rejected",
      stage: "spec_expansion",
      reason: "daemon_stopped",
      errors: ["Daemon is stopping."],
    };
  }

  const workItemId = runtime.workItemId;
  const projectId = runtime.projectId;
  const startedAt = self.now();
  const dev = self.prepareDevResume(runtime, resumeOptions);

  self.savePlanSnapshot(stateDb, {
    ...emptyPlanSnapshot(),
    status: "running",
    workItemId,
    stage: "spec_expansion",
    updatedAt: startedAt,
  });

  self.emit([
    {
      type: "pipeline.stage",
      payload: { projectId, workItemId, stage: "discovery", status: "complete" },
    },
  ]);
  self.setPhaseSafe("spec_expansion");
  self.onLog?.("info", "pipeline.stage.start", { projectId, workItemId, stage: "spec_expansion" });
  self.emit([
    {
      type: "pipeline.stage",
      payload: { projectId, workItemId, stage: "spec_expansion", status: "started" },
    },
  ]);

  const specStage = new SpecExpansionStage({
    disableZ3Wasm: self.disableZ3Wasm,
    ...(self.specExpanderModel ? { model: self.specExpanderModel } : {}),
    ...(self.onActivity ? { onActivity: self.onActivity } : {}),
    modelGateway: self.modelGateway,
    now: self.now,
  });

  let specResult: SpecExpansionResult;
  if (dev.reuseSpec && dev.checkpoint?.stages.spec_expansion) {
    specResult = {
      status: "complete",
      expandedSpec: dev.checkpoint.stages.spec_expansion.expandedSpec,
      matrices: [],
      readiness: { knownSettled: 0, openMustAsk: 0 },
    } as unknown as SpecExpansionResult;
    self.emit([
      {
        type: "pipeline.stage",
        payload: {
          projectId,
          workItemId,
          stage: "spec_expansion",
          status: "complete",
          resumedFromCheckpoint: true,
          elapsedMs: 0,
        },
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
      self.noteDevFailure(dev, "spec_expansion", error);
      return self.failPipeline(stateDb, projectId, workItemId, "spec_expansion", error);
    }
  }

  if (self.disposed || stateDb.isClosed()) {
    return {
      status: "rejected",
      stage: "spec_expansion",
      reason: "daemon_stopped",
      errors: ["Daemon stopped during spec expansion."],
    };
  }

  if (specResult.status === "reopen_discovery") {
    return self.reopenDiscovery(
      runtime,
      "spec_expansion",
      specResult.criterionId,
      specResult.reason,
      specResult.questionCard,
    );
  }

  const specElapsedMs = Math.max(0, self.now() - startedAt);
  self.onLog?.("info", "pipeline.stage.complete", {
    projectId,
    workItemId,
    stage: "spec_expansion",
    elapsedMs: specElapsedMs,
    requirements: specResult.expandedSpec.requirements.length,
  });
  if (!dev.reuseSpec) {
    self.noteDevStage(dev, "spec_expansion", {
      completedAt: self.now(),
      expandedSpec: specResult.expandedSpec,
    });
  }
  self.emit([
    {
      type: "pipeline.stage",
      payload: {
        projectId,
        workItemId,
        stage: "spec_expansion",
        status: "complete",
        elapsedMs: specElapsedMs,
      },
    },
  ]);
  self.setPhaseSafe("research");
  const researchStartedAt = self.now();
  self.onLog?.("info", "pipeline.stage.start", { projectId, workItemId, stage: "research" });
  self.emit([
    {
      type: "pipeline.stage",
      payload: { projectId, workItemId, stage: "research", status: "started" },
    },
  ]);

  const researchStage = new ResearchStage({
    ...(self.researchFetcher ? { fetcher: self.researchFetcher } : {}),
    ...(self.researchModel ? { model: self.researchModel } : {}),
    ...(self.onActivity ? { onActivity: self.onActivity } : {}),
    modelGateway: self.modelGateway,
    network: self.researchNetwork,
    now: self.now,
  });

  let researchCitations: readonly {
    readonly id: string;
    readonly title: string;
    readonly text: string;
  }[] = [];
  if (dev.reuseResearch && dev.checkpoint?.stages.research) {
    researchCitations = dev.checkpoint.stages.research.citations;
    self.emit([
      {
        type: "pipeline.stage",
        payload: {
          projectId,
          workItemId,
          stage: "research",
          status: "complete",
          resumedFromCheckpoint: true,
          elapsedMs: 0,
        },
      },
    ]);
  } else
    try {
      const researchResult = await researchStage.run({
        stateDb,
        workItemId,
        projectId,
        expandedSpec: specResult.expandedSpec,
        network: self.researchNetwork,
      });
      if (researchResult.status === "complete") {
        researchCitations = researchResult.citations.map((citation) => ({
          id: citation.nodeId,
          title: citation.topicId,
          text: `${citation.claim} (quote: "${citation.exactQuote}")`,
        }));
      }
      const researchElapsedMs = Math.max(0, self.now() - researchStartedAt);
      self.onLog?.("info", "pipeline.stage.complete", {
        projectId,
        workItemId,
        stage: "research",
        elapsedMs: researchElapsedMs,
        citations: researchCitations.length,
      });
      if (!dev.reuseResearch) {
        self.noteDevStage(dev, "research", {
          completedAt: self.now(),
          citations: researchCitations,
        });
      }
      self.emit([
        {
          type: "pipeline.stage",
          payload: {
            projectId,
            workItemId,
            stage: "research",
            status: "complete",
            elapsedMs: researchElapsedMs,
          },
        },
      ]);
    } catch (error) {
      self.onLog?.("warn", "pipeline.stage.failed", {
        projectId,
        workItemId,
        stage: "research",
        message: error instanceof Error ? error.message : String(error),
        failurePacketPath: self.writeStageFailure(projectId, "research", error),
      });
      researchCitations = [];
    }

  if (self.disposed || stateDb.isClosed()) {
    return {
      status: "rejected",
      stage: "research",
      reason: "daemon_stopped",
      errors: ["Daemon stopped during research."],
    };
  }

  self.setPhaseSafe("architecture");
  const architectureStartedAt = self.now();
  self.onLog?.("info", "pipeline.stage.start", { projectId, workItemId, stage: "architecture" });
  self.emit([
    {
      type: "pipeline.stage",
      payload: { projectId, workItemId, stage: "architecture", status: "started" },
    },
  ]);

  const canvasSession = self.canvasSessionFor(runtime);
  const projectKind = toProjectKind(specResult.expandedSpec.profile);
  // One stored profile tells architecture and planning whether the folder already held code.
  const existingRepo = existingRepoInputs(repoProfile.readRepoProfile(stateDb));
  const archStage = new ArchitectureStage({
    stateDb,
    canvasSession,
    modelGateway: self.modelGateway,
    ...(self.architectModel ? { model: self.architectModel } : {}),
    ...(self.onActivity ? { onActivity: self.onActivity } : {}),
    ...(self.onLog ? { onLog: self.onLog } : {}),
    ...(self.flightRecorder ? { flightRecorder: self.flightRecorder } : {}),
    now: self.now,
  });

  let archResult: ArchitectureStageAccepted | ArchitectureStageReopen | ArchitectureStageFailed;
  const cachedArchitecture = dev.checkpoint?.stages.architecture;
  if (
    dev.reuseArchitecture &&
    cachedArchitecture?.accepted &&
    stateDb.getMeta("skeleton_locked") === "true"
  ) {
    archResult = cachedArchitecture.accepted;
    self.emit([
      {
        type: "pipeline.stage",
        payload: {
          projectId,
          workItemId,
          stage: "architecture",
          status: "complete",
          resumedFromCheckpoint: true,
          elapsedMs: 0,
        },
      },
    ]);
  } else
    try {
      const negativeConstraints = readNegativeConstraints(stateDb).filter(
        (item) => item === "no_payments" || item === "no_paid_services",
      );
      const userBrief = self.projectRuntime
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
        revisionId: `arch-${workItemId}-${String(self.now())}`,
        ...(existingRepo
          ? {
              mode: existingRepo.mode,
              observedSubsystems: existingRepo.observedSubsystems,
              authorizedRewrites: existingRepo.authorizedRewrites,
            }
          : {}),
        decisions: [
          ...(userBrief.trim().length > 0 &&
          !mappedDecisions.some((item) => item.id === "D-user-product-brief")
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
              ...(cachedArchitecture.lastViolations
                ? { initialViolations: cachedArchitecture.lastViolations }
                : {}),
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
      return self.failPipeline(stateDb, projectId, workItemId, "architecture", error);
    }

  if (self.disposed || stateDb.isClosed()) {
    return {
      status: "rejected",
      stage: "architecture",
      reason: "daemon_stopped",
      errors: ["Daemon stopped during architecture synthesis."],
    };
  }

  if (archResult.status === "failed") {
    self.noteDevStage(dev, "architecture", {
      ...(archResult.lastDraftRaw ? { lastDraftRaw: archResult.lastDraftRaw } : {}),
      lastViolations: archResult.violations,
    });
    self.noteDevFailure(dev, "architecture", archResult.message);
    return self.failPipeline(stateDb, projectId, workItemId, "architecture", archResult.message);
  }

  if (archResult.status === "reopen_discovery") {
    const target = resolveArchReopenTarget(runtime, archResult, specResult.expandedSpec);
    if (target.kind === "internal_failure") {
      return self.failPipeline(stateDb, projectId, workItemId, "architecture", target.message);
    }
    const reason = summarizeIssueMessage(
      archResult.issues[0]?.message ??
        `Architecture check reopened discovery (${archResult.reason}).`,
    );
    const card = buildArchReopenQuestionCard(
      target.decisionId,
      target.criterionId,
      reason,
      self.now(),
    );
    return self.reopenDiscovery(
      runtime,
      "architecture",
      target.criterionId,
      reason,
      card,
      target.decisionId,
    );
  }

  const negativeConstraints = readNegativeConstraints(stateDb);
  const planningInputs = buildPlanningInputs(
    specResult.expandedSpec,
    archResult,
    negativeConstraints,
  );
  const architectureElapsedMs = Math.max(0, self.now() - architectureStartedAt);
  self.onLog?.("info", "pipeline.stage.complete", {
    projectId,
    workItemId,
    stage: "architecture",
    elapsedMs: architectureElapsedMs,
    requirements: planningInputs.requirements.length,
    features: planningInputs.features.length,
  });
  if (!dev.reuseArchitecture && archResult.status === "accepted") {
    self.noteDevStage(dev, "architecture", { completedAt: self.now(), accepted: archResult });
  }
  self.emit([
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
  self.setPhaseSafe("planning");
  const planningStartedAt = self.now();
  self.onLog?.("info", "pipeline.stage.start", { projectId, workItemId, stage: "planning" });
  self.emit([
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
    modelGateway: self.modelGateway,
    ...(self.onLog ? { onLog: self.onLog } : {}),
    ...(self.flightRecorder ? { flightRecorder: self.flightRecorder } : {}),
    ...(self.onActivity ? { onActivity: self.onActivity } : {}),
    ...(self.planningFeatureModel ? { featureModel: self.planningFeatureModel } : {}),
    ...(self.maxLeafTasksPerFeature !== undefined
      ? { maxLeafTasksPerFeature: self.maxLeafTasksPerFeature }
      : {}),
    maxLeafTasksTotal: self.maxLeafTasksTotal ?? adaptiveLeafBudget,
    ...(self.planningDeadlineMs !== undefined
      ? { planningDeadlineMs: self.planningDeadlineMs }
      : {}),
    now: self.now,
  });

  let planResult: Awaited<ReturnType<PlanningStage["run"]>>;
  try {
    planResult = await planningStage.run({
      projectId,
      workItemId,
      projectKind,
      ...(existingRepo ? { existingRepo: { names: existingRepo.brownfieldNames } } : {}),
      architecture: archResult.lockedSkeleton,
      features: planningInputs.features,
      requirements: planningInputs.requirements,
      contracts: planningInputs.contracts,
      entities: planningInputs.entities,
      stackOverview: `${runtime.title} (${projectKind})`,
      universalRules: [
        ...specResult.expandedSpec.rules
          .filter(
            (rule) =>
              !/=>\s*(?:not_applicable|open_[a-z_]+)\b/i.test(rule.text) &&
              !rule.id.includes(":not_applicable"),
          )
          .map((rule) => `${rule.id}: ${rule.text}`),
        ...archResult.nodes
          .filter((node) => node.kind === "rule" && node.status === "active")
          .map((node) => `${node.id}: ${node.text}`),
      ],
      ...(dev.checkpoint?.stages.planning
        ? { cachedPlanning: dev.checkpoint.stages.planning }
        : {}),
      onFeatureCompleted: (featureId, data) => {
        self.noteDevFeature(dev, featureId, data);
      },
    });
  } catch (error) {
    return self.failPipeline(stateDb, projectId, workItemId, "planning", error);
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
      updatedAt: self.now(),
    };
    const failurePacketPath = self.writeStageFailure(projectId, "planning", planResult.message);
    self.savePlanSnapshot(stateDb, { ...snapshot, failurePacketPath });
    self.onLog?.("error", "pipeline.stage.failed", {
      projectId,
      workItemId,
      stage: "planning",
      reason: planResult.reason,
      message: planResult.message,
      errors: planResult.errors.slice(0, 5),
      failurePacketPath,
      elapsedMs: Math.max(0, self.now() - planningStartedAt),
    });
    self.setPhaseSafe("discovering");
    self.emit([
      {
        type: "pipeline.stage",
        payload: {
          projectId,
          workItemId,
          stage: "planning",
          status: "failed",
          elapsedMs: Math.max(0, self.now() - planningStartedAt),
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

  const planSummary = toPersistedPlanSnapshot(planResult, workItemId, projectKind, self.now());
  const estimatedCostMicroUsd = estimateCostMicroUsd(planResult);
  const approval = new ApprovalGateStore(stateDb, self.now).prepareForPreview({
    planId: planResult.masterPlan.planId,
    planEpoch: 1,
    taskCount: planResult.compiledTasks.length,
    estimatedCostMicroUsd,
    preset: planResult.planPreview.preset,
  });

  self.noteDevStage(dev, "planning", {
    ...(dev.checkpoint?.stages.planning ?? {}),
    completedAt: self.now(),
  });
  self.savePlanSnapshot(stateDb, planSummary);
  self.onLog?.("info", "pipeline.stage.complete", {
    projectId,
    workItemId,
    stage: "planning",
    elapsedMs: Math.max(0, self.now() - planningStartedAt),
    features: planResult.masterPlan.features.length,
    tasks: planResult.compiledTasks.length,
  });
  self.setPhaseSafe("plan_preview");
  if (approval.decision.waitingForExplicitStart) {
    const promptText =
      `All plan, architecture, and task files are ready (${String(planResult.compiledTasks.length)} tasks across ${String(planResult.planPreview.peakWorkers ?? 1)} max workers). ` +
      `Coding will not start until you grant permission — review the plan in Spec / Plan and click "Approve & Start Build" (or "Start build").`;
    const turns = self.projectRuntime.listTurns();
    const lastAssistant = [...turns].reverse().find((t) => t.role === "assistant");
    if (!lastAssistant || lastAssistant.text !== promptText) {
      self.projectRuntime.appendTurn({ role: "assistant", text: promptText });
    }
  }
  self.emit([
    {
      type: "pipeline.stage",
      payload: {
        projectId,
        workItemId,
        stage: "planning",
        status: "complete",
        elapsedMs: Math.max(0, self.now() - planningStartedAt),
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
