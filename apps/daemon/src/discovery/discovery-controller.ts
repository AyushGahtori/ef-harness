
import { connectionTroubleText, type ConnectionTrouble } from "@ef-harness/shared-contracts";
import { newAnswerClash } from "./answer-clash.js";
import {
  AcceptAllRecommendedAction,
  AskValueInterrogationGuard,
  AutopilotDelegationEngine,
  CatalogIndex,
  ChosenForYouLedger,
  DiscoveryPromptOrchestrator,
  LocalGreedyQuestionSelector,
  MustAskPolicyFloor,
  ReadinessCalculator,
  StageDepthController,
  WHICH_PRODUCT_QUESTION,
  describePlanningChange,
  existingCodeQuestion,
  type ExistingCodeScan,
  isTaskInstruction,
  settleExistingCodeAnswer,
  shouldAskWhichProduct,
  type DecisionRecord,
  type DepthCatalogEntry,
  type OpeningReviewResult,
  type ProjectStage,
  type ReadinessReport,
} from "@ef-harness/discovery";
import type {
  AutopilotState,
  ChosenForYouEntry,
  DiscoveryAcceptRecommendedParams,
  DiscoveryAnswerParams,
  DiscoveryAutopilotParams,
  DiscoveryQuestionCard,
  DiscoveryReadiness,
  DiscoveryRephraseParams,
  DiscoverySkipOrDeferParams,
  DiscoverySnapshotSection,
  OpeningReviewSnapshot,
} from "@ef-harness/shared-contracts";
import type { ModelGateway } from "../models/model-gateway.js";
import { FlightRecorder } from "../diagnostics/flight-recorder.js";
import {
  type ActiveProjectRuntime,
  type ProjectRuntimeManager,
} from "../project/project-runtime.js";
import {
  bumpOptionsVersion,
  type CachedAnswerResult,
  type CatalogPackData,
  combinedUserTranscript,
  projectUserTranscript,
  formatDiscoveryReply,
  META_ACTIVE_CORPUS_PACKS,
  META_ACTIVE_SEAMS,
  NO_PROVIDER_KEY_NOTICE,
  readAutopilotState,
  readOpeningReviewSnapshot,
  settledPurposeText,
  toChatLine,
  usableTurnIds,
  withDatabaseSync,
} from "./discovery-controller-support.js";
import { type DepthRuntime, StateDbDepthDecisionStore } from "./discovery-depth-store.js";
import {
  buildCatalogPack,
  readProjectLocalQuestions,
  readStringListMeta,
} from "./discovery-catalog.js";
import { emptySnapshotSection, toDiscoveryReadiness } from "./discovery-readiness.js";
import { settleFromOwnerText, takenFromText, textLine } from "./discovery-controller-text.js";
import { discoverySignals, englishOf } from "./owner-language.js";
import { ownerSources } from "./owner-text.js";
import { ASK_OWN_WORDS, rejectsGuess, chosenWords, GUESS_QUESTION_ID, guessReply, isVagueIdea, makeGuess, META_GUESS, readGuess, type Guess } from "./vague-idea.js";
import { isPlanOnly } from "./plan-only.js";
import { planChangeStates } from "../chat/plan-revision.js";
import {
  META_EXISTING_CODE_SUMMARY,
  markExistingCodeAsked,
  readExistingCodeSnapshot,
  recordExistingCodeChoice,
} from "./discovery-existing-code.js";
import {
  acceptRecommended,
  answer,
  autopilot,
  rephrase,
  skipOrDefer,
} from "./discovery-controller-actions.js";
import {
  advanceOrCloseOpenBatch,
  closeOpenBatches,
  recordOpeningDelegations,
  refreshVisibleQuestionCard,
  runOpeningStep,
  runSilentBatchLoop,
} from "./discovery-controller-batch-flow.js";
import {
  applyAskValueDelegation,
  applyDelegatedSettlement,
  delegateTheRest,
  reconcileDelegatedDefaultsFromText,
  verifyThroughEntailmentGate,
} from "./discovery-controller-entailment.js";
import {
  activateCorpusAndSeamsAndCritic,
  applyNegativeConstraintsToOpenDecisions,
  runProjectLocalCriticIfNeeded,
  writeCriticFailure,
} from "./discovery-controller-critic.js";
import { chatNoReplyError } from "./discovery-controller-support.js";
import { delegatesTheRest } from "./topic-signals.js";
export {
  NO_PROVIDER_KEY_NOTICE,
  acceptRecommendedNotice,
  shouldInvokeClarify,
} from "./discovery-controller-support.js";

export interface DiscoveryBusEvent {
  readonly type:
    | "discovery.card"
    | "discovery.readiness"
    | "discovery.chosenForYou"
    | "discovery.activity"
    | "discovery.answered";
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
  /**
   * Reads one folder (no recursion) for "read my existing code" (E6). Undefined until the folder scan RPC exists: the
   * discovery then says reading is not available and starts fresh.
   */
  readonly scanExistingCode?: ((path: string) => Promise<ExistingCodeScan>) | undefined;
}

export interface DiscoveryChatLine {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface DiscoveryChatResult {
  readonly accepted: boolean;
  /** The assistant turn that holds (or will hold) the reply. */
  readonly turnId?: string;
  readonly messages: readonly DiscoveryChatLine[];
  readonly reply: string | null;
  readonly discovery?: DiscoverySnapshotSection;
  readonly openingReview?: OpeningReviewSnapshot | null;
  readonly questionCard?: DiscoveryQuestionCard | null;
  readonly readiness?: DiscoveryReadiness;
}

/**
 * Coordinates the Phase 3 discovery question loop:
 * `opening-review@1` -> `opening-rubric-map` -> `ChosenForYouLedger` ->
 * silent `GreedyQuestionSelector` + `StageDepthController` + `batch-resolve@1` +
 * `SemanticEntailmentGate` -> `placeBatch()` + `clarify@1` -> honest two-part readiness.
 */
export class DiscoveryController {
  readonly projectRuntime: ProjectRuntimeManager;
  readonly modelGateway: ModelGateway;
  private readonly defaultProjectsRoot: string;
  private readonly defaultStage: ProjectStage;
  readonly now: () => number;
  private readonly onEvents: ((events: readonly DiscoveryBusEvent[]) => void) | undefined;
  readonly onLog: DiscoveryControllerOptions["onLog"];
  readonly flightRecorder: FlightRecorder | undefined;
  private readonly scanExistingCode: ((path: string) => Promise<ExistingCodeScan>) | undefined;
  lastCriticTrace: { ran: boolean; kept: number; dropped: number } = { ran: false, kept: 0, dropped: 0 };
  private readonly answerQueues = new Map<string, Promise<unknown>>();
  readonly recentAnswerKeys = new Map<string, CachedAnswerResult>();
  /** Why the last model creation failed (null when it succeeded or no key was saved), so chat can say why it cannot reply. */
  lastOrchestratorFailure: unknown = null;

  constructor(options: DiscoveryControllerOptions) {
    this.projectRuntime = options.projectRuntime;
    this.modelGateway = options.modelGateway;
    this.defaultProjectsRoot = options.defaultProjectsRoot;
    this.defaultStage = options.stage ?? "mvp";
    this.now = options.now ?? (() => Date.now());
    this.onEvents = options.onEvents;
    this.onLog = options.onLog;
    this.flightRecorder = options.flightRecorder;
    this.scanExistingCode = options.scanExistingCode;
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
    // A streaming assistant row with nothing to show yet stays out of the transcript.
    return this.projectRuntime
      .listTurns()
      .filter((turn) => !(turn.status === "streaming" && turn.text.length === 0))
      .map(toChatLine);
  }

  /**
   * `threadId` is the chat thread (OpenCode session) the message came from. Every model read of the transcript is scoped
   * to it, so one folder's chats do not share a discovery transcript (BUG-030). Null: a request with no thread id.
   */
  async handleUserMessage(
    rawText: string,
    target: string | null,
    opId: string,
    threadId: string | null = null,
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

    // The user row and a `streaming` assistant row are written before any model work, keyed by the op id, so a
    // retry or a restart continues the same turn instead of adding a second one.
    const begun = this.projectRuntime.beginChatTurn({ opId, text, target });
    if (begun.assistant.status === "complete") {
      return {
        accepted: true,
        messages: this.listChatMessages(),
        reply: begun.assistant.text,
        discovery: this.snapshotSectionSync(),
        questionCard: (begun.assistant.card as DiscoveryQuestionCard | null) ?? null,
        turnId: begun.assistant.id,
      };
    }

    // E6: the owner's answer to "read the existing code?" is settled before any model work. Opening a folder never
    // scans it; only a "read" answer calls the scan port, once, with the chosen path. A scan is not a model call.
    const folder = readExistingCodeSnapshot(runtime);
    const folderAnswer = await settleExistingCodeAnswer(
      { text, folder: folder.folder, state: folder.state },
      {
        scan: this.scanExistingCode,
        recordChoice: (choice) => recordExistingCodeChoice(runtime, choice),
        saveSummary: (summary) => runtime.stateDb.setMeta(META_EXISTING_CODE_SUMMARY, summary),
      },
    );

    const orchestrator = await this.tryCreateOrchestrator();
    if (!orchestrator) {
      // The chat turn records the reason and fails the RPC, so the composer shows why there is no reply.
      throw chatNoReplyError(this.lastOrchestratorFailure);
    }

    // Before the first threaded turn is written: the first thread to speak in a project takes over the legacy turns.
    if (threadId !== null) runtime.discovery.repo.claimLegacyTurns(threadId);
    // A guess is waiting for its answer: "yes" or a number means one of its choices, anything else is their own words.
    const guessed = readGuess(runtime.stateDb);
    const words = guessed ? chosenWords(guessed, text) : text;
    const lead = guessed ? undefined : this.readActiveCard()?.questions[0];
    const asked = lead ? { questionId: lead.questionId, text: lead.text } : null;
    const purposeBefore = guessed ? null : settledPurposeText(runtime);
    const sendResult = await runtime.discovery.sendAsync({
      workItemId: runtime.workItemId,
      text: words,
      target,
      opId,
      threadId,
    });
    if (guessed && rejectsGuess(text)) {
      const card = this.readActiveCard();
      this.projectRuntime.completeAssistantTurn(opId, { text: ASK_OWN_WORDS, ...(card ? { card } : {}), meta: { kind: "discovery_turn" } });
      const snapshot = this.snapshotSectionSync();
      this.emitDiscoveryUpdates(runtime.workItemId, snapshot, false);
      return {
        accepted: true,
        messages: this.listChatMessages(),
        reply: ASK_OWN_WORDS,
        discovery: snapshot,
        openingReview: snapshot.openingReview,
        questionCard: card,
        readiness: snapshot.readiness,
        turnId: begun.assistant.id,
      };
    }
    if (guessed) this.takeGuess(runtime, guessed, words, sendResult.turnId);
    // Another language is put into English once, for EF's own word rules.
    const english = await englishOf(runtime.stateDb, this.modelGateway, words);

    if (!guessed && english !== null && this.isFirstVagueIdea(runtime, english, folder.state.entries)) {
      const guess = await makeGuess(this.modelGateway, words, english === words.trim());
      const card = guess ? this.saveGuessCard(runtime, guess) : null;
      if (guess && card) {
        const reply = [folderAnswer.line, guessReply(guess)].filter((part): part is string => part !== null).join(" ");
        this.projectRuntime.completeAssistantTurn(opId, { text: reply, card, meta: { kind: "discovery_turn" } });
        const snapshot = this.snapshotSectionSync();
        this.emitDiscoveryUpdates(runtime.workItemId, snapshot, false);
        return {
          accepted: true,
          messages: this.listChatMessages(),
          reply,
          discovery: snapshot,
          openingReview: snapshot.openingReview,
          questionCard: card,
          readiness: snapshot.readiness,
          turnId: begun.assistant.id,
        };
      }
    }

    const catalogData = buildCatalogPack(
      runtime.discovery.repo.listDecisions(),
      readProjectLocalQuestions(runtime.stateDb),
    );
    const depth = this.buildDepthRuntime(runtime, catalogData, words, threadId);
    const userTranscript = projectUserTranscript(
      runtime.discovery.repo.listTurns(threadId === null ? { threadId: null } : { threadId }),
      runtime.discovery.repo.listTurns(),
    );

    const startedAt = this.now();
    try {
      this.emitActivity(runtime.workItemId, {
        active: true,
        stage: "opening_review",
        label: "Thinking — Reviewing your requirements...",
        detail: "Extracting settled criteria and evidence",
        startedAt,
      });
      this.connectionDown = false;
      this.connectionTroubleFound = null;
      this.answersUnusable = false;
      const openingReview = await this.runOpeningStep(
        runtime,
        orchestrator,
        depth,
        catalogData,
        words,
        sendResult.turnId,
        threadId,
      );

      const delegatedFromOpening = this.recordOpeningDelegations(
        runtime,
        depth,
        catalogData,
        words,
        sendResult.turnId,
        openingReview,
      );

      this.emitActivity(runtime.workItemId, {
        active: true,
        stage: "batch_resolve",
        label: "Thinking — Seeing what you have already answered...",
        detail: "Reading your words for answers",
        startedAt,
      });
      await this.runSilentBatchLoop(runtime, orchestrator, depth, catalogData, userTranscript, threadId, asked);
      this.reconcileDelegatedDefaultsFromText(runtime, userTranscript);

      this.emitActivity(runtime.workItemId, {
        active: true,
        stage: "corpus_activation",
        label: "Thinking — Choosing what to ask you...",
        detail: "Matching questions to your app",
        startedAt,
      });
      await this.activateCorpusAndSeamsAndCritic(
        runtime,
        userTranscript,
        openingReview,
        startedAt,
        usableTurnIds(runtime, threadId),
      );
      // M6, M7: what the owner's own long text, files and documents already answer is not asked.
      const read = this.connectionDown
        ? null
        : await settleFromOwnerText(
            this,
            runtime,
            buildCatalogPack(runtime.discovery.repo.listDecisions(), readProjectLocalQuestions(runtime.stateDb)),
            startedAt,
          );
      const enrichedCatalog = buildCatalogPack(
        runtime.discovery.repo.listDecisions(),
        readProjectLocalQuestions(runtime.stateDb),
      );
      const enrichedDepth = this.buildDepthRuntime(runtime, enrichedCatalog, words, threadId);
      const autoDelegated = this.applyAskValueDelegation(runtime, enrichedDepth, enrichedCatalog, userTranscript, threadId);
      if (delegatesTheRest(english ?? words)) {
        const rest = delegateTheRest(this, runtime, enrichedDepth, enrichedCatalog, words, threadId);
        if (rest.length > 0) this.closeOpenBatches(runtime, "answered");
        autoDelegated.push(...rest);
      }

      this.emitActivity(runtime.workItemId, {
        active: true,
        stage: "clarify",
        label: "Thinking — Preparing your next question...",
        detail: "Picking the question that matters most",
        startedAt,
      });
      const card = await this.refreshVisibleQuestionCard(runtime, orchestrator, enrichedDepth, enrichedCatalog);
      const snapshot = this.snapshotSectionSync();
      const names = new Map(enrichedCatalog.depthCatalog.map((entry) => [entry.criterionId, entry.label]));
      // Only what was really saved is called understood: an answer that is already settled is kept as it was.
      const saved = openingReview && { ...openingReview, credits: openingReview.credits.filter((c) => runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, c.criterionId)?.fields.value === c.value) };
      const base = formatDiscoveryReply(saved, [...delegatedFromOpening, ...autoDelegated], card, snapshot.readiness, (id) => names.get(id) ?? id, sendResult.turnId);
      // WP11: a replaced purpose is named once, and an instruction with no product asks which product to plan, once per thread.
      const planningLine = describePlanningChange(purposeBefore, settledPurposeText(runtime));
      const askWhichProduct = shouldAskWhichProduct({
        turnText: text,
        purposeSettled: settledPurposeText(runtime) !== null,
        askedBefore: runtime.discovery.repo
          .listTurns({ threadId })
          .some((turn) => turn.author === "developer" && turn.id !== sendResult.turnId && isTaskInstruction(turn.text)),
      });
      // E6: the existing-code question is asked once, in the reply, after the answer (if any) was settled above.
      const folderQuestion = existingCodeQuestion({
        text,
        folder: folder.folder,
        state: readExistingCodeSnapshot(runtime).state,
      });
      if (folderQuestion !== null) markExistingCodeAsked(runtime);
      const offlineLine = this.connectionTroubleFound !== null
        ? `I have not reviewed your last message yet. ${connectionTroubleText(this.connectionTroubleFound)}`
        : this.answersUnusable && openingReview?.ok !== true
          ? "Your AI model gave no answer I could use, so I have not read your last message yet. Send it again, or choose another model under System, Connections."
          : null;
      const reply = [offlineLine, folderAnswer.line, textLine(read, snapshot.takenFromText ?? []), planningLine, base, newAnswerClash(runtime), folderQuestion, askWhichProduct ? WHICH_PRODUCT_QUESTION : null]
        .filter((part): part is string => part !== null)
        .join(" ");

      this.projectRuntime.completeAssistantTurn(opId, {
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
        turnId: begun.assistant.id,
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

  answer(
    params: DiscoveryAnswerParams,
  ): Promise<{
    readonly accepted: boolean;
    readonly discovery: DiscoverySnapshotSection;
    readonly messages: readonly DiscoveryChatLine[];
  }> {
    return answer(this, params);
  }

  acceptRecommended(
    params: DiscoveryAcceptRecommendedParams,
  ): Promise<{
    readonly delegatedCriterionIds: readonly string[];
    readonly held: readonly { readonly criterionId: string; readonly badge: string }[];
    readonly discovery: DiscoverySnapshotSection;
    readonly messages: readonly DiscoveryChatLine[];
  }> {
    return acceptRecommended(this, params);
  }

  autopilot(
    params: DiscoveryAutopilotParams,
  ): Promise<{
    readonly autopilotState: AutopilotState;
    readonly discovery: DiscoverySnapshotSection;
    readonly messages: readonly DiscoveryChatLine[];
  }> {
    return autopilot(this, params);
  }

  skipOrDefer(
    params: DiscoverySkipOrDeferParams,
  ): Promise<{
    readonly deferred: boolean;
    readonly reason: string | null;
    readonly discovery: DiscoverySnapshotSection;
    readonly messages: readonly DiscoveryChatLine[];
  }> {
    return skipOrDefer(this, params);
  }

  rephrase(
    params: DiscoveryRephraseParams,
  ): Promise<{
    readonly questionId: string;
    readonly rephrased: boolean;
    readonly card: DiscoveryQuestionCard | null;
    readonly discovery: DiscoverySnapshotSection;
  }> {
    return rephrase(this, params);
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
        // The option's words, never its id ("no_clock_rules").
        value: catalogData.depthCatalog.find((item) => item.criterionId === entry.criterionId)?.options.find((option) => option.id === entry.chosenValue)?.label ?? entry.chosenValue,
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

    const taken = takenFromText(runtime, catalogData);
    const changes = planChangeStates(runtime.stateDb);

    return {
      phase: runtime.phase,
      readiness,
      currentCard: this.readActiveCard(),
      chosenForYou,
      ...(taken.length > 0 ? { takenFromText: taken } : {}),
      ...(changes.length > 0 ? { planChanges: changes.map((change) => ({ ...change, text: change.text.slice(0, 300) })) } : {}),
      ...(isPlanOnly(runtime.stateDb) ? { planOnly: true } : {}),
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

  /** True for the first description of an empty project that names no feature at all (situation 2). */
  private isFirstVagueIdea(runtime: ActiveProjectRuntime, english: string, folderEntries: readonly string[] | null): boolean {
    if (!isVagueIdea(english) || (folderEntries?.length ?? 0) > 0) return false;
    if (runtime.discovery.repo.listTurns().filter((turn) => turn.author === "developer").length !== 1) return false;
    return ownerSources(runtime.stateDb).length === 0;
  }

  private saveGuessCard(runtime: ActiveProjectRuntime, guess: Guess): DiscoveryQuestionCard | null {
    const decision = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, "product.purpose");
    if (!decision || decision.fields.status === "settled") return null;
    const optionsVersion = bumpOptionsVersion(runtime.stateDb, 1);
    const card: DiscoveryQuestionCard = {
      batchId: `batch-guess-${String(optionsVersion)}`,
      cursor: 0,
      status: "open",
      questions: [
        {
          decisionId: decision.id,
          questionId: GUESS_QUESTION_ID,
          criterionId: "product.purpose",
          text: `${guess.guess} Which is closest? You can also say it in your own words.`,
          whyAsking: null,
          status: "open",
          options: guess.choices.map((label, i) => ({ id: `guess_${String(i + 1)}`, label, recommended: i === 0 })),
          optionsVersion,
          mustAsk: true,
        },
      ],
    };
    runtime.stateDb.setMeta(META_GUESS, JSON.stringify(guess));
    this.projectRuntime.saveActiveCard(card);
    return card;
  }

  /** The answer to the guess says what the product is: the person's own few words and what they picked or added. */
  private takeGuess(runtime: ActiveProjectRuntime, guess: Guess, words: string, turnId: string): void {
    runtime.stateDb.setMeta(META_GUESS, "");
    this.projectRuntime.saveActiveCard(null);
    const decision = runtime.discovery.repo.findDecisionByCriterion(runtime.workItemId, "product.purpose");
    if (!decision) return;
    const change = runtime.discovery.repo.allocateChangeSet({ origin: "chat", author: "developer", summary: "Answered the first guess" });
    const fresh = runtime.discovery.repo.getDecision(decision.id) ?? decision;
    const value = `${guess.original.replace(/[.\s]+$/, "")}: ${words}`;
    runtime.discovery.repo.updateDecision({
      id: fresh.id,
      title: fresh.title,
      text: value,
      fields: {
        ...fresh.fields,
        status: "settled",
        basis: "explicit",
        value,
        evidence: [...(fresh.fields.evidence ?? []), { turnId, start: 0, end: words.length, quote: words }],
      },
      changeSetId: change.id,
      rev: change.rev,
      expectedVersion: fresh.version,
    });
  }

  async tryCreateOrchestrator(): Promise<DiscoveryPromptOrchestrator | null> {
    try {
      const models = await this.modelGateway.discoveryModels();
      this.lastOrchestratorFailure = null;
      return new DiscoveryPromptOrchestrator(models);
    } catch (error) {
      this.lastOrchestratorFailure = error;
      this.onLog?.("error", "discovery.models_unavailable", {
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** The last message's first model call could not connect: its later steps are not tried either. */
  connectionDown = false;

  /** What went wrong with the AI connection in this turn, for the sentence the person reads. */
  connectionTroubleFound: ConnectionTrouble | null = null;

  /** The step that reads the last message for answers got nothing it could use from the model. */
  answersUnusable = false;

  private runOpeningStep(
    runtime: ActiveProjectRuntime,
    orchestrator: DiscoveryPromptOrchestrator,
    depth: DepthRuntime,
    catalogData: CatalogPackData,
    latestText: string,
    turnId: string,
    threadId: string | null,
  ): Promise<OpeningReviewResult | null> {
    return runOpeningStep(this, runtime, orchestrator, depth, catalogData, latestText, turnId, threadId);
  }

  private recordOpeningDelegations(
    runtime: ActiveProjectRuntime,
    depth: DepthRuntime,
    catalogData: CatalogPackData,
    userText: string,
    turnId: string,
    openingReview: OpeningReviewResult | null,
  ): string[] {
    return recordOpeningDelegations(
      this,
      runtime,
      depth,
      catalogData,
      userText,
      turnId,
      openingReview,
    );
  }

  private runSilentBatchLoop(
    runtime: ActiveProjectRuntime,
    orchestrator: DiscoveryPromptOrchestrator,
    depth: DepthRuntime,
    catalogData: CatalogPackData,
    transcript: string,
    threadId: string | null,
    asked: { readonly questionId: string; readonly text: string } | null = null,
  ): Promise<void> {
    return runSilentBatchLoop(this, runtime, orchestrator, depth, catalogData, transcript, threadId, asked);
  }

  verifyThroughEntailmentGate(
    runtime: ActiveProjectRuntime,
    orchestrator: DiscoveryPromptOrchestrator,
    catalogData: CatalogPackData,
    proposal: { readonly decisionId: string; readonly criterionId: string; readonly basis: "explicit" | "derived"; readonly value: string; readonly evidence: readonly { readonly turn: string; readonly start: number; readonly end: number; readonly quote: string }[]; readonly rule: string | null; readonly premises: readonly string[]; },
    entry: DepthCatalogEntry,
    threadId: string | null,
  ): Promise<"settled" | "conflict" | "pending_verification" | "open" | "rejected"> {
    return verifyThroughEntailmentGate(this, runtime, orchestrator, catalogData, proposal, entry, threadId);
  }

  refreshVisibleQuestionCard(
    runtime: ActiveProjectRuntime,
    orchestrator: DiscoveryPromptOrchestrator | null,
    depth: DepthRuntime,
    catalogData: CatalogPackData,
  ): Promise<DiscoveryQuestionCard | null> {
    return refreshVisibleQuestionCard(this, runtime, orchestrator, depth, catalogData);
  }

  applyDelegatedSettlement(
    runtime: ActiveProjectRuntime,
    decision: DecisionRecord,
    optionId: string,
    rationale: string,
    stage: ProjectStage,
    delegation?: { readonly scope: string; readonly limits: readonly string[]; readonly turn: string },
  ): void {
    return applyDelegatedSettlement(
      this,
      runtime,
      decision,
      optionId,
      rationale,
      stage,
      delegation,
    );
  }

  /**
   * `threadId` scopes the user turns the must-ask floor reads. Omitted: every thread's turns (the stage and controls
   * reads, which judge no answer).
   */
  buildDepthRuntime(
    runtime: ActiveProjectRuntime,
    catalogData: CatalogPackData,
    userText = "",
    threadId?: string | null,
  ): DepthRuntime {
    const catalog = new CatalogIndex(catalogData.depthCatalog);
    const floor = new MustAskPolicyFloor(userText);
    const scopedTurns = runtime.discovery.repo.listTurns(threadId === undefined ? undefined : { threadId });
    const projectTurns = threadId === undefined ? scopedTurns : runtime.discovery.repo.listTurns();
    const remembered = projectTurns.length > scopedTurns.length ? projectTurns : scopedTurns;
    for (const turn of remembered) {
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

  readActiveCard(): DiscoveryQuestionCard | null {
    const raw = this.projectRuntime.getActiveCard();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const record = raw as Record<string, unknown>;
    if (typeof record.batchId !== "string" || !Array.isArray(record.questions)) return null;
    return raw as DiscoveryQuestionCard;
  }

  resolveDecisionForQuestion(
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

  closeOpenBatches(runtime: ActiveProjectRuntime, status: "answered" | "superseded"): void {
    return closeOpenBatches(this, runtime, status);
  }

  advanceOrCloseOpenBatch(runtime: ActiveProjectRuntime, decisionId: string): void {
    return advanceOrCloseOpenBatch(this, runtime, decisionId);
  }

  emitActivity(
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

  /**
   * The user answered a discovery question with `text`. The swarm log records it as a board post to discovery
   * and resumes the discovery worker. Published on the same bus as the other discovery events.
   */
  emitDiscoveryAnswered(workItemId: string, questionId: string, text: string): void {
    if (!this.onEvents) return;
    this.onEvents([{ type: "discovery.answered", payload: { workItemId, questionId, text } }]);
  }

  emitDiscoveryUpdates(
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

  async enqueueAnswer<T>(key: string, fn: () => Promise<T>): Promise<T> {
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

  reconcileDelegatedDefaultsFromText(
    runtime: ActiveProjectRuntime,
    text: string,
    sourceCriterionId?: string,
  ): void {
    return reconcileDelegatedDefaultsFromText(this, runtime, text, sourceCriterionId);
  }

  activateCorpusAndSeamsAndCritic(
    runtime: ActiveProjectRuntime,
    userTranscript: string,
    openingReview: OpeningReviewResult | null,
    startedAt = this.now(),
    sourceTurnIds: readonly string[] = [],
    onlyPack: string | null = null,
  ): Promise<void> {
    return activateCorpusAndSeamsAndCritic(
      this,
      runtime,
      userTranscript,
      openingReview,
      startedAt,
      sourceTurnIds,
      onlyPack,
    );
  }

  applyNegativeConstraintsToOpenDecisions(
    runtime: ActiveProjectRuntime,
    negativeConstraints: readonly string[],
  ): void {
    return applyNegativeConstraintsToOpenDecisions(this, runtime, negativeConstraints);
  }

  runProjectLocalCriticIfNeeded(
    runtime: ActiveProjectRuntime,
    userTranscript: string,
    negativeConstraints: readonly string[],
    startedAt = this.now(),
    sourceTurnIds: readonly string[] = [],
  ): Promise<void> {
    return runProjectLocalCriticIfNeeded(
      this,
      runtime,
      userTranscript,
      negativeConstraints,
      startedAt,
      sourceTurnIds,
    );
  }

  writeCriticFailure(
    projectId: string,
    response: { readonly finishReason?: string; readonly text: string; readonly model?: string },
    errorCode: string,
  ): string | null {
    return writeCriticFailure(this, projectId, response, errorCode);
  }

  applyAskValueDelegation(
    runtime: ActiveProjectRuntime,
    depth: DepthRuntime,
    catalogData: CatalogPackData,
    userTranscript: string,
    threadId: string | null,
  ): string[] {
    return applyAskValueDelegation(this, runtime, depth, catalogData, userTranscript, threadId);
  }
}
