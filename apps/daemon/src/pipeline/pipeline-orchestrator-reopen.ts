/** PipelineOrchestrator: reopening discovery and failing the pipeline. */

import crypto from "node:crypto";
import type { ProjectStateDb } from "@ef-harness/db";
import type { DiscoveryQuestionCard } from "@ef-harness/shared-contracts";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { noteAnswerConflictShown } from "./answer-model-check.js";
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
    // The answer stays as it is until the user answers the new question; only a mark is added.
    const change = runtime.discovery.repo.allocateChangeSet({
      origin: "planner",
      author: stage,
      summary: `Check ${criterionId} from ${stage}`,
    });
    runtime.discovery.repo.updateDecision({
      id: decision.id,
      title: decision.title,
      text: decision.text,
      fields: { ...decision.fields, being_checked: questionCard.questions[0]?.text ?? reason },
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
  if (stage === "spec_expansion") noteAnswerConflictShown(runtime.stateDb, criterionId);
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
  if (!stateDb.isClosed() && self.willAutoRetry(stage, message, reason)) {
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
      payload: { projectId, workItemId, stage, status: "failed", message },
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
  | { readonly kind: "existing"; readonly decisionId: string; readonly criterionId: string; readonly code: string }
  | { readonly kind: "new_criterion"; readonly decisionId: string; readonly criterionId: string; readonly code: string }
  | { readonly kind: "internal_failure"; readonly message: string };

/** The only violation codes that may turn into a question for the user. */
export const ASK_USER_CODES: ReadonlySet<string> = new Set(["unresolved_contradictions", "blocked", "brownfield_rewrite"]);

export function resolveArchReopenTarget(
  runtime: ActiveProjectRuntime,
  reopen: ArchitectureStageReopen,
  expandedSpec: ExpandedSpecArtifact,
): ArchReopenTarget {
  // Only the ids a user-facing violation names itself. The list of unplaced requirements is never used.
  const asking = [...reopen.issues, ...reopen.violations].filter((item) => ASK_USER_CODES.has(item.code));
  const candidateIds = [...new Set(asking.flatMap((item) => item.ids).filter((id) => id.length > 0))];
  const firstMsg = reopen.issues[0]?.message ?? `Architecture synthesis failed (${reopen.reason}).`;
  const internal: ArchReopenTarget = { kind: "internal_failure", message: summarizeIssueMessage(firstMsg) };
  if (asking.length === 0) return internal;
  const code = asking[0]!.code;

  const existing = (decisionId: string, criterionId: string): ArchReopenTarget => ({
    kind: "existing",
    decisionId,
    criterionId,
    code,
  });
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
      return existing(stored?.id ?? fromExpanded.id, stored?.fields.criterion ?? fromExpanded.criterionId);
    }
    const stored =
      runtime.discovery.repo.getDecision(rawId) ??
      runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, rawId);
    if (stored) return existing(stored.id, stored.fields.criterion);
  }

  const named =
    code === "brownfield_rewrite"
      ? "architecture.rewrite_permission"
      : (candidateIds[0] ?? "")
          .replace(/^(?:decision|D)[:_-]/, "")
          .replace(/[^A-Za-z0-9._-]+/g, ".")
          .replace(/^\.+|\.+$/g, "");
  // "The model says which decision is missing": with no name there is nothing to ask.
  if (named.length === 0) return internal;
  return { kind: "new_criterion", decisionId: `D-${named.replaceAll(".", "-")}`, criterionId: named, code };
}

export function summarizeIssueMessage(raw: string): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length <= 360) return collapsed;
  return `${collapsed.slice(0, 357)}...`;
}

function plainWords(criterionId: string): string {
  return criterionId.replace(/[._-]+/g, " ").trim();
}

/** The question in plain words. Internal error text is never shown. */
export function archQuestionText(code: string, subject: string, ids: readonly string[] = []): string {
  if (code === "brownfield_rewrite") {
    const what = ids.length > 0 ? ` (${ids.join(", ")})` : "";
    return `The design would rebuild code you already have${what}. May EF rewrite it?`;
  }
  if (code === "unresolved_contradictions") {
    return `Two of your answers about "${subject}" do not fit together. Which one is right?`;
  }
  return `The design needs one more decision about "${subject}". What should it be?`;
}

export function buildArchReopenQuestionCard(
  runtime: ActiveProjectRuntime,
  target: { readonly decisionId: string; readonly criterionId: string; readonly code: string },
  nowMs: number,
): DiscoveryQuestionCard {
  const decision =
    runtime.discovery.repo.getDecision(target.decisionId) ??
    runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, target.criterionId);
  const value = typeof decision?.fields.value === "string" ? decision.fields.value : "";
  const subject = decision && decision.title !== target.criterionId ? decision.title : plainWords(target.criterionId);
  const options =
    value.length > 0
      ? [{ id: "keep_answer", label: `Keep my answer: ${value}`, recommended: true }]
      : target.code === "brownfield_rewrite"
        ? [
            { id: "keep_existing_code", label: "Keep the existing code", recommended: true },
            { id: "allow_rewrite", label: "Yes, rewrite it", recommended: false },
          ]
        : [{ id: "ef_decides", label: "Let EF decide", recommended: true }];
  return {
    batchId: `reopen-arch-${String(nowMs)}-${crypto.randomUUID().slice(0, 6)}`,
    cursor: 0,
    status: "open",
    questions: [
      {
        decisionId: target.decisionId,
        questionId: `Q-ARCH-${target.criterionId.replaceAll(".", "-")}`,
        criterionId: target.criterionId,
        text: archQuestionText(target.code, subject),
        whyAsking: "EF cannot finish the design without this. Your other answers are kept.",
        status: "conflict",
        options,
        optionsVersion: 1,
        rephrased: false,
        offerDefaultOrDefer: false,
        mustAsk: true,
      },
    ],
  };
}
