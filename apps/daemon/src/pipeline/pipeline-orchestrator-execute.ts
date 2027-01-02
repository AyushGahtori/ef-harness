import path from "node:path";
import { CLI_COMMAND_CATALOG, claudeBillsPerToken } from "../connections/cli-command-catalog.js";
import type { ModelGateway } from "../models/model-gateway.js";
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
import { addReviewLaterItems, makeProductPlan, readProductPlan, retireMatrixRecords, settleProductPlan } from "./product-plan-stage.js";
import { architectProductLines, consistencyPlanOf, findInconsistencies, fitOwnerWords, NEWEST_CHANGE } from "@ef-harness/planner";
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
  existingFeaturesNote,
  hasScreens,
  sharedRuleLines, workerRuleLines,
  readLeftOutFeatures,
  readNegativeConstraints,
  toProjectKind,
  withoutFeatures,
} from "./pipeline-planning-inputs.js";
import {
  META_PIPELINE_THREAD,
  emptyPlanSnapshot,
  estimateCostMicroUsd,
  noteShownPlan,
  productText,
  toPersistedPlanSnapshot,
} from "./pipeline-plan-snapshot.js";
import { markPlanChangesUsed, planChangeStates, readPlanChanges } from "../chat/plan-revision.js";
import { isPlanOnly, planFinishedText } from "../discovery/plan-only.js";
import { writtenInAnotherLanguage } from "../discovery/discovery-catalog.js";
import { priceCall } from "../models/model-catalog.js";
import {
  buildArchReopenQuestionCard,
  resolveArchReopenTarget,
} from "./pipeline-orchestrator-reopen.js";
import { StageStalledError, StageWatchdog, type StageWatchdogOptions } from "./stage-watchdog.js";
import { gapsFromPlanResult, joinRepairLabels, readPlanningSpend, repairPlanning, type RepairGap } from "./planning-repair.js";
import { buildRepairHooks, leftGapsPayload, repairSpendReader } from "./planning-repair-hooks.js";
import { frameworkFromStack, incompleteMessage, readCapabilities, readFeatureRoutes } from "./planning-plan-gate.js";
import type { FeaturePlanDocument } from "@ef-harness/planner";
import { flushCheckpointWrites, type DevCompletedFeature } from "../resume/checkpoint-store.js";
import { activityText, type PipelineActivity } from "./pipeline-activity.js";
import { isTaskInstruction } from "@ef-harness/discovery";
import { RUNTIME_LIMITS } from "../config/runtime-limits.js";
import { draftFiles } from "./draft-files.js";
import { settledAccess } from "./settled-access.js";
import { runReviewedArchitecture } from "./architecture-review.js";
import { reviewBeforeTexts, reviewTasks } from "./task-review.js";
import { readPlanReview, reviewNotes } from "./plan-walk.js";

export interface BriefTurnSource {
  readonly projectUserTurns: () => readonly { readonly text: string }[];
  readonly threadTurns: (threadId: string) => readonly { readonly author: string; readonly text: string }[];
}

/**
 * The product brief the spec stage reads: the developer's own words from the triggering chat thread only, minus task
 * instructions ("run the tests" is not a product brief). A null thread keeps the older all-user-turns behaviour.
 */
export function pipelineUserBrief(source: BriefTurnSource, threadId: string | null, newestChange = "", limit = 4_000): string {
  const texts =
    threadId === null
      ? source.projectUserTurns().map((turn) => turn.text)
      : source
          .threadTurns(threadId)
          .filter((turn) => turn.author === "developer")
          .map((turn) => turn.text);
  // Each message once, where it was said last; the newest change is marked.
  const said = texts.filter((text) => !isTaskInstruction(text)).map((text) => text.trim());
  const once = said.filter((text, index) => text !== "" && said.lastIndexOf(text) === index);
  const change = newestChange.trim();
  const newest = change === "" ? -1 : once.findLastIndex((text) => text.includes(change));
  return fitOwnerWords(once.map((text, index) => (index === newest ? `${NEWEST_CHANGE}${text}` : text)).join("\n"), limit).text;
}

/** Longest a stalled planning run is given to exit after cancel, before its retry starts. */
const ABANDONED_RUN_WAIT_MS = 5000;

/** Resolves when the abandoned run settles, or after ABANDONED_RUN_WAIT_MS, whichever comes first. Never rejects. */
async function waitForAbandonedRun(abandoned: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ABANDONED_RUN_WAIT_MS);
  });
  await Promise.race([abandoned.then(() => undefined, () => undefined), timeout]);
  if (timer !== undefined) clearTimeout(timer);
}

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
  // Live "what the model is doing" lines. Each one marks a real step; nothing is emitted on a timer.
  const activity = (step: PipelineActivity): void => {
    self.emit([{ type: "pipeline.activity", payload: { projectId, workItemId, ...step, text: activityText(step.text) } }]);
  };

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

  // A stage that runs again makes the drafts after it stale; a reused stage keeps them.
  if (!dev.reuseSpec) draftFiles(runtime.workspaceDir).reset("spec");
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
      activity({ stage: "spec_expansion", kind: "step", status: "started", text: "Expanding the product spec" });
      // A silent spec stage fails visibly after `stageStallMs` (same guard as architecture), instead of hanging the run.
      const specWatch = new StageWatchdog({ stage: "spec_expansion", stallMs: self.stageStallMs, ...stageLimitHooks(self, projectId, workItemId, "spec_expansion") });
      specWatch.follow((listener) => self.modelGateway.onCallProgress?.(listener) ?? (() => undefined));
      specResult = await specWatch.guard(
        specStage.run({
          stateDb,
          workItemId,
          projectId,
          title: runtime.title,
          ...(discoveryReadiness ? { discoveryReadiness } : {}),
        }),
      );
    } catch (error) {
      self.noteDevFailure(dev, "spec_expansion", error);
      return self.failPipeline(stateDb, projectId, workItemId, "spec_expansion", error);
    }
  }

  if (self.stopRequested) return { status: "rejected", stage: "spec_expansion", reason: "cancelled", errors: ["cancelled"] };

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

  const said = (limit?: number): string =>
    pipelineUserBrief(
      {
        projectUserTurns: () => self.projectRuntime.listTurns().filter((turn) => turn.role === "user"),
        threadTurns: (threadId) => runtime.discovery.repo.listTurns({ threadId }),
      },
      runtime.stateDb.getMeta(META_PIPELINE_THREAD) ?? null,
      readPlanChanges(stateDb).at(-1)?.text,
      limit,
    );
  const userBrief = said();
  // A saved architecture that is used again was designed from the saved plan (or from none): nothing new is made then.
  const architectureKept = dev.reuseArchitecture && dev.checkpoint?.stages.architecture?.accepted && stateDb.getMeta("skeleton_locked") === "true";
  let productRecord = readProductPlan(stateDb);
  // The product plan reads the whole conversation; it does its own cutting, oldest first.
  const productInput = {
    stateDb,
    expandedSpec: specResult.expandedSpec,
    ownerWords: said(Number.MAX_SAFE_INTEGER),
    changes: readPlanChanges(stateDb),
    exclusions: readNegativeConstraints(stateDb),
  };
  if (architectureKept) {
    // Without a model this only brings back the plan these answers had before, if it was another one since.
    productRecord = await makeProductPlan({ ...productInput, modelGateway: undefined });
  } else {
    const planStop = new AbortController();
    self.stopActiveStage = () => planStop.abort();
    try {
      const planWatchdog = new StageWatchdog({ stage: "spec_expansion", stallMs: self.stageStallMs, ...stageLimitHooks(self, projectId, workItemId, "spec_expansion") });
      planWatchdog.follow((listener) => self.modelGateway.onCallProgress?.(listener) ?? (() => undefined));
      productRecord = await planWatchdog.guard(
        makeProductPlan({
          ...productInput,
          modelGateway: self.modelGateway,
          signal: planStop.signal,
          network: self.researchNetwork,
          ...(self.onLog ? { onLog: self.onLog } : {}),
          onNote: (text) => {
            if (!self.stopRequested) activity({ stage: "spec_expansion", kind: "step", status: "done", text });
          },
        }),
      );
    } catch (error) {
      if (self.stopRequested) return { status: "rejected", stage: "spec_expansion", reason: "cancelled", errors: ["cancelled"] };
      if (planStop.signal.aborted) return { status: "rejected", stage: "spec_expansion", reason: "daemon_stopped", errors: ["Daemon stopped during spec expansion."] };
      self.noteDevFailure(dev, "spec_expansion", error);
      return self.failPipeline(stateDb, projectId, workItemId, "spec_expansion", error);
    }
    if (self.stopRequested) return { status: "rejected", stage: "spec_expansion", reason: "cancelled", errors: ["cancelled"] };
    if (self.disposed || stateDb.isClosed()) {
      return { status: "rejected", stage: "spec_expansion", reason: "daemon_stopped", errors: ["Daemon stopped during spec expansion."] };
    }
  }
  if (productRecord) retireMatrixRecords(stateDb);
  const expanded = { ...specResult.expandedSpec };
  delete expanded.productPlan;
  specResult = { ...specResult, expandedSpec: { ...expanded, ...(productRecord ? { productPlan: productRecord.plan } : {}) } };
  const specElapsedMs = Math.max(0, self.now() - startedAt);
  if (!dev.reuseSpec) activity({ stage: "spec_expansion", kind: "step", status: "done", text: "Finished expanding the product spec" });
  self.onLog?.("info", "pipeline.stage.complete", {
    projectId,
    workItemId,
    stage: "spec_expansion",
    elapsedMs: specElapsedMs,
    requirements: specResult.expandedSpec.requirements.length,
  });
  draftFiles(runtime.workspaceDir).specification(specResult.expandedSpec);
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
      activity({ stage: "research", kind: "step", status: "started", text: "Researching the topics in the spec" });
      const researchWatch = new StageWatchdog({ stage: "research", stallMs: self.stageStallMs, ...stageLimitHooks(self, projectId, workItemId, "research") });
      researchWatch.follow((listener) => self.modelGateway.onCallProgress?.(listener) ?? (() => undefined));
      const researchResult = await researchWatch.guard(
        researchStage.run({
          stateDb,
          workItemId,
          projectId,
          expandedSpec: specResult.expandedSpec,
          network: self.researchNetwork,
        }),
      );
      if (researchResult.status === "complete") {
        researchCitations = researchResult.citations.map((citation) => ({
          id: citation.nodeId,
          title: citation.topicId,
          text: `${citation.claim} (quote: "${citation.exactQuote}")`,
        }));
      }
      const researchElapsedMs = Math.max(0, self.now() - researchStartedAt);
      activity({ stage: "research", kind: "step", status: "done", text: `Finished research with ${String(researchCitations.length)} sources` });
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
      // A research stage that went silent is a hang, not a missing source: it fails the run visibly with Retry.
      if (error instanceof StageStalledError) {
        self.noteDevFailure(dev, "research", error);
        return self.failPipeline(stateDb, projectId, workItemId, "research", error);
      }
      self.onLog?.("warn", "pipeline.stage.failed", {
        projectId,
        workItemId,
        stage: "research",
        message: error instanceof Error ? error.message : String(error),
        failurePacketPath: self.writeStageFailure(projectId, "research", error),
      });
      researchCitations = [];
      // Close the stage, or it stays "running" on screen for the rest of the run.
      self.emit([
        {
          type: "pipeline.stage",
          payload: { projectId, workItemId, stage: "research", status: "failed", message: "Planning continues without research." },
        },
      ]);
    }

  if (self.disposed || stateDb.isClosed()) {
    return {
      status: "rejected",
      stage: "research",
      reason: "daemon_stopped",
      errors: ["Daemon stopped during research."],
    };
  }

  if (self.stopRequested) return { status: "rejected", stage: "research", reason: "cancelled", errors: ["cancelled"] };

  self.setPhaseSafe("architecture");
  if (!dev.reuseArchitecture) draftFiles(runtime.workspaceDir).reset("architecture");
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
  // Every model activity event and checkpoint is progress; a silent stage fails visibly after `stageStallMs`.
  const archWatch = new StageWatchdog({ stage: "architecture", stallMs: self.stageStallMs, ...stageLimitHooks(self, projectId, workItemId, "architecture") });
  // Any model call the gateway makes is progress, whichever hook the stage uses: only a really silent stage is stalled.
  archWatch.follow((listener) => self.modelGateway.onCallProgress?.(listener) ?? (() => undefined));
  const archStage = new ArchitectureStage({
    stateDb,
    canvasSession,
    modelGateway: self.modelGateway,
    // PlanningStage authors the full design documents (authorDesignDocs: true) once the plan is settled;
    // skipping the earlier per-section narrative-writer pass avoids 6–10 redundant LLM calls per project.
    skipNarrativeDocs: true,
    ...(self.architectModel ? { model: self.architectModel } : {}),
    onActivity: (event, opts) => {
      archWatch.touch();
      self.onActivity?.(event, opts);
    },
    onPipelineActivity: (step) => {
      archWatch.touch();
      activity(step);
    },
    ...(self.onLog ? { onLog: self.onLog } : {}),
    ...(self.flightRecorder ? { flightRecorder: self.flightRecorder } : {}),
    now: self.now,
  });

  let archResult: ArchitectureStageAccepted | ArchitectureStageReopen | ArchitectureStageFailed;
  const cachedArchitecture = dev.checkpoint?.stages.architecture;
  // True when the saved architecture is reused: nothing was published in this run, so no publish event is sent.
  let architectureReused = false;
  if (
    dev.reuseArchitecture &&
    cachedArchitecture?.accepted &&
    stateDb.getMeta("skeleton_locked") === "true"
  ) {
    archResult = cachedArchitecture.accepted;
    architectureReused = true;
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
          revisionId: archResult.revisionId,
          nodeCount: archResult.nodes.length,
          edgeCount: archResult.edges.length,
        },
      },
    ]);
  } else
    try {
      const negativeConstraints = readNegativeConstraints(stateDb).filter(
        (item) => item === "no_payments" || item === "no_paid_services",
      );
      const mappedDecisions = specResult.expandedSpec.decisions.map((decision) => ({
        id: decision.id,
        title: decision.title,
        text: decision.value,
        basis: decision.basis,
      }));
      const continuationContext = stateDb.getMeta("continuation_reconciliation_context") ?? "";
      // After a change, the architect is told the features it already has, so the untouched ones keep their ids.
      const carried = Object.entries(dev.checkpoint?.stages.planning?.completedFeatures ?? {}).filter(([, feature]) => feature.carried);
      let continuationObservedSubsystems: readonly {
        readonly id: string;
        readonly path: string;
        readonly level: "L0" | "L1" | "L2";
        readonly signature: string;
      }[] = [];
      try {
        const rawAudit = stateDb.getMeta("continuation_audit_last");
        if (rawAudit) {
          const parsedAudit = JSON.parse(rawAudit) as {
            codeMapping?: { unmappedSubsystems?: unknown; unmappedCodeFiles?: unknown };
          };
          const unmappedFiles = Array.isArray(parsedAudit.codeMapping?.unmappedCodeFiles)
            ? parsedAudit.codeMapping.unmappedCodeFiles.filter((f): f is string => typeof f === "string")
            : [];
          if (Array.isArray(parsedAudit.codeMapping?.unmappedSubsystems)) {
            continuationObservedSubsystems = parsedAudit.codeMapping.unmappedSubsystems
              .filter((s): s is string => typeof s === "string" && s.length > 0)
              .map((sub, idx) => {
                const sampleFiles = unmappedFiles.filter((f) => f === sub || f.startsWith(`${sub}/`)).slice(0, 4);
                return {
                  id: `observed-sub-${String(idx + 1)}`,
                  path: sub,
                  level: "L1" as const,
                  signature: sampleFiles.length > 0 ? `files: ${sampleFiles.join(", ")}` : `subsystem: ${sub}`,
                };
              });
          }
        }
      } catch {
        continuationObservedSubsystems = [];
      }
      const effectiveObservedSubsystems =
        existingRepo?.observedSubsystems && existingRepo.observedSubsystems.length > 0
          ? existingRepo.observedSubsystems
          : continuationObservedSubsystems;
      const effectiveArchMode =
        existingRepo?.mode ?? (continuationObservedSubsystems.length > 0 ? "brownfield" : undefined);

      const walk = { gateway: self.modelGateway, stateDb, ...(specResult.expandedSpec.productPlan ? { plan: specResult.expandedSpec.productPlan } : {}), brief: userBrief, decisions: specResult.expandedSpec.decisions, say: (text: string) => activity({ stage: "architecture", kind: "check", status: "started", text }) };
      archResult = await archWatch.guard(runReviewedArchitecture(archStage, walk, {
        projectId,
        projectKind,
        revisionId: `arch-${workItemId}-${String(self.now())}`,
        ...(effectiveArchMode
          ? {
              mode: effectiveArchMode,
              observedSubsystems: effectiveObservedSubsystems,
              authorizedRewrites: existingRepo?.authorizedRewrites ?? [],
            }
          : {}),
        decisions: [
          ...readPlanChanges(stateDb).map((change) => ({
            id: change.id,
            title: "Change the user asked for (overrides earlier choices)",
            text: change.text,
            basis: "explicit" as const,
          })),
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
          ...(continuationContext.trim().length > 0
            ? [
                {
                  id: "D-continuation-reconciliation",
                  title: "Existing workspace & architecture continuation map",
                  text: continuationContext.slice(0, 2_500),
                  basis: "derived" as const,
                },
              ]
            : []),
          ...(carried.length > 0
            ? [
                {
                  id: "D-existing-features",
                  title: "Features already designed",
                  text: existingFeaturesNote(carried.map(([id]) => id), specResult.expandedSpec.productPlan !== undefined),
                  basis: "derived" as const,
                },
              ]
            : []),
          ...(dev.bundleText
            ? [
                {
                  id: "D-dev-context-bundle",
                  title: "Dev resume context bundle",
                  text: dev.bundleText.slice(0, 4_000),
                  basis: "derived" as const,
                },
              ]
            : []),
        ],
        requirements: buildArchitectureRequirements(specResult.expandedSpec, negativeConstraints),
        ...(specResult.expandedSpec.productPlan ? { product: architectProductLines(specResult.expandedSpec.productPlan, { screens: hasScreens(specResult.expandedSpec.profile), answers: specResult.expandedSpec.decisions.map((item) => item.value) }) } : {}),
        noSignIn: settledAccess(specResult.expandedSpec.decisions, specResult.expandedSpec.productPlan).noSignIn,
        keepExistingFeatures: dev.bundleText.length > 0,
        ...(dev.useDraftRepair &&
        cachedArchitecture?.lastDraftRaw &&
        !cachedArchitecture.lastDraftRaw.includes("[redacted-key]")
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
      }));
    } catch (error) {
      self.noteDevFailure(dev, "architecture", error);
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

  if (self.stopRequested) return { status: "rejected", stage: "architecture", reason: "cancelled", errors: ["cancelled"] };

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
      // Clear any cached draft (e.g. a broken/corrupted draft) and record the actual error so retries start fresh
      // and the status banner never stays stuck on an older failure.
      self.noteDevStage(dev, "architecture", { lastViolations: archResult.violations });
      self.noteDevFailure(dev, "architecture", target.message);
      return self.failPipeline(stateDb, projectId, workItemId, "architecture", target.message);
    }
    const card = buildArchReopenQuestionCard(runtime, target, self.now());
    const reason = card.questions[0]!.text;
    // A question the user already answered with "keep my answer" is not asked again.
    const answered = runtime.discovery.repo.getDecision(target.decisionId);
    if (answered?.fields.kept_after_check === reason) {
      const message = "The design still disagrees with an answer you chose to keep. Retry, or change that answer.";
      self.noteDevFailure(dev, "architecture", message);
      return self.failPipeline(stateDb, projectId, workItemId, "architecture", message);
    }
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
  const planChanges = readPlanChanges(stateDb);
  const planningInputs = withoutFeatures(
    buildPlanningInputs(specResult.expandedSpec, archResult, negativeConstraints),
    readLeftOutFeatures(stateDb),
  );
  const architectureElapsedMs = Math.max(0, self.now() - architectureStartedAt);
  // Published to the canvas by the architecture stage just above; sent before the stage completes so the canvas can open on it.
  if (!architectureReused && archResult.canvasRevision !== null) {
    self.emit([
      {
        type: "canvas.architecture.published",
        payload: {
          projectId,
          workItemId,
          revisionId: archResult.revisionId,
          nodeCount: archResult.nodes.length,
          edgeCount: archResult.edges.length,
        },
      },
    ]);
  }
  self.onLog?.("info", "pipeline.stage.complete", {
    projectId,
    workItemId,
    stage: "architecture",
    elapsedMs: architectureElapsedMs,
    requirements: planningInputs.requirements.length,
    features: planningInputs.features.length,
  });
  if (archResult.status === "accepted") draftFiles(runtime.workspaceDir).architecture(archResult);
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
        revisionId: archResult.revisionId,
        nodeCount: archResult.nodes.length,
        edgeCount: archResult.edges.length,
      },
    },
  ]);
  if (archResult.status === "accepted") settleProductPlan(stateDb);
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
  let cancelPlanning: () => void = () => undefined;
  const makePlanWatch = (): StageWatchdog => {
    const watch = new StageWatchdog({
      stage: "planning",
      stallMs: self.stageStallMs,
      onStall: () => cancelPlanning(),
      ...stageLimitHooks(self, projectId, workItemId, "planning"),
    });
    watch.follow((listener) => self.modelGateway.onCallProgress?.(listener) ?? (() => undefined));
    return watch;
  };
  let planWatch = makePlanWatch();
  // One automatic restart of the stuck piece: a stalled planning run is cancelled and run again, and the features already
  // planned (kept in `completedFeatures`) are not paid for twice. A second stall stands and fails visibly with Retry.
  let stallRetried = false;
  const guardPlanning = async (): Promise<Awaited<ReturnType<PlanningStage["run"]>>> => {
    const first = planOnce();
    try {
      return await planWatch.guard(first);
    } catch (error) {
      if (!(error instanceof StageStalledError) || stallRetried) throw error;
      stallRetried = true;
      self.onLog?.("warn", "planning.stall_auto_retry", { projectId, stalledMs: error.stalledMs, keptFeatures: Object.keys(completedFeatures).length });
      self.emit([{ type: "pipeline.stage", payload: { projectId, workItemId, stage: "planning", status: "retrying", message: "Planning stalled. Restarting only the stuck part; finished work is kept." } }]);
      // The stalled run is cancelled, then given a bounded moment to exit before the retry starts. Its late results are
      // dropped by its own signal checks, so it cannot write over the retry's checkpoints.
      cancelPlanning();
      await waitForAbandonedRun(first);
      planWatch = makePlanWatch();
      return await planWatch.guard(planOnce());
    }
  };
  const planningStage = new PlanningStage({
    stateDb,
    workspaceDir: runtime.workspaceDir,
    modelGateway: self.modelGateway,
    allowDeterministicFallback: self.allowDeterministicFallback,
    secondModelReview: RUNTIME_LIMITS.planningSecondModelReview,
    authorDesignDocs: true,
    ...(self.onLog ? { onLog: self.onLog } : {}),
    ...(self.flightRecorder ? { flightRecorder: self.flightRecorder } : {}),
    onActivity: (event, opts) => {
      planWatch.touch();
      self.onActivity?.(event, opts);
    },
    onPipelineActivity: (step) => {
      planWatch.touch();
      activity(step);
    },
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

  cancelPlanning = () => planningStage.cancel();
  // Shutdown stops this run's planning model calls through the same cancel the stall watchdog uses.
  self.stopActiveStage = () => cancelPlanning();
  let planResult: Awaited<ReturnType<PlanningStage["run"]>>;
  // Every feature planned so far, from the saved run and from this one. A gate repair re-plans only the features it names.
  const completedFeatures: Record<string, DevCompletedFeature> = {
    ...(dev.checkpoint?.stages.planning?.completedFeatures ?? {}),
  };
  // A plan carried from before a change, for a feature the new design no longer has, is thrown away.
  const designed = new Set(planningInputs.features.map((feature) => feature.id));
  for (const [id, feature] of Object.entries(completedFeatures)) {
    if (!feature.carried || designed.has(id)) continue;
    delete completedFeatures[id];
    self.dropDevFeature(dev, id);
  }
  const repairContracts = [...planningInputs.contracts];
  let acceptSoftGaps = false;
  /** Only warnings (G4, G5) are left: run the stage once more with them as warnings, so planning continues to the preview. */
  const settleWarnings = (): ReturnType<typeof guardPlanning> => {
    acceptSoftGaps = true;
    return guardPlanning();
  };
  let repairLeft: readonly RepairGap[] = [];
  let checkOnly = false;
  const planOnce = (): ReturnType<PlanningStage["run"]> => planningStage.run({
      projectId,
      workItemId,
      projectKind,
      ...(existingRepo ? { existingRepo: { names: existingRepo.brownfieldNames } } : {}),
      architecture: archResult.lockedSkeleton,
      access: settledAccess(specResult.expandedSpec.decisions, specResult.expandedSpec.productPlan),
      features: planningInputs.features,
      requirements: planningInputs.requirements,
      contracts: repairContracts,
      entities: planningInputs.entities,
      // False: a G5 leftover is reported, so the repair loop sees it. True: it becomes a warning and planning goes on.
      finalGateRepair: acceptSoftGaps,
      ...(checkOnly ? { checkOnly } : {}),
      stackOverview: `${runtime.title} (${projectKind})`,
      universalRules: [
        ...workerRuleLines(
          specResult.expandedSpec,
          archResult.nodes.filter((node) => node.kind === "rule" && node.status === "active"),
        ),
        ...sharedRuleLines(planningInputs.entities, repairContracts),
        ...planChanges.map((change) => `Change the user asked for: ${change.text}`),
        // Situation 39/40 and other languages: what the person reads in the plan is in their language.
        ...(writtenInAnotherLanguage(self.projectRuntime.listTurns().filter((turn) => turn.role === "user").map((turn) => turn.text).join("\n")) ? ["Write every title and summary the person reads in the language of their description. Code, file names and ids stay English."] : []),
      ],
      ...(specResult.expandedSpec.productPlan ? { product: { plan: specResult.expandedSpec.productPlan, ownerBrief: userBrief } } : {}),
      cachedPlanning: { ...(dev.checkpoint?.stages.planning ?? {}), completedFeatures: { ...completedFeatures } },
      onFeatureCompleted: (featureId, data) => {
        planWatch.touch();
        completedFeatures[featureId] = data;
        self.noteDevFeature(dev, featureId, data);
      },
    });
  /** The plan as it stands, checked without writing a task text. */
  const checkPlans = async (): ReturnType<typeof guardPlanning> => {
    checkOnly = true;
    try {
      return await guardPlanning();
    } finally {
      checkOnly = false;
    }
  };
  const walkInput = {
    gateway: self.modelGateway,
    stateDb,
    completedFeatures,
    requirements: planningInputs.requirements,
    contracts: repairContracts,
    check: async (): Promise<string | null> => {
      const checked = await checkPlans();
      return checked.ok || checked.reason === "checks_passed" ? null : `${checked.reason}: ${checked.message}`;
    },
    log: (event: string, data: Record<string, unknown>) => self.onLog?.("warn", event, { projectId, ...data }),
    keep: (featureId: string, feature: DevCompletedFeature) => {
      self.noteDevFeature(dev, featureId, feature);
      // Notes are written on a delay; this one must be on disk now.
      flushCheckpointWrites();
      planningStage.writeFeaturePlanFile(featureId, feature.featurePlan);
    },
    say: (text: string) => activity({ stage: "planning", kind: "check", status: "started", text }),
  };
  /** Newly planned features are walked through before their texts are written. A stop ends the walk's own calls too. */
  const planThenWalk = async (): ReturnType<typeof guardPlanning> => {
    const planned = await checkPlans();
    if (planned.ok || planned.reason !== "checks_passed" || self.stopRequested) return planned;
    const walk = new AbortController();
    const stopBefore = self.stopActiveStage;
    self.stopActiveStage = () => {
      walk.abort();
      cancelPlanning();
    };
    try {
      await reviewBeforeTexts({ ...walkInput, signal: walk.signal });
    } finally {
      self.stopActiveStage = stopBefore;
    }
    return self.stopRequested ? planned : guardPlanning();
  };
  try {
    const spendAtStart = readPlanningSpend(() => self.modelGateway.spentMicroUsd());
    // A plan taken up again after a stop has had its first walk.
    planResult = await (planningInputs.features.some((feature) => completedFeatures[feature.id] === undefined) ? planThenWalk() : guardPlanning());
    const spendAfterFirst = readPlanningSpend(() => self.modelGateway.spentMicroUsd());
    const firstPassMicroUsd =
      spendAtStart.known && spendAfterFirst.known && spendAtStart.value !== null && spendAfterFirst.value !== null
        ? spendAfterFirst.value - spendAtStart.value
        : null;
    if (!planResult.ok && planResult.reason === "traceability_gate_failed") {
      const plansNow = (): FeaturePlanDocument[] => Object.values(completedFeatures).map((feature) => feature.featurePlan);
      const initialGaps = gapsFromPlanResult(planResult, plansNow());
      const outcome = await repairPlanning({
        completedFeatures,
        initialGaps,
        routes: readFeatureRoutes(stateDb),
        framework: frameworkFromStack(archResult.lockedSkeleton?.stack ?? []),
        contracts: repairContracts,
        capabilities: readCapabilities(stateDb),
        hooks: buildRepairHooks({
          self,
          dev,
          planningStage,
          completedFeatures,
          spend: repairSpendReader(self, firstPassMicroUsd),
          recheck: async () => {
            planResult = await guardPlanning();
            let all = planResult.ok ? [] : gapsFromPlanResult(planResult, plansNow());
            if (!planResult.ok && all.length > 0 && !all.some((gap) => gap.blocking)) {
              planResult = await settleWarnings();
              all = planResult.ok ? [] : gapsFromPlanResult(planResult, plansNow());
            }
            return { blocking: all.filter((gap) => gap.blocking), all };
          },
        }),
      });
      repairLeft = outcome.left;
      // Nothing blocking was ever found (a G4/G5-only plan): the loop did not run, so settle the warnings here.
      if (!planResult.ok && initialGaps.length > 0 && !initialGaps.some((gap) => gap.blocking)) planResult = await settleWarnings();
      if (outcome.stop !== "clear" && !planResult.ok) {
        const labels = [...new Set(outcome.left.map((gap) => gap.label).filter((label) => label.length > 0))];
        const missing = labels.length > 0 ? joinRepairLabels(labels) : (planResult.completeness?.missing ?? "");
        const plain = incompleteMessage(missing.length > 0 ? missing : "part of the plan");
        planResult = { ...planResult, reason: "plan_incomplete", message: plain, errors: [plain] };
      }
    }
  } catch (error) {
    self.noteDevFailure(dev, "planning", error);
    return self.failPipeline(stateDb, projectId, workItemId, "planning", error);
  }

  const leftPayload = leftGapsPayload(repairLeft);
  if (!planResult.ok && self.stopRequested) return { status: "rejected", stage: "planning", reason: "cancelled", errors: ["cancelled"] };
  if (!planResult.ok) {
    self.noteDevFailure(dev, "planning", planResult.message);
    // Asked with the same text the retry loop reads from the outcome: with another text the two can disagree, and then
    // nobody records the failure and the stage stays "running".
    if (leftPayload?.acceptAllowed !== true && self.willAutoRetry("planning", planResult.errors[0] ?? planResult.reason, planResult.reason)) {
      self.onLog?.("warn", "pipeline.stage.retry_deferred", {
        projectId,
        workItemId,
        stage: "planning",
        reason: planResult.reason,
        message: planResult.message,
      });
      return {
        status: "rejected",
        stage: "planning",
        reason: planResult.reason,
        errors: planResult.errors,
        ...(leftPayload ?? {}),
      };
    }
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
      ...(leftPayload ? { repairGaps: leftPayload.gaps, acceptAllowed: leftPayload.acceptAllowed } : {}),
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
    // A rejected plan is a stop, not a discovery gap: the header says "Planning stopped" and Retry resumes from checkpoints.
    self.setPhaseSafe("stopped");
    self.emit([
      {
        type: "pipeline.stage",
        payload: {
          projectId,
          workItemId,
          stage: "planning",
          status: "failed",
          elapsedMs: Math.max(0, self.now() - planningStartedAt),
          message: planResult.message,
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
          ...(leftPayload ?? {}),
        },
      },
    ]);
    return {
      status: "rejected",
      stage: "planning",
      reason: planResult.reason,
      errors: planResult.errors,
      ...(leftPayload ?? {}),
    };
  }

  // A stop or a shutdown ends the walk's own calls too.
  const walking = new AbortController();
  self.stopActiveStage = () => {
    walking.abort();
    cancelPlanning();
  };
  try {
    planResult = await reviewTasks({ ...walkInput, signal: walking.signal, result: planResult, rerun: guardPlanning, findings: () => (planningStage.planInput === null ? null : findInconsistencies(consistencyPlanOf(planningStage.planInput))) });
  } catch (error) {
    if (!self.stopRequested && !walking.signal.aborted) {
      self.noteDevFailure(dev, "planning", error);
      return self.failPipeline(stateDb, projectId, workItemId, "planning", error);
    }
  }
  if (self.stopRequested || walking.signal.aborted) return { status: "rejected", stage: "planning", reason: "cancelled", errors: ["cancelled"] };
  await planningStage.writeDesignDocuments(walking.signal);
  if (self.stopRequested || walking.signal.aborted) return { status: "rejected", stage: "planning", reason: "cancelled", errors: ["cancelled"] };

  const walked = readPlanReview(stateDb);
  addReviewLaterItems(stateDb, [...(walked.architecture?.later ?? []), ...(walked.tasks?.later ?? [])], path.join(runtime.workspaceDir, ".ef-harness", "plans"));
  const shownRecord = specResult.expandedSpec.productPlan ? readProductPlan(stateDb) : null;
  const sinceShown = noteShownPlan(stateDb, shownRecord);
  const planSummary = toPersistedPlanSnapshot(planResult, workItemId, projectKind, self.now(), shownRecord, reviewNotes(readPlanReview(stateDb)), sinceShown);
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
    completedFeatures: { ...completedFeatures },
    completedAt: self.now(),
  });
  self.savePlanSnapshot(stateDb, planSummary);
  const newChanges = planChangeStates(stateDb).filter((change) => change.state === "waiting");
  markPlanChangesUsed(stateDb, planChanges.map((change) => change.id));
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
    const tasks = planResult.compiledTasks.length;
    // Only the changes this plan takes in: the earlier ones were said when they arrived.
    const inPlan = newChanges.length > 0 ? ` It has your change${newChanges.length === 1 ? "" : "s"}: ${newChanges.map((change) => `“${change.text.slice(0, 120)}”`).join(", ")}.` : "";
    const product = productText(specResult.expandedSpec.productPlan ? readProductPlan(stateDb) : null, reviewNotes(readPlanReview(stateDb)), sinceShown);
    const promptText = isPlanOnly(stateDb)
      ? `${planFinishedText(tasks, runtime.workspaceDir)}${inPlan}${product}`
      : `The plan is ready: ${String(tasks)} task${tasks === 1 ? "" : "s"}.${inPlan} ` +
        `Nothing is built until you press Start build. Read the plan first if you like, or type a change here.${product}`;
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
        ...buildCostForecast(self.modelGateway, planResult.compiledTasks.length),
      },
    },
  ]);

  return {
    status: "plan_preview",
    plan: planSummary,
    approval,
  };
}

/**
 * The soft limit and the live heartbeat for a guarded stage. After a fifth of the hard stall window with no sign of life the
 * stage says it is taking longer than usual; every few seconds it reports its elapsed time so the window shows a live timer.
 */
export function stageLimitHooks(
  self: PipelineOrchestrator,
  projectId: string,
  workItemId: string,
  stage: string,
): Pick<StageWatchdogOptions, "softMs" | "onSoft" | "onHeartbeat"> {
  return {
    softMs: Math.max(1, Math.floor(self.stageStallMs / 5)),
    onSoft: (tick) => {
      self.onLog?.("warn", "pipeline.stage.slow", { projectId, stage, elapsedMs: tick.elapsedMs, silentMs: tick.silentMs });
      self.emit([{ type: "pipeline.stage", payload: { projectId, workItemId, stage, status: "slow", elapsedMs: tick.elapsedMs, silentMs: tick.silentMs } }]);
    },
    onHeartbeat: (tick) => {
      self.emit([{ type: "pipeline.stage", payload: { projectId, workItemId, stage, status: "running", elapsedMs: tick.elapsedMs, silentMs: tick.silentMs } }]);
    },
  };
}

/** One build task has cost $0.09–0.21, retries included ($15 over 70–160 tasks, handoff 33). Used when no model is known. */
export const BUILD_COST_PER_TASK_USD = 0.15;
/** Tokens one task uses, retries included; priced at Sonnet rates this is the measured figure above. */
const TASK_TOKENS = { fresh: 25_000, cached: 60_000, output: 5_000 };
/** Tasks vary: a plan costs from this much less to this much more than the middle figure. */
const COST_SPREAD = { low: 0.6, high: 1.5 };

/** What one task costs on the model the workers will use. A subscription or a local model costs nothing here. */
function taskCostUsd(summary: Partial<ReturnType<ModelGateway["routingSummary"]>>): number {
  const route = summary.routes?.worker;
  // Claude Code signed in with a per-token key is the one command-line tool that bills each call.
  const claudeKey = route?.kind === "cli" && route.id === "claude-code" && claudeBillsPerToken() === true;
  if (route && !claudeKey && ["cli", "oauth", "local"].includes(route.kind)) return 0;
  const provider = claudeKey ? "anthropic" : (route?.id ?? summary.activeProvider);
  const model = claudeKey && route.model === "default" ? CLI_COMMAND_CATALOG["claude-code"].defaultModel : (route?.model ?? summary.roles?.worker);
  if (!provider || !model) return BUILD_COST_PER_TASK_USD;
  // Anthropic counts cached tokens beside the input; the others count them inside it.
  const inputTokens = provider === "anthropic" ? TASK_TOKENS.fresh : TASK_TOKENS.fresh + TASK_TOKENS.cached;
  const usage = { inputTokens, outputTokens: TASK_TOKENS.output, reasoningTokens: 0, cacheReadInputTokens: TASK_TOKENS.cached, cacheCreationInputTokens: 0 };
  return priceCall(provider, model, usage, Date.now()).costMicroUsd / 1_000_000;
}

export interface BuildCostForecast {
  readonly estimatedBuildCostUsd: number;
  readonly estimatedBuildCostLowUsd: number;
  readonly estimatedBuildCostHighUsd: number;
  readonly spentSoFarUsd: number;
  readonly projectCapUsd: number;
  /** The build would stop part-way at the current cap. */
  readonly willExceedCap: boolean;
  /** A cap with room to spare, rounded up to the next $5; the current cap when it is enough. */
  readonly recommendedCapUsd: number;
}

/** What the planned build will likely cost, next to what the project may spend. */
export function buildCostForecast(gateway: Pick<ModelGateway, "routingSummary">, taskCount: number): BuildCostForecast {
  const cents = (value: number): number => Math.round(value * 100) / 100;
  const summary = gateway.routingSummary();
  const { spentMicroUsd, capMicroUsd } = summary;
  const estimatedBuildCostUsd = cents(Math.max(1, taskCount) * taskCostUsd(summary));
  const spentSoFarUsd = cents(spentMicroUsd / 1_000_000);
  const projectCapUsd = cents(capMicroUsd / 1_000_000);
  const willExceedCap = spentSoFarUsd + estimatedBuildCostUsd > projectCapUsd;
  return {
    estimatedBuildCostUsd,
    estimatedBuildCostLowUsd: cents(estimatedBuildCostUsd * COST_SPREAD.low),
    estimatedBuildCostHighUsd: cents(estimatedBuildCostUsd * COST_SPREAD.high),
    spentSoFarUsd,
    projectCapUsd,
    willExceedCap,
    recommendedCapUsd: willExceedCap ? Math.ceil(((spentSoFarUsd + estimatedBuildCostUsd) * 1.25) / 5) * 5 : projectCapUsd,
  };
}
