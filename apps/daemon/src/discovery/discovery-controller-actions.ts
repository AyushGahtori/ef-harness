/** DiscoveryController: answer, accept-recommended, autopilot, skip/defer and rephrase actions. */

import { newAnswerClash } from "./answer-clash.js";
import crypto from "node:crypto";
import {
  AntiNagGuard,
  BoundedDeferralPolicy,
  DeterministicClarifyRephraser,
  type CatalogQuestion,
  type CriterionState,
} from "@ef-harness/discovery";
import type {
  AutopilotState,
  DiscoveryAcceptRecommendedParams,
  DiscoveryAnswerParams,
  DiscoveryAutopilotParams,
  DiscoveryQuestionCard,
  DiscoveryQuestionItem,
  DiscoveryRephraseParams,
  DiscoverySkipOrDeferParams,
  DiscoverySnapshotSection,
} from "@ef-harness/shared-contracts";
import type { DiscoveryChatLine, DiscoveryController } from "./discovery-controller.js";
import {
  acceptRecommendedNotice,
  ANSWER_DEDUP_WINDOW_MS,
  assertMatchingWorkItem,
  bumpOptionsVersion,
  combinedUserTranscript,
  formatActionChatReply,
  isDecisionMustAsk,
  patchRawJsonField,
  readAutopilotState,
  readNodeFieldsRaw,
  resolveAnswerValue,
  saveAutopilotState,
  usableTurnIds,
  withDatabaseSync,
} from "./discovery-controller-support.js";
import { toSelectorStatus } from "./discovery-depth-store.js";
import {
  buildCatalogPack,
  readProjectLocalQuestions,
  shouldReevaluateDiscoveryForAnswer,
  extractNegativeConstraints,
} from "./discovery-catalog.js";
import { delegateTheRest } from "./discovery-controller-entailment.js";
import { HOW_PAID, delegatesTheRest } from "./topic-signals.js";
import { findCatalogQuestion } from "./discovery-readiness.js";
import { settleFromOwnerText, takenFromText, textLine } from "./discovery-controller-text.js";
import { englishOf } from "./owner-language.js";
import { GUESS_QUESTION_ID, readGuess } from "./vague-idea.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";

/** A waiting guess is answered with these words, or with the guess itself, and the interview goes on. */
async function answerGuess(self: DiscoveryController, runtime: ActiveProjectRuntime, words: string, threadId: string | null): Promise<void> {
  const guess = readGuess(runtime.stateDb);
  if (guess) await self.handleUserMessage(words || guess.choices[0]!, null, `guess-${crypto.randomUUID()}`, threadId);
}

export async function answer(
  self: DiscoveryController,
  params: DiscoveryAnswerParams,
): Promise<{
  readonly accepted: boolean;
  readonly discovery: DiscoverySnapshotSection;
  readonly messages: readonly DiscoveryChatLine[];
}> {
  const queueKey = params.workItemId?.trim() || "__active__";
  return self.enqueueAnswer(queueKey, async () => {
    const runtime = await self.ensureProject();
    assertMatchingWorkItem(runtime, params.workItemId);
    const threadId = params.threadId ?? null;

    const selectedIds = params.selectedOptionIds ?? [];
    const freeText = params.freeText?.trim() ?? "";
    if (params.questionId === GUESS_QUESTION_ID) {
      const guess = readGuess(runtime.stateDb);
      const picked = selectedIds.map((id) => guess?.choices[Number(id.split("_")[1]) - 1]);
      await answerGuess(self, runtime, [...picked, freeText].filter(Boolean).join(". "), threadId);
      return { accepted: guess !== null, discovery: self.snapshotSectionSync(), messages: self.listChatMessages() };
    }
    const dedupKey = [
      runtime.workItemId,
      params.questionId,
      String(params.optionsVersion ?? ""),
      selectedIds.join(","),
      freeText,
    ].join("|");
    const nowMs = self.now();
    for (const [k, entry] of self.recentAnswerKeys.entries()) {
      if (nowMs - entry.atMs > 60_000) {
        self.recentAnswerKeys.delete(k);
      }
    }
    const cached = self.recentAnswerKeys.get(dedupKey);
    if (cached && nowMs - cached.atMs <= ANSWER_DEDUP_WINDOW_MS) {
      return {
        accepted: true,
        discovery: self.snapshotSectionSync(),
        messages: self.listChatMessages(),
      };
    }

    const card = self.readActiveCard();
    const decision = self.resolveDecisionForQuestion(runtime, card, params.questionId);
    const cardItem = card?.questions.find((item) => item.questionId === params.questionId) ?? null;

    if (
      params.optionsVersion !== undefined &&
      cardItem !== null &&
      cardItem.optionsVersion !== params.optionsVersion
    ) {
      throw new Error(
        `Stale optionsVersion ${String(params.optionsVersion)} for ${params.questionId} (current ${String(cardItem.optionsVersion)}).`,
      );
    }

    if (selectedIds.includes("defer_for_later")) {
      const deferResult = await self.skipOrDefer({
        workItemId: runtime.workItemId,
        questionId: params.questionId,
        reason: "User selected Defer for later after repeated skips",
      });
      const response = {
        accepted: true,
        discovery: deferResult.discovery,
        messages: self.listChatMessages(),
      };
      self.recentAnswerKeys.set(dedupKey, { atMs: self.now(), result: response });
      return response;
    }

    const initialCatalog = buildCatalogPack(
      runtime.discovery.repo.listDecisions(),
      readProjectLocalQuestions(runtime.stateDb),
    );
    const initialDepth = self.buildDepthRuntime(runtime, initialCatalog, "", threadId);

    let answeredText = "";
    if (selectedIds.includes("keep_answer") && freeText.length === 0) {
      // "Keep my answer" changes nothing but the mark that it was being checked.
      const change = runtime.discovery.repo.allocateChangeSet({
        origin: "chat",
        author: "developer",
        summary: `Kept the answer for ${decision.fields.criterion}`,
      });
      const fresh = runtime.discovery.repo.getDecision(decision.id) ?? decision;
      const { being_checked: checked, ...kept } = fresh.fields;
      runtime.discovery.repo.updateDecision({
        id: fresh.id,
        title: fresh.title,
        text: fresh.text,
        fields: { ...kept, ...(checked !== undefined ? { kept_after_check: checked } : {}) },
        changeSetId: change.id,
        rev: change.rev,
        expectedVersion: fresh.version,
      });
      answeredText = `Kept your answer for ${decision.title}`;
    } else if (selectedIds.includes("use_recommended_default") || (selectedIds.length === 0 && delegatesTheRest(freeText))) {
      const rec = initialDepth.stages.recommendationFor(decision.fields.criterion);
      if (rec.kind === "option") {
        self.applyDelegatedSettlement(
          runtime,
          decision,
          rec.optionId,
          rec.rationale,
          initialDepth.stages.profile().stage,
        );
        answeredText = `Used recommended default for ${decision.title}`;
      } else {
        throw new Error(`No safe recommended default exists for ${decision.fields.criterion}.`);
      }
    } else {
      // A typed answer replaces the old one even when the "keep" button was still selected.
      const chosen = selectedIds.filter((id) => id !== "keep_answer");
      const resolvedValue = resolveAnswerValue(cardItem, chosen, freeText);
      answeredText = resolvedValue;
      const selectedOptionId = chosen[0];
      if (threadId !== null) runtime.discovery.repo.claimLegacyTurns(threadId);
      const turnSeq = runtime.discovery.repo.countTurns() + 1;
      const turnId = `turn-${String(turnSeq).padStart(4, "0")}`;
      runtime.discovery.repo.insertTurn({
        id: turnId,
        author: "developer",
        target: params.questionId,
        text: resolvedValue,
        createdAt: self.now(),
        threadId,
      });

      const change = runtime.discovery.repo.allocateChangeSet({
        origin: "chat",
        author: "developer",
        summary: `Explicit answer for ${decision.fields.criterion}`,
      });
      const fresh = runtime.discovery.repo.getDecision(decision.id) ?? decision;
      const existingEvidence = fresh.fields.evidence ?? [];
      const newEvidence = {
        turnId,
        start: 0,
        end: resolvedValue.length,
        quote: resolvedValue,
      };
      const previousFields = { ...fresh.fields };
      delete previousFields.being_checked;
      runtime.discovery.repo.updateDecision({
        id: fresh.id,
        title: fresh.title,
        text: resolvedValue,
        fields: {
          ...previousFields,
          status: "settled",
          basis: "explicit",
          value: resolvedValue,
          ...(selectedOptionId ? { selectedOptionId } : {}),
          evidence: [...existingEvidence, newEvidence],
        },
        changeSetId: change.id,
        rev: change.rev,
        expectedVersion: fresh.version,
      });

      if (freeText.length > 0) {
        self.reconcileDelegatedDefaultsFromText(runtime, freeText, decision.fields.criterion);
        // A short "no e-mails please" ends the messaging questions as surely as a long one.
        self.applyNegativeConstraintsToOpenDecisions(runtime, extractNegativeConstraints(freeText));
      }
    }
    if (delegatesTheRest(freeText)) {
      delegateTheRest(self, runtime, initialDepth, initialCatalog, freeText, threadId);
      self.closeOpenBatches(runtime, "answered");
    }

    const startedAt = self.now();
    self.emitActivity(runtime.workItemId, {
      active: true,
      stage: "answering",
      label: "Thinking — Saving your answer & updating decisions...",
      detail: "Updating the plan notes",
      startedAt,
    });
    try {
      self.advanceOrCloseOpenBatch(runtime, decision.id);
      // How people pay decides which points follow, whether it was picked or typed.
      const describesMore = shouldReevaluateDiscoveryForAnswer(freeText);
      const retriggerDiscovery = describesMore || decision.fields.criterion === HOW_PAID;
      if (retriggerDiscovery) {
        if (freeText.length > 0) await englishOf(runtime.stateDb, self.modelGateway, freeText);
        const userTranscript = combinedUserTranscript(runtime.discovery.repo.listTurns({ threadId }));
        await self.activateCorpusAndSeamsAndCritic(
          runtime,
          userTranscript,
          null,
          startedAt,
          usableTurnIds(runtime, threadId),
          // Picking how people pay brings in the points about paying and nothing else.
          describesMore ? null : "payments",
        );
      }
      // Documents the owner said yes to between two cards are read before the next one; read text is not read again.
      const read = await settleFromOwnerText(
        self,
        runtime,
        buildCatalogPack(runtime.discovery.repo.listDecisions(), readProjectLocalQuestions(runtime.stateDb)),
        startedAt,
      );
      const catalogData = buildCatalogPack(
        runtime.discovery.repo.listDecisions(),
        readProjectLocalQuestions(runtime.stateDb),
      );
      const depth = self.buildDepthRuntime(runtime, catalogData, "", threadId);
      if (retriggerDiscovery) {
        self.applyAskValueDelegation(
          runtime,
          depth,
          catalogData,
          combinedUserTranscript(runtime.discovery.repo.listTurns({ threadId })),
          threadId,
        );
        // "Pick the rest" covers what this answer has only now brought up.
        if (delegatesTheRest(freeText)) delegateTheRest(self, runtime, depth, catalogData, freeText, threadId);
      }
      self.emitActivity(runtime.workItemId, {
        active: true,
        stage: "clarify",
        label: "Thinking — Preparing your next question...",
        detail: "Picking the question that matters most",
        startedAt,
      });
      const orchestrator = await self.tryCreateOrchestrator();
      const nextCard = await self.refreshVisibleQuestionCard(
        runtime,
        orchestrator,
        depth,
        catalogData,
      );

      const snapshot = self.snapshotSectionSync();
      const clash = newAnswerClash(runtime);
      const saved = answeredText.length > 0 ? "Saved your answer." : "Updated.";
      const fromText = read && read.calls > 0 ? textLine(read, takenFromText(runtime, catalogData)) : null;
      const assistantReply = formatActionChatReply([saved, clash, fromText].filter(Boolean).join(" "), nextCard, snapshot.readiness);
      self.projectRuntime.appendTurn({
        role: "assistant",
        text: assistantReply,
        card: nextCard ?? null,
        meta: {
          kind: "discovery_answer",
          questionId: params.questionId,
          readiness: snapshot.readiness,
        },
      });
      if (answeredText.length > 0) {
        self.emitDiscoveryAnswered(runtime.workItemId, params.questionId, answeredText);
      }
      self.emitDiscoveryUpdates(runtime.workItemId, snapshot, true);
      const response = {
        accepted: true,
        discovery: snapshot,
        messages: self.listChatMessages(),
      };
      self.recentAnswerKeys.set(dedupKey, { atMs: self.now(), result: response });
      return response;
    } finally {
      self.emitActivity(runtime.workItemId, {
        active: false,
        stage: "idle",
        label: "",
        detail: "",
        startedAt,
      });
    }
  });
}

export async function acceptRecommended(
  self: DiscoveryController,
  params: DiscoveryAcceptRecommendedParams,
): Promise<{
  readonly delegatedCriterionIds: readonly string[];
  readonly held: readonly { readonly criterionId: string; readonly badge: string }[];
  readonly discovery: DiscoverySnapshotSection;
  readonly messages: readonly DiscoveryChatLine[];
}> {
  const runtime = await self.ensureProject();
  assertMatchingWorkItem(runtime, params.workItemId);
  // Questions that are no longer on screen (a second press, another window) accept nothing.
  if (params.scope !== "open" && params.batchId && params.batchId !== self.readActiveCard()?.batchId) {
    return { delegatedCriterionIds: [], held: [], discovery: self.snapshotSectionSync(), messages: self.listChatMessages() };
  }
  await answerGuess(self, runtime, "", params.threadId ?? null);

  const catalogData = buildCatalogPack(
    runtime.discovery.repo.listDecisions(),
    readProjectLocalQuestions(runtime.stateDb),
  );
  const depth = self.buildDepthRuntime(runtime, catalogData, "", params.threadId ?? null);
  const card = self.readActiveCard();

  let targetCriteria: string[] | undefined;
  if (params.scope !== "open" && card && (!params.batchId || params.batchId === card.batchId)) {
    targetCriteria = card.questions
      .filter((item) => item.status !== "settled")
      .map((item) => item.criterionId);
  }

  const result = depth.acceptAll.accept({
    scope: params.scope ?? (targetCriteria ? "batch" : "open"),
    ...(targetCriteria ? { criterionIds: targetCriteria } : {}),
    ...(params.includeMustAsk === true ? { includeMustAsk: true } : {}),
  });

  if (card && result.held.length === 0) {
    self.closeOpenBatches(runtime, "answered");
  }

  const startedAt = self.now();
  self.emitActivity(runtime.workItemId, {
    active: true,
    stage: "accept_recommended",
    label: "Thinking — Applying recommended defaults...",
    detail: "Choosing the small points for you",
    startedAt,
  });
  try {
    const orchestrator = await self.tryCreateOrchestrator();
    const nextCard = await self.refreshVisibleQuestionCard(
      runtime,
      orchestrator,
      depth,
      catalogData,
    );

    const snapshot = self.snapshotSectionSync();
    const acceptNotice = acceptRecommendedNotice(result.delegatedCriterionIds.length, result.held);
    self.projectRuntime.appendTurn({
      role: "assistant",
      text: formatActionChatReply(acceptNotice, nextCard, snapshot.readiness),
      card: nextCard ?? null,
      meta: { kind: "discovery_accept_recommended", readiness: snapshot.readiness },
    });
    self.emitDiscoveryUpdates(runtime.workItemId, snapshot, true);
    return {
      delegatedCriterionIds: result.delegatedCriterionIds,
      held: result.held,
      discovery: snapshot,
      messages: self.listChatMessages(),
    };
  } finally {
    self.emitActivity(runtime.workItemId, {
      active: false,
      stage: "idle",
      label: "",
      detail: "",
      startedAt,
    });
  }
}

export async function autopilot(
  self: DiscoveryController,
  params: DiscoveryAutopilotParams,
): Promise<{
  readonly autopilotState: AutopilotState;
  readonly discovery: DiscoverySnapshotSection;
  readonly messages: readonly DiscoveryChatLine[];
}> {
  const runtime = await self.ensureProject();
  assertMatchingWorkItem(runtime, params.workItemId);

  if (params.enabled === false) {
    const current = readAutopilotState(runtime.stateDb);
    const disabled: AutopilotState = { ...current, enabled: false };
    saveAutopilotState(runtime.stateDb, disabled);
    const snapshot = self.snapshotSectionSync();
    self.emitDiscoveryUpdates(runtime.workItemId, snapshot, false);
    return { autopilotState: disabled, discovery: snapshot, messages: self.listChatMessages() };
  }
  await answerGuess(self, runtime, "", params.threadId ?? null);

  const catalogData = buildCatalogPack(
    runtime.discovery.repo.listDecisions(),
    readProjectLocalQuestions(runtime.stateDb),
  );
  const depth = self.buildDepthRuntime(runtime, catalogData, "", params.threadId ?? null);
  const result = depth.autopilot.run(
    params.cancelAfter !== undefined ? { cancelAfter: params.cancelAfter } : undefined,
  );

  const autopilotState: AutopilotState = {
    enabled: true,
    halted: result.halted,
    haltReason: result.haltReason,
    haltCriterionId: result.haltCriterionId,
    badge: result.badge,
    settledCriterionIds: [...result.settledCriterionIds],
    remainingBlockers: [...result.remainingBlockers],
    reachedReadinessGate: result.reachedReadinessGate,
  };
  saveAutopilotState(runtime.stateDb, autopilotState);

  if (result.settledCriterionIds.length > 0) {
    self.closeOpenBatches(runtime, "answered");
  }

  const startedAt = self.now();
  self.emitActivity(runtime.workItemId, {
    active: true,
    stage: "autopilot",
    label: "Thinking — Choosing the open points for you...",
    detail: "Leaving the important ones to you",
    startedAt,
  });
  try {
    const orchestrator = await self.tryCreateOrchestrator();
    const nextCard = await self.refreshVisibleQuestionCard(
      runtime,
      orchestrator,
      depth,
      catalogData,
    );

    const snapshot = self.snapshotSectionSync();
    if (result.settledCriterionIds.length > 0 || result.halted) {
      const summary =
        result.settledCriterionIds.length > 0
          ? `I chose ${String(result.settledCriterionIds.length)} point${result.settledCriterionIds.length === 1 ? "" : "s"} for you.`
          : "I stopped at a point only you can decide.";
      self.projectRuntime.appendTurn({
        role: "assistant",
        text: formatActionChatReply(summary, nextCard, snapshot.readiness),
        card: nextCard ?? null,
        meta: { kind: "discovery_autopilot", readiness: snapshot.readiness },
      });
    }
    self.emitDiscoveryUpdates(runtime.workItemId, snapshot, result.settledCriterionIds.length > 0);
    return { autopilotState, discovery: snapshot, messages: self.listChatMessages() };
  } finally {
    self.emitActivity(runtime.workItemId, {
      active: false,
      stage: "idle",
      label: "",
      detail: "",
      startedAt,
    });
  }
}

export async function skipOrDefer(
  self: DiscoveryController,
  params: DiscoverySkipOrDeferParams,
): Promise<{
  readonly deferred: boolean;
  readonly reason: string | null;
  readonly discovery: DiscoverySnapshotSection;
  readonly messages: readonly DiscoveryChatLine[];
}> {
  const runtime = await self.ensureProject();
  assertMatchingWorkItem(runtime, params.workItemId);

  if (params.questionId === GUESS_QUESTION_ID) {
    await answerGuess(self, runtime, "", params.threadId ?? null);
    return { deferred: false, reason: null, discovery: self.snapshotSectionSync(), messages: self.listChatMessages() };
  }
  const card = self.readActiveCard();
  const decision = self.resolveDecisionForQuestion(runtime, card, params.questionId);
  const catalogData = buildCatalogPack(
    runtime.discovery.repo.listDecisions(),
    readProjectLocalQuestions(runtime.stateDb),
  );
  const depth = self.buildDepthRuntime(runtime, catalogData, "", params.threadId ?? null);

  const deferResult = withDatabaseSync(runtime.stateDb, (db) =>
    new BoundedDeferralPolicy(db, {
      stage: { getStage: () => depth.stages.profile().stage },
    }).defer({
      workItemId: runtime.workItemId,
      decisionId: decision.id,
      deferredReason: params.reason?.trim() || "Deferred by user",
      revisitWave: params.revisitWave?.trim() || "later",
      stage: depth.stages.profile().stage,
    }),
  );

  let deferred = false;
  let reason: string | null = null;
  if (deferResult.ok) {
    deferred = true;
    self.advanceOrCloseOpenBatch(runtime, decision.id);
  } else {
    reason = deferResult.reason;
    const fresh = runtime.discovery.repo.getDecision(decision.id) ?? decision;
    const change = runtime.discovery.repo.allocateChangeSet({
      origin: "chat",
      author: "developer",
      summary: `Skip question ${params.questionId}`,
    });
    const currentRaw = readNodeFieldsRaw(runtime.stateDb, fresh.id);
    const currentSkip = typeof currentRaw.skip_count === "number" ? currentRaw.skip_count : 0;
    const nextFields = { ...fresh.fields };
    delete (nextFields as Record<string, unknown>).basis;
    runtime.discovery.repo.updateDecision({
      id: fresh.id,
      title: fresh.title,
      text: fresh.text,
      fields: { ...nextFields, status: "open", value: null },
      changeSetId: change.id,
      rev: change.rev,
      expectedVersion: fresh.version,
    });
    patchRawJsonField(runtime.stateDb, fresh.id, { skip_count: currentSkip + 1 });
  }

  const orchestrator = await self.tryCreateOrchestrator();
  const nextCard = await self.refreshVisibleQuestionCard(runtime, orchestrator, depth, catalogData);

  const snapshot = self.snapshotSectionSync();
  // The reason names the decision by its id in brackets, which means nothing to the person.
  const statusText = deferred
    ? "Left that question for later."
    : reason
      ? `Skipped for now. ${reason.replace(/\s*\([^)]*\)\s*$/, "")}.`
      : "Skipped for now.";
  self.projectRuntime.appendTurn({
    role: "assistant",
    text: formatActionChatReply(statusText, nextCard, snapshot.readiness),
    card: nextCard ?? null,
    meta: { kind: "discovery_skip_or_defer", deferred, readiness: snapshot.readiness },
  });
  self.emitDiscoveryUpdates(runtime.workItemId, snapshot, false);
  return { deferred, reason, discovery: snapshot, messages: self.listChatMessages() };
}

export async function rephrase(
  self: DiscoveryController,
  params: DiscoveryRephraseParams,
): Promise<{
  readonly questionId: string;
  readonly rephrased: boolean;
  readonly card: DiscoveryQuestionCard | null;
  readonly discovery: DiscoverySnapshotSection;
}> {
  const runtime = await self.ensureProject();
  assertMatchingWorkItem(runtime, params.workItemId);

  const card = self.readActiveCard();
  // The guess is already in plain words.
  if (params.questionId === GUESS_QUESTION_ID) {
    return { questionId: params.questionId, rephrased: false, card, discovery: self.snapshotSectionSync() };
  }
  const decision = self.resolveDecisionForQuestion(runtime, card, params.questionId);
  const catalogData = buildCatalogPack(
    runtime.discovery.repo.listDecisions(),
    readProjectLocalQuestions(runtime.stateDb),
  );
  const catalogQuestion = findCatalogQuestion(
    catalogData.questions,
    params.questionId,
    decision.fields.criterion,
  );

  const existingItem =
    card?.questions.find((item) => item.questionId === params.questionId) ?? null;
  const baseQuestion: CatalogQuestion = catalogQuestion ?? {
    id: params.questionId,
    text: existingItem?.text ?? decision.title,
    options: existingItem?.options ?? [],
    targetCriteria: [decision.fields.criterion],
    requiresSettled: [],
    touches: [],
    catalogPriority: 0,
    complex: false,
    conflictResolution: decision.fields.status === "conflict",
    mustAsk: isDecisionMustAsk(runtime.stateDb, decision.id),
    bundleGroup: null,
    whyAsking: existingItem?.whyAsking ?? null,
    projectLocal: false,
  };

  const orchestrator = await self.tryCreateOrchestrator();
  const guard = new AntiNagGuard(new DeterministicClarifyRephraser(), orchestrator ?? undefined);
  const criterionIds = runtime.discovery.repo.listDecisions().map((item) => item.fields.criterion);
  const quotes = (decision.fields.evidence ?? [])
    .map((span) => span.quote)
    .filter((quote) => quote.length > 0);
  const state: CriterionState = {
    id: decision.fields.criterion,
    decisionId: decision.id,
    label:
      catalogData.depthCatalog.find((entry) => entry.criterionId === decision.fields.criterion)
        ?.label ?? decision.title,
    status: toSelectorStatus(decision.fields.status),
    mustAsk: baseQuestion.mustAsk,
    scope: "leaf",
    askCount: 1,
    lastAskedTurn: null,
    skipCount: 1,
    ambiguous: false,
    requiresSettled: [],
  };

  const startedAt = self.now();
  self.emitActivity(runtime.workItemId, {
    active: true,
    stage: "rephrase",
    label: "Thinking — Rephrasing question...",
    detail: "Saying it more simply",
    startedAt,
  });
  let adjusted: Awaited<ReturnType<typeof guard.adjustAsync>>;
  try {
    adjusted = await guard.adjustAsync(baseQuestion, [state], criterionIds, {
      ...(quotes.length > 0 ? { quotes } : {}),
      forceRephrase: true,
    });
  } finally {
    self.emitActivity(runtime.workItemId, {
      active: false,
      stage: "idle",
      label: "",
      detail: "",
      startedAt,
    });
  }

  const nextVersion = bumpOptionsVersion(runtime.stateDb, (existingItem?.optionsVersion ?? 1) + 1);
  const updatedItem: DiscoveryQuestionItem = {
    decisionId: decision.id,
    questionId: params.questionId,
    criterionId: decision.fields.criterion,
    text: adjusted.text,
    whyAsking: existingItem?.whyAsking ?? baseQuestion.whyAsking,
    status: decision.fields.status,
    options: adjusted.options.map((option) => ({
      id: option.id,
      label: option.label,
      recommended: option.recommended,
    })),
    optionsVersion: nextVersion,
    rephrased: true,
    offerDefaultOrDefer: adjusted.offerDefaultOrDefer,
    mustAsk: baseQuestion.mustAsk,
  };

  const updatedCard: DiscoveryQuestionCard = card
    ? {
        ...card,
        questions: card.questions.some((item) => item.questionId === params.questionId)
          ? card.questions.map((item) =>
              item.questionId === params.questionId ? updatedItem : item,
            )
          : [...card.questions, updatedItem],
      }
    : {
        batchId: `batch-${crypto.randomUUID().slice(0, 8)}`,
        cursor: 0,
        status: "open",
        questions: [updatedItem],
      };

  self.projectRuntime.saveActiveCard(updatedCard);

  const snapshot = self.snapshotSectionSync();
  self.emitDiscoveryUpdates(runtime.workItemId, snapshot, false);
  return {
    questionId: params.questionId,
    rephrased: true,
    card: updatedCard,
    discovery: snapshot,
  };
}
