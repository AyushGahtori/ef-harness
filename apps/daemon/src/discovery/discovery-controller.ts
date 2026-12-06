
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
  type CachedAnswerResult,
  type CatalogPackData,
  combinedUserTranscript,
  formatDiscoveryReply,
  META_ACTIVE_CORPUS_PACKS,
  META_ACTIVE_SEAMS,
  NO_PROVIDER_KEY_NOTICE,
  readAutopilotState,
  readOpeningReviewSnapshot,
  toChatLine,
  withDatabaseSync,
} from "./discovery-controller-support.js";
import { type DepthRuntime, StateDbDepthDecisionStore } from "./discovery-depth-store.js";
import {
  buildCatalogPack,
  readProjectLocalQuestions,
  readStringListMeta,
} from "./discovery-catalog.js";
import { emptySnapshotSection, toDiscoveryReadiness } from "./discovery-readiness.js";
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
  reconcileDelegatedDefaultsFromText,
  verifyThroughEntailmentGate,
} from "./discovery-controller-entailment.js";
import {
  activateCorpusAndSeamsAndCritic,
  applyNegativeConstraintsToOpenDecisions,
  runProjectLocalCriticIfNeeded,
  writeCriticFailure,
} from "./discovery-controller-critic.js";
export {
  NO_PROVIDER_KEY_NOTICE,
  acceptRecommendedNotice,
  shouldInvokeClarify,
} from "./discovery-controller-support.js";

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
  lastCriticTrace: { ran: boolean; kept: number; dropped: number } = { ran: false, kept: 0, dropped: 0 };
  private readonly answerQueues = new Map<string, Promise<unknown>>();
  readonly recentAnswerKeys = new Map<string, CachedAnswerResult>();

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
    // A streaming assistant row with nothing to show yet stays out of the transcript.
    return this.projectRuntime
      .listTurns()
      .filter((turn) => !(turn.status === "streaming" && turn.text.length === 0))
      .map(toChatLine);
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

    const orchestrator = await this.tryCreateOrchestrator();
    if (!orchestrator) {
      this.projectRuntime.completeAssistantTurn(opId, { text: NO_PROVIDER_KEY_NOTICE });
      return {
        accepted: true,
        messages: this.listChatMessages(),
        reply: null,
        discovery: this.snapshotSectionSync(),
        turnId: begun.assistant.id,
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

  async tryCreateOrchestrator(): Promise<DiscoveryPromptOrchestrator | null> {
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

  private runOpeningStep(
    runtime: ActiveProjectRuntime,
    orchestrator: DiscoveryPromptOrchestrator,
    depth: DepthRuntime,
    catalogData: CatalogPackData,
    latestText: string,
    turnId: string,
  ): Promise<OpeningReviewResult | null> {
    return runOpeningStep(this, runtime, orchestrator, depth, catalogData, latestText, turnId);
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
  ): Promise<void> {
    return runSilentBatchLoop(this, runtime, orchestrator, depth, catalogData, transcript);
  }

  verifyThroughEntailmentGate(
    runtime: ActiveProjectRuntime,
    orchestrator: DiscoveryPromptOrchestrator,
    catalogData: CatalogPackData,
    proposal: { readonly decisionId: string; readonly criterionId: string; readonly basis: "explicit" | "derived"; readonly value: string; readonly evidence: readonly { readonly turn: string; readonly start: number; readonly end: number; readonly quote: string }[]; readonly rule: string | null; readonly premises: readonly string[]; },
    entry: DepthCatalogEntry,
  ): Promise<"settled" | "conflict" | "pending_verification" | "open" | "rejected"> {
    return verifyThroughEntailmentGate(this, runtime, orchestrator, catalogData, proposal, entry);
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

  buildDepthRuntime(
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
  ): Promise<void> {
    return activateCorpusAndSeamsAndCritic(this, runtime, userTranscript, openingReview, startedAt);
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
  ): Promise<void> {
    return runProjectLocalCriticIfNeeded(
      this,
      runtime,
      userTranscript,
      negativeConstraints,
      startedAt,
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
  ): string[] {
    return applyAskValueDelegation(this, runtime, depth, catalogData, userTranscript);
  }
}
