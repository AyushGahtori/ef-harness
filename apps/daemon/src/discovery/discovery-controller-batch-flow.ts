/** DiscoveryController: the opening step, the silent batch loop and the visible question card. */

import { connectionTrouble } from "@ef-harness/shared-contracts";
import crypto from "node:crypto";
import {
  AntiNagGuard,
  DeterministicClarifyRephraser,
  DiscoveryPromptOrchestrator,
  OPENING_RUBRIC_IDS,
  OPENING_RUBRIC_MAP_V1,
  briefCreditGate,
  evidenceTurnIds,
  isTaskInstruction,
  retireBriefScopedDecisions,
  selectNextBatch,
  type BatchCriterion,
  type DiscoveryTurn,
  type OpeningReviewResult,
  type OpeningRubricId,
  type QuestionOption,
} from "@ef-harness/discovery";
import type { DiscoveryQuestionCard, DiscoveryQuestionItem } from "@ef-harness/shared-contracts";
import { type ActiveProjectRuntime } from "../project/project-runtime.js";
import type { DiscoveryController } from "./discovery-controller.js";
import {
  bumpOptionsVersion,
  type CatalogPackData,
  extractDelegationScope,
  hasDelegationLanguage,
  inferDelegationLimits,
  MAX_SILENT_BATCH_ROUNDS,
  openingPromptText,
  readOpeningReviewSnapshot,
  readOptionsVersion,
  saveOpeningReviewSnapshot,
  shouldInvokeClarify,
} from "./discovery-controller-support.js";
import { inOwnerLanguage } from "./owner-language.js";
import { reconcileRecommendedOptions } from "./recommended-default-guard.js";
import { onceClarified } from "./clarify-cache.js";
import type { DepthRuntime } from "./discovery-depth-store.js";
import { buildCriterionStates, findCatalogQuestion } from "./discovery-readiness.js";

export async function runOpeningStep(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  orchestrator: DiscoveryPromptOrchestrator,
  depth: DepthRuntime,
  catalogData: CatalogPackData,
  latestText: string,
  turnId: string,
  threadId: string | null,
): Promise<OpeningReviewResult | null> {
  const turns: DiscoveryTurn[] = runtime.discovery.repo.listTurns({ threadId }).map((turn) => ({
    id: turn.id,
    author: turn.author,
    text: turn.text,
  }));
  const activeCatalog = runtime.discovery.repo.listDecisions().map((d) => d.fields.criterion);
  let result: OpeningReviewResult;
  try {
    result = await orchestrator.runOpeningReview({
      transcript: latestText,
      turns,
      interactionMode: "talk_it_through",
      activeCatalog,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failurePacketPath =
      self.flightRecorder?.writeFailurePacket({
        projectId: runtime.projectId,
        stage: "discovery",
        role: "opening-review",
        errorCode: "opening_review_failed",
        errorMessage: message,
        stack: error instanceof Error ? error.stack : undefined,
      }) ?? null;
    self.connectionDown = /fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN/i.test(message);
    self.connectionTroubleFound = connectionTrouble(error);
    self.onLog?.("error", "discovery.opening_review.failed", {
      turnId,
      errorMessage: message,
      failurePacketPath,
    });
    return null;
  }

  if (result.ok) {
    for (const credit of result.credits) {
      if (!credit.settled || credit.value === null) continue;
      const current = runtime.discovery.repo.findDecisionByCriterion(
        runtime.workItemId,
        credit.criterionId,
      );
      // WP11: an instruction turn never settles purpose, audience or workflows. A newer product brief may replace a
      // purpose or audience that an earlier turn settled.
      const gate = briefCreditGate({
        criterionId: credit.criterionId,
        turnText: latestText,
        turnId,
        current: current?.fields ?? null,
      });
      if (!current || gate === "block" || gate === "keep") continue;
      const replacedFrom = gate === "replace" ? current : null;

      const entry = catalogData.depthCatalog.find(
        (item) => item.criterionId === credit.criterionId,
      );
      const spans = credit.evidence.map((span) => ({
        rubricId: credit.rubric,
        turnId: span.turn,
        start: span.start,
        end: span.end,
        quote: span.quote,
      }));

      if (entry && (entry.domain === "payments" || entry.domain === "sensitive_data")) {
        const gateResult = await self.verifyThroughEntailmentGate(
          runtime,
          orchestrator,
          catalogData,
          {
            decisionId: current.id,
            criterionId: credit.criterionId,
            basis: "explicit",
            value: credit.value,
            evidence: credit.evidence,
            rule: null,
            premises: [],
          },
          entry,
          threadId,
        );
        if (gateResult !== "settled") continue;
      }

      runtime.discovery.repo.transaction(() => {
        const change = runtime.discovery.repo.allocateChangeSet({
          origin: "chat",
          author: "discovery",
          summary: replacedFrom
            ? `Replaced ${credit.criterionId} with a newer brief`
            : `Opening review settled ${credit.criterionId}`,
        });
        const fresh = runtime.discovery.repo.getDecision(current.id) ?? current;
        // The value was read from the opening message, not answered as the question this decision was asked as. Drop the
        // question id so the row describes itself (BUG-034); the reader also treats old rows that keep both as "message".
        const carried = { ...fresh.fields };
        delete carried.question_id;
        runtime.discovery.repo.updateDecision({
          id: fresh.id,
          title: fresh.title,
          text: credit.value ?? "",
          fields: {
            ...carried,
            status: "settled",
            basis: "explicit",
            value: credit.value,
            // A replaced value keeps only the new brief's evidence; the old turn no longer supports it.
            evidence: replacedFrom ? [...spans] : [...(fresh.fields.evidence ?? []), ...spans],
          },
          changeSetId: change.id,
          rev: change.rev,
          expectedVersion: fresh.version,
        });
        if (replacedFrom) {
          // WP11.4: open critic questions that came only from the replaced or instruction turns are not applicable.
          const retiredTurnIds = new Set<string>(evidenceTurnIds(replacedFrom.fields.evidence));
          for (const turn of runtime.discovery.repo.listTurns()) {
            if (isTaskInstruction(turn.text)) retiredTurnIds.add(turn.id);
          }
          retireBriefScopedDecisions(runtime.discovery.repo, {
            changeSetId: change.id,
            rev: change.rev,
            retiredTurnIds,
          });
        }
      });
    }

    const covered = new Set<OpeningRubricId>();
    for (const rubric of result.rubrics) {
      if (
        rubric.covered.length > 0 ||
        rubric.credits.some((c) => c.settled || c.kind === "delegation")
      ) {
        covered.add(rubric.rubric);
      }
    }
    const coverageMap = runtime.discovery.rubricCoverage(runtime.workItemId);
    for (const id of OPENING_RUBRIC_IDS) {
      if (coverageMap[id] === "covered") covered.add(id);
    }
    const rubricsCovered = OPENING_RUBRIC_IDS.filter((id) => covered.has(id));
    const rubricsOpen = OPENING_RUBRIC_IDS.filter((id) => !covered.has(id));
    const nextFollowUp =
      result.followUp !== null
        ? { rubricId: result.followUp.rubric, prompt: result.followUp.question }
        : rubricsOpen[0]
          ? { rubricId: rubricsOpen[0], prompt: openingPromptText(rubricsOpen[0]) }
          : null;
    saveOpeningReviewSnapshot(runtime.stateDb, {
      rubricsCovered,
      rubricsOpen,
      followUp: nextFollowUp,
      creditsCount: result.credits.length,
      rejectedClaimsCount: result.rejectedClaims.length,
    });
  } else {
    const coverageMap = runtime.discovery.rubricCoverage(runtime.workItemId);
    const rubricsCovered = OPENING_RUBRIC_IDS.filter((id) => coverageMap[id] === "covered");
    const rubricsOpen = OPENING_RUBRIC_IDS.filter((id) => coverageMap[id] !== "covered");
    saveOpeningReviewSnapshot(runtime.stateDb, {
      rubricsCovered,
      rubricsOpen,
      followUp: rubricsOpen[0]
        ? { rubricId: rubricsOpen[0], prompt: openingPromptText(rubricsOpen[0]) }
        : null,
      creditsCount: 0,
      rejectedClaimsCount: 0,
    });
  }

  void depth;
  void turnId;
  return result;
}

export function recordOpeningDelegations(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  depth: DepthRuntime,
  catalogData: CatalogPackData,
  userText: string,
  turnId: string,
  openingReview: OpeningReviewResult | null,
): string[] {
  const delegatedIds: string[] = [];
  const candidateDelegations = new Map<string, { scope: string; limits: string[] }>();

  if (openingReview?.ok) {
    for (const rubric of openingReview.rubrics) {
      const rubricDef = OPENING_RUBRIC_MAP_V1.rubrics[rubric.rubric];
      for (const claim of rubric.credits) {
        if (claim.kind === "delegation" || claim.kind === "recommendation_request") {
          const scopeText = claim.evidence[0]?.quote ?? userText;
          candidateDelegations.set(claim.criterionId, {
            scope: scopeText,
            limits: inferDelegationLimits(userText),
          });
        }
      }
      if (
        rubricDef.recordsDelegations &&
        rubric.covered.length > 0 &&
        hasDelegationLanguage(userText)
      ) {
        for (const target of rubricDef.targets) {
          if (!candidateDelegations.has(target.criterionId)) {
            candidateDelegations.set(target.criterionId, {
              scope: extractDelegationScope(userText),
              limits: inferDelegationLimits(userText),
            });
          }
        }
      }
    }
  }

  if (hasDelegationLanguage(userText)) {
    const limits = inferDelegationLimits(userText);
    const scope = extractDelegationScope(userText);
    for (const target of OPENING_RUBRIC_MAP_V1.rubrics["opening.5"].targets) {
      if (
        target.criterionId === "constraints.stack_preferences" ||
        (limits.length > 0 && target.criterionId === "constraints.deadline_budget")
      ) {
        if (!candidateDelegations.has(target.criterionId)) {
          candidateDelegations.set(target.criterionId, { scope, limits });
        }
      }
    }
  }

  for (const [criterionId, delegationInfo] of candidateDelegations) {
    const decision = runtime.discovery.repo.findDecisionByCriterion(
      runtime.workItemId,
      criterionId,
    );
    if (!decision || decision.fields.status === "settled") continue;
    const entry = catalogData.depthCatalog.find((item) => item.criterionId === criterionId);
    if (!entry) continue;
    const assessment = depth.floor.assess(entry);
    if (assessment.mustAsk) continue;

    const rec = depth.stages.recommendationFor(criterionId);
    if (rec.kind !== "option") continue;

    self.applyDelegatedSettlement(
      runtime,
      decision,
      rec.optionId,
      rec.rationale,
      depth.stages.profile().stage,
      {
        scope: delegationInfo.scope,
        limits: delegationInfo.limits,
        turn: turnId,
      },
    );
    delegatedIds.push(criterionId);
  }

  if (delegatedIds.length > 0) {
    const existingOpening = readOpeningReviewSnapshot(runtime);
    if (existingOpening && !existingOpening.rubricsCovered.includes("opening.5")) {
      saveOpeningReviewSnapshot(runtime.stateDb, {
        ...existingOpening,
        rubricsCovered: [...existingOpening.rubricsCovered, "opening.5"],
        rubricsOpen: existingOpening.rubricsOpen.filter((id) => id !== "opening.5"),
      });
    }
  }

  return delegatedIds;
}

/**
 * A message written in reply to the open question answers it, as the same words typed on the card do. Without this a
 * reply the model called "partial" made EF ask the same question again, word for word. Returns how many it settled.
 */
function settleTypedAnswer(
  runtime: ActiveProjectRuntime,
  unsettled: readonly { readonly questionId: string; readonly criterionId: string; readonly status: string; readonly evidence: readonly { readonly turn: string; readonly quote: string }[] }[],
  turns: readonly DiscoveryTurn[],
  askedQuestionId: string | null,
): number {
  const last = turns.filter((turn) => turn.author === "developer").at(-1);
  const found = unsettled.find((item) => item.questionId === askedQuestionId && item.status === "partial");
  const span = found?.evidence.find((item) => item.turn === last?.id && item.quote.trim() !== "" && last.text.includes(item.quote));
  const decision = found ? runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, found.criterionId) : null;
  if (!last || !span || !decision || decision.fields.status === "settled") return 0;
  const change = runtime.discovery.repo.allocateChangeSet({ origin: "chat", author: "developer", summary: `Answered in chat: ${decision.fields.criterion}` });
  const start = last.text.indexOf(span.quote);
  runtime.discovery.repo.updateDecision({
    id: decision.id,
    title: decision.title,
    text: last.text,
    fields: {
      ...decision.fields,
      status: "settled",
      basis: "explicit",
      value: last.text,
      evidence: [...(decision.fields.evidence ?? []), { turnId: last.id, start, end: start + span.quote.length, quote: span.quote }],
    },
    changeSetId: change.id,
    rev: change.rev,
    expectedVersion: decision.version,
  });
  return 1;
}

export async function runSilentBatchLoop(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  orchestrator: DiscoveryPromptOrchestrator,
  depth: DepthRuntime,
  catalogData: CatalogPackData,
  transcript: string,
  threadId: string | null,
  /** The question the person had in front of them when they wrote their last message. */
  asked: { readonly questionId: string; readonly text: string } | null = null,
): Promise<void> {
  if (self.connectionDown) return;
  const attemptedQuestions = new Set<string>();
  const turns: DiscoveryTurn[] = runtime.discovery.repo.listTurns({ threadId }).map((turn) => ({
    id: turn.id,
    author: turn.author,
    text: turn.text,
  }));

  for (let round = 0; round < MAX_SILENT_BATCH_ROUNDS; round += 1) {
    const decisions = runtime.discovery.repo.listDecisions();
    const states = buildCriterionStates(runtime.stateDb, decisions, catalogData.depthCatalog);
    const deferredIds = decisions
      .filter((d) => d.fields.status === "deferred")
      .map((d) => d.fields.question_id ?? d.id);

    const selection = selectNextBatch({
      workItemId: runtime.workItemId,
      scopeRev: runtime.discovery.repo.latestScope(runtime.workItemId)?.scope.scopeRev ?? 1,
      batchId: `silent-${String(round + 1)}`,
      catalogVersion: "controller-v1",
      criteria: states,
      catalog: catalogData.questions,
      turn: turns.length,
      createdAt: self.now(),
      lastOptionsVersion: readOptionsVersion(runtime.stateDb),
      projectLocalCount: 0,
      askedQuestionIds: [...attemptedQuestions],
      deferredQuestionIds: deferredIds,
      targetSize: depth.stages.profile().visibleQuestionCap,
    });

    const snapQuestions = selection.batch.snapshot.filter(
      (item) => item.questionId !== "split-waves",
    );
    if (snapQuestions.length === 0) break;

    const batchCriteria: BatchCriterion[] = snapQuestions.map((item) => ({
      id: item.primaryCriterionId,
      questionId: item.questionId,
      text: item.text,
      mustAsk: item.targetCriteria.some((id) =>
        catalogData.depthCatalog.some(
          (entry) => entry.criterionId === id && entry.mustAskClass !== null,
        ),
      ),
      options: item.options.map((option) => ({
        id: option.id,
        label: option.label,
        recommended: option.recommended,
      })),
    }));

    let batchResult;
    try {
      batchResult = await orchestrator.runBatchResolve({
        transcript,
        turns,
        criteria: batchCriteria,
        autoClarify: false,
        // The model sees ids only: without the question itself, "I mark it on my page" answers nothing.
        ...(asked && round === 0
          ? { dataBlocks: [{ source: "open-question", text: JSON.stringify({ ...asked, note: "On the screen when the developer wrote the last message, which may answer it." }) }] }
          : {}),
      });
    } catch (error) {
      self.onLog?.("error", "discovery.batch_resolve.failed", {
        round,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      self.connectionTroubleFound = connectionTrouble(error);
      self.answersUnusable = true;
      break;
    }

    if (!batchResult.ok) {
      self.answersUnusable = true;
      break;
    }

    let settledInRound = round === 0 ? settleTypedAnswer(runtime, batchResult.unsettled, turns, asked?.questionId ?? null) : 0;
    for (const settled of batchResult.settled) {
      const decision = runtime.discovery.repo.findDecisionByCriterion(
        runtime.workItemId,
        settled.criterionId,
      );
      if (!decision || decision.fields.status === "settled") continue;
      const entry = catalogData.depthCatalog.find(
        (item) => item.criterionId === settled.criterionId,
      );
      if (!entry) continue;

      if (settled.basis === "delegated") {
        const assessment = depth.floor.assess(entry);
        if (assessment.mustAsk) continue;
        const rec = depth.stages.recommendationFor(settled.criterionId);
        const optionId = rec.kind === "option" ? rec.optionId : settled.value;
        const rationale = rec.kind === "option" ? rec.rationale : "Delegated by user.";
        self.applyDelegatedSettlement(
          runtime,
          decision,
          optionId,
          rationale,
          depth.stages.profile().stage,
          settled.delegation ?? undefined,
        );
        settledInRound += 1;
        continue;
      }

      const outcome = await self.verifyThroughEntailmentGate(
        runtime,
        orchestrator,
        catalogData,
        {
          decisionId: decision.id,
          criterionId: settled.criterionId,
          basis: settled.basis,
          value: settled.value,
          evidence: settled.evidence,
          rule: settled.rule,
          premises: settled.premises,
        },
        entry,
        threadId,
      );

      if (outcome === "settled") {
        const change = runtime.discovery.repo.allocateChangeSet({
          origin: "chat",
          author: "discovery",
          summary: `Batch resolve settled ${settled.criterionId}`,
        });
        const fresh = runtime.discovery.repo.getDecision(decision.id) ?? decision;
        const spans = settled.evidence.map((span) => ({
          turnId: span.turn,
          start: span.start,
          end: span.end,
          quote: span.quote,
        }));
        runtime.discovery.repo.updateDecision({
          id: fresh.id,
          title: fresh.title,
          text: settled.value,
          fields: {
            ...fresh.fields,
            status: "settled",
            basis: settled.basis,
            value: settled.value,
            evidence: [...(fresh.fields.evidence ?? []), ...spans],
            ...(settled.rule ? { rule: settled.rule } : {}),
            ...(settled.premises.length > 0 ? { premises: [...settled.premises] } : {}),
          },
          changeSetId: change.id,
          rev: change.rev,
          expectedVersion: fresh.version,
        });
        settledInRound += 1;
      } else if (outcome === "conflict") {
        const change = runtime.discovery.repo.allocateChangeSet({
          origin: "chat",
          author: "discovery",
          summary: `Conflict detected for ${settled.criterionId}`,
        });
        const fresh = runtime.discovery.repo.getDecision(decision.id) ?? decision;
        const nextFields = { ...fresh.fields };
        delete (nextFields as Record<string, unknown>).basis;
        runtime.discovery.repo.updateDecision({
          id: fresh.id,
          title: fresh.title,
          text: fresh.text,
          fields: {
            ...nextFields,
            status: "conflict",
            value: null,
            entailment_verdict: "contradicts",
          },
          changeSetId: change.id,
          rev: change.rev,
          expectedVersion: fresh.version,
        });
      }
    }

    for (const item of snapQuestions) {
      attemptedQuestions.add(item.questionId);
    }
    if (settledInRound === 0 || settledInRound < snapQuestions.length) {
      break;
    }
  }
}

export async function refreshVisibleQuestionCard(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  orchestrator: DiscoveryPromptOrchestrator | null,
  depth: DepthRuntime,
  catalogData: CatalogPackData,
): Promise<DiscoveryQuestionCard | null> {
  const decisions = runtime.discovery.repo.listDecisions();
  const states = buildCriterionStates(runtime.stateDb, decisions, catalogData.depthCatalog);
  const deferredIds = decisions
    .filter((d) => d.fields.status === "deferred")
    .map((d) => d.fields.question_id ?? d.id);

  const nextVersionBase = readOptionsVersion(runtime.stateDb);
  const batchId = `batch-${crypto.randomUUID().slice(0, 8)}`;

  const selection = selectNextBatch({
    workItemId: runtime.workItemId,
    scopeRev: runtime.discovery.repo.latestScope(runtime.workItemId)?.scope.scopeRev ?? 1,
    batchId,
    catalogVersion: "controller-v1",
    criteria: states,
    catalog: catalogData.questions,
    turn: runtime.discovery.repo.countTurns(),
    createdAt: self.now(),
    lastOptionsVersion: nextVersionBase,
    projectLocalCount: 0,
    deferredQuestionIds: deferredIds,
    targetSize: depth.stages.profile().visibleQuestionCap,
  });

  const visibleSnapshots = selection.batch.snapshot.filter(
    (item) => item.questionId !== "split-waves",
  );
  if (visibleSnapshots.length === 0) {
    self.closeOpenBatches(runtime, "answered");
    self.projectRuntime.saveActiveCard(null);
    return null;
  }

  const items: DiscoveryQuestionItem[] = [];
  let currentOptionsVersion = nextVersionBase;
  const criterionIds = decisions.map((d) => d.fields.criterion);
  const guard = new AntiNagGuard(
    new DeterministicClarifyRephraser(),
    orchestrator ? onceClarified(runtime.stateDb, orchestrator) : undefined,
  );

  for (let index = 0; index < visibleSnapshots.length; index += 1) {
    const snap = visibleSnapshots[index];
    if (!snap) continue;
    let questionText = snap.text;
    let options: readonly QuestionOption[] = snap.options;
    let rephrased = snap.rephrased;
    let offerDefaultOrDefer = snap.offerDefaultOrDefer;

    const decision = runtime.discovery.repo.findDecisionByCriterion(
      runtime.workItemId,
      snap.primaryCriterionId,
    );
    const catalogQuestion = findCatalogQuestion(
      catalogData.questions,
      snap.questionId,
      snap.primaryCriterionId,
    );
    const primaryState = states.find((s) => s.id === snap.primaryCriterionId);

    if (
      index === 0 &&
      orchestrator &&
      !self.connectionDown &&
      catalogQuestion &&
      primaryState &&
      shouldInvokeClarify(snap.questionId, true, true, true, true)
    ) {
      const quotes = (decision?.fields.evidence ?? [])
        .map((span) => span.quote)
        .filter((q) => q.length > 0);
      const adjusted = await guard.adjustAsync(catalogQuestion, [primaryState], criterionIds, {
        ...(quotes.length > 0 ? { quotes } : {}),
        forceRephrase: true,
        keepOriginalOnFailure: true,
      });
      questionText = adjusted.text;
      options = adjusted.options;
      rephrased = adjusted.rephrased;
      offerDefaultOrDefer = adjusted.offerDefaultOrDefer;
    }

    const settledBriefs = decisions
      .filter((d) => d.fields.status === "settled")
      .map((d) => ({
        id: d.id,
        criterionId: d.fields.criterion,
        title: d.title,
        text: d.text,
        value: typeof d.fields.value === "string" ? d.fields.value : null,
        status: d.fields.status,
      }));
    const guardedOptions = reconcileRecommendedOptions(
      options.map((opt) => ({
        id: opt.id,
        label: opt.label,
        recommended: opt.recommended,
      })),
      settledBriefs,
      snap.primaryCriterionId,
    );
    if (guardedOptions.reassigned) {
      self.onLog?.("info", "discovery.recommended_default.reassigned", {
        criterionId: snap.primaryCriterionId,
        from: guardedOptions.reassignedFrom,
        to: guardedOptions.reassignedTo,
        reason: guardedOptions.reason,
      });
    }

    currentOptionsVersion = Math.max(
      currentOptionsVersion + 1,
      snap.optionsVersion ?? currentOptionsVersion + 1,
    );
    items.push({
      decisionId: snap.decisionId,
      questionId: snap.questionId,
      criterionId: snap.primaryCriterionId,
      text: questionText,
      whyAsking: snap.whyAsking,
      status: decision?.fields.status ?? "open",
      options: guardedOptions.options,
      optionsVersion: currentOptionsVersion,
      rephrased,
      offerDefaultOrDefer,
      mustAsk: primaryState?.mustAsk ?? false,
    });
  }

  bumpOptionsVersion(runtime.stateDb, currentOptionsVersion);
  self.closeOpenBatches(runtime, "superseded");
  runtime.discovery.placeBatch({
    workItemId: runtime.workItemId,
    id: batchId,
    questions: items.map((item) => ({
      decisionId: item.decisionId,
      questionId: item.questionId,
      criterionId: item.criterionId,
      title: item.text,
      options: item.options.map((opt) => opt.id),
    })),
  });

  for (const item of items) {
    const dec = runtime.discovery.repo.getDecision(item.decisionId);
    if (dec) {
      const change = runtime.discovery.repo.allocateChangeSet({
        origin: "kernel",
        author: "discovery",
        summary: `Bind question ${item.questionId}`,
      });
      runtime.discovery.repo.updateDecision({
        id: dec.id,
        title: dec.title,
        text: dec.text,
        fields: {
          ...dec.fields,
          question_id: item.questionId,
          options: item.options.map((opt) => opt.id),
          options_version: item.optionsVersion,
        },
        changeSetId: change.id,
        rev: change.rev,
        expectedVersion: dec.version,
      });
    }
  }

  const card: DiscoveryQuestionCard = {
    batchId,
    cursor: 0,
    status: "open",
    // The card only: what is stored for EF's own word rules keeps the English words.
    questions: self.connectionDown ? items : await inOwnerLanguage(runtime.stateDb, self.modelGateway, runtime.discovery.repo.listTurns(), items),
  };
  self.projectRuntime.saveActiveCard(card);
  return card;
}

export function closeOpenBatches(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  status: "answered" | "superseded",
): void {
  for (;;) {
    const open = runtime.discovery.repo.getOpenBatch(runtime.workItemId);
    if (!open) break;
    runtime.discovery.repo.updateBatch(open.id, { status });
  }
}

export function advanceOrCloseOpenBatch(
  self: DiscoveryController,
  runtime: ActiveProjectRuntime,
  decisionId: string,
): void {
  const open = runtime.discovery.repo.getOpenBatch(runtime.workItemId);
  if (!open) return;
  const remainingOpen = open.questionIds.filter((id) => {
    if (id === decisionId) return false;
    const decision = runtime.discovery.repo.getDecision(id);
    return (
      decision !== null &&
      decision.fields.status !== "settled" &&
      decision.fields.status !== "deferred"
    );
  });
  if (remainingOpen.length === 0) {
    runtime.discovery.repo.updateBatch(open.id, { status: "answered" });
  } else {
    runtime.discovery.repo.updateBatch(open.id, { cursor: open.cursor + 1 });
  }
}
