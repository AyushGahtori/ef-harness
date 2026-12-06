import crypto from "node:crypto";
import type { ProjectStateDb } from "@ef-harness/db";
import {
  AcceptAllRecommendedAction,
  AntiNagGuard,
  AskValueInterrogationGuard,
  AutopilotDelegationEngine,
  BoundedDeferralPolicy,
  CatalogIndex,
  ChosenForYouLedger,
  DeterministicClarifyRephraser,
  DiscoveryPromptOrchestrator,
  InMemoryKnowledgeGraph,
  LocalExactQuoteEvidenceVerifier,
  LocalGreedyQuestionSelector,
  MapInferenceCatalog,
  MemoryEntailmentMetrics,
  MustAskPolicyFloor,
  OPENING_PROMPTS,
  OPENING_RUBRIC_IDS,
  OPENING_RUBRIC_MAP_V1,
  PROJECT_LOCAL_CRITIC_INSTRUCTION,
  ReadinessCalculator,
  SemanticEntailmentGate,
  StageDepthController,
  buildProjectLocalCriticPrompt,
  isProjectStage,
  loadCorpusPacks,
  mappedCriterionIds,
  parseProjectLocalCriticOutput,
  repositoryCorpusRoot,
  selectNextBatch,
  type BatchCriterion,
  type CatalogQuestion,
  type CorpusBundle,
  type CriterionState,
  type DecisionFields,
  type DecisionRecord,
  type DepthCatalogEntry,
  type DepthDecision,
  type DiscoveryTurn,
  type EntailmentClaim,
  type EntailmentBatchEntry,
  type EntailmentBatchResponse,
  type EntailmentModelPort,
  type EntailmentModelRequest,
  type EntailmentModelResponse,
  type LoadedQuestion,
  type OpeningReviewResult,
  type OpeningRubricId,
  type ProjectLocalCriticQuestion,
  type ProjectStage,
  type QuestionOption,
  type ReadinessReport,
} from "@ef-harness/discovery";
import type {
  AutopilotState,
  ChosenForYouEntry,
  DiscoveryAcceptRecommendedParams,
  DiscoveryAnswerParams,
  DiscoveryAutopilotParams,
  DiscoveryQuestionCard,
  DiscoveryQuestionItem,
  DiscoveryReadiness,
  DiscoveryReadinessBlocker,
  DiscoveryRephraseParams,
  DiscoverySkipOrDeferParams,
  DiscoverySnapshotSection,
  OpeningReviewSnapshot,
} from "@ef-harness/shared-contracts";
import type { ModelGateway } from "../models/model-gateway.js";
import { FlightRecorder } from "../diagnostics/flight-recorder.js";
import {
  type ActiveProjectRuntime,
  type PersistedChatTurn,
  type ProjectRuntimeManager,
} from "../project/project-runtime.js";

export const NO_PROVIDER_KEY_NOTICE =
  "The message is saved. Add a provider key in Connections for a reply.";

const META_OPENING_REVIEW = "discovery_opening_review";
const META_AUTOPILOT_STATE = "discovery_autopilot_state";
const META_OPTIONS_VERSION = "discovery_options_version";
const META_PROJECT_LOCAL_QUESTIONS = "discovery_project_local_questions";
const META_PROJECT_CRITIC_HASH = "discovery_project_critic_hash";
const META_NEGATIVE_CONSTRAINTS = "discovery_negative_constraints";
const META_ACTIVE_CORPUS_PACKS = "discovery_active_corpus_packs";
const META_ACTIVE_SEAMS = "discovery_active_seams";
const MAX_SILENT_BATCH_ROUNDS = 5;

export interface DiscoveryBusEvent {
  readonly type: "discovery.card" | "discovery.readiness" | "discovery.chosenForYou" | "discovery.activity";
  readonly payload: Record<string, unknown>;
}

export interface DiscoveryControllerOptions {
  readonly projectRuntime: ProjectRuntimeManager;
  readonly modelGateway: ModelGateway;
  readonly defaultProjectsRoot: string;
  readonly stage?: ProjectStage;
  readonly now?: () => number;
  readonly onEvents?: (events: readonly DiscoveryBusEvent[]) => void;
  readonly onLog?: (level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>) => void;
  readonly flightRecorder?: FlightRecorder;
}

export interface DiscoveryChatLine {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface DiscoveryChatResult {
  readonly accepted: boolean;
  readonly messages: readonly DiscoveryChatLine[];
  readonly reply: string | null;
  readonly discovery?: DiscoverySnapshotSection;
  readonly openingReview?: OpeningReviewSnapshot | null;
  readonly questionCard?: DiscoveryQuestionCard | null;
  readonly readiness?: DiscoveryReadiness;
}

interface CatalogPackData {
  readonly depthCatalog: readonly DepthCatalogEntry[];
  readonly questions: readonly CatalogQuestion[];
  readonly inferenceRules: ReadonlyMap<string, readonly string[]>;
}

let cachedCorpusBundle: CorpusBundle | null | undefined;

function tryLoadCorpusBundle(): CorpusBundle | null {
  if (cachedCorpusBundle !== undefined) return cachedCorpusBundle;
  try {
    cachedCorpusBundle = loadCorpusPacks(repositoryCorpusRoot(), { validate: false });
  } catch (error) {
    cachedCorpusBundle = null;
    if (!(error instanceof Error)) throw error;
  }
  return cachedCorpusBundle;
}

const DEFAULT_AUTOPILOT_STATE: AutopilotState = {
  enabled: false,
  halted: false,
  haltReason: null,
  haltCriterionId: null,
  badge: null,
  settledCriterionIds: [],
  remainingBlockers: [],
  reachedReadinessGate: false,
};

interface CachedAnswerResult {
  readonly atMs: number;
  readonly result: {
    readonly accepted: boolean;
    readonly discovery: DiscoverySnapshotSection;
    readonly messages: readonly DiscoveryChatLine[];
  };
}

const ANSWER_DEDUP_WINDOW_MS = 10_000;

/**
 * Project-local critic questions are already written for this app. clarify@1
 * would only rephrase them and add a round trip on every click.
 */
export function acceptRecommendedNotice(
  delegatedCount: number,
  held: readonly { readonly badge: string }[],
): string {
  const conflictCount = held.filter((item) => /conflict/i.test(item.badge)).length;
  if (delegatedCount > 0) {
    return `Delegated ${String(delegatedCount)} criterion(a) using recommended defaults.`;
  }
  if (conflictCount > 0) {
    return `${String(conflictCount)} conflict question(s) require your explicit choice before proceeding.`;
  }
  if (held.length > 0) {
    return `${String(held.length)} question(s) require your explicit choice before proceeding.`;
  }
  return "No recommended answers could be accepted.";
}

export function shouldInvokeClarify(
  questionId: string,
  isLead: boolean,
  hasOrchestrator: boolean,
  hasCatalogQuestion: boolean,
  hasCriterionState: boolean,
): boolean {
  if (!isLead || !hasOrchestrator || !hasCatalogQuestion || !hasCriterionState) return false;
  return !questionId.startsWith("Q-PROJ-");
}

/**
 * Coordinates the Phase 3 discovery question loop:
 * `opening-review@1` -> `opening-rubric-map` -> `ChosenForYouLedger` ->
 * silent `GreedyQuestionSelector` + `StageDepthController` + `batch-resolve@1` +
 * `SemanticEntailmentGate` -> `placeBatch()` + `clarify@1` -> honest two-part readiness.
 */
export class DiscoveryController {
  private readonly projectRuntime: ProjectRuntimeManager;
  private readonly modelGateway: ModelGateway;
  private readonly defaultProjectsRoot: string;
  private readonly defaultStage: ProjectStage;
  private readonly now: () => number;
  private readonly onEvents: ((events: readonly DiscoveryBusEvent[]) => void) | undefined;
  private readonly onLog: DiscoveryControllerOptions["onLog"];
  private readonly flightRecorder: FlightRecorder | undefined;
  private lastCriticTrace: { ran: boolean; kept: number; dropped: number } = { ran: false, kept: 0, dropped: 0 };
  private readonly answerQueues = new Map<string, Promise<unknown>>();
  private readonly recentAnswerKeys = new Map<string, CachedAnswerResult>();

  constructor(options: DiscoveryControllerOptions) {
    this.projectRuntime = options.projectRuntime;
    this.modelGateway = options.modelGateway;
    this.defaultProjectsRoot = options.defaultProjectsRoot;
    this.defaultStage = options.stage ?? "mvp";
    this.now = options.now ?? (() => Date.now());
    this.onEvents = options.onEvents;
    this.onLog = options.onLog;
    this.flightRecorder = options.flightRecorder;
  }

  async clearSessionCache(): Promise<void> {
    if (this.answerQueues.size > 0) {
      await Promise.allSettled([...this.answerQueues.values()]);
    }
    this.recentAnswerKeys.clear();
  }

  async ensureProject(): Promise<ActiveProjectRuntime> {
    return this.projectRuntime.ensureActiveProject({
      defaultRootDir: this.defaultProjectsRoot,
    });
  }

  listChatMessages(): DiscoveryChatLine[] {
    const active = this.projectRuntime.activeProject();
    if (!active) return [];
    return this.projectRuntime.listTurns().map(toChatLine);
  }

  async handleUserMessage(
    rawText: string,
    target: string | null,
    opId: string,
  ): Promise<DiscoveryChatResult> {
    const text = rawText.trim().slice(0, 4_000);
    const runtime = await this.ensureProject();
    if (text.length === 0) {
      return {
        accepted: false,
        messages: this.listChatMessages(),
        reply: null,
      };
    }

    this.projectRuntime.appendTurn({ role: "user", text, target });

    const orchestrator = await this.tryCreateOrchestrator();
    if (!orchestrator) {
      this.projectRuntime.appendTurn({ role: "assistant", text: NO_PROVIDER_KEY_NOTICE });
      return {
        accepted: true,
        messages: this.listChatMessages(),
        reply: null,
        discovery: this.snapshotSectionSync(),
      };
    }

    const sendResult = await runtime.discovery.sendAsync({
      workItemId: runtime.workItemId,
      text,
      target,
      opId,
    });

    const catalogData = buildCatalogPack(
      runtime.discovery.repo.listDecisions(),
      readProjectLocalQuestions(runtime.stateDb),
    );
    const depth = this.buildDepthRuntime(runtime, catalogData, text);
    const userTranscript = combinedUserTranscript(runtime.discovery.repo.listTurns());

    const startedAt = this.now();
    try {
      this.emitActivity(runtime.workItemId, {
        active: true,
        stage: "opening_review",
        label: "Thinking — Reviewing your requirements...",
        detail: "Extracting settled criteria and evidence",
        startedAt,
      });
      const openingReview = await this.runOpeningStep(
        runtime,
        orchestrator,
        depth,
        catalogData,
        text,
        sendResult.turnId,
      );

      const delegatedFromOpening = this.recordOpeningDelegations(
        runtime,
        depth,
        catalogData,
        text,
        sendResult.turnId,
        openingReview,
      );

      this.emitActivity(runtime.workItemId, {
        active: true,
        stage: "batch_resolve",
        label: "Thinking — Checking related criteria...",
        detail: "Evaluating open scope criteria",
        startedAt,
      });
      await this.runSilentBatchLoop(runtime, orchestrator, depth, catalogData, userTranscript);
      this.reconcileDelegatedDefaultsFromText(runtime, userTranscript);

      this.emitActivity(runtime.workItemId, {
        active: true,
        stage: "corpus_activation",
        label: "Thinking — Selecting domain packs & architecture checks...",
        detail: "Matching domain packs and seam rules",
        startedAt,
      });
      await this.activateCorpusAndSeamsAndCritic(runtime, userTranscript, openingReview, startedAt);
      const enrichedCatalog = buildCatalogPack(
        runtime.discovery.repo.listDecisions(),
        readProjectLocalQuestions(runtime.stateDb),
      );
      const enrichedDepth = this.buildDepthRuntime(runtime, enrichedCatalog, text);
      const autoDelegated = this.applyAskValueDelegation(runtime, enrichedDepth, enrichedCatalog, userTranscript);

      this.emitActivity(runtime.workItemId, {
        active: true,
        stage: "clarify",
        label: "Thinking — Preparing your next question...",
        detail: "Ranking highest-leverage open decision",
        startedAt,
      });
      const card = await this.refreshVisibleQuestionCard(runtime, orchestrator, enrichedDepth, enrichedCatalog);
      const snapshot = this.snapshotSectionSync();
      const reply = formatDiscoveryReply(openingReview, [...delegatedFromOpening, ...autoDelegated], card, snapshot.readiness);

      this.projectRuntime.appendTurn({
        role: "assistant",
        text: reply,
        card: card ?? null,
        meta: {
          kind: "discovery_turn",
          readiness: snapshot.readiness,
        },
      });

      this.emitDiscoveryUpdates(runtime.workItemId, snapshot, delegatedFromOpening.length > 0);
      this.onLog?.("info", "discovery.turn_trace", {
        turnId: sendResult.turnId,
        openingReviewStatus: openingReview?.ok === true ? "ok" : openingReview ? "rejected" : "skipped",
        creditsCount: openingReview?.credits.length ?? 0,
        rejectedClaimsCount: openingReview?.rejectedClaims.length ?? 0,
        activatedPacks: readStringListMeta(runtime.stateDb, META_ACTIVE_CORPUS_PACKS),
        activeSeamsCount: readStringListMeta(runtime.stateDb, META_ACTIVE_SEAMS).length,
        criticRan: this.lastCriticTrace.ran,
        criticKept: this.lastCriticTrace.kept,
        criticDroppedCount: this.lastCriticTrace.dropped,
        autoDelegatedCriteria: autoDelegated,
        readiness: snapshot.readiness.canStart.disposition,
      });

      return {
        accepted: true,
        messages: this.listChatMessages(),
        reply,
        discovery: snapshot,
        openingReview: snapshot.openingReview,
        questionCard: card,
        readiness: snapshot.readiness,
      };
    } finally {
      this.emitActivity(runtime.workItemId, {
        active: false,
        stage: "idle",
        label: "",
        detail: "",
        startedAt,
      });
    }
  }

  async answer(params: DiscoveryAnswerParams): Promise<{
    readonly accepted: boolean;
    readonly discovery: DiscoverySnapshotSection;
    readonly messages: readonly DiscoveryChatLine[];
  }> {
    const queueKey = params.workItemId?.trim() || "__active__";
    return this.enqueueAnswer(queueKey, async () => {
      const runtime = await this.ensureProject();
      assertMatchingWorkItem(runtime, params.workItemId);

      const selectedIds = params.selectedOptionIds ?? [];
      const freeText = params.freeText?.trim() ?? "";
      const dedupKey = [
        runtime.workItemId,
        params.questionId,
        String(params.optionsVersion ?? ""),
        selectedIds.join(","),
        freeText,
      ].join("|");
      const nowMs = this.now();
      for (const [k, entry] of this.recentAnswerKeys.entries()) {
        if (nowMs - entry.atMs > 60_000) {
          this.recentAnswerKeys.delete(k);
        }
      }
      const cached = this.recentAnswerKeys.get(dedupKey);
      if (cached && nowMs - cached.atMs <= ANSWER_DEDUP_WINDOW_MS) {
        return {
          accepted: true,
          discovery: this.snapshotSectionSync(),
          messages: this.listChatMessages(),
        };
      }

      const card = this.readActiveCard();
      const decision = this.resolveDecisionForQuestion(runtime, card, params.questionId);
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
        const deferResult = await this.skipOrDefer({
          workItemId: runtime.workItemId,
          questionId: params.questionId,
          reason: "User selected Defer for later after repeated skips",
        });
        const response = {
          accepted: true,
          discovery: deferResult.discovery,
          messages: this.listChatMessages(),
        };
        this.recentAnswerKeys.set(dedupKey, { atMs: this.now(), result: response });
        return response;
      }

      const initialCatalog = buildCatalogPack(
        runtime.discovery.repo.listDecisions(),
        readProjectLocalQuestions(runtime.stateDb),
      );
      const initialDepth = this.buildDepthRuntime(runtime, initialCatalog);

      let answeredText = "";
      if (selectedIds.includes("use_recommended_default")) {
        const rec = initialDepth.stages.recommendationFor(decision.fields.criterion);
        if (rec.kind === "option") {
          this.applyDelegatedSettlement(runtime, decision, rec.optionId, rec.rationale, initialDepth.stages.profile().stage);
          answeredText = `Used recommended default for ${decision.title}`;
        } else {
          throw new Error(`No safe recommended default exists for ${decision.fields.criterion}.`);
        }
      } else {
        const resolvedValue = resolveAnswerValue(cardItem, selectedIds, freeText);
        answeredText = resolvedValue;
        const selectedOptionId = selectedIds[0];
        const turnSeq = runtime.discovery.repo.countTurns() + 1;
        const turnId = `turn-${String(turnSeq).padStart(4, "0")}`;
        runtime.discovery.repo.insertTurn({
          id: turnId,
          author: "developer",
          target: params.questionId,
          text: resolvedValue,
          createdAt: this.now(),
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
        runtime.discovery.repo.updateDecision({
          id: fresh.id,
          title: fresh.title,
          text: resolvedValue,
          fields: {
            ...fresh.fields,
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
          this.reconcileDelegatedDefaultsFromText(runtime, freeText, decision.fields.criterion);
        }
      }

      const startedAt = this.now();
      this.emitActivity(runtime.workItemId, {
        active: true,
        stage: "answering",
        label: "Thinking — Saving your answer & updating decisions...",
        detail: `Updating ${decision.fields.criterion}`,
        startedAt,
      });
      try {
        this.advanceOrCloseOpenBatch(runtime, decision.id);
        const retriggerDiscovery = shouldReevaluateDiscoveryForAnswer(freeText);
        if (retriggerDiscovery) {
          const userTranscript = combinedUserTranscript(runtime.discovery.repo.listTurns());
          await this.activateCorpusAndSeamsAndCritic(runtime, userTranscript, null, startedAt);
        }
        const catalogData = buildCatalogPack(
          runtime.discovery.repo.listDecisions(),
          readProjectLocalQuestions(runtime.stateDb),
        );
        const depth = this.buildDepthRuntime(runtime, catalogData);
        if (retriggerDiscovery) {
          this.applyAskValueDelegation(runtime, depth, catalogData, combinedUserTranscript(runtime.discovery.repo.listTurns()));
        }
        this.emitActivity(runtime.workItemId, {
          active: true,
          stage: "clarify",
          label: "Thinking — Preparing your next question...",
          detail: "Ranking next highest-leverage question",
          startedAt,
        });
        const orchestrator = await this.tryCreateOrchestrator();
        const nextCard = await this.refreshVisibleQuestionCard(runtime, orchestrator, depth, catalogData);

        const snapshot = this.snapshotSectionSync();
        const assistantReply = formatActionChatReply(
          answeredText.length > 0 ? `Saved answer for ${decision.fields.criterion}.` : `Updated ${decision.fields.criterion}.`,
          nextCard,
          snapshot.readiness,
        );
        this.projectRuntime.appendTurn({
          role: "assistant",
          text: assistantReply,
          card: nextCard ?? null,
          meta: {
            kind: "discovery_answer",
            questionId: params.questionId,
            readiness: snapshot.readiness,
          },
        });
        this.emitDiscoveryUpdates(runtime.workItemId, snapshot, true);
        const response = {
          accepted: true,
          discovery: snapshot,
          messages: this.listChatMessages(),
        };
        this.recentAnswerKeys.set(dedupKey, { atMs: this.now(), result: response });
        return response;
      } finally {
        this.emitActivity(runtime.workItemId, {
          active: false,
          stage: "idle",
          label: "",
          detail: "",
          startedAt,
        });
      }
    });
  }

  async acceptRecommended(params: DiscoveryAcceptRecommendedParams): Promise<{
    readonly delegatedCriterionIds: readonly string[];
    readonly held: readonly { readonly criterionId: string; readonly badge: string }[];
    readonly discovery: DiscoverySnapshotSection;
    readonly messages: readonly DiscoveryChatLine[];
  }> {
    const runtime = await this.ensureProject();
    assertMatchingWorkItem(runtime, params.workItemId);

    const catalogData = buildCatalogPack(
      runtime.discovery.repo.listDecisions(),
      readProjectLocalQuestions(runtime.stateDb),
    );
    const depth = this.buildDepthRuntime(runtime, catalogData);
    const card = this.readActiveCard();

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
      this.closeOpenBatches(runtime, "answered");
    }

    const startedAt = this.now();
    this.emitActivity(runtime.workItemId, {
      active: true,
      stage: "accept_recommended",
      label: "Thinking — Applying recommended defaults...",
      detail: "Settling low-risk open criteria",
      startedAt,
    });
    try {
      const orchestrator = await this.tryCreateOrchestrator();
      const nextCard = await this.refreshVisibleQuestionCard(runtime, orchestrator, depth, catalogData);

      const snapshot = this.snapshotSectionSync();
      const acceptNotice = acceptRecommendedNotice(result.delegatedCriterionIds.length, result.held);
      this.projectRuntime.appendTurn({
        role: "assistant",
        text: formatActionChatReply(acceptNotice, nextCard, snapshot.readiness),
        card: nextCard ?? null,
        meta: { kind: "discovery_accept_recommended", readiness: snapshot.readiness },
      });
      this.emitDiscoveryUpdates(runtime.workItemId, snapshot, true);
      return {
        delegatedCriterionIds: result.delegatedCriterionIds,
        held: result.held,
        discovery: snapshot,
        messages: this.listChatMessages(),
      };
    } finally {
      this.emitActivity(runtime.workItemId, {
        active: false,
        stage: "idle",
        label: "",
        detail: "",
        startedAt,
      });
    }
  }

  async autopilot(params: DiscoveryAutopilotParams): Promise<{
    readonly autopilotState: AutopilotState;
    readonly discovery: DiscoverySnapshotSection;
    readonly messages: readonly DiscoveryChatLine[];
  }> {
    const runtime = await this.ensureProject();
    assertMatchingWorkItem(runtime, params.workItemId);

    if (params.enabled === false) {
      const current = readAutopilotState(runtime.stateDb);
      const disabled: AutopilotState = { ...current, enabled: false };
      saveAutopilotState(runtime.stateDb, disabled);
      const snapshot = this.snapshotSectionSync();
      this.emitDiscoveryUpdates(runtime.workItemId, snapshot, false);
      return { autopilotState: disabled, discovery: snapshot, messages: this.listChatMessages() };
    }

    const catalogData = buildCatalogPack(
      runtime.discovery.repo.listDecisions(),
      readProjectLocalQuestions(runtime.stateDb),
    );
    const depth = this.buildDepthRuntime(runtime, catalogData);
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
      this.closeOpenBatches(runtime, "answered");
    }

    const startedAt = this.now();
    this.emitActivity(runtime.workItemId, {
      active: true,
      stage: "autopilot",
      label: "Thinking — Running Autopilot on open decisions...",
      detail: "Resolving non-critical criteria",
      startedAt,
    });
    try {
      const orchestrator = await this.tryCreateOrchestrator();
      const nextCard = await this.refreshVisibleQuestionCard(runtime, orchestrator, depth, catalogData);

      const snapshot = this.snapshotSectionSync();
      if (result.settledCriterionIds.length > 0 || result.halted) {
        const summary =
          result.settledCriterionIds.length > 0
            ? `Autopilot chose defaults for ${String(result.settledCriterionIds.length)} decision(s).`
            : `Autopilot paused for a required decision.`;
        this.projectRuntime.appendTurn({
          role: "assistant",
          text: formatActionChatReply(summary, nextCard, snapshot.readiness),
          card: nextCard ?? null,
          meta: { kind: "discovery_autopilot", readiness: snapshot.readiness },
        });
      }
      this.emitDiscoveryUpdates(runtime.workItemId, snapshot, result.settledCriterionIds.length > 0);
      return { autopilotState, discovery: snapshot, messages: this.listChatMessages() };
    } finally {
      this.emitActivity(runtime.workItemId, {
        active: false,
        stage: "idle",
        label: "",
        detail: "",
        startedAt,
      });
    }
  }

  async skipOrDefer(params: DiscoverySkipOrDeferParams): Promise<{
    readonly deferred: boolean;
    readonly reason: string | null;
    readonly discovery: DiscoverySnapshotSection;
    readonly messages: readonly DiscoveryChatLine[];
  }> {
    const runtime = await this.ensureProject();
    assertMatchingWorkItem(runtime, params.workItemId);

    const card = this.readActiveCard();
    const decision = this.resolveDecisionForQuestion(runtime, card, params.questionId);
    const catalogData = buildCatalogPack(
      runtime.discovery.repo.listDecisions(),
      readProjectLocalQuestions(runtime.stateDb),
    );
    const depth = this.buildDepthRuntime(runtime, catalogData);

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
      this.advanceOrCloseOpenBatch(runtime, decision.id);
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

    const orchestrator = await this.tryCreateOrchestrator();
    const nextCard = await this.refreshVisibleQuestionCard(runtime, orchestrator, depth, catalogData);

    const snapshot = this.snapshotSectionSync();
    const statusText = deferred
      ? `Deferred ${decision.fields.criterion}.`
      : reason
        ? `Skipped ${params.questionId}: ${reason}`
        : `Skipped ${params.questionId}.`;
    this.projectRuntime.appendTurn({
      role: "assistant",
      text: formatActionChatReply(statusText, nextCard, snapshot.readiness),
      card: nextCard ?? null,
      meta: { kind: "discovery_skip_or_defer", deferred, readiness: snapshot.readiness },
    });
    this.emitDiscoveryUpdates(runtime.workItemId, snapshot, false);
    return { deferred, reason, discovery: snapshot, messages: this.listChatMessages() };
  }

  async rephrase(params: DiscoveryRephraseParams): Promise<{
    readonly questionId: string;
    readonly rephrased: boolean;
    readonly card: DiscoveryQuestionCard | null;
    readonly discovery: DiscoverySnapshotSection;
  }> {
    const runtime = await this.ensureProject();
    assertMatchingWorkItem(runtime, params.workItemId);

    const card = this.readActiveCard();
    const decision = this.resolveDecisionForQuestion(runtime, card, params.questionId);
    const catalogData = buildCatalogPack(
      runtime.discovery.repo.listDecisions(),
      readProjectLocalQuestions(runtime.stateDb),
    );
    const catalogQuestion = findCatalogQuestion(catalogData.questions, params.questionId, decision.fields.criterion);

    const existingItem = card?.questions.find((item) => item.questionId === params.questionId) ?? null;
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

    const orchestrator = await this.tryCreateOrchestrator();
    const guard = new AntiNagGuard(new DeterministicClarifyRephraser(), orchestrator ?? undefined);
    const criterionIds = runtime.discovery.repo.listDecisions().map((item) => item.fields.criterion);
    const quotes = (decision.fields.evidence ?? []).map((span) => span.quote).filter((quote) => quote.length > 0);
    const state: CriterionState = {
      id: decision.fields.criterion,
      decisionId: decision.id,
      label: catalogData.depthCatalog.find((entry) => entry.criterionId === decision.fields.criterion)?.label ?? decision.title,
      status: toSelectorStatus(decision.fields.status),
      mustAsk: baseQuestion.mustAsk,
      scope: "leaf",
      askCount: 1,
      lastAskedTurn: null,
      skipCount: 1,
      ambiguous: false,
      requiresSettled: [],
    };

    const startedAt = this.now();
    this.emitActivity(runtime.workItemId, {
      active: true,
      stage: "rephrase",
      label: "Thinking — Rephrasing question...",
      detail: `Rewriting ${decision.fields.criterion} cleanly`,
      startedAt,
    });
    let adjusted: Awaited<ReturnType<typeof guard.adjustAsync>>;
    try {
      adjusted = await guard.adjustAsync(baseQuestion, [state], criterionIds, {
        ...(quotes.length > 0 ? { quotes } : {}),
        forceRephrase: true,
      });
    } finally {
      this.emitActivity(runtime.workItemId, {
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
            ? card.questions.map((item) => (item.questionId === params.questionId ? updatedItem : item))
            : [...card.questions, updatedItem],
        }
      : {
          batchId: `batch-${crypto.randomUUID().slice(0, 8)}`,
          cursor: 0,
          status: "open",
          questions: [updatedItem],
        };

    this.projectRuntime.saveActiveCard(updatedCard);

    const snapshot = this.snapshotSectionSync();
    this.emitDiscoveryUpdates(runtime.workItemId, snapshot, false);
    return {
      questionId: params.questionId,
      rephrased: true,
      card: updatedCard,
      discovery: snapshot,
    };
  }

  snapshotSectionSync(): DiscoverySnapshotSection {
    const runtime = this.projectRuntime.activeProject();
    if (!runtime) {
      return emptySnapshotSection();
    }
    const decisions = runtime.discovery.repo.listDecisions();
    const catalogData = buildCatalogPack(decisions, readProjectLocalQuestions(runtime.stateDb));
    const depth = this.buildDepthRuntime(runtime, catalogData);
    const report = this.computeReadinessReport(runtime);
    const readiness = toDiscoveryReadiness(report, runtime.stateDb);
    const ledgerView = depth.ledger.view();
    const chosenForYou: ChosenForYouEntry[] = ledgerView.entries.map((entry) => {
      const record = decisions.find((d) => d.id === entry.decisionId || d.fields.criterion === entry.criterionId);
      const limits = record?.fields.delegation?.limits;
      return {
        criterionId: entry.criterionId,
        criterionLabel: entry.criterionLabel,
        decisionId: entry.decisionId,
        basis: entry.basis,
        value: entry.chosenValue,
        rationale: entry.rationale,
        ...(limits && limits.length > 0 ? { limits: [...limits] } : {}),
      };
    });

    const settledCriteria = decisions
      .filter((d) => d.fields.status === "settled")
      .map((d) => d.fields.criterion);
    const deferredCriteria = decisions
      .filter((d) => d.fields.status === "deferred")
      .map((d) => d.fields.criterion);
    const turns = this.projectRuntime.listTurns();
    const lastTurn = turns.at(-1);

    return {
      phase: runtime.phase,
      readiness,
      currentCard: this.readActiveCard(),
      chosenForYou,
      autopilotState: readAutopilotState(runtime.stateDb),
      openingReview: readOpeningReviewSnapshot(runtime),
      historySummary: {
        turnCount: turns.length,
        lastUpdatedAt: lastTurn ? lastTurn.createdAt : null,
        settledCriteria,
        deferredCriteria,
      },
    };
  }

  private async tryCreateOrchestrator(): Promise<DiscoveryPromptOrchestrator | null> {
    try {
      const models = await this.modelGateway.discoveryModels();
      return new DiscoveryPromptOrchestrator(models);
    } catch (error) {
      this.onLog?.("error", "discovery.models_unavailable", {
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async runOpeningStep(
    runtime: ActiveProjectRuntime,
    orchestrator: DiscoveryPromptOrchestrator,
    depth: DepthRuntime,
    catalogData: CatalogPackData,
    latestText: string,
    turnId: string,
  ): Promise<OpeningReviewResult | null> {
    const turns: DiscoveryTurn[] = runtime.discovery.repo.listTurns().map((turn) => ({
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
      const failurePacketPath = this.flightRecorder?.writeFailurePacket({
        projectId: runtime.projectId,
        stage: "discovery",
        role: "opening-review",
        errorCode: "opening_review_failed",
        errorMessage: message,
        stack: error instanceof Error ? error.stack : undefined,
      }) ?? null;
      this.onLog?.("error", "discovery.opening_review.failed", {
        turnId,
        errorMessage: message,
        failurePacketPath,
      });
      return null;
    }

    if (result.ok) {
      for (const credit of result.credits) {
        if (!credit.settled || credit.value === null) continue;
        const current = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, credit.criterionId);
        if (!current || current.fields.status === "settled") continue;

        const entry = catalogData.depthCatalog.find((item) => item.criterionId === credit.criterionId);
        const spans = credit.evidence.map((span) => ({
          rubricId: credit.rubric,
          turnId: span.turn,
          start: span.start,
          end: span.end,
          quote: span.quote,
        }));

        if (entry && (entry.domain === "payments" || entry.domain === "sensitive_data")) {
          const gateResult = await this.verifyThroughEntailmentGate(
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
          );
          if (gateResult !== "settled") continue;
        }

        const change = runtime.discovery.repo.allocateChangeSet({
          origin: "chat",
          author: "discovery",
          summary: `Opening review settled ${credit.criterionId}`,
        });
        const fresh = runtime.discovery.repo.getDecision(current.id) ?? current;
        runtime.discovery.repo.updateDecision({
          id: fresh.id,
          title: fresh.title,
          text: credit.value,
          fields: {
            ...fresh.fields,
            status: "settled",
            basis: "explicit",
            value: credit.value,
            evidence: [...(fresh.fields.evidence ?? []), ...spans],
          },
          changeSetId: change.id,
          rev: change.rev,
          expectedVersion: fresh.version,
        });
      }

      const covered = new Set<OpeningRubricId>();
      for (const rubric of result.rubrics) {
        if (rubric.covered.length > 0 || rubric.credits.some((c) => c.settled || c.kind === "delegation")) {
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
        followUp: rubricsOpen[0] ? { rubricId: rubricsOpen[0], prompt: openingPromptText(rubricsOpen[0]) } : null,
        creditsCount: 0,
        rejectedClaimsCount: 0,
      });
    }

    void depth;
    void turnId;
    return result;
  }

  private recordOpeningDelegations(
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
        if (rubricDef.recordsDelegations && rubric.covered.length > 0 && hasDelegationLanguage(userText)) {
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
      const decision = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, criterionId);
      if (!decision || decision.fields.status === "settled") continue;
      const entry = catalogData.depthCatalog.find((item) => item.criterionId === criterionId);
      if (!entry) continue;
      const assessment = depth.floor.assess(entry);
      if (assessment.mustAsk) continue;

      const rec = depth.stages.recommendationFor(criterionId);
      if (rec.kind !== "option") continue;

      this.applyDelegatedSettlement(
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

  private async runSilentBatchLoop(
    runtime: ActiveProjectRuntime,
    orchestrator: DiscoveryPromptOrchestrator,
    depth: DepthRuntime,
    catalogData: CatalogPackData,
    transcript: string,
  ): Promise<void> {
    const attemptedQuestions = new Set<string>();
    const turns: DiscoveryTurn[] = runtime.discovery.repo.listTurns().map((turn) => ({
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
        createdAt: this.now(),
        lastOptionsVersion: readOptionsVersion(runtime.stateDb),
        projectLocalCount: 0,
        askedQuestionIds: [...attemptedQuestions],
        deferredQuestionIds: deferredIds,
        targetSize: depth.stages.profile().visibleQuestionCap,
      });

      const snapQuestions = selection.batch.snapshot.filter((item) => item.questionId !== "split-waves");
      if (snapQuestions.length === 0) break;

      const batchCriteria: BatchCriterion[] = snapQuestions.map((item) => ({
        id: item.primaryCriterionId,
        questionId: item.questionId,
        mustAsk: item.targetCriteria.some((id) =>
          catalogData.depthCatalog.some((entry) => entry.criterionId === id && entry.mustAskClass !== null),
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
        });
      } catch (error) {
        this.onLog?.("error", "discovery.batch_resolve.failed", {
          round,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        break;
      }

      if (!batchResult.ok) break;

      let settledInRound = 0;
      for (const settled of batchResult.settled) {
        const decision = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, settled.criterionId);
        if (!decision || decision.fields.status === "settled") continue;
        const entry = catalogData.depthCatalog.find((item) => item.criterionId === settled.criterionId);
        if (!entry) continue;

        if (settled.basis === "delegated") {
          const assessment = depth.floor.assess(entry);
          if (assessment.mustAsk) continue;
          const rec = depth.stages.recommendationFor(settled.criterionId);
          const optionId = rec.kind === "option" ? rec.optionId : settled.value;
          const rationale = rec.kind === "option" ? rec.rationale : "Delegated by user.";
          this.applyDelegatedSettlement(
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

        const outcome = await this.verifyThroughEntailmentGate(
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
            fields: { ...nextFields, status: "conflict", value: null, entailment_verdict: "contradicts" },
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

  private async verifyThroughEntailmentGate(
    runtime: ActiveProjectRuntime,
    orchestrator: DiscoveryPromptOrchestrator,
    catalogData: CatalogPackData,
    proposal: {
      readonly decisionId: string;
      readonly criterionId: string;
      readonly basis: "explicit" | "derived";
      readonly value: string;
      readonly evidence: readonly { readonly turn: string; readonly start: number; readonly end: number; readonly quote: string }[];
      readonly rule: string | null;
      readonly premises: readonly string[];
    },
    entry: DepthCatalogEntry,
  ): Promise<"settled" | "conflict" | "pending_verification" | "open" | "rejected"> {
    const graph = new InMemoryKnowledgeGraph();
    const settledFacts = runtime.discovery.repo
      .listDecisions()
      .filter((d) => d.fields.status === "settled");
    if (settledFacts.length > 0) {
      graph.commitChangeSet({
        origin: "kernel",
        author: "discovery",
        summary: "Seed settled facts for entailment check",
        nodes: settledFacts.map((d) => ({
          op: "create" as const,
          id: d.id,
          kind: "decision",
          title: d.fields.criterion,
          text: String(d.fields.value ?? ""),
          fields: {
            criterion: d.fields.criterion,
            status: "settled",
            value: d.fields.value,
            basis: d.fields.basis ?? "explicit",
            rule: null,
            premises: [],
            evidence: [],
            retracted: false,
            feature: null,
            costly: false,
            reversibility: "easy",
            mustAsk: false,
            criterionKind: "general",
            release: "current",
            changeSummary: null,
            entailmentVerdict: null,
            entailmentReason: null,
          },
        })),
      });
    }

    const turnsById = new Map(
      runtime.discovery.repo.listTurns().map((t) => [t.id, { id: t.id, author: t.author, text: t.text }]),
    );
    const routing = this.modelGateway.routingSummary();
    const activeModel = routing.roles.discoveryStrongerReviewer;
    const providerFamily = routing.activeProvider ?? "openai";
    const strongAdapter = this.modelGateway.adapterForRole("discoveryStrongerReviewer");
    const onLog = this.onLog;
    const entailmentPort: EntailmentModelPort = {
      async complete(request: EntailmentModelRequest): Promise<EntailmentModelResponse> {
        try {
          const result = await strongAdapter.completeJson({
            zone2: "Return one JSON object matching entailment-checker@1: { \"verdict\": \"establishes\"|\"contradicts\"|\"leaves_open\", \"reason\": \"...\" }.",
            messages: [
              {
                role: "user",
                text: JSON.stringify(request.payload),
              },
            ],
            feature: "discovery:entailment",
            taskProfile: { kind: "discovery_review" },
          });
          return { ok: true, body: result.parsed };
        } catch (error) {
          onLog?.("error", "discovery.entailment.failed", {
            errorName: error instanceof Error ? error.name : "Error",
            errorMessage: error instanceof Error ? error.message : String(error),
          });
          return { ok: false, failure: "unavailable", statusCode: 503 };
        }
      },
      /** One call for every check of a question batch; the gate re-asks singly for any id left out. */
      async completeBatch(entries: readonly EntailmentBatchEntry[]): Promise<EntailmentBatchResponse> {
        try {
          const result = await strongAdapter.completeJson({
            zone2:
              'Each item is an entailment-checker@1 payload. Return one JSON object { "results": [{ "id": "<item id>", "verdict": "establishes"|"contradicts"|"leaves_open", "reason": "..." }] } with one entry per item id.',
            messages: [
              {
                role: "user",
                text: JSON.stringify(entries.map((entry) => ({ id: entry.id, payload: entry.request.payload }))),
              },
            ],
            feature: "discovery:entailment",
            taskProfile: { kind: "discovery_review" },
          });
          const rows = Array.isArray(result.parsed.results) ? (result.parsed.results as unknown[]) : [];
          const results = rows.flatMap((row) => {
            if (row === null || typeof row !== "object") return [];
            const { id, verdict, reason } = row as Record<string, unknown>;
            return typeof id === "string" ? [{ id, body: { verdict, reason } }] : [];
          });
          return { ok: true, results };
        } catch (error) {
          onLog?.("error", "discovery.entailment.batch_failed", {
            errorName: error instanceof Error ? error.name : "Error",
            errorMessage: error instanceof Error ? error.message : String(error),
            size: entries.length,
          });
          return { ok: false, failure: "unavailable", statusCode: 503 };
        }
      },
    };

    const gate = new SemanticEntailmentGate({
      graph,
      catalog: new MapInferenceCatalog(catalogData.inferenceRules),
      quotes: new LocalExactQuoteEvidenceVerifier(),
      turns: { get: (id) => turnsById.get(id) ?? null },
      models: {
        connected: [{ family: providerFamily, modelId: activeModel }],
        batchResolve: { family: providerFamily, modelId: routing.roles.discoveryPrimary },
      },
      adapter: entailmentPort,
      metrics: new MemoryEntailmentMetrics(),
    });

    const requiresCheck =
      proposal.basis === "derived" || entry.domain === "payments" || entry.domain === "sensitive_data";

    const claim: EntailmentClaim = {
      decisionId: proposal.decisionId,
      criterion: proposal.criterionId,
      criterionKind: entry.domain,
      basis: proposal.basis,
      proposedValue: proposal.value,
      excerpts: proposal.evidence.map((span) => {
        const turn = turnsById.get(span.turn);
        return {
          turnId: span.turn,
          author: turn?.author ?? "developer",
          support: proposal.basis === "derived" ? "cited_for_derivation" : "explicit_value",
          quote: span.quote,
          surroundingParagraph: turn?.text ?? span.quote,
          start: span.start,
          end: span.end,
          retracted: false,
          superseded: false,
          lowConfidence: false,
          valueKind: "other",
        };
      }),
      rule: proposal.rule,
      premises: proposal.premises,
      costly: requiresCheck,
      reversibility: requiresCheck ? "hard" : "easy",
      mustAsk: entry.mustAskClass !== null,
      feature: null,
      resolverModel: { family: providerFamily, modelId: routing.roles.discoveryPrimary },
    };

    void orchestrator;
    const outcome = await gate.check(claim);
    return outcome.outcome;
  }

  private async refreshVisibleQuestionCard(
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
      createdAt: this.now(),
      lastOptionsVersion: nextVersionBase,
      projectLocalCount: 0,
      deferredQuestionIds: deferredIds,
      targetSize: depth.stages.profile().visibleQuestionCap,
    });

    const visibleSnapshots = selection.batch.snapshot.filter((item) => item.questionId !== "split-waves");
    if (visibleSnapshots.length === 0) {
      this.closeOpenBatches(runtime, "answered");
      this.projectRuntime.saveActiveCard(null);
      return null;
    }

    const items: DiscoveryQuestionItem[] = [];
    let currentOptionsVersion = nextVersionBase;
    const criterionIds = decisions.map((d) => d.fields.criterion);
    const guard = new AntiNagGuard(new DeterministicClarifyRephraser(), orchestrator ?? undefined);

    for (let index = 0; index < visibleSnapshots.length; index += 1) {
      const snap = visibleSnapshots[index];
      if (!snap) continue;
      let questionText = snap.text;
      let options: readonly QuestionOption[] = snap.options;
      let rephrased = snap.rephrased;
      let offerDefaultOrDefer = snap.offerDefaultOrDefer;

      const decision = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, snap.primaryCriterionId);
      const catalogQuestion = findCatalogQuestion(catalogData.questions, snap.questionId, snap.primaryCriterionId);
      const primaryState = states.find((s) => s.id === snap.primaryCriterionId);

      if (
        index === 0 &&
        orchestrator &&
        catalogQuestion &&
        primaryState &&
        shouldInvokeClarify(snap.questionId, true, true, true, true)
      ) {
        const quotes = (decision?.fields.evidence ?? []).map((span) => span.quote).filter((q) => q.length > 0);
        const adjusted = await guard.adjustAsync(catalogQuestion, [primaryState], criterionIds, {
          ...(quotes.length > 0 ? { quotes } : {}),
          forceRephrase: true,
        });
        questionText = adjusted.text;
        options = adjusted.options;
        rephrased = adjusted.rephrased;
        offerDefaultOrDefer = adjusted.offerDefaultOrDefer;
      }

      currentOptionsVersion = Math.max(currentOptionsVersion + 1, snap.optionsVersion ?? currentOptionsVersion + 1);
      items.push({
        decisionId: snap.decisionId,
        questionId: snap.questionId,
        criterionId: snap.primaryCriterionId,
        text: questionText,
        whyAsking: snap.whyAsking,
        status: decision?.fields.status ?? "open",
        options: options.map((opt) => ({
          id: opt.id,
          label: opt.label,
          recommended: opt.recommended,
        })),
        optionsVersion: currentOptionsVersion,
        rephrased,
        offerDefaultOrDefer,
        mustAsk: primaryState?.mustAsk ?? false,
      });
    }

    bumpOptionsVersion(runtime.stateDb, currentOptionsVersion);
    this.closeOpenBatches(runtime, "superseded");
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
      questions: items,
    };
    this.projectRuntime.saveActiveCard(card);
    return card;
  }

  private applyDelegatedSettlement(
    runtime: ActiveProjectRuntime,
    decision: DecisionRecord,
    optionId: string,
    rationale: string,
    stage: ProjectStage,
    delegation?: { readonly scope: string; readonly limits: readonly string[]; readonly turn: string },
  ): void {
    const change = runtime.discovery.repo.allocateChangeSet({
      origin: "chat",
      author: "discovery",
      summary: `Delegated ${decision.fields.criterion} in Chosen for you`,
    });
    const fresh = runtime.discovery.repo.getDecision(decision.id) ?? decision;
    runtime.discovery.repo.updateDecision({
      id: fresh.id,
      title: fresh.title,
      text: optionId,
      fields: {
        ...fresh.fields,
        status: "settled",
        basis: "delegated",
        value: optionId,
        selectedOptionId: optionId,
        recommended_option_id: optionId,
        rationale,
        stage_at_delegation: stage,
        delegated_at: String(this.now()),
        ...(delegation ? { delegation } : {}),
      },
      changeSetId: change.id,
      rev: change.rev,
      expectedVersion: fresh.version,
    });
  }

  private buildDepthRuntime(
    runtime: ActiveProjectRuntime,
    catalogData: CatalogPackData,
    userText = "",
  ): DepthRuntime {
    const catalog = new CatalogIndex(catalogData.depthCatalog);
    const floor = new MustAskPolicyFloor(userText);
    for (const turn of runtime.discovery.repo.listTurns()) {
      if (turn.author === "developer") floor.noteUserText(turn.text);
    }
    const store = new StateDbDepthDecisionStore(
      runtime,
      catalogData.depthCatalog,
      this.defaultStage,
      this.now,
    ) as unknown as ConstructorParameters<typeof StageDepthController>[0];
    const guard = new AskValueInterrogationGuard(store, floor, catalog, { now: this.now });
    const stages = new StageDepthController(store, guard, catalog, floor);
    const selector = new LocalGreedyQuestionSelector();
    const acceptAll = new AcceptAllRecommendedAction(store, floor, catalog, selector, { now: this.now });
    const autopilot = new AutopilotDelegationEngine(store, floor, catalog, selector, { now: this.now });
    const ledger = new ChosenForYouLedger(store, catalog);
    return { floor, stages, acceptAll, autopilot, ledger };
  }

  private computeReadinessReport(runtime: ActiveProjectRuntime): ReadinessReport {
    return withDatabaseSync(runtime.stateDb, (db) => {
      const calc = new ReadinessCalculator(db);
      return calc.project(runtime.workItemId);
    });
  }

  private readActiveCard(): DiscoveryQuestionCard | null {
    const raw = this.projectRuntime.getActiveCard();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const record = raw as Record<string, unknown>;
    if (typeof record.batchId !== "string" || !Array.isArray(record.questions)) return null;
    return raw as DiscoveryQuestionCard;
  }

  private resolveDecisionForQuestion(
    runtime: ActiveProjectRuntime,
    card: DiscoveryQuestionCard | null,
    questionId: string,
  ): DecisionRecord {
    const fromCard = card?.questions.find((item) => item.questionId === questionId);
    if (fromCard) {
      const byId = runtime.discovery.repo.getDecision(fromCard.decisionId);
      if (byId) return byId;
      const byCardCriterion = runtime.discovery.repo.findDecisionByCriterion(
        runtime.workItemId,
        fromCard.criterionId,
      );
      if (byCardCriterion) return byCardCriterion;
    }
    const byQuestion = runtime.discovery.repo.findDecisionByQuestionId(questionId);
    if (byQuestion) return byQuestion;
    const byCriterion = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, questionId);
    if (byCriterion) return byCriterion;
    const catalogMatch = buildCatalogPack(
      runtime.discovery.repo.listDecisions(),
      readProjectLocalQuestions(runtime.stateDb),
    ).questions.find(
      (q) => q.id === questionId,
    );
    const catalogCriterion = catalogMatch?.targetCriteria[0];
    if (catalogCriterion) {
      const byCatalogCriterion = runtime.discovery.repo.findDecisionByCriterion(
        runtime.workItemId,
        catalogCriterion,
      );
      if (byCatalogCriterion) return byCatalogCriterion;
    }
    throw new Error(`Unknown discovery question: ${questionId}`);
  }

  private closeOpenBatches(runtime: ActiveProjectRuntime, status: "answered" | "superseded"): void {
    for (;;) {
      const open = runtime.discovery.repo.getOpenBatch(runtime.workItemId);
      if (!open) break;
      runtime.discovery.repo.updateBatch(open.id, { status });
    }
  }

  private advanceOrCloseOpenBatch(runtime: ActiveProjectRuntime, decisionId: string): void {
    const open = runtime.discovery.repo.getOpenBatch(runtime.workItemId);
    if (!open) return;
    const remainingOpen = open.questionIds.filter((id) => {
      if (id === decisionId) return false;
      const decision = runtime.discovery.repo.getDecision(id);
      return decision !== null && decision.fields.status !== "settled" && decision.fields.status !== "deferred";
    });
    if (remainingOpen.length === 0) {
      runtime.discovery.repo.updateBatch(open.id, { status: "answered" });
    } else {
      runtime.discovery.repo.updateBatch(open.id, { cursor: open.cursor + 1 });
    }
  }

  private emitActivity(
    workItemId: string,
    activity: {
      readonly active: boolean;
      readonly stage: string;
      readonly label: string;
      readonly detail: string;
      readonly startedAt: number;
    },
  ): void {
    if (!this.onEvents) return;
    this.onEvents([
      {
        type: "discovery.activity",
        payload: { workItemId, ...activity },
      },
    ]);
  }

  private emitDiscoveryUpdates(
    workItemId: string,
    snapshot: DiscoverySnapshotSection,
    includeChosenForYou: boolean,
  ): void {
    if (!this.onEvents) return;
    const events: DiscoveryBusEvent[] = [
      {
        type: "discovery.card",
        payload: { workItemId, card: snapshot.currentCard },
      },
      {
        type: "discovery.readiness",
        payload: { workItemId, readiness: snapshot.readiness },
      },
    ];
    if (includeChosenForYou || snapshot.chosenForYou.length > 0) {
      events.push({
        type: "discovery.chosenForYou",
        payload: { workItemId, chosenForYou: snapshot.chosenForYou },
      });
    }
    this.onEvents(events);
  }

  private async enqueueAnswer<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.answerQueues.get(key) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.answerQueues.set(key, tail);
    try {
      return await run;
    } finally {
      if (this.answerQueues.get(key) === tail) {
        this.answerQueues.delete(key);
      }
    }
  }

  private reconcileDelegatedDefaultsFromText(
    runtime: ActiveProjectRuntime,
    text: string,
    sourceCriterionId?: string,
  ): void {
    const trimmed = text.trim();
    if (trimmed.length === 0) return;

    for (const rule of DELEGATED_CONTRADICTION_RULES) {
      if (sourceCriterionId === rule.criterionId) continue;
      if (!rule.contradictingPattern.test(trimmed)) continue;
      if (rule.negationPattern && rule.negationPattern.test(trimmed)) continue;

      const decision = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, rule.criterionId);
      if (!decision) continue;
      if (decision.fields.status !== "settled") continue;
      if (decision.fields.basis !== "delegated" && decision.fields.basis !== "defaulted") continue;

      const currentSummary = `${decision.fields.selectedOptionId ?? ""} ${decision.fields.value ?? ""} ${decision.text}`;
      if (!rule.expectedDelegatedPattern.test(currentSummary)) continue;

      const change = runtime.discovery.repo.allocateChangeSet({
        origin: "chat",
        author: "discovery",
        summary: `Reconcile contradiction for ${rule.criterionId}`,
      });
      const baseFields = stripBasisIfOpen(decision.fields, "conflict");
      runtime.discovery.repo.updateDecision({
        id: decision.id,
        title: decision.title,
        text: rule.conflictReason,
        fields: {
          ...baseFields,
          status: "conflict",
          value: null,
          needs_confirmation: true,
        },
        changeSetId: change.id,
        rev: change.rev,
        expectedVersion: decision.version,
      });
      patchRawJsonField(runtime.stateDb, decision.id, {
        must_ask: true,
        conflict_reason: rule.conflictReason,
      });
    }
  }

  private async activateCorpusAndSeamsAndCritic(
    runtime: ActiveProjectRuntime,
    userTranscript: string,
    openingReview: OpeningReviewResult | null,
    startedAt = this.now(),
  ): Promise<void> {
    const trimmed = userTranscript.trim();
    if (trimmed.length === 0) return;

    const negativeConstraints = extractNegativeConstraints(trimmed);
    if (negativeConstraints.length > 0) {
      runtime.stateDb.setMeta(META_NEGATIVE_CONSTRAINTS, JSON.stringify(negativeConstraints));
      this.applyNegativeConstraintsToOpenDecisions(runtime, negativeConstraints);
    }

    const corpus = tryLoadCorpusBundle();
    if (corpus) {
      const existingDecisions = runtime.discovery.repo.listDecisions();
      const existingCriteria = new Set(existingDecisions.map((d) => d.fields.criterion));
      const activatedPacks = resolveActivatedPackIds(trimmed, existingDecisions, openingReview, negativeConstraints);
      runtime.stateDb.setMeta(META_ACTIVE_CORPUS_PACKS, JSON.stringify(activatedPacks));

      const activeSeams = selectActiveSeams(corpus.seams, activatedPacks, trimmed);
      runtime.stateDb.setMeta(
        META_ACTIVE_SEAMS,
        JSON.stringify(activeSeams.map((seam) => ({ id: seam.id, title: seam.title, rules: seam.rules_activated }))),
      );

      const candidateQuestions = selectHighSignalCorpusQuestions(
        corpus.questions,
        activatedPacks,
        existingCriteria,
        negativeConstraints,
        trimmed,
        existingDecisions,
        8,
      );
      if (candidateQuestions.length > 0) {
        const added = candidateQuestions.map((q) => {
          const criterionId = q.criteria[0]!;
          return {
            decisionId: `D-corpus-${criterionId.replace(/[^A-Za-z0-9]+/g, "-")}`,
            criterionId,
            title: q.title,
            neededForPlanning: q.must_ask || q.risk_tier === "critical" || q.risk_tier === "high",
            critical: q.risk_tier === "critical",
          };
        });
        try {
          runtime.discovery.reviseScope({
            workItemId: runtime.workItemId,
            reason: `Activated corpus packs: ${activatedPacks.join(", ")}`,
            added,
          });
          for (const q of candidateQuestions) {
            const criterionId = q.criteria[0]!;
            const rec = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, criterionId);
            if (rec) {
              patchRawJsonField(runtime.stateDb, rec.id, {
                must_ask: q.must_ask || q.risk_tier === "critical",
              });
            }
          }
        } catch (error) {
          this.onLog?.("warn", "discovery.corpus_scope.failed", {
            errorMessage: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    if (trimmed.length >= 100) {
      await this.runProjectLocalCriticIfNeeded(runtime, trimmed, negativeConstraints, startedAt);
    }
  }

  private applyNegativeConstraintsToOpenDecisions(
    runtime: ActiveProjectRuntime,
    negativeConstraints: readonly string[],
  ): void {
    const denyPayments = negativeConstraints.includes("no_payments");
    if (!denyPayments) return;
    for (const dec of runtime.discovery.repo.listDecisions()) {
      if (dec.fields.status === "settled") continue;
      if (!/^(?:payments|billing|subscription|monetization)\b/i.test(dec.fields.criterion)) continue;
      const change = runtime.discovery.repo.allocateChangeSet({
        origin: "chat",
        author: "discovery",
        summary: `Exclude ${dec.fields.criterion} per negative constraint`,
      });
      const fresh = runtime.discovery.repo.getDecision(dec.id) ?? dec;
      runtime.discovery.repo.updateDecision({
        id: fresh.id,
        title: fresh.title,
        text: "not_applicable (free and local only)",
        fields: {
          ...fresh.fields,
          status: "settled",
          basis: "explicit",
          value: "not_applicable",
          selectedOptionId: "not_applicable",
        },
        changeSetId: change.id,
        rev: change.rev,
        expectedVersion: fresh.version,
      });
    }
  }

  private async runProjectLocalCriticIfNeeded(
    runtime: ActiveProjectRuntime,
    userTranscript: string,
    negativeConstraints: readonly string[],
    startedAt = this.now(),
  ): Promise<void> {
    const decisions = runtime.discovery.repo.listDecisions();
    const settledSummary = decisions
      .filter((d) => d.fields.status === "settled")
      .map((d) => ({ criterionId: d.fields.criterion, value: String(d.fields.value ?? d.text) }));
    const hashInput = JSON.stringify({
      transcript: userTranscript,
      settled: settledSummary.map((s) => `${s.criterionId}=${s.value}`),
    });
    const hash = crypto.createHash("sha256").update(hashInput).digest("hex").slice(0, 16);
    if (runtime.stateDb.getMeta(META_PROJECT_CRITIC_HASH) === hash) {
      return;
    }

    this.emitActivity(runtime.workItemId, {
      active: true,
      stage: "project_critic",
      label: "Thinking — Generating custom architecture questions...",
      detail: "Deep architecture critic (deepseek-flash)",
      startedAt,
    });
    try {
      const strongAdapter = this.modelGateway.adapterForRole("discoveryStrongerReviewer");
      const activeCriteria = decisions.map((d) => d.fields.criterion);
      const prompt = buildProjectLocalCriticPrompt({
        transcript: userTranscript,
        settledDecisions: settledSummary,
        activeCriteria,
        negativeConstraints,
      });
      const askCritic = (retryAttempt: number) =>
        strongAdapter.completeTurn({
          systemPrompt: PROJECT_LOCAL_CRITIC_INSTRUCTION,
          zone2: "Return strictly ONE valid JSON object matching the schema. Do not include markdown prose.",
          messages: [{ role: "user", text: prompt }],
          expectJson: true,
          allowUnparsedJson: true,
          feature: "discovery:project-local-critic",
          taskProfile: { kind: "discovery_critic", criticality: "high", retryAttempt },
        });
      let response = await askCritic(0);
      let rawBody: unknown = response.parsed;
      if (!rawBody) rawBody = parseCriticBody(response.text);
      const truncated = response.finishReason === "max_tokens" || response.finishReason === "length" || rawBody === null;
      if (truncated) {
        const failurePacketPath = this.writeCriticFailure(runtime.projectId, response, "truncated");
        this.onLog?.("warn", "discovery.project_critic.parse_failed", {
          finishReason: response.finishReason ?? "unknown",
          textLen: response.text.length,
          failurePacketPath,
        });
        response = await askCritic(1);
        rawBody = response.parsed ?? parseCriticBody(response.text);
      }
      if (rawBody === null || response.finishReason === "max_tokens" || response.finishReason === "length") {
        const failurePacketPath = this.writeCriticFailure(runtime.projectId, response, "truncated");
        this.lastCriticTrace = { ran: true, kept: 0, dropped: 0 };
        this.onLog?.("warn", "discovery.project_critic.parse_failed", {
          finishReason: response.finishReason ?? "unknown",
          textLen: response.text.length,
          failurePacketPath,
        });
        return;
      }
      const existingCriteriaSet = new Set(activeCriteria);
      const dropped: Array<{ readonly criterion?: string; readonly questionId?: string; readonly reason: string }> = [];
      const parsed = parseProjectLocalCriticOutput(
        rawBody,
        existingCriteriaSet,
        negativeConstraints,
        (info) => dropped.push(info),
      );
      this.lastCriticTrace = { ran: true, kept: parsed.questions.length, dropped: dropped.length };
      this.onLog?.("info", "discovery.project_critic.completed", {
        rawCount: dropped.length + parsed.questions.length,
        keptCount: parsed.questions.length,
        dropped: dropped.length,
      });
      runtime.stateDb.setMeta(META_PROJECT_CRITIC_HASH, hash);
      if (parsed.questions.length === 0) return;

      const prior = readProjectLocalQuestions(runtime.stateDb);
      const merged = [...prior];
      const addedQuestions: ProjectLocalCriticQuestion[] = [];
      for (const q of parsed.questions) {
        if (merged.some((item) => item.criterion_id === q.criterion_id) || existingCriteriaSet.has(q.criterion_id)) {
          continue;
        }
        merged.push(q);
        addedQuestions.push(q);
      }
      if (addedQuestions.length === 0) return;
      runtime.stateDb.setMeta(META_PROJECT_LOCAL_QUESTIONS, JSON.stringify(merged));

      runtime.discovery.reviseScope({
        workItemId: runtime.workItemId,
        reason: "Project-local out-of-the-box architecture critic questions",
        added: addedQuestions.map((q) => ({
          decisionId: `D-proj-${q.criterion_id.replace(/^project\./, "").replace(/[^A-Za-z0-9]+/g, "-")}`,
          criterionId: q.criterion_id,
          title: q.title,
          neededForPlanning: true,
          critical: q.risk_tier === "critical",
        })),
      });
      for (const q of addedQuestions) {
        const rec = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, q.criterion_id);
        if (rec) {
          patchRawJsonField(runtime.stateDb, rec.id, {
            must_ask: true,
          });
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failurePacketPath = this.flightRecorder?.writeFailurePacket({
        projectId: runtime.projectId,
        stage: "discovery",
        role: "discovery_critic",
        model: "deepseek-flash",
        reasoningEffort: "max",
        errorCode: "project_critic_failed",
        errorMessage: message,
        stack: error instanceof Error ? error.stack : undefined,
      }) ?? null;
      this.onLog?.("error", "discovery.project_critic.failed", {
        errorName: error instanceof Error ? error.name : "Error",
        errorMessage: message,
        failurePacketPath,
      });
    }
  }

  private writeCriticFailure(
    projectId: string,
    response: { readonly finishReason?: string; readonly text: string; readonly model?: string },
    errorCode: string,
  ): string | null {
    return this.flightRecorder?.writeFailurePacket({
      projectId,
      stage: "discovery",
      role: "discovery_critic",
      model: response.model ?? "deepseek-flash",
      reasoningEffort: "max",
      ...(response.finishReason ? { finishReason: response.finishReason } : {}),
      errorCode,
      errorMessage: "Project critic output was truncated or was not JSON.",
      rawOutput: response.text,
    }) ?? null;
  }

  private applyAskValueDelegation(
    runtime: ActiveProjectRuntime,
    depth: DepthRuntime,
    catalogData: CatalogPackData,
    userTranscript: string,
  ): string[] {
    if (userTranscript.trim().length < 80) return [];
    const delegated: string[] = [];
    const requiresFullStack = FULL_STACK_SIGNAL_RE.test(userTranscript);
    const isMultiTenantB2B = B2B_MULTI_TENANT_SIGNAL_RE.test(userTranscript);
    const mentionsAuth =
      /\b(?:auth(?:entication|orization)?|sign[- ]?up|sign[- ]?in|log[- ]?in|user account|oauth|sso|otp|password)\b/i.test(userTranscript) &&
      !/\b(?:no login|no auth|without login)\b/i.test(userTranscript);
    const mentionsPayments =
      /\b(?:payment(?:s| processing)?|stripe|checkout|buy now|purchase|billing|subscription|credit card)\b/i.test(userTranscript) &&
      !/\b(?:no payments?|no billing|free and local only)\b/i.test(userTranscript);
    const protectedFromAutoDefault = new Set<string>(["product.purpose", "product.audience", "workflows.primary"]);
    if (mentionsAuth) {
      protectedFromAutoDefault.add("actors.roles");
      protectedFromAutoDefault.add("auth.needed");
      protectedFromAutoDefault.add("auth.roles");
    }
    if (mentionsPayments) {
      for (const id of [
        "constraints.deadline_budget",
        "billing.activation",
        "billing.model",
        "billing.checkout_flow",
        "billing.fulfillment_authority",
        "billing.refunds",
      ]) {
        protectedFromAutoDefault.add(id);
      }
    }
    if (requiresFullStack) protectedFromAutoDefault.add("constraints.stack_preferences");

    // Run AskValueInterrogationGuard to score impact x uncertainty on eligible non-must-ask items.
    try {
      const store = new StateDbDepthDecisionStore(
        runtime,
        catalogData.depthCatalog,
        depth.stages.profile().stage,
        this.now,
      ) as unknown as ConstructorParameters<typeof StageDepthController>[0];
      const guard = new AskValueInterrogationGuard(
        store,
        depth.floor,
        new CatalogIndex(catalogData.depthCatalog),
        { now: this.now },
      );
      const result = guard.reconcile(depth.stages.profile().stage);
      for (const criterionId of result.defaulted) {
        if (!protectedFromAutoDefault.has(criterionId)) {
          delegated.push(criterionId);
          continue;
        }
        const decision = runtime.discovery.repo.listDecisions().find((item) => item.fields.criterion === criterionId);
        if (!decision) continue;
        const change = runtime.discovery.repo.allocateChangeSet({
          origin: "chat",
          author: "discovery",
          summary: `Keep ${criterionId} open; the prompt contradicts an automatic default`,
        });
        const fresh = runtime.discovery.repo.getDecision(decision.id) ?? decision;
        const fields = { ...fresh.fields, status: "open" as const };
        delete (fields as { value?: unknown }).value;
        delete (fields as { basis?: unknown }).basis;
        runtime.discovery.repo.updateDecision({
          id: fresh.id,
          title: fresh.title,
          text: fresh.text,
          fields,
          changeSetId: change.id,
          rev: change.rev,
          expectedVersion: fresh.version,
        });
      }
    } catch (error) {
      this.onLog?.("warn", "discovery.ask_value.failed", {
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    }

    const routineIds = new Set([
      "delivery.platform",
      "product.stage",
      "ui.theme",
      "infra.hosting",
      "data.persistence",
      "data.money_storage",
      "data.ownership",
      ...(!requiresFullStack ? ["constraints.stack_preferences"] : []),
      ...(!isMultiTenantB2B ? ["auth.tenant_isolation"] : []),
    ]);
    for (const decision of runtime.discovery.repo.listDecisions()) {
      const criterionId = decision.fields.criterion;
      if (protectedFromAutoDefault.has(criterionId)) continue;
      if (!routineIds.has(criterionId)) continue;
      if (decision.fields.status === "settled" || decision.fields.status === "conflict") continue;
      const entry = catalogData.depthCatalog.find((item) => item.criterionId === criterionId);
      const bypassMustAskForRoutineConvention =
        criterionId === "data.money_storage" ||
        criterionId === "data.ownership" ||
        (criterionId === "auth.tenant_isolation" && !isMultiTenantB2B);
      if (!entry) continue;
      if (!bypassMustAskForRoutineConvention && (entry.riskTier === "critical" || entry.mustAskClass !== null)) continue;
      const rec = depth.stages.recommendationFor(criterionId);
      if (rec.kind !== "option") continue;
      this.applyDelegatedSettlement(
        runtime,
        decision,
        rec.optionId,
        `${rec.rationale} (Routine default chosen for you — click Override anytime.)`,
        depth.stages.profile().stage,
        {
          scope: "Routine convention default",
          limits: ["local_mvp_default"],
          turn: runtime.discovery.repo.listTurns().at(-1)?.id ?? "turn-0001",
        },
      );
      if (!delegated.includes(criterionId)) delegated.push(criterionId);
    }
    return delegated;
  }
}

interface DepthRuntime {
  readonly floor: MustAskPolicyFloor;
  readonly stages: StageDepthController;
  readonly acceptAll: AcceptAllRecommendedAction;
  readonly autopilot: AutopilotDelegationEngine;
  readonly ledger: ChosenForYouLedger;
}

const STAGE_META_KEY = "discovery_project_stage";

/**
 * Adapts `DiscoveryDbRepo` + `ProjectStateDb` to the `DecisionStore` interface
 * expected by `StageDepthController`, `AutopilotDelegationEngine`,
 * `AcceptAllRecommendedAction`, and `ChosenForYouLedger`.
 */
class StateDbDepthDecisionStore {
  readonly workItemId: string;

  constructor(
    private readonly runtime: ActiveProjectRuntime,
    private readonly catalog: readonly DepthCatalogEntry[],
    private readonly defaultStage: ProjectStage,
    private readonly now: () => number,
  ) {
    this.workItemId = runtime.workItemId;
  }

  run<T>(_origin: string, _summary: string, work: () => T): T {
    return work();
  }

  persistedStage(): ProjectStage {
    const raw = this.runtime.stateDb.getMeta(STAGE_META_KEY);
    if (raw !== null && isProjectStage(raw)) return raw;
    return this.defaultStage;
  }

  writeStage(stage: ProjectStage): void {
    this.runtime.stateDb.setMeta(STAGE_META_KEY, stage);
  }

  list(): DepthDecision[] {
    return this.runtime.discovery.repo.listDecisions().map((record) => this.toDepthDecision(record));
  }

  require(criterionId: string): DepthDecision {
    const found = this.runtime.discovery.repo.findDecisionByCriterion(this.workItemId, criterionId);
    if (!found) throw new Error(`unknown criterion ${criterionId}`);
    return this.toDepthDecision(found);
  }

  save(decision: DepthDecision): DepthDecision {
    const current = this.runtime.discovery.repo.getDecision(decision.nodeId);
    if (!current) throw new Error(`missing decision ${decision.nodeId}`);
    const change = this.runtime.discovery.repo.allocateChangeSet({
      origin: "kernel",
      author: "discovery",
      summary: `Save ${decision.criterionId}`,
    });
    const nextFields: DecisionFields = {
      ...stripBasisIfOpen(current.fields, decision.status),
      criterion: decision.criterionId,
      criterionId: decision.criterionId,
      status: decision.status,
      value: decision.value,
      must_ask: decision.mustAsk,
      ...(decision.basis !== undefined ? { basis: decision.basis } : {}),
      ...(decision.rationale !== undefined ? { rationale: decision.rationale } : {}),
      ...(decision.recommendedOptionId !== undefined
        ? { recommended_option_id: decision.recommendedOptionId, selectedOptionId: decision.recommendedOptionId }
        : {}),
      ...(decision.delegatedAt !== undefined ? { delegated_at: String(decision.delegatedAt) } : {}),
      ...(decision.stageAtDelegation !== undefined ? { stage_at_delegation: decision.stageAtDelegation } : {}),
    };
    const updated = this.runtime.discovery.repo.updateDecision({
      id: current.id,
      title: decision.label,
      text: decision.value ?? decision.rationale ?? decision.label,
      fields: nextFields,
      changeSetId: change.id,
      rev: change.rev,
      expectedVersion: current.version,
    });
    patchRawJsonField(this.runtime.stateDb, current.id, {
      impact_level: decision.impactLevel,
      downstream_task_count: decision.downstreamTaskCount,
      label: decision.label,
      ...(decision.decisionBadge ? { decision_badge: decision.decisionBadge } : {}),
      ...(decision.mustAskClass ? { must_ask_class: decision.mustAskClass } : {}),
      ...(decision.defaultedAt !== undefined ? { defaulted_at: decision.defaultedAt } : {}),
    });
    return this.toDepthDecision(updated);
  }

  appendScope(): void {
    void this.now();
  }

  private toDepthDecision(record: DecisionRecord): DepthDecision {
    const raw = readNodeFieldsRaw(this.runtime.stateDb, record.id);
    const entry = this.catalog.find((item) => item.criterionId === record.fields.criterion);
    const status = toDepthStatus(record.fields.status);
    return {
      nodeId: record.id,
      version: record.version,
      criterionId: record.fields.criterion,
      label: typeof raw.label === "string" && raw.label.length > 0 ? raw.label : (entry?.label ?? record.title),
      status,
      value: typeof record.fields.value === "string" ? record.fields.value : null,
      workItemId: this.workItemId,
      impactLevel: entry?.riskTier ?? "medium",
      downstreamTaskCount: entry?.downstreamTaskCount ?? 1,
      mustAsk:
        record.fields.must_ask === true ||
        raw.must_ask === true ||
        entry?.mustAskClass !== null ||
        isDecisionMustAsk(this.runtime.stateDb, record.id),
      ...(record.fields.basis ? { basis: record.fields.basis } : {}),
      ...(record.fields.rationale ? { rationale: record.fields.rationale } : {}),
      ...(record.fields.recommended_option_id ? { recommendedOptionId: record.fields.recommended_option_id } : {}),
      ...(record.fields.delegated_at && /^\d+$/.test(record.fields.delegated_at)
        ? { delegatedAt: Number(record.fields.delegated_at) }
        : {}),
      ...(record.fields.stage_at_delegation && isProjectStage(record.fields.stage_at_delegation)
        ? { stageAtDelegation: record.fields.stage_at_delegation }
        : {}),
      ...(typeof raw.decision_badge === "string" ? { decisionBadge: raw.decision_badge } : {}),
      ...(entry?.domain ? { domain: entry.domain } : {}),
      ...(entry?.conflict || status === "conflict" ? { conflict: true } : {}),
      ...(entry?.highRiskSpecExpander ? { highRiskSpecExpander: true } : {}),
      ...(entry?.ambiguousBrownfield ? { ambiguousBrownfield: true } : {}),
    };
  }
}

function stripBasisIfOpen(fields: DecisionFields, status: string): DecisionFields {
  if (status === "settled") return fields;
  const copy = { ...fields };
  delete (copy as Record<string, unknown>).basis;
  return copy;
}

function toDepthStatus(status: DecisionFields["status"]): DepthDecision["status"] {
  if (status === "settled" || status === "conflict" || status === "partial" || status === "missing") {
    return status;
  }
  return "open";
}

function toSelectorStatus(status: DecisionFields["status"]): CriterionState["status"] {
  if (status === "asked") return "open";
  return status;
}

function buildCatalogPack(
  decisions: readonly DecisionRecord[],
  projectLocalQuestions: readonly ProjectLocalCriticQuestion[] = [],
): CatalogPackData {
  const corpus = tryLoadCorpusBundle();
  const corpusByCriterion = new Map<string, LoadedQuestion>();
  const inferenceRules = new Map<string, readonly string[]>();

  if (corpus) {
    for (const q of corpus.questions) {
      const primary = q.criteria[0];
      if (primary && !corpusByCriterion.has(primary)) corpusByCriterion.set(primary, q);
    }
    for (const q of corpus.questions) {
      for (const criterionId of q.criteria.slice(1)) {
        if (criterionId in BUILTIN_CRITERIA) continue;
        if (corpusByCriterion.has(criterionId)) continue;
        corpusByCriterion.set(criterionId, q);
      }
      for (const criterionId of q.criteria) {
        if (q.allowed_inference_rules.length > 0 && !inferenceRules.has(criterionId)) {
          inferenceRules.set(criterionId, q.allowed_inference_rules);
        }
      }
    }
  }

  const projectLocalByCriterion = new Map<string, ProjectLocalCriticQuestion>();
  for (const plq of projectLocalQuestions) {
    projectLocalByCriterion.set(plq.criterion_id, plq);
  }

  const baseCriteria = new Set([
    ...mappedCriterionIds(),
    ...decisions.map((d) => d.fields.criterion),
    ...projectLocalQuestions.map((q) => q.criterion_id),
  ]);
  const depthCatalog: DepthCatalogEntry[] = [];
  const questions: CatalogQuestion[] = [];

  for (const criterionId of baseCriteria) {
    const projectLocal = projectLocalByCriterion.get(criterionId);
    if (projectLocal) {
      const options = projectLocal.options.map((opt) => ({
        id: opt.id,
        label: opt.consequence.length > 0 ? `${opt.label} — ${opt.consequence}` : opt.label,
      }));
      const recOption = projectLocal.options.find((opt) => opt.recommended) ?? projectLocal.options[0];
      const recommendations = (["prototype", "mvp", "production"] as const).map((stage) => ({
        stage,
        optionId: recOption?.id ?? "recommended",
        rationale: projectLocal.why_it_matters,
        safeForLowerStage: stage !== "production",
      }));
      depthCatalog.push({
        criterionId,
        label: projectLocal.title,
        riskTier: projectLocal.risk_tier,
        reworkCost: projectLocal.risk_tier === "critical" ? "hard" : "moderate",
        downstreamTaskCount: projectLocal.risk_tier === "critical" ? 5 : 3,
        options,
        recommendations,
        stageApplicability: { prototype: true, mvp: true, production: true },
        strongConventionStages: ["prototype", "mvp"],
        evidenceSettled: false,
        mustAskClass: "core_workflow",
        domain: "workflow",
        deploymentObvious: false,
        materialOptionDifference: true,
        conflict: false,
        highRiskSpecExpander: false,
        ambiguousBrownfield: false,
      });
      questions.push({
        id: projectLocal.question_id,
        text: projectLocal.question,
        options: options.map((opt, index) => ({
          id: opt.id,
          label: opt.label,
          recommended: opt.id === recOption?.id || (recOption === undefined && index === 0),
        })),
        targetCriteria: [criterionId],
        requiresSettled: [],
        touches: ["interactive_ui"],
        catalogPriority: 1,
        complex: true,
        conflictResolution: false,
        mustAsk: true,
        bundleGroup: null,
        whyAsking: projectLocal.why_it_matters,
        projectLocal: true,
      });
      continue;
    }

    const builtin = BUILTIN_CRITERIA[criterionId];
    const fromCorpus = corpusByCriterion.get(criterionId);
    const corpusOptions = fromCorpus?.options.map((opt) => ({
      id: opt.id,
      label: opt.consequences ? `${opt.label} (${opt.consequences})` : opt.label,
    }));
    const options =
      (corpusOptions && corpusOptions.length > 0 ? corpusOptions : builtin?.options) ??
      [
        { id: "recommended", label: "Use recommended setup" },
        { id: "custom", label: "Specify custom behavior" },
      ];
    const recommendations = fromCorpus
      ? (["prototype", "mvp", "production"] as const).map((stage) => ({
          stage,
          optionId: fromCorpus.stage_recommendations[stage].option,
          rationale: fromCorpus.stage_recommendations[stage].rationale,
          safeForLowerStage: true,
        }))
      : builtin?.recommendations ?? [
          {
            stage: "prototype" as const,
            optionId: options[0]?.id ?? "recommended",
            rationale: "Keeps the first demo focused.",
            safeForLowerStage: true,
          },
          {
            stage: "mvp" as const,
            optionId: options[0]?.id ?? "recommended",
            rationale: "Clean default for MVP.",
            safeForLowerStage: true,
          },
          {
            stage: "production" as const,
            optionId: options[0]?.id ?? "recommended",
            rationale: "Standard baseline.",
            safeForLowerStage: false,
          },
        ];

    const mustAsk =
      fromCorpus?.must_ask ??
      builtin?.mustAsk ??
      (criterionId === "product.purpose" || criterionId === "product.audience" || criterionId === "workflows.primary");
    const mustAskClass =
      builtin?.mustAskClass ??
      (criterionId === "workflows.primary"
        ? "core_workflow"
        : criterionId === "deploy.target"
          ? "deployment_target"
          : null);

    depthCatalog.push({
      criterionId,
      label: builtin?.label ?? fromCorpus?.title ?? criterionId,
      riskTier: fromCorpus?.risk_tier ?? builtin?.riskTier ?? "medium",
      reworkCost:
        fromCorpus !== undefined
          ? fromCorpus.reversibility === "irreversible"
            ? "hard"
            : fromCorpus.reversibility === "costly"
              ? "moderate"
              : "easy"
          : builtin?.reworkCost ?? "easy",
      downstreamTaskCount: builtin?.downstreamTaskCount ?? (fromCorpus?.impact === "critical" ? 4 : 2),
      options,
      recommendations,
      stageApplicability:
        fromCorpus?.stage_applicability ??
        builtin?.stageApplicability ?? { prototype: true, mvp: true, production: true },
      strongConventionStages: ["prototype", "mvp"],
      evidenceSettled: false,
      mustAskClass,
      domain: builtin?.domain ?? inferDomainFromCorpus(fromCorpus),
      deploymentObvious: builtin?.deploymentObvious ?? false,
      materialOptionDifference: false,
      conflict: false,
      highRiskSpecExpander: false,
      ambiguousBrownfield: false,
    });

    const recOptionId = recommendations.find((r) => r.stage === "mvp")?.optionId ?? options[0]?.id;
    questions.push({
      id: builtin?.questionId ?? fromCorpus?.id ?? `Q-${criterionId.replaceAll(".", "-")}`,
      text: fromCorpus?.title ?? builtin?.questionText ?? `How should we handle ${criterionId}?`,
      options: options.map((opt, index) => ({
        id: opt.id,
        label: opt.label,
        recommended: opt.id === recOptionId || (recOptionId === undefined && index === 0),
      })),
      targetCriteria: [criterionId],
      requiresSettled: [],
      touches: builtin?.touches ?? ["interactive_ui"],
      catalogPriority:
        builtin?.priority ??
        (/^(?:product\.|payments\.|billing\.)/i.test(criterionId)
          ? 2
          : /^(?:web\.|auth\.needed|auth\.roles)/i.test(criterionId)
            ? 3
            : fromCorpus?.must_ask
              ? 6
              : 8),
      complex: false,
      conflictResolution: false,
      mustAsk,
      bundleGroup: null,
      whyAsking: fromCorpus?.explain ?? builtin?.whyAsking ?? "Clarifies a key build choice.",
      projectLocal: false,
    });
  }

  return { depthCatalog, questions, inferenceRules };
}

function readProjectLocalQuestions(stateDb: ProjectStateDb): ProjectLocalCriticQuestion[] {
  const raw = stateDb.getMeta(META_PROJECT_LOCAL_QUESTIONS);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as ProjectLocalCriticQuestion[]) : [];
  } catch (error) {
    if (error instanceof SyntaxError) return [];
    throw error;
  }
}

function parseCriticBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function readStringListMeta(stateDb: ProjectStateDb, key: string): string[] {
  try {
    const raw = stateDb.getMeta(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch (error) {
    if (error instanceof SyntaxError) return [];
    throw error;
  }
}

function inferDomainFromCorpus(q: LoadedQuestion | undefined): DepthCatalogEntry["domain"] {
  if (!q) return "general";
  const packs = q.domains.join(" ").toLowerCase();
  if (packs.includes("auth")) return "authentication";
  if (packs.includes("payment")) return "payments";
  if (packs.includes("privacy")) return "sensitive_data";
  if (packs.includes("data")) return "data_model";
  return "general";
}

function packIdFromSourceFile(sourceFile: string): string {
  const base = sourceFile.replace(/^.*[/\\]/, "").replace(/\.ya?ml$/i, "").toLowerCase();
  return base;
}

function extractNegativeConstraints(transcript: string): string[] {
  const out: string[] = [];
  if (/\b(?:free and local only|no paid|no payments?|no billing|no subscription|without payment)\b/i.test(transcript)) {
    out.push("no_payments", "no_paid_services");
  }
  if (/\blocal only|local browser|runs locally\b/i.test(transcript)) {
    out.push("local_only");
  }
  return out;
}

function resolveActivatedPackIds(
  transcript: string,
  decisions: readonly DecisionRecord[],
  openingReview: OpeningReviewResult | null,
  negativeConstraints: readonly string[],
): string[] {
  const packs = new Set<string>(["core"]);
  const combined = [
    transcript,
    ...decisions.map((d) => `${d.fields.criterion} ${String(d.fields.value ?? "")}`),
  ].join("\n");

  const addDomain = (pack: string): void => {
    const p = pack.trim().toLowerCase();
    if (!p) return;
    if (p === "payments" && negativeConstraints.includes("no_payments")) return;
    if ((p === "mobile" || p === "native_mobile") && !/\bnative (?:ios|android|mobile)|react native|flutter|expo\b/i.test(combined)) {
      return;
    }
    if (p === "desktop" && !/\b(?:electron|tauri|desktop app)\b/i.test(combined)) return;
    if (p === "browser-extension" && !/\b(?:browser extension|chrome extension|manifest v3|mv3)\b/i.test(combined)) return;
    packs.add(p === "privacy" ? "privacy-scale-obs" : p);
  };

  if (openingReview?.ok) {
    for (const d of [...openingReview.certainDomains, ...openingReview.uncertainDomains]) {
      addDomain(d.pack);
    }
  }
  if (/\b(?:web|browser|react|swipe|matching|profile|feed|tinder|chat|screen|page)\b/i.test(combined)) {
    packs.add("web");
  }
  if (/\b(?:sign[- ]?up|sign[- ]?in|log[- ]?in|auth(?:entication|orization|n|z)?|oauth|sso|otp|password|magic link|account|role|permission|onboarding)\b/i.test(combined)) {
    packs.add("auth");
  }
  if (/\b(?:data|database|sqlite|storage|photo|upload|record|entity|match|profile)\b/i.test(combined)) {
    packs.add("data");
  }
  if (/\b(?:otp|email|notification|alert|message|messaging|chat|realtime)\b/i.test(combined)) {
    packs.add("notifications");
  }
  if (/\b(?:privacy|personal data|moderation|report|block|abuse|photo|limit|rate limit)\b/i.test(combined)) {
    packs.add("privacy-scale-obs");
  }
  if (/\b(?:api|endpoint|rest|graphql|webhook)\b/i.test(combined)) {
    packs.add("api");
  }
  if (/\b(?:payment(?:s| processing)?|buy now|purchase|stripe|billing|subscription|checkout|paid plan|credit card)\b/i.test(combined) && !negativeConstraints.includes("no_payments")) {
    packs.add("payments");
  }
  return [...packs];
}

const DOMAIN_RETRIGGER_KEYWORD_RE =
  /\b(?:firebase|supabase|postgres|prisma|drizzle|stripe|paypal|checkout|seller|marketplace|vendor|next\.?js|remix|express|guest|webhook|upload|storage|variant|shipping|geolocation)\b/i;

const FULL_STACK_SIGNAL_RE =
  /\b(?:full[- ]?stack|authentication|database|postgres|prisma|firebase|supabase|next\.?js|stripe|payment processing|checkout)\b/i;

const B2B_MULTI_TENANT_SIGNAL_RE =
  /\b(?:team|org|organization|workspace|tenant|multi[- ]?tenant|b2b|enterprise|company account|saas)\b/i;

function shouldReevaluateDiscoveryForAnswer(freeText: string): boolean {
  const trimmed = freeText.trim();
  if (trimmed.length >= 60) return true;
  return trimmed.length >= 10 && DOMAIN_RETRIGGER_KEYWORD_RE.test(trimmed);
}

function corpusAppliesWhenMatches(
  question: LoadedQuestion,
  activatedPacks: ReadonlySet<string>,
  combinedContext: string,
  denyPayments: boolean,
): boolean {
  const billingActive =
    !denyPayments &&
    (activatedPacks.has("payments") ||
      /\b(?:stripe|billing|subscription|checkout|buy now|payment|paid)\b/i.test(combinedContext));
  const isB2B = B2B_MULTI_TENANT_SIGNAL_RE.test(combinedContext);

  for (const clause of question.applies_when) {
    const criterion = clause.criterion;
    const expected = clause.equals?.toLowerCase() ?? "";
    if (!expected) continue;
    if (criterion === "billing.activation") {
      const expectsActive = expected === "active" || expected === "yes" || expected === "true";
      if (expectsActive && !billingActive) return false;
    }
    if (criterion === "auth.mode" && /\b(?:no auth|public only|without login)\b/i.test(combinedContext)) {
      if (expected !== "none" && expected !== "public") return false;
    }
  }
  if ((question.id === "Q-AUTH-05" || question.criteria.includes("auth.tenant_isolation")) && !isB2B) {
    return false;
  }
  return true;
}

function selectHighSignalCorpusQuestions(
  questions: readonly LoadedQuestion[],
  activatedPacks: readonly string[],
  existingCriteria: ReadonlySet<string>,
  negativeConstraints: readonly string[],
  transcript: string,
  decisions: readonly DecisionRecord[],
  limit: number,
): LoadedQuestion[] {
  const packSet = new Set(activatedPacks);
  const denyPayments = negativeConstraints.includes("no_payments");
  const combinedContext = [
    transcript,
    ...decisions.map((d) => `${d.fields.criterion} ${String(d.fields.value ?? "")}`),
  ].join("\n");

  const score = (item: LoadedQuestion): number => {
    const criterion = item.criteria[0] ?? "";
    const pack = packIdFromSourceFile(item.source_file);
    const domainBoost =
      pack === "payments" || /^(?:payments|billing)\./i.test(criterion)
        ? 4
        : pack === "web" || /^(?:product|web)\./i.test(criterion)
          ? 3
          : 0;
    return (
      (item.must_ask ? 10 : 0) +
      (item.risk_tier === "critical" ? 5 : item.risk_tier === "high" ? 2 : 0) +
      domainBoost
    );
  };

  const candidatesByPack = new Map<string, LoadedQuestion[]>();
  const seenCriteria = new Set<string>(existingCriteria);

  for (const q of questions) {
    if (q.status !== "active") continue;
    const pack = packIdFromSourceFile(q.source_file);
    if (!packSet.has(pack)) continue;
    const primaryCriterion = q.criteria[0];
    if (!primaryCriterion || seenCriteria.has(primaryCriterion)) continue;
    if (denyPayments && (pack === "payments" || /^(?:payments|billing|subscription)\b/i.test(primaryCriterion))) {
      continue;
    }
    if (!corpusAppliesWhenMatches(q, packSet, combinedContext, denyPayments)) continue;
    if (!q.must_ask && q.risk_tier !== "critical" && q.risk_tier !== "high") continue;
    seenCriteria.add(primaryCriterion);
    const list = candidatesByPack.get(pack) ?? [];
    list.push(q);
    candidatesByPack.set(pack, list);
  }

  for (const list of candidatesByPack.values()) {
    list.sort((a, b) => score(b) - score(a));
  }

  const perPackQuota = new Map<string, number>([
    ["payments", 2],
    ["web", 2],
    ["auth", 2],
    ["data", 1],
    ["privacy-scale-obs", 1],
    ["notifications", 1],
    ["api", 1],
    ["core", 1],
  ]);
  const selected: LoadedQuestion[] = [];
  const selectedIds = new Set<string>();
  const packOrder = ["payments", "web", "auth", "notifications", "api", "privacy-scale-obs", "data", "core", ...packSet];

  for (const pack of packOrder) {
    if (selected.length >= limit) break;
    const pool = candidatesByPack.get(pack);
    if (!pool || pool.length === 0) continue;
    const quota = perPackQuota.get(pack) ?? 1;
    let taken = 0;
    for (const q of pool) {
      if (selected.length >= limit || taken >= quota) break;
      if (selectedIds.has(q.id)) continue;
      selected.push(q);
      selectedIds.add(q.id);
      taken += 1;
    }
  }

  if (selected.length < limit) {
    const remaining = [...candidatesByPack.values()]
      .flat()
      .filter((q) => !selectedIds.has(q.id))
      .sort((a, b) => score(b) - score(a));
    for (const q of remaining) {
      if (selected.length >= limit) break;
      selected.push(q);
      selectedIds.add(q.id);
    }
  }
  return selected;
}

function selectActiveSeams(
  seams: readonly { readonly id: string; readonly title: string; readonly activates_when: readonly string[]; readonly rules_activated: readonly string[] }[],
  activatedPacks: readonly string[],
  transcript: string,
) {
  const tokens = new Set<string>([...activatedPacks]);
  if (/\b(?:auth|login|otp|signup|session)\b/i.test(transcript)) tokens.add("auth");
  if (/\b(?:auth|login|signup|session)\b/i.test(transcript)) tokens.add("authn");
  if (/\b(?:photo|image|upload|media|file)\b/i.test(transcript)) tokens.add("storage");
  if (/\b(?:db|sqlite|sql|profile|match|product)\b/i.test(transcript)) tokens.add("data");
  if (/\b(?:web|page|form|swipe|react|next\.?js|ui)\b/i.test(transcript)) tokens.add("route");
  if (/\b(?:payment|checkout|stripe|buy now|order)\b/i.test(transcript)) tokens.add("payment");
  return seams.filter((seam) => {
    const hay = `${seam.title} ${seam.activates_when.join(" ")}`.toLowerCase();
    return [...tokens].some((tok) => hay.includes(tok));
  });
}

interface BuiltinCriterionDef {
  readonly questionId: string;
  readonly label: string;
  readonly questionText: string;
  readonly whyAsking: string;
  readonly riskTier: DepthCatalogEntry["riskTier"];
  readonly reworkCost: DepthCatalogEntry["reworkCost"];
  readonly downstreamTaskCount: number;
  readonly mustAsk: boolean;
  readonly mustAskClass: DepthCatalogEntry["mustAskClass"];
  readonly domain: DepthCatalogEntry["domain"];
  readonly deploymentObvious: boolean;
  readonly touches: CatalogQuestion["touches"];
  readonly priority: number;
  readonly stageApplicability: Readonly<Record<ProjectStage, boolean>>;
  readonly options: readonly { readonly id: string; readonly label: string }[];
  readonly recommendations: DepthCatalogEntry["recommendations"];
}

const BUILTIN_CRITERIA: Readonly<Record<string, BuiltinCriterionDef>> = {
  "product.purpose": {
    questionId: "Q-CORE-PURPOSE",
    label: "Main product goal",
    questionText: "What is the main outcome a user should accomplish in the first version?",
    whyAsking: "Decides the core product goal so every screen and check supports it.",
    riskTier: "critical",
    reworkCost: "hard",
    downstreamTaskCount: 5,
    mustAsk: true,
    mustAskClass: "core_workflow",
    domain: "general",
    deploymentObvious: false,
    touches: ["user_content"],
    priority: 1,
    stageApplicability: { prototype: true, mvp: true, production: true },
    options: [
      { id: "browse_and_match", label: "Browse profiles and record matches", },
      { id: "manage_entries", label: "Create, view, and update items" },
    ],
    recommendations: [
      { stage: "prototype", optionId: "browse_and_match", rationale: "Focuses on the primary user action.", safeForLowerStage: true },
      { stage: "mvp", optionId: "browse_and_match", rationale: "Keeps the first MVP tightly scoped.", safeForLowerStage: true },
      { stage: "production", optionId: "browse_and_match", rationale: "Matches the stated goal.", safeForLowerStage: false },
    ],
  },
  "product.audience": {
    questionId: "Q-CORE-AUDIENCE",
    label: "First users",
    questionText: "Who will use this first: a known group or anyone who opens the link?",
    whyAsking: "Decides whether sign-up, onboarding, or public access rules are needed.",
    riskTier: "critical",
    reworkCost: "hard",
    downstreamTaskCount: 4,
    mustAsk: true,
    mustAskClass: "core_workflow",
    domain: "general",
    deploymentObvious: false,
    touches: ["user_content"],
    priority: 2,
    stageApplicability: { prototype: true, mvp: true, production: true },
    options: [
      { id: "known_group", label: "A known group of owners or team members" },
      { id: "public_users", label: "Any visitor on the web" },
    ],
    recommendations: [
      { stage: "prototype", optionId: "known_group", rationale: "Avoids complex public onboarding.", safeForLowerStage: true },
      { stage: "mvp", optionId: "known_group", rationale: "Serves the named users directly.", safeForLowerStage: true },
      { stage: "production", optionId: "known_group", rationale: "Requires explicit expansion before opening publicly.", safeForLowerStage: false },
    ],
  },
  "workflows.primary": {
    questionId: "Q-CORE-WORKFLOW",
    label: "Core workflow and completion state",
    questionText: "When a user finishes the main workflow, what should happen next on screen?",
    whyAsking: "Defines the end-to-end user flow and acceptance check.",
    riskTier: "critical",
    reworkCost: "hard",
    downstreamTaskCount: 5,
    mustAsk: true,
    mustAskClass: "core_workflow",
    domain: "workflow",
    deploymentObvious: false,
    touches: ["interactive_ui"],
    priority: 3,
    stageApplicability: { prototype: true, mvp: true, production: true },
    options: [
      { id: "show_matches_list", label: "Record the choice and show a saved matches list" },
      { id: "reset_deck", label: "Save the choice and allow re-browsing" },
    ],
    recommendations: [
      { stage: "prototype", optionId: "show_matches_list", rationale: "Gives an immediate visible result.", safeForLowerStage: true },
      { stage: "mvp", optionId: "show_matches_list", rationale: "Provides clear feedback after actions.", safeForLowerStage: true },
      { stage: "production", optionId: "show_matches_list", rationale: "Keeps state transitions predictable.", safeForLowerStage: false },
    ],
  },
  "delivery.platform": {
    questionId: "Q-CORE-PLATFORM",
    label: "Delivery platform",
    questionText: "Which browser or device experience should we prioritize first?",
    whyAsking: "Sets layout defaults and responsive breakpoints.",
    riskTier: "medium",
    reworkCost: "moderate",
    downstreamTaskCount: 2,
    mustAsk: false,
    mustAskClass: null,
    domain: "deployment",
    deploymentObvious: true,
    touches: ["interactive_ui"],
    priority: 4,
    stageApplicability: { prototype: true, mvp: true, production: true },
    options: [
      { id: "mobile_first_web", label: "Mobile-first web app in a browser" },
      { id: "desktop_web", label: "Desktop-first web app" },
    ],
    recommendations: [
      { stage: "prototype", optionId: "mobile_first_web", rationale: "Works across phones and desktop browsers.", safeForLowerStage: true },
      { stage: "mvp", optionId: "mobile_first_web", rationale: "Matches responsive web delivery.", safeForLowerStage: true },
      { stage: "production", optionId: "mobile_first_web", rationale: "Covers mobile and desktop users.", safeForLowerStage: false },
    ],
  },
  "actors.roles": {
    questionId: "Q-CORE-ROLES",
    label: "User roles and permissions",
    questionText: "Should everyone have the same view, or do owners and admins need separate roles?",
    whyAsking: "Decides whether role checks and separate navigation are required.",
    riskTier: "medium",
    reworkCost: "moderate",
    downstreamTaskCount: 2,
    mustAsk: false,
    mustAskClass: null,
    domain: "authentication",
    deploymentObvious: false,
    touches: ["authn", "authz"],
    priority: 5,
    stageApplicability: { prototype: false, mvp: true, production: true },
    options: [
      { id: "single_role", label: "Single shared user role (no login wall)" },
      { id: "owner_and_admin", label: "Separate owner accounts and admin role" },
    ],
    recommendations: [
      { stage: "prototype", optionId: "single_role", rationale: "Keeps the first demo frictionless.", safeForLowerStage: true },
      { stage: "mvp", optionId: "single_role", rationale: "Avoids unnecessary auth setup for local demos.", safeForLowerStage: true },
      { stage: "production", optionId: "owner_and_admin", rationale: "Protects user data in production.", safeForLowerStage: false },
    ],
  },
  "data.entities": {
    questionId: "Q-CORE-ENTITIES",
    label: "Saved items and sample data",
    questionText: "Besides the sample records, should users be able to add or edit their own entries?",
    whyAsking: "Determines whether create and edit forms are needed in addition to browsing.",
    riskTier: "medium",
    reworkCost: "moderate",
    downstreamTaskCount: 2,
    mustAsk: false,
    mustAskClass: null,
    domain: "data_model",
    deploymentObvious: false,
    touches: ["form_input"],
    priority: 6,
    stageApplicability: { prototype: true, mvp: true, production: true },
    options: [
      { id: "sample_plus_add", label: "Preload sample items and allow adding more" },
      { id: "sample_only", label: "Start with preloaded sample items only" },
    ],
    recommendations: [
      { stage: "prototype", optionId: "sample_only", rationale: "Fastest path to a working demo deck.", safeForLowerStage: true },
      { stage: "mvp", optionId: "sample_plus_add", rationale: "Lets users test with real data after trying the sample deck.", safeForLowerStage: true },
      { stage: "production", optionId: "sample_plus_add", rationale: "Supports user-created records.", safeForLowerStage: false },
    ],
  },
  "product.stage": {
    questionId: "Q-CORE-STAGE",
    label: "Release quality level",
    questionText: "What quality target should this build aim for?",
    whyAsking: "Sets verification depth and default safeguards.",
    riskTier: "low",
    reworkCost: "easy",
    downstreamTaskCount: 1,
    mustAsk: false,
    mustAskClass: null,
    domain: "general",
    deploymentObvious: false,
    touches: ["interactive_ui"],
    priority: 7,
    stageApplicability: { prototype: false, mvp: false, production: true },
    options: [
      { id: "mvp", label: "Clean local MVP" },
      { id: "prototype", label: "Quick interactive prototype" },
    ],
    recommendations: [
      { stage: "prototype", optionId: "prototype", rationale: "Fastest demo iteration.", safeForLowerStage: true },
      { stage: "mvp", optionId: "mvp", rationale: "Balanced reliability and speed.", safeForLowerStage: true },
      { stage: "production", optionId: "mvp", rationale: "Hardened MVP baseline.", safeForLowerStage: false },
    ],
  },
  "constraints.stack_preferences": {
    questionId: "Q-CORE-STACK",
    label: "Tech stack and local storage",
    questionText: "Which stack and local storage should we use?",
    whyAsking: "Selects the framework and local persistence layer.",
    riskTier: "low",
    reworkCost: "moderate",
    downstreamTaskCount: 3,
    mustAsk: false,
    mustAskClass: null,
    domain: "general",
    deploymentObvious: false,
    touches: ["form_input"],
    priority: 8,
    stageApplicability: { prototype: false, mvp: true, production: true },
    options: [
      { id: "sqlite", label: "Static web UI + local SQLite / browser storage" },
      { id: "custom_stack", label: "Custom backend stack" },
    ],
    recommendations: [
      { stage: "prototype", optionId: "sqlite", rationale: "Free local storage with zero external setup.", safeForLowerStage: true },
      { stage: "mvp", optionId: "sqlite", rationale: "Simple local persistence suitable for browser opening.", safeForLowerStage: true },
      { stage: "production", optionId: "sqlite", rationale: "Self-contained local storage.", safeForLowerStage: false },
    ],
  },
  "deploy.target": {
    questionId: "Q-CORE-DEPLOY",
    label: "Deployment target",
    questionText: "Where should this app run when ready?",
    whyAsking: "Determines build packaging and server requirements.",
    riskTier: "medium",
    reworkCost: "moderate",
    downstreamTaskCount: 2,
    mustAsk: false,
    mustAskClass: "deployment_target",
    domain: "deployment",
    deploymentObvious: true,
    touches: ["config_env"],
    priority: 9,
    stageApplicability: { prototype: false, mvp: true, production: true },
    options: [
      { id: "local_browser", label: "Open directly in a local browser" },
      { id: "hosted_cloud", label: "Deploy to a hosted web URL" },
    ],
    recommendations: [
      { stage: "prototype", optionId: "local_browser", rationale: "Runs locally with no hosting setup.", safeForLowerStage: true },
      { stage: "mvp", optionId: "local_browser", rationale: "Matches local browser usage.", safeForLowerStage: true },
      { stage: "production", optionId: "hosted_cloud", rationale: "Accessible remotely for production users.", safeForLowerStage: false },
    ],
  },
  "constraints.deadline_budget": {
    questionId: "Q-CORE-BUDGET",
    label: "Budget and external service limits",
    questionText: "Should we keep everything free and local with no paid external services?",
    whyAsking: "Prevents adding paid APIs or cloud dependencies.",
    riskTier: "low",
    reworkCost: "easy",
    downstreamTaskCount: 1,
    mustAsk: false,
    mustAskClass: null,
    domain: "general",
    deploymentObvious: false,
    touches: ["form_input"],
    priority: 10,
    stageApplicability: { prototype: false, mvp: false, production: true },
    options: [
      { id: "local_only", label: "Free and local only (no paid services)" },
      { id: "managed_services", label: "External paid services allowed" },
    ],
    recommendations: [
      { stage: "prototype", optionId: "local_only", rationale: "Zero cost and offline friendly.", safeForLowerStage: true },
      { stage: "mvp", optionId: "local_only", rationale: "Keeps local demo free of paid dependencies.", safeForLowerStage: true },
      { stage: "production", optionId: "local_only", rationale: "Avoids unexpected recurring service bills.", safeForLowerStage: false },
    ],
  },
};

function buildCriterionStates(
  stateDb: ProjectStateDb,
  decisions: readonly DecisionRecord[],
  catalog: readonly DepthCatalogEntry[],
): CriterionState[] {
  return decisions.map((decision) => {
    const raw = readNodeFieldsRaw(stateDb, decision.id);
    const entry = catalog.find((item) => item.criterionId === decision.fields.criterion);
    const skipCount = typeof raw.skip_count === "number" ? raw.skip_count : 0;
    const askCount = typeof raw.ask_count === "number" ? raw.ask_count : 0;
    const mustAsk =
      decision.fields.must_ask === true ||
      raw.must_ask === true ||
      entry?.mustAskClass !== null ||
      isDecisionMustAsk(stateDb, decision.id);

    return {
      id: decision.fields.criterion,
      decisionId: decision.id,
      label: entry?.label ?? decision.title,
      status: toSelectorStatus(decision.fields.status),
      mustAsk,
      scope: "leaf",
      askCount,
      lastAskedTurn: null,
      skipCount,
      ambiguous: decision.fields.needs_confirmation === true,
      requiresSettled: [],
    };
  });
}

function findCatalogQuestion(
  questions: readonly CatalogQuestion[],
  questionId: string,
  criterionId: string,
): CatalogQuestion | undefined {
  return (
    questions.find((q) => q.id === questionId) ??
    questions.find((q) => q.targetCriteria.includes(criterionId))
  );
}

function toDiscoveryReadiness(report: ReadinessReport, stateDb: ProjectStateDb): DiscoveryReadiness {
  const blockers: DiscoveryReadinessBlocker[] = [];
  for (const item of report.drilldown.conflicts) {
    blockers.push({ decisionId: item.decisionId, criterionId: item.criterionId, label: item.label, kind: "conflict" });
  }
  for (const item of report.drilldown.mustAsk) {
    blockers.push({ decisionId: item.decisionId, criterionId: item.criterionId, label: item.label, kind: "must_ask" });
  }
  for (const item of report.drilldown.openStandard) {
    blockers.push({ decisionId: item.decisionId, criterionId: item.criterionId, label: item.label, kind: "open_standard" });
  }
  for (const item of report.drilldown.pendingVerification) {
    blockers.push({
      decisionId: item.decisionId,
      criterionId: item.criterionId,
      label: item.label,
      kind: "pending_verification",
    });
  }
  for (const item of report.drilldown.blockedByPrereqScope) {
    blockers.push({ decisionId: item.decisionId, criterionId: item.criterionId, label: item.label, kind: "prereq" });
  }
  void stateDb;
  const { counts } = report;
  return {
    known: {
      settledTotal: counts.settledTotal,
      activeDenominator: counts.activeDenominator,
      explicitCount: counts.settledExplicit,
      derivedCount: counts.settledDerived,
      delegatedCount: counts.settledDelegated,
      defaultedCount: counts.settledDefaulted,
      observedCount: counts.settledObserved,
      deferredCount: counts.deferred,
      openMustAsk: counts.openMustAsk,
      openStandard: counts.openStandard,
      partial: counts.partial,
      missing: counts.missing,
      conflict: counts.conflict,
      pendingVerification: counts.pendingVerification,
      blockingCount: counts.blockingCount,
    },
    canStart: {
      ready: report.isReadyToPlan && counts.activeDenominator > 0,
      disposition: report.disposition,
      headline: report.headline,
      blockers,
    },
  };
}

function emptySnapshotSection(): DiscoverySnapshotSection {
  return {
    phase: "discovering",
    readiness: {
      known: {
        settledTotal: 0,
        activeDenominator: 0,
        explicitCount: 0,
        derivedCount: 0,
        delegatedCount: 0,
        defaultedCount: 0,
        observedCount: 0,
        deferredCount: 0,
        openMustAsk: 0,
        openStandard: 0,
        partial: 0,
        missing: 0,
        conflict: 0,
        pendingVerification: 0,
        blockingCount: 0,
      },
      canStart: {
        ready: false,
        disposition: "awaiting_definition",
        headline: "Awaiting project definition",
        blockers: [],
      },
    },
    currentCard: null,
    chosenForYou: [],
    autopilotState: { ...DEFAULT_AUTOPILOT_STATE },
    openingReview: null,
    historySummary: {
      turnCount: 0,
      lastUpdatedAt: null,
      settledCriteria: [],
      deferredCriteria: [],
    },
  };
}

interface DelegatedContradictionRule {
  readonly criterionId: string;
  readonly expectedDelegatedPattern: RegExp;
  readonly contradictingPattern: RegExp;
  readonly negationPattern?: RegExp;
  readonly conflictReason: string;
}

const DELEGATED_CONTRADICTION_RULES: readonly DelegatedContradictionRule[] = [
  {
    criterionId: "actors.roles",
    expectedDelegatedPattern: /single_role|single_user|no login wall|same view/i,
    contradictingPattern:
      /\b(signups?|sign[\s-]?ups?|login|accounts?|multi[\s-]?user|admin|roles?|permissions?|auth(?:entication|orization)?)\b/i,
    negationPattern: /\b(no login|no signup|no sign[\s-]?up|no accounts?|without login|single shared user)\b/i,
    conflictReason:
      "Your message mentions accounts, signups, or roles, which conflicts with the single-role (no login wall) default.",
  },
  {
    criterionId: "deploy.target",
    expectedDelegatedPattern: /local_browser|local browser/i,
    contradictingPattern:
      /\b(hosted|cloud|vercel|netlify|heroku|render|fly\.io|public url|custom domain|production server|aws|gcp|azure)\b/i,
    negationPattern: /\b(local[\s-]?(?:only|browser)|no cloud|no hosting)\b/i,
    conflictReason:
      "Your message mentions hosted or cloud deployment, which conflicts with the local-browser default.",
  },
  {
    criterionId: "constraints.deadline_budget",
    expectedDelegatedPattern: /local_only|free and local/i,
    contradictingPattern:
      /\b(stripe|openai|anthropic|sendgrid|twilio|cloudinary|s3|paid api|third[\s-]?party api|external service|managed service)\b/i,
    negationPattern: /\b(no paid|free only|local only|no external)\b/i,
    conflictReason:
      "Your message mentions external or paid services, which conflicts with the free/local-only default.",
  },
  {
    criterionId: "constraints.stack_preferences",
    expectedDelegatedPattern: /sqlite|browser storage/i,
    contradictingPattern: /\b(postgres|postgresql|supabase|firebase|mysql|mongodb|redis|express|fastapi|django)\b/i,
    negationPattern: /\b(no backend|no postgres|local sqlite)\b/i,
    conflictReason:
      "Your message specifies another stack or database, which conflicts with the local SQLite default.",
  },
];

function formatActionChatReply(
  summary: string,
  card: DiscoveryQuestionCard | null,
  readiness: DiscoveryReadiness,
): string {
  const parts = [
    summary,
    `Readiness: ${String(readiness.known.settledTotal)}/${String(readiness.known.activeDenominator)} settled (${readiness.canStart.headline}).`,
  ];
  const lead = card?.questions[0];
  if (lead) {
    parts.push(`Next question (${lead.questionId}): ${lead.text}`);
  } else if (readiness.canStart.ready) {
    parts.push("Discovery complete. Generating architecture and plan...");
  }
  return parts.join(" ");
}

function formatDiscoveryReply(
  openingReview: OpeningReviewResult | null,
  delegatedIds: readonly string[],
  card: DiscoveryQuestionCard | null,
  readiness: DiscoveryReadiness,
): string {
  const parts: string[] = [];
  if (openingReview && openingReview.credits.length > 0) {
    const coveredNames = openingReview.credits.map((c) => `${c.criterionId}: ${c.value ?? ""}`).slice(0, 4);
    parts.push(`Understood from your prompt: ${coveredNames.join("; ")}.`);
  } else {
    parts.push("Recorded your requirements for discovery.");
  }
  if (delegatedIds.length > 0) {
    parts.push(`Chosen for you (delegated): ${delegatedIds.join(", ")}.`);
  }
  parts.push(
    `Readiness: ${String(readiness.known.settledTotal)}/${String(readiness.known.activeDenominator)} settled (${readiness.canStart.headline}).`,
  );
  const lead = card?.questions[0];
  if (lead) {
    parts.push(`Next question (${lead.questionId}): ${lead.text}`);
  } else if (readiness.canStart.ready) {
    parts.push("All required discovery criteria are settled and ready for planning.");
  }
  return parts.join(" ");
}

function resolveAnswerValue(
  cardItem: DiscoveryQuestionItem | null,
  selectedOptionIds: readonly string[],
  freeText: string,
): string {
  if (selectedOptionIds.length > 0) {
    const labels = selectedOptionIds.map((id) => {
      const option = cardItem?.options.find((opt) => opt.id === id);
      return option ? option.label : id;
    });
    if (freeText.length > 0) {
      return `${labels.join(", ")} — ${freeText}`;
    }
    return labels.join(", ");
  }
  return freeText;
}

function assertMatchingWorkItem(runtime: ActiveProjectRuntime, requestedWorkItemId?: string): void {
  if (requestedWorkItemId && requestedWorkItemId !== runtime.workItemId) {
    throw new Error(
      `Work item ${requestedWorkItemId} does not match active project work item ${runtime.workItemId}.`,
    );
  }
}

function combinedUserTranscript(turns: readonly { readonly author: "developer" | "harness"; readonly text: string }[]): string {
  return turns
    .filter((t) => t.author === "developer")
    .map((t) => t.text)
    .join("\n\n");
}

function hasDelegationLanguage(text: string): boolean {
  return /\b(choose\b.*\byourself|pick\b.*\byourself|decide\b.*\bfor\s+me|you\s+choose|your\s+choice)\b/i.test(text);
}

function extractDelegationScope(text: string): string {
  const match = /([^.]*\b(?:choose|pick|decide)\b[^.]*\byourself\b[^.]*\.?)/i.exec(text);
  return match?.[1]?.trim() ?? "Choose the stack and local storage yourself";
}

function inferDelegationLimits(text: string): string[] {
  const limits: string[] = [];
  if (/\blocal\b/i.test(text)) limits.push("local");
  if (/\bbrowser\b/i.test(text)) limits.push("browser");
  if (/\bfree\b/i.test(text)) limits.push("free");
  if (/\bsimple\b/i.test(text)) limits.push("simple");
  return limits.length > 0 ? limits : ["local"];
}

function toChatLine(turn: PersistedChatTurn): DiscoveryChatLine {
  return { id: turn.id, role: turn.role, text: turn.text };
}

function readNodeFieldsRaw(stateDb: ProjectStateDb, nodeId: string): Record<string, unknown> {
  const row = stateDb.writer.get("SELECT fields FROM nodes WHERE id = ?", [nodeId]) as
    | { fields?: unknown }
    | undefined;
  if (!row || typeof row.fields !== "string") return {};
  try {
    const parsed = JSON.parse(row.fields) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch (error) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

function patchRawJsonField(
  stateDb: ProjectStateDb,
  nodeId: string,
  patch: Readonly<Record<string, unknown>>,
): void {
  const current = readNodeFieldsRaw(stateDb, nodeId);
  const merged = { ...current, ...patch };
  const json = JSON.stringify(merged);
  // Note: nodes_version_guard requires version bump or updating via json_set?
  // Wait: let's check if nodes_version_guard fires on fields update!
  const row = stateDb.writer.get("SELECT version FROM nodes WHERE id = ?", [nodeId]) as
    | { version?: number }
    | undefined;
  if (!row) return;
  const changeId = `cs-meta-${crypto.randomUUID()}`;
  stateDb.writer.transaction(() => {
    stateDb.writer.run(
      `INSERT INTO change_sets(id, rev, origin, author, created_at, summary)
       VALUES (?, (SELECT COALESCE(MAX(rev), 0) + 1 FROM change_sets), 'kernel', 'discovery', ?, 'Update decision metadata')`,
      [changeId, Date.now()],
    );
    const revRow = stateDb.writer.get("SELECT rev FROM change_sets WHERE id = ?", [changeId]) as { rev: number };
    stateDb.writer.run(
      "INSERT INTO meta(key, value) VALUES ('last_rev', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [String(revRow.rev)],
    );
    stateDb.writer.run(
      "UPDATE nodes SET version = version + 1, fields = ?, change_set = ?, updated_rev = ? WHERE id = ?",
      [json, changeId, revRow.rev, nodeId],
    );
  });
}

function isDecisionMustAsk(stateDb: ProjectStateDb, decisionId: string): boolean {
  const row = stateDb.writer.get(
    `SELECT sc.critical AS critical, json_extract(n.fields, '$.must_ask') AS must_ask
       FROM scope_criteria sc
       JOIN nodes n ON n.id = sc.decision
      WHERE sc.decision = ?
      ORDER BY sc.scope_rev DESC
      LIMIT 1`,
    [decisionId],
  ) as { critical?: number; must_ask?: unknown } | undefined;
  if (!row) return false;
  return row.critical === 1 || row.must_ask === 1 || row.must_ask === true || row.must_ask === "true";
}

function openingPromptText(id: OpeningRubricId): string {
  return OPENING_PROMPTS.find((item) => item.id === id)?.text ?? id;
}

function readOpeningReviewSnapshot(runtime: ActiveProjectRuntime): OpeningReviewSnapshot | null {
  const raw = runtime.stateDb.getMeta(META_OPENING_REVIEW);
  if (raw) {
    try {
      return JSON.parse(raw) as OpeningReviewSnapshot;
    } catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
  }
  const coverage = runtime.discovery.rubricCoverage(runtime.workItemId);
  const covered = OPENING_RUBRIC_IDS.filter((id) => coverage[id] === "covered");
  if (covered.length === 0) return null;
  const open = OPENING_RUBRIC_IDS.filter((id) => coverage[id] !== "covered");
  return {
    rubricsCovered: covered,
    rubricsOpen: open,
    followUp: open[0] ? { rubricId: open[0], prompt: openingPromptText(open[0]) } : null,
    creditsCount: covered.length,
    rejectedClaimsCount: 0,
  };
}

function saveOpeningReviewSnapshot(stateDb: ProjectStateDb, snapshot: OpeningReviewSnapshot): void {
  stateDb.setMeta(META_OPENING_REVIEW, JSON.stringify(snapshot));
}

function readAutopilotState(stateDb: ProjectStateDb): AutopilotState {
  const raw = stateDb.getMeta(META_AUTOPILOT_STATE);
  if (!raw) return { ...DEFAULT_AUTOPILOT_STATE };
  try {
    return JSON.parse(raw) as AutopilotState;
  } catch (error) {
    if (error instanceof SyntaxError) return { ...DEFAULT_AUTOPILOT_STATE };
    throw error;
  }
}

function saveAutopilotState(stateDb: ProjectStateDb, state: AutopilotState): void {
  stateDb.setMeta(META_AUTOPILOT_STATE, JSON.stringify(state));
}

function readOptionsVersion(stateDb: ProjectStateDb): number {
  const raw = stateDb.getMeta(META_OPTIONS_VERSION);
  if (!raw || !/^\d+$/.test(raw)) return 0;
  return Number(raw);
}

function bumpOptionsVersion(stateDb: ProjectStateDb, next: number): number {
  const current = readOptionsVersion(stateDb);
  const resolved = Math.max(current + 1, next);
  stateDb.setMeta(META_OPTIONS_VERSION, String(resolved));
  return resolved;
}

type DatabaseSyncLike = ConstructorParameters<typeof ReadinessCalculator>[0];

function bindShimArgs(args: readonly unknown[]): unknown {
  if (args.length === 0) return undefined;
  const first = args[0];
  if (
    args.length === 1 &&
    first !== null &&
    typeof first === "object" &&
    !Array.isArray(first) &&
    !(first instanceof Uint8Array)
  ) {
    return first;
  }
  return args;
}

function withDatabaseSync<T>(stateDb: ProjectStateDb, fn: (db: DatabaseSyncLike) => T): T {
  const shim = {
    prepare(sql: string) {
      const stmt = stateDb.writer.prepare(sql);
      return {
        get(...args: readonly unknown[]) {
          const bound = bindShimArgs(args);
          return bound !== undefined ? stmt.get(bound as never) : stmt.get();
        },
        all(...args: readonly unknown[]) {
          const bound = bindShimArgs(args);
          return bound !== undefined ? stmt.all(bound as never) : stmt.all();
        },
        run(...args: readonly unknown[]) {
          const bound = bindShimArgs(args);
          return bound !== undefined ? stmt.run(bound as never) : stmt.run();
        },
      };
    },
    exec(sql: string) {
      stateDb.writer.exec(sql);
    },
  };
  return fn(shim as unknown as DatabaseSyncLike);
}
