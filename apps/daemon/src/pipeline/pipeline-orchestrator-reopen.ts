/** PipelineOrchestrator: reopening discovery and failing the pipeline. */

import crypto from "node:crypto";
import type { ProjectStateDb } from "@ef-harness/db";
import type { DiscoveryQuestionCard } from "@ef-harness/shared-contracts";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { type ArchitectureStageReopen } from "./architecture-stage.js";
import { type ExpandedSpecArtifact } from "./spec-expansion-stage.js";
import type { PipelineOrchestrator, PipelineRunOutcome } from "./pipeline-orchestrator.js";
import { emptyPlanSnapshot } from "./pipeline-plan-snapshot.js";
import { StageStalledError } from "./stage-watchdog.js";

export function reopenDiscovery(
  self: PipelineOrchestrator,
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
    const newDecisionId =
      explicitDecisionId ?? item?.decisionId ?? `D-${criterionId.replaceAll(".", "-")}`;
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

  self.onLog?.("warn", "pipeline reopened discovery", {
    projectId: runtime.projectId,
    workItemId: runtime.workItemId,
    stage,
    criterionId,
    reason: summarizeIssueMessage(reason),
  });

  self.projectRuntime.saveActiveCard(questionCard);
  self.setPhaseSafe("discovering");

  self.savePlanSnapshot(runtime.stateDb, {
    ...emptyPlanSnapshot(),
    status: "reopen_discovery",
    workItemId: runtime.workItemId,
    stage,
    error: reason,
    updatedAt: self.now(),
  });

  self.emit([
    {
      type: "pipeline.reopen_discovery",
      payload: {
        projectId: runtime.projectId,
        workItemId: runtime.workItemId,
        stage,
        criterionId,
        reason,
        card: questionCard,
      },
    },
    {
      type: "discovery.card",
      payload: {
        projectId: runtime.projectId,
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

export function failPipeline(
  self: PipelineOrchestrator,
  stateDb: ProjectStateDb,
  projectId: string,
  workItemId: string,
  stage: string,
  error: unknown,
): PipelineRunOutcome {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const message = summarizeIssueMessage(rawMessage);
  const reason = error instanceof StageStalledError ? "stage_stalled" : "stage_error";
  if (!stateDb.isClosed() && self.willAutoRetry(stage, error)) {
    self.onLog?.("warn", "pipeline.stage.retry_deferred", {
      projectId,
      workItemId,
      stage,
      reason,
      message,
    });
    return {
      status: "rejected",
      stage,
      reason,
      errors: [message],
    };
  }
  const failurePacketPath = self.writeStageFailure(projectId, stage, error);
  self.onLog?.("error", "pipeline.stage.failed", {
    projectId,
    workItemId,
    stage,
    message,
    failurePacketPath,
  });
  if (!stateDb.isClosed()) {
    self.savePlanSnapshot(stateDb, {
      ...emptyPlanSnapshot(),
      status: "rejected",
      workItemId,
      stage,
      error: message,
      failurePacketPath,
      updatedAt: self.now(),
    });
    // A failure of the discovery stage itself returns to discovery. Any other failure stops the run (Retry resumes it).
    self.setPhaseSafe(stage === "discovery" ? "discovering" : "stopped");
  }
  self.emit([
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
        reason,
        message,
        ...(failurePacketPath ? { failurePacketPath } : {}),
      },
    },
  ]);
  return {
    status: "rejected",
    stage,
    reason,
    errors: [message],
  };
}

type ArchReopenTarget =
  | { readonly kind: "existing"; readonly decisionId: string; readonly criterionId: string }
  | { readonly kind: "new_criterion"; readonly decisionId: string; readonly criterionId: string }
  | { readonly kind: "internal_failure"; readonly message: string };

export function resolveArchReopenTarget(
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
        runtime.discovery.repo.findDecisionByCriterion(
          runtime.workItemId,
          fromExpanded.criterionId,
        );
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
    const cleanCriterion =
      rawMissing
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

export function summarizeIssueMessage(raw: string): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length <= 360) return collapsed;
  return `${collapsed.slice(0, 357)}...`;
}

export function buildArchReopenQuestionCard(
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
          {
            id: "use_recommended_default",
            label: "Use recommended architecture default",
            recommended: false,
          },
        ],
        optionsVersion: 1,
        rephrased: false,
        offerDefaultOrDefer: false,
        mustAsk: true,
      },
    ],
  };
}
