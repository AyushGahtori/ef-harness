import { WorkSnapshotSectionSchema, type WorkSnapshotSection } from "@ef-harness/shared-contracts/packets/work.js";
import type { BackendReport, LinkState } from "./link-state.js";
import {
  ChosenForYouEntrySchema,
  DiscoveryQuestionCardSchema,
  DiscoveryReadinessSchema,
  DiscoverySnapshotSectionSchema,
  ModelRoutingSnapshotSectionSchema,
  ProjectSnapshotInfoSchema,
} from "@ef-harness/shared-contracts/packets/discovery-rpc.js";
import {
  PlanPreviewSnapshotSectionSchema,
  PlanSnapshotSectionSchema,
  RuntimeSnapshotSectionSchema,
  SteeringSnapshotSectionSchema,
  WelcomeBackSnapshotSectionSchema,
} from "@ef-harness/shared-contracts/packets/build-pipeline-rpc.js";
import { normalizeGovernorPressure } from "@ef-harness/shared-contracts/vocabularies/runtime.js";
import { parseXraySnapshot, type XraySnapshotView } from "../app/xray-surface.js";
import { parseCombinationSnapshot, type CombinationSnapshotView } from "../app/combination-surface.js";
import {
  createInitialOfficeCombinationVisualState,
  mapCombinationEventToOfficeVisuals,
} from "../office/cast/combination-visuals.js";
import type { DaemonStorePort, DaemonStoreSnapshot } from "../cockpit/board/types.js";
import { boardSnapshotFromPayload } from "../cockpit/board/apply-projection.js";
import type { ActionStates } from "./action-tracker.js";
import { GitSnapshotSectionSchema, type GitSnapshotSection } from "@ef-harness/shared-contracts/packets/git.js";
import type { AnimationFrameClock } from "./clock.js";
import type { UiLatencyHeartbeatMonitor } from "./heartbeat.js";
import { freezeView } from "./view-state.js";
import { ActivityStore } from "./activity-store.js";
import { activityLine } from "@ef-harness/shared-contracts/activity-text.js";
import { StatePatchSchema } from "@ef-harness/shared-contracts/packets/state-patch.js";
import { governorView, NO_LOAD_READING, needsItems, parseNeeds, parseRevisions, workersFrom } from "./live-sections.js";
import { cloneLiveActivity, emptyLiveActivity, parseLiveActivity, reduceLiveActivity, THINKING_TEXT_CAP } from "./live-activity-state.js";
import type {
  ApiSpend,
  AssumptionView,
  AuditProofView,
  BudgetReading,
  DiagnosticsReading,
  TaskDetailReading,
  TaskLogReading,
  BuildActivity,
  CurrentStep,
  ChosenForYouEntry,
  DaemonEvent,
  DaemonSnapshot,
  DaemonView,
  DiscoveryQuestionCard,
  DiscoveryReadiness,
  DiscoverySnapshotSection,
  InboxItem,
  ModelRoutingSnapshotSection,
  PlanPreviewSnapshotSection,
  PlanSnapshotSection,
  PressureSnapshot,
  ProjectSnapshotInfo,
  RunMode,
  RuntimeSnapshotSection,
  SandboxStatusSummary,
  SpendEntry,
  SpendState,
  SteeringSnapshotSection,
  WelcomeBackSnapshotSection,
  WorkerView,
} from "./types.js";
import { defaultProject } from "./ports.js";

export interface DaemonStoreOptions {
  clock: AnimationFrameClock;
  heartbeat?: UiLatencyHeartbeatMonitor;
  initial: DaemonSnapshot;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRunMode(value: string): value is RunMode {
  return value === "idle" || value === "running" || value === "paused" || value === "stopped";
}

function isSpendEntry(value: unknown): value is SpendEntry {
  if (!isRecord(value) || typeof value.connectionLabel !== "string") return false;
  if (value.kind === "api") {
    return typeof value.spentUsd === "number" && typeof value.capUsd === "number";
  }
  if (value.kind === "subscription") {
    return typeof value.percentOfWindow === "number" && typeof value.windowLabel === "string";
  }
  return false;
}

function isSpendState(value: unknown): value is SpendState {
  if (!isRecord(value) || !isSpendEntry(value.active) || !Array.isArray(value.breakdown)) return false;
  return value.breakdown.every(isSpendEntry);
}

function isInboxItem(value: unknown): value is InboxItem {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    (value.bucket === "needs-you" || value.bucket === "chat" || value.bucket === "fyi") &&
    typeof value.title === "string" &&
    typeof value.unread === "boolean"
  );
}

function readPressure(value: unknown): PressureSnapshot | null {
  if (!isRecord(value) || typeof value.driver !== "string" || typeof value.level !== "string") return null;
  const level = normalizeGovernorPressure(value.level);
  if (!level) return null;
  return { level, driver: value.driver };
}

export function emptyDiscoveryReadiness(): DiscoveryReadiness {
  return {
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
      headline: "Discovery has not started yet.",
      blockers: [],
    },
  };
}

export function emptyDiscoverySection(): DiscoverySnapshotSection {
  return {
    phase: "discovering",
    readiness: emptyDiscoveryReadiness(),
    currentCard: null,
    chosenForYou: [],
    autopilotState: {
      enabled: false,
      halted: false,
      haltReason: null,
      haltCriterionId: null,
      badge: null,
      settledCriterionIds: [],
      remainingBlockers: [],
      reachedReadinessGate: false,
    },
    openingReview: null,
    historySummary: {
      turnCount: 0,
      lastUpdatedAt: null,
      settledCriteria: [],
      deferredCriteria: [],
    },
  };
}

export function spendFromModels(models: ModelRoutingSnapshotSection): SpendState {
  const entry: ApiSpend = {
    kind: "api",
    connectionLabel: models.activeProvider ?? "API",
    spentUsd: models.spentMicroUsd / 1_000_000,
    capUsd: models.capMicroUsd / 1_000_000,
  };
  return {
    active: entry,
    breakdown: [entry],
  };
}

export function parseDiscoverySection(value: unknown): DiscoverySnapshotSection | null {
  const parsed = DiscoverySnapshotSectionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parseProjectInfo(value: unknown): ProjectSnapshotInfo | null {
  const parsed = ProjectSnapshotInfoSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parseModelsSection(value: unknown): ModelRoutingSnapshotSection | null {
  const parsed = ModelRoutingSnapshotSectionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parsePlanSection(value: unknown): PlanSnapshotSection | null {
  const parsed = PlanSnapshotSectionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parsePlanPreviewSection(value: unknown): PlanPreviewSnapshotSection | null {
  const parsed = PlanPreviewSnapshotSectionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parseRuntimeSection(value: unknown): RuntimeSnapshotSection | null {
  const parsed = RuntimeSnapshotSectionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parseSteeringSection(value: unknown): SteeringSnapshotSection | null {
  const parsed = SteeringSnapshotSectionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parseWelcomeBackSection(value: unknown): WelcomeBackSnapshotSection | null {
  const parsed = WelcomeBackSnapshotSectionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseQuestionCardUpdate(value: unknown): { readonly present: boolean; readonly card: DiscoveryQuestionCard | null } {
  if (value === null) return { present: true, card: null };
  const parsed = DiscoveryQuestionCardSchema.safeParse(value);
  return parsed.success ? { present: true, card: parsed.data } : { present: false, card: null };
}

function parseReadinessUpdate(value: unknown): DiscoveryReadiness | null {
  const parsed = DiscoveryReadinessSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseChosenForYouList(value: unknown): readonly ChosenForYouEntry[] | null {
  if (!Array.isArray(value)) return null;
  const entries: ChosenForYouEntry[] = [];
  for (const item of value) {
    const parsed = ChosenForYouEntrySchema.safeParse(item);
    if (parsed.success) entries.push(parsed.data);
  }
  return entries;
}

/**
 * Snapshot section application: `undefined` means "leave the stored section alone"
 * (section absent or failed validation), `null` means "the daemon cleared it".
 */
function applySection<T>(value: unknown, parse: (raw: unknown) => T | null): T | null | undefined {
  if (value === null) return null;
  const parsed = parse(value);
  return parsed === null ? undefined : parsed;
}

export function createDaemonSnapshot(
  patch: Partial<Omit<DaemonSnapshot, "project" | "spend" | "governor">> & {
    project?: DaemonSnapshot["project"];
    spend?: SpendState;
    governor?: PressureSnapshot;
    workers?: readonly WorkerView[];
    inbox?: readonly InboxItem[];
    projectInfo?: ProjectSnapshotInfo | null;
    discovery?: DiscoverySnapshotSection | null;
    models?: ModelRoutingSnapshotSection | null;
    plan?: PlanSnapshotSection | null;
    planPreview?: PlanPreviewSnapshotSection | null;
    runtime?: RuntimeSnapshotSection | null;
    steering?: SteeringSnapshotSection | null;
    welcomeBack?: WelcomeBackSnapshotSection | null;
    sandboxStatus?: SandboxStatusSummary | null;
    xray?: XraySnapshotView | null;
    combination?: CombinationSnapshotView | null;
  } = {},
): DaemonSnapshot {
  const models = patch.models ?? null;
  const spend =
    patch.spend ??
    (models
      ? spendFromModels(models)
      : {
          active: { kind: "api", connectionLabel: "API", spentUsd: 0, capUsd: 10 },
          breakdown: [{ kind: "api", connectionLabel: "API", spentUsd: 0, capUsd: 10 }],
        });
  const projectInfo = patch.projectInfo ?? null;
  const project =
    patch.project ??
    (projectInfo
      ? { id: projectInfo.projectId, name: projectInfo.title, branch: patch.git?.branch ?? "" }
      : defaultProject());
  return {
    asOfSeq: patch.asOfSeq ?? 0,
    streamEpoch: patch.streamEpoch ?? "epoch-1",
    project,
    run: patch.run ?? "idle",
    workers: patch.workers ?? workersFrom(patch.runtime ?? null, patch.asOfSeq ?? 0),
    inbox: patch.inbox ?? [],
    spend,
    governor: patch.governor ?? NO_LOAD_READING,
    projectInfo,
    discovery: patch.discovery ?? null,
    models,
    plan: patch.plan ?? null,
    planPreview: patch.planPreview ?? null,
    runtime: patch.runtime ?? null,
    steering: patch.steering ?? null,
    welcomeBack: patch.welcomeBack ?? null,
    board: patch.board ?? null,
    architecture: patch.architecture ?? null,
    previewUrl: patch.previewUrl ?? null,
    sandboxStatus: patch.sandboxStatus ?? null,
    liveActivity: patch.liveActivity ? cloneLiveActivity(patch.liveActivity) : emptyLiveActivity(),
    xray: patch.xray ?? null,
    combination: patch.combination ?? null,
    officeCombination: createInitialOfficeCombinationVisualState(),
    devResume: patch.devResume ?? null,
    ...(patch.git !== undefined ? { git: patch.git } : {}),
    ...(patch.work !== undefined ? { work: patch.work } : {}),
    ...(patch.link !== undefined ? { link: patch.link } : {}),
    ...(patch.needs !== undefined ? { needs: patch.needs } : {}),
    ...(patch.revs !== undefined ? { revs: patch.revs } : {}),
    ...(patch.currentStep !== undefined ? { currentStep: patch.currentStep } : {}),
    ...(patch.budget !== undefined ? { budget: patch.budget } : {}),
    ...(patch.diagnostics !== undefined ? { diagnostics: patch.diagnostics } : {}),
    ...(patch.taskDetails !== undefined ? { taskDetails: patch.taskDetails } : {}),
    ...(patch.taskLogs !== undefined ? { taskLogs: patch.taskLogs } : {}),
    ...(patch.replies !== undefined ? { replies: patch.replies } : {}),
    ...(patch.connectionsRev !== undefined ? { connectionsRev: patch.connectionsRev } : {}),
  };
}

export function emptyBoardSnapshot(): DaemonStoreSnapshot {
  return {
    revision: 0,
    tasks: [],
    capacity: {
      thinkingUsed: 0,
      thinkingCapacity: 12,
      runSlotsUsed: 0,
      runSlotsCapacity: 2,
      verifierRunSlots: 0,
      workerRunSlots: 0,
      runSlotQueueDepth: 0,
      mergeQueueIdle: true,
      mergeQueueDetail: "",
    },
  };
}

export class DaemonStore {
  /** The feed lives beside the screen state, so a new line redraws only the feed. */
  readonly activity = new ActivityStore();
  commitCount = 0;
  appliedCount = 0;
  lastFlushWorkMs = 0;
  lastBatchLatencyMs = 0;
  overBudgetFlushes = 0;
  private viewState: DaemonView;
  private boardState: DaemonStoreSnapshot = emptyBoardSnapshot();
  private queue: DaemonEvent[] = [];
  private frame: number | null = null;
  private inputAt: number | null = null;
  private listeners = new Set<() => void>();
  private eventListeners = new Set<(event: DaemonEvent) => void>();

  constructor(private readonly options: DaemonStoreOptions) {
    this.viewState = cloneSnapshot(options.initial);
  }

  get cursor(): { seq: number; epoch: string } {
    return { seq: this.viewState.asOfSeq, epoch: this.viewState.streamEpoch };
  }

  /** The same object until something changes, so a tab can tell what did not. Never change what it returns. */
  view(): DaemonView {
    return freezeView(this.viewState);
  }

  /** Board slice projected from harnessd `StateDbBoardRow` rows and pool capacity. */
  boardView(): DaemonStoreSnapshot {
    return cloneBoard(this.boardState);
  }

  replaceBoard(snapshot: DaemonStoreSnapshot): void {
    this.boardState = cloneBoard(snapshot);
    this.emit();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Each daemon event after it is applied to the view, in arrival order (BUG-020/BUG-023 canvas refresh). */
  subscribeEvents(listener: (event: DaemonEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  noteInput(atMs: number): void {
    this.inputAt = atMs;
  }

  hydrate(snapshot: DaemonSnapshot): void {
    const previous = this.viewState?.liveActivity;
    // Button states belong to this window, so a fresh snapshot must not clear a press still in progress.
    const actions = this.viewState?.actions ?? {};
    const link = this.viewState?.link;
    // What a panel read for itself is not in a snapshot, and the panel does not ask twice. Each reply names its project.
    const replies = this.viewState?.replies;
    // The money spent and the limit are read the same way, and name their project too.
    const budget = this.viewState?.budget;
    this.viewState = cloneSnapshot(snapshot);
    this.viewState = {
      ...this.viewState,
      actions,
      ...(replies ? { replies } : {}),
      ...(snapshot.budget === undefined && budget !== undefined ? { budget } : {}),
      ...(link ? { link } : {}),
      liveActivity: snapshot.liveActivity
        ? parseLiveActivity(snapshot.liveActivity, previous)
        : previous ?? this.viewState.liveActivity,
    };
    // The board section is a `{ revision, tasks, capacity }` document; feed the cockpit store so
    // the Board tab projects real task states instead of an empty fixture.
    const board = boardSnapshotFromPayload(snapshot.board ?? null);
    if (board !== null) this.boardState = board;
    this.queue = [];
    if (this.frame !== null) {
      this.options.clock.cancelFrame(this.frame);
      this.frame = null;
    }
    this.emit();
  }

  setRun(mode: RunMode): void {
    this.viewState = { ...this.viewState, run: mode };
    this.emit();
  }

  setGovernor(governor: PressureSnapshot): void {
    this.viewState = { ...this.viewState, governor };
    this.emit();
  }

  setInbox(items: readonly InboxItem[]): void {
    this.viewState = { ...this.viewState, inbox: items.map((item) => ({ ...item })) };
    this.emit();
  }

  setDiscovery(discovery: DiscoverySnapshotSection | null): void {
    this.viewState = { ...this.viewState, discovery: cloneDiscovery(discovery) };
    this.emit();
  }

  setProjectInfo(projectInfo: ProjectSnapshotInfo | null): void {
    this.viewState = {
      ...this.viewState,
      projectInfo: projectInfo ? { ...projectInfo } : null,
      ...(projectInfo
        ? {
            project: {
              id: projectInfo.projectId,
              name: projectInfo.title,
              branch: this.viewState.git?.branch ?? "",
            },
          }
        : {}),
    };
    this.emit();
  }

  setModels(models: ModelRoutingSnapshotSection | null): void {
    this.viewState = {
      ...this.viewState,
      models: models ? cloneModels(models) : null,
      ...(models ? { spend: spendFromModels(models) } : {}),
    };
    this.emit();
  }

  setPlan(plan: PlanSnapshotSection | null): void {
    this.viewState = { ...this.viewState, plan: clonePlan(plan) };
    this.emit();
  }

  setPlanPreview(planPreview: PlanPreviewSnapshotSection | null): void {
    this.viewState = { ...this.viewState, planPreview: planPreview ? { ...planPreview } : null };
    this.emit();
  }

  /** Adds what one Diagnostics read brought back to what is already held. */
  setDiagnostics(reading: DiagnosticsReading): void {
    this.viewState = { ...this.viewState, diagnostics: { ...this.viewState.diagnostics, ...reading } };
    this.emit();
  }

  setReply(name: string, projectId: string, body: Record<string, unknown>): void {
    this.viewState = { ...this.viewState, replies: { ...this.viewState.replies, [name]: { projectId, body } } };
    this.emit();
  }

  setTaskDetail(detail: TaskDetailReading): void {
    this.viewState = { ...this.viewState, taskDetails: { ...this.viewState.taskDetails, [detail.taskId]: detail } };
    this.emit();
  }

  /** Adds one part of a check's output. A part that does not follow what is already there is dropped. */
  addTaskLog(artifactId: string, offset: number, part: TaskLogReading): void {
    const before = this.viewState.taskLogs?.[artifactId];
    if (offset > 0 && before?.nextOffset !== offset) return;
    const text = offset > 0 && before ? before.text + part.text : part.text;
    this.viewState = { ...this.viewState, taskLogs: { ...this.viewState.taskLogs, [artifactId]: { ...part, text } } };
    this.emit();
  }

  setBudget(budget: BudgetReading): void {
    this.viewState = { ...this.viewState, budget };
    this.emit();
  }

  setRuntime(runtime: RuntimeSnapshotSection | null): void {
    this.viewState = { ...this.viewState, runtime: cloneRuntime(runtime) };
    this.emit();
  }

  setSteering(steering: SteeringSnapshotSection | null): void {
    this.viewState = { ...this.viewState, steering: cloneSteering(steering) };
    this.emit();
  }

  setWelcomeBack(welcomeBack: WelcomeBackSnapshotSection | null): void {
    this.viewState = { ...this.viewState, welcomeBack: cloneWelcomeBack(welcomeBack) };
    this.emit();
  }

  setSandboxStatus(sandboxStatus: SandboxStatusSummary | null): void {
    this.viewState = { ...this.viewState, sandboxStatus: sandboxStatus ? { ...sandboxStatus } : null };
    this.emit();
  }

  noteActivityNow(nowMs: number): void {
    if (this.viewState.liveActivity.activityNowMs === nowMs) return;
    this.viewState = {
      ...this.viewState,
      liveActivity: reduceLiveActivity(
        { ...this.viewState.liveActivity, activityNowMs: nowMs },
        "model.thinking.delta",
        {},
      ),
    };
    const activity = this.viewState.liveActivity;
    const now = nowMs;
    const totalElapsedMs = activity.stages.reduce((sum, stage) => {
      if (stage.status === "running" && stage.startedAt !== null) return sum + Math.max(0, now - stage.startedAt);
      return sum + (stage.elapsedMs ?? 0);
    }, 0);
    this.viewState = {
      ...this.viewState,
      liveActivity: { ...activity, activityNowMs: nowMs, totalElapsedMs },
    };
    this.emit();
  }

  setLink(link: LinkState): void {
    const backend = this.viewState.link?.backend;
    this.viewState = { ...this.viewState, link: { ...(backend ? { backend } : {}), ...link } };
    this.emit();
  }

  /** The plugin's report of the backend start. It changes what the status says only while there is no connection. */
  setBackendReport(backend: BackendReport): void {
    this.setLink({ offline: false, lastUpdateAtMs: null, ...this.viewState.link, backend });
  }

  setActions(actions: ActionStates): void {
    this.viewState = { ...this.viewState, actions };
    this.emit();
  }

  toggleActivityTimeline(): void {
    const activity = this.viewState.liveActivity;
    this.viewState = {
      ...this.viewState,
      liveActivity: { ...activity, timelineExpanded: !activity.timelineExpanded },
    };
    this.emit();
  }

  toggleActivityStage(stage: string): void {
    const activity = this.viewState.liveActivity;
    this.viewState = {
      ...this.viewState,
      liveActivity: {
        ...activity,
        collapsedStages: { ...activity.collapsedStages, [stage]: !activity.collapsedStages[stage] },
      },
    };
    this.emit();
  }

  toggleThinkingBlock(callId: string): void {
    const activity = this.viewState.liveActivity;
    this.viewState = {
      ...this.viewState,
      liveActivity: {
        ...activity,
        thinkingBlocks: activity.thinkingBlocks.map((block) =>
          block.callId === callId ? { ...block, expanded: !block.expanded, userToggled: true } : block,
        ),
      },
    };
    this.emit();
  }

  noteCopiedFile(filePath: string): void {
    const activity = this.viewState.liveActivity;
    this.viewState = {
      ...this.viewState,
      liveActivity: { ...activity, copiedFilePath: filePath },
    };
    this.emit();
  }

  applySections(sections: unknown): void {
    if (this.mergeSections(sections)) this.emit();
  }

  private mergeSections(sections: unknown): boolean {
    if (!isRecord(sections)) return false;
    let changed = false;
    let next = this.viewState;

    if ("revs" in sections) {
      next = { ...next, revs: parseRevisions(sections.revs) };
      changed = true;
    }
    if ("work" in sections) {
      const work = applySection(sections.work, parseWorkSection);
      if (work !== undefined) {
        next = { ...next, work };
        changed = true;
      }
    }
    if ("governor" in sections) {
      const governor = governorView(sections.governor);
      if (governor) {
        next = { ...next, governor };
        changed = true;
      }
    }
    if ("inbox" in sections) {
      const needs = parseNeeds(sections.inbox);
      if (needs !== undefined) {
        next = { ...next, needs, inbox: [...needsItems(needs), ...next.inbox.filter((item) => item.bucket !== "needs-you")] };
        changed = true;
      }
    }

    if ("project" in sections) {
      if (sections.project === null) {
        next = { ...next, projectInfo: null };
        changed = true;
      } else {
        const info = parseProjectInfo(sections.project);
        if (info) {
          next = {
            ...next,
            projectInfo: { ...info },
            project: { id: info.projectId, name: info.title, branch: next.git?.branch ?? "" },
          };
          changed = true;
        }
      }
    }
    if ("discovery" in sections) {
      if (sections.discovery === null) {
        next = { ...next, discovery: null };
        changed = true;
      } else {
        const discovery = parseDiscoverySection(sections.discovery);
        if (discovery) {
          next = { ...next, discovery: cloneDiscovery(discovery) };
          changed = true;
        }
      }
    }
    if ("models" in sections) {
      if (sections.models === null) {
        next = { ...next, models: null };
        changed = true;
      } else {
        const models = parseModelsSection(sections.models);
        if (models) {
          next = { ...next, models: cloneModels(models), spend: spendFromModels(models) };
          changed = true;
        }
      }
    }
    if ("plan" in sections) {
      const applied = applySection(sections.plan, parsePlanSection);
      if (applied !== undefined) {
        next = { ...next, plan: applied };
        changed = true;
      }
    }
    if ("planPreview" in sections) {
      const applied = applySection(sections.planPreview, parsePlanPreviewSection);
      if (applied !== undefined) {
        next = { ...next, planPreview: applied };
        changed = true;
      }
    }
    if ("runtime" in sections) {
      const applied = applySection(sections.runtime, parseRuntimeSection);
      if (applied !== undefined) {
        next = { ...next, runtime: applied, workers: workersFrom(applied, next.asOfSeq) };
        changed = true;
      }
    }
    if ("steering" in sections) {
      const applied = applySection(sections.steering, parseSteeringSection);
      if (applied !== undefined) {
        next = { ...next, steering: applied };
        changed = true;
      }
    }
    if ("welcomeBack" in sections) {
      const applied = applySection(sections.welcomeBack, parseWelcomeBackSection);
      if (applied !== undefined) {
        next = { ...next, welcomeBack: applied };
        changed = true;
      }
    }
    if ("git" in sections) {
      const git = parseGitSection(sections.git);
      next = { ...next, git, project: { ...next.project, branch: git?.branch ?? "" } };
      changed = true;
    }
    if ("board" in sections) {
      next = { ...next, board: sections.board ?? null };
      changed = true;
    }
    if ("architecture" in sections) {
      next = { ...next, architecture: sections.architecture ?? null };
      changed = true;
    }
    if ("preview" in sections) {
      const url = isRecord(sections.preview) && typeof sections.preview.url === "string" ? sections.preview.url : null;
      next = { ...next, previewUrl: url };
      changed = true;
    }
    if ("sandbox" in sections) {
      const raw = sections.sandbox;
      if (raw === null) {
        next = { ...next, sandboxStatus: null };
        changed = true;
      } else if (isRecord(raw) && typeof raw.tier === "string") {
        next = {
          ...next,
          sandboxStatus: {
            tier: raw.tier,
            provider: typeof raw.provider === "string" ? raw.provider : null,
            unsandboxedOptIn: raw.unsandboxedOptIn === true,
          },
        };
        changed = true;
      }
    }
    if ("liveActivity" in sections) {
      next = { ...next, liveActivity: parseLiveActivity(sections.liveActivity, next.liveActivity) };
      changed = true;
    }
    if ("xray" in sections) {
      const applied = applySection(sections.xray, parseXraySnapshot);
      if (applied !== undefined && applied !== next.xray) {
        next = { ...next, xray: applied };
        changed = true;
      }
    }
    if ("combination" in sections) {
      const applied = applySection(sections.combination, parseCombinationSnapshot);
      if (applied !== undefined && applied !== next.combination) {
        next = { ...next, combination: applied };
        changed = true;
      }
    }
    if ("assumptions" in sections && Array.isArray(sections.assumptions)) {
      const parsed: AssumptionView[] = sections.assumptions
        .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.id === "string" && typeof item.topic === "string")
        .map((item) => ({
          id: String(item.id),
          taskId: String(item.taskId ?? ""),
          feature: typeof item.feature === "string" ? item.feature : null,
          topic: String(item.topic),
          assumption: String(item.assumption ?? ""),
          impact: item.impact === "high" || item.impact === "low" ? item.impact : "medium",
          status:
            item.status === "accepted" || item.status === "overridden" || item.status === "escalated"
              ? item.status
              : "open",
          createdAt: typeof item.createdAt === "number" ? item.createdAt : 0,
        }));
      next = { ...next, assumptions: parsed };
      changed = true;
    }
    if ("auditProof" in sections && isRecord(sections.auditProof)) {
      const ap = sections.auditProof;
      const proof: AuditProofView = {
        appState: typeof ap.appState === "string" ? ap.appState : null,
        kbSearchesRecorded: typeof ap.kbSearchesRecorded === "number" ? ap.kbSearchesRecorded : 0,
        cachedChecksPassed: typeof ap.cachedChecksPassed === "number" ? ap.cachedChecksPassed : 0,
        assumptionsOpen: typeof ap.assumptionsOpen === "number" ? ap.assumptionsOpen : 0,
        assumptionsEscalated: typeof ap.assumptionsEscalated === "number" ? ap.assumptionsEscalated : 0,
      };
      next = { ...next, auditProof: proof };
      changed = true;
    }
    if (changed) this.viewState = next;
    return changed;
  }

  /** A patch replaces one section, and only for the project on screen and only when it is newer than what we have. */
  private applyStatePatch(payload: unknown): void {
    const parsed = StatePatchSchema.safeParse(payload);
    if (!parsed.success) return;
    const { projectId, section, rev, value } = parsed.data;
    const shown = this.viewState.projectInfo?.projectId;
    if (shown === undefined ? section !== "project" : shown !== projectId) return;
    if (rev <= (this.viewState.revs?.[section] ?? 0)) return;
    if (this.mergeSections({ [section]: value })) {
      this.viewState = { ...this.viewState, revs: { ...this.viewState.revs, [section]: rev } };
    }
  }

  ingest(event: DaemonEvent): void {
    this.queue.push(event);
    if (this.frame !== null) return;
    this.frame = this.options.clock.requestFrame((time) => {
      this.frame = null;
      this.flush(time);
    });
  }

  dispose(): void {
    if (this.frame !== null) this.options.clock.cancelFrame(this.frame);
    this.frame = null;
    this.listeners.clear();
    this.eventListeners.clear();
  }

  private flush(paintAt: number): void {
    const batch = this.queue;
    this.queue = [];
    if (batch.length === 0) return;
    const workStart = performance.now();
    const before = this.viewState;
    const superseded = supersededPatches(batch);
    for (const event of batch) {
      if (!superseded.has(event)) this.apply(event);
      for (const listener of this.eventListeners) listener(event);
      if (event.type.startsWith("combination.")) {
        this.viewState = {
          ...this.viewState,
          officeCombination: mapCombinationEventToOfficeVisuals(this.viewState.officeCombination, {
            type: event.type,
            payload: event.payload as Record<string, unknown>,
          }),
        };
      }
    }
    this.lastFlushWorkMs = performance.now() - workStart;
    // Only model words held to one side (A11): nothing on screen changed, so nothing is rebuilt.
    const unchanged = this.viewState === before;
    this.commitCount += 1;
    this.appliedCount += batch.length;
    if (this.inputAt !== null) {
      this.lastBatchLatencyMs = paintAt - this.inputAt;
      this.options.heartbeat?.noteSample(
        this.lastBatchLatencyMs,
        paintAt,
        this.options.clock.hidden(),
      );
      this.inputAt = null;
    }
    if (this.lastFlushWorkMs >= 16) this.overBudgetFlushes += 1;
    if (!unchanged) this.emit();
  }

  /** Set where no screen shows a model's words as they arrive (EF Center): they are kept here, not in the view. */
  quietStream = false;
  private readonly streamed = new Map<string, string>();

  /** The words received so far for a call that is still running. */
  streamedText(callId: string): string {
    return this.streamed.get(callId) ?? "";
  }

  /** Keeps a chunk of model text to one side; true when the view has nothing to do with it. */
  private holdStream(event: DaemonEvent): boolean {
    const payload = event.payload as { callId?: unknown; textDelta?: unknown };
    if (!this.quietStream || typeof payload.callId !== "string") return false;
    if (event.type === "model.thinking.delta") {
      const words = typeof payload.textDelta === "string" ? payload.textDelta : "";
      this.streamed.set(payload.callId, (this.streamed.get(payload.callId) ?? "").slice(-THINKING_TEXT_CAP) + words);
      return true;
    }
    if (event.type === "model.thinking.completed") {
      const words = this.streamed.get(payload.callId);
      this.streamed.delete(payload.callId);
      // The finished block gets its text in one go.
      if (words) this.viewState = { ...this.viewState, liveActivity: reduceLiveActivity(this.viewState.liveActivity, "model.thinking.delta", { callId: payload.callId, textDelta: words }) };
    }
    return false;
  }

  private apply(event: DaemonEvent): void {
    if (this.quietStream && event.type === "model.thinking.delta") {
      this.activity.lastEventAt = Date.now();
      if (this.holdStream(event)) return;
    }
    this.viewState = { ...this.viewState, asOfSeq: event.seq, streamEpoch: event.streamEpoch };
    const payload = event.payload;
    if (event.type === "state.patch") {
      this.applyStatePatch(payload);
      return;
    }
    // Several projects can work at once. What another one is doing does not belong on this page.
    const shown = this.viewState.projectInfo?.projectId;
    if (shown !== undefined && event.projectId !== undefined && event.projectId !== shown && event.projectId !== "m1" && PROJECT_LIVE_EVENT.test(event.type)) return;
    if (/^(pipeline\.|build\.|activity\.item|model\.thinking\.)/.test(event.type)) this.activity.lastEventAt = Date.now();
    if (this.holdStream(event)) return;
    if (event.type === "connections.updated") {
      this.viewState = { ...this.viewState, connectionsRev: (this.viewState.connectionsRev ?? 0) + 1 };
      return;
    }
    if (event.type === "activity.item") {
      if (isRecord(payload) && typeof payload.projectId === "string") {
        this.activity.show(this.viewState.projectInfo?.projectId ?? "");
        this.activity.add(payload.projectId, [payload.item]);
      }
      return;
    }
    // What the run is doing right now. Its words are in `text`; the general pipeline handling below reads `message`.
    if (event.type === "pipeline.activity") {
      const step = currentStepFrom(payload);
      if (step) this.viewState = { ...this.viewState, currentStep: step };
      return;
    }
    if (event.type === "spend.updated" && isSpendState(payload)) {
      const spentMicroUsd =
        payload.active.kind === "api" ? Math.round(payload.active.spentUsd * 1_000_000) : null;
      this.viewState = {
        ...this.viewState,
        spend: payload,
        ...(spentMicroUsd !== null && this.viewState.models
          ? {
              models: {
                ...this.viewState.models,
                spentMicroUsd,
              },
            }
          : {}),
      };
      return;
    }
    if (event.type === "build.install_started") {
      const rec = isRecord(payload) ? payload : {};
      this.viewState = {
        ...this.viewState,
        installProgress: {
          active: true,
          manager: typeof rec.manager === "string" ? rec.manager : "pnpm",
        },
      };
      return;
    }
    if (event.type === "build.install_completed") {
      const rec = isRecord(payload) ? payload : {};
      this.viewState = {
        ...this.viewState,
        installProgress: {
          active: false,
          manager: typeof rec.manager === "string" ? rec.manager : "pnpm",
          ok: rec.ok !== false,
          ...(typeof rec.durationMs === "number" ? { durationMs: rec.durationMs } : {}),
          ...(typeof rec.detail === "string" ? { detail: rec.detail } : {}),
        },
      };
      return;
    }
    if (event.type === "board.snapshot") {
      const board = boardSnapshotFromPayload(payload);
      if (board) {
        this.boardState = board;
        // harnessd repeats the board with every pipeline event; an identical one must not redraw the tab.
        if (JSON.stringify(payload) !== JSON.stringify(this.viewState.board)) this.viewState = { ...this.viewState, board: payload };
      }
      return;
    }
    // Pipeline and build events are the only live signal for a real run: without them the top bar
    // stays idle (so Pause all is disabled) and the tool surfaces never refresh mid-build.
    if (
      event.type === "model.thinking.started" ||
      event.type === "model.thinking.delta" ||
      event.type === "model.thinking.completed" ||
      event.type === "artifact.file_created"
    ) {
      this.viewState = {
        ...this.viewState,
        liveActivity: reduceLiveActivity(this.viewState.liveActivity, event.type, payload),
      };
      return;
    }
    if (event.type.startsWith("pipeline.") || event.type.startsWith("build.")) {
      if (endsStep(event.type, payload) && this.viewState.currentStep) this.viewState = { ...this.viewState, currentStep: null };
      const activity = readBuildActivity(event.type, payload, event.seq);
      const patch = readPipelineStatePatch(event.type, payload, this.viewState);
      const liveActivity =
        event.type === "pipeline.stage" || event.type === "pipeline.failed" || event.type === "pipeline.reopen_discovery"
          ? reduceLiveActivity(this.viewState.liveActivity, event.type, payload)
          : this.viewState.liveActivity;
      this.viewState = {
        ...this.viewState,
        // "paused" and "stopped" come only from the backend saying so, never from the button press.
        run:
          event.type === "build.paused"
            ? "paused"
            : event.type === "build.stopped"
              ? "stopped"
              : activity.running
                ? "running"
                : this.viewState.run === "running"
                  ? "idle"
                  : this.viewState.run,
        buildActivity: activity,
        liveActivity,
        work: workAfterEvent(this.viewState.work, event.type, payload),
        ...patch,
      };
      return;
    }
    if (event.type === "runtime.probed") {
      const runtime = parseRuntimeSection(payload);
      if (runtime) this.viewState = { ...this.viewState, runtime };
      return;
    }
    if (event.type === "preview.updated" && isRecord(payload)) {
      this.viewState = {
        ...this.viewState,
        previewUrl: typeof payload.url === "string" ? payload.url : null,
      };
      return;
    }
    if (event.type === "discovery.card" && isRecord(payload) && "card" in payload) {
      const cardUpdate = parseQuestionCardUpdate(payload.card);
      if (cardUpdate.present) {
        const current = this.viewState.discovery ?? emptyDiscoverySection();
        this.viewState = {
          ...this.viewState,
          discovery: { ...current, currentCard: cardUpdate.card },
        };
      }
      return;
    }
    if (event.type === "discovery.readiness" && isRecord(payload) && "readiness" in payload) {
      const readiness = parseReadinessUpdate(payload.readiness);
      if (readiness) {
        const current = this.viewState.discovery ?? emptyDiscoverySection();
        this.viewState = {
          ...this.viewState,
          discovery: { ...current, readiness },
        };
      }
      return;
    }
    if (event.type === "discovery.chosenForYou" && isRecord(payload) && "chosenForYou" in payload) {
      const chosenForYou = parseChosenForYouList(payload.chosenForYou);
      if (chosenForYou) {
        const current = this.viewState.discovery ?? emptyDiscoverySection();
        this.viewState = {
          ...this.viewState,
          discovery: { ...current, chosenForYou: [...chosenForYou] },
        };
      }
      return;
    }
    if (event.type === "discovery.activity" && isRecord(payload)) {
      const active = payload.active === true;
      const stage = typeof payload.stage === "string" ? payload.stage : active ? "thinking" : "idle";
      const label = typeof payload.label === "string" ? payload.label : "";
      const detail = typeof payload.detail === "string" ? payload.detail : "";
      const startedAt = typeof payload.startedAt === "number" && Number.isFinite(payload.startedAt)
        ? payload.startedAt
        : Date.now();
      this.viewState = {
        ...this.viewState,
        discoveryActivity: active
          ? { active: true, stage, label: label || "Thinking...", detail, startedAt }
          : null,
      };
    }
  }

  setDiscoveryActivity(activity: import("./types.js").DiscoveryActivityState | null): void {
    this.viewState = {
      ...this.viewState,
      discoveryActivity: activity ? { ...activity } : null,
    };
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

function cloneBoard(snapshot: DaemonStoreSnapshot): DaemonStoreSnapshot {
  return {
    revision: snapshot.revision,
    tasks: snapshot.tasks.map((task) => ({
      ...task,
      holds: task.holds.map((hold) => ({ ...hold })),
      inboxBlockedTaskIds: [...task.inboxBlockedTaskIds],
      blockedBy: task.blockedBy.map((item) => ({ ...item })),
    })),
    capacity: { ...snapshot.capacity },
  };
}

function cloneDiscovery(discovery: DiscoverySnapshotSection | null | undefined): DiscoverySnapshotSection | null {
  if (!discovery) return null;
  return {
    phase: discovery.phase,
    readiness: {
      known: { ...discovery.readiness.known },
      canStart: {
        ...discovery.readiness.canStart,
        blockers: discovery.readiness.canStart.blockers.map((blocker) => ({ ...blocker })),
      },
    },
    currentCard: discovery.currentCard
      ? {
          ...discovery.currentCard,
          questions: discovery.currentCard.questions.map((item) => ({
            ...item,
            options: item.options.map((option) => ({ ...option })),
          })),
        }
      : null,
    ...(discovery.takenFromText ? { takenFromText: discovery.takenFromText.map((entry) => ({ ...entry })) } : {}),
    ...(discovery.planChanges ? { planChanges: discovery.planChanges.map((entry) => ({ ...entry })) } : {}),
    ...(discovery.planOnly ? { planOnly: true } : {}),
    chosenForYou: discovery.chosenForYou.map((entry) => ({
      ...entry,
      ...(entry.limits ? { limits: [...entry.limits] } : {}),
    })),
    autopilotState: {
      ...discovery.autopilotState,
      settledCriterionIds: [...discovery.autopilotState.settledCriterionIds],
      remainingBlockers: [...discovery.autopilotState.remainingBlockers],
    },
    openingReview: discovery.openingReview
      ? {
          ...discovery.openingReview,
          rubricsCovered: [...discovery.openingReview.rubricsCovered],
          rubricsOpen: [...discovery.openingReview.rubricsOpen],
          followUp: discovery.openingReview.followUp ? { ...discovery.openingReview.followUp } : null,
        }
      : null,
    historySummary: {
      ...discovery.historySummary,
      settledCriteria: [...discovery.historySummary.settledCriteria],
      deferredCriteria: [...discovery.historySummary.deferredCriteria],
    },
  };
}

function cloneModels(models: ModelRoutingSnapshotSection | null | undefined): ModelRoutingSnapshotSection | null {
  if (!models) return null;
  return {
    ...models,
    roles: { ...models.roles },
  };
}

/** A patch replaces its whole section, so within one frame only the last one per section has to be read. */
function supersededPatches(batch: readonly DaemonEvent[]): ReadonlySet<DaemonEvent> {
  const last = new Map<string, DaemonEvent>();
  const older = new Set<DaemonEvent>();
  for (const event of batch) {
    if (event.type !== "state.patch" || !isRecord(event.payload)) continue;
    const key = `${String(event.payload.projectId)}/${String(event.payload.section)}`;
    const previous = last.get(key);
    if (previous) older.add(previous);
    last.set(key, event);
  }
  return older;
}

function cloneSnapshot(snapshot: DaemonSnapshot): DaemonView {
  return {
    ...(snapshot.link ? { link: snapshot.link } : {}),
    ...(snapshot.work ? { work: { ...snapshot.work } } : {}),
    ...(snapshot.needs !== undefined ? { needs: snapshot.needs } : {}),
    ...(snapshot.currentStep !== undefined ? { currentStep: snapshot.currentStep } : {}),
    ...(snapshot.budget !== undefined ? { budget: snapshot.budget } : {}),
    ...(snapshot.diagnostics !== undefined ? { diagnostics: snapshot.diagnostics } : {}),
    ...(snapshot.taskDetails !== undefined ? { taskDetails: snapshot.taskDetails } : {}),
    ...(snapshot.taskLogs !== undefined ? { taskLogs: snapshot.taskLogs } : {}),
    ...(snapshot.replies !== undefined ? { replies: snapshot.replies } : {}),
    ...(snapshot.connectionsRev !== undefined ? { connectionsRev: snapshot.connectionsRev } : {}),
    ...(snapshot.revs !== undefined ? { revs: { ...snapshot.revs } } : {}),
    asOfSeq: snapshot.asOfSeq,
    streamEpoch: snapshot.streamEpoch,
    project: { ...snapshot.project },
    run: snapshot.run,
    workers: snapshot.workers.map((worker) => ({ ...worker })),
    inbox: snapshot.inbox.map((item) => ({ ...item })),
    spend: {
      active: { ...snapshot.spend.active },
      breakdown: snapshot.spend.breakdown.map((entry) => ({ ...entry })),
    },
    governor: { ...snapshot.governor },
    projectInfo: snapshot.projectInfo ? { ...snapshot.projectInfo } : null,
    discovery: cloneDiscovery(snapshot.discovery),
    models: cloneModels(snapshot.models),
    plan: clonePlan(snapshot.plan),
    planPreview: snapshot.planPreview ? { ...snapshot.planPreview } : null,
    runtime: cloneRuntime(snapshot.runtime),
    steering: cloneSteering(snapshot.steering),
    welcomeBack: cloneWelcomeBack(snapshot.welcomeBack),
    board: snapshot.board ?? null,
    buildActivity: snapshot.buildActivity ?? null,
    discoveryActivity: snapshot.discoveryActivity ? { ...snapshot.discoveryActivity } : null,
    architecture: snapshot.architecture ?? null,
    previewUrl: snapshot.previewUrl ?? null,
    sandboxStatus: snapshot.sandboxStatus ? { ...snapshot.sandboxStatus } : null,
    liveActivity: cloneLiveActivity(snapshot.liveActivity),
    xray: snapshot.xray ?? null,
    combination: snapshot.combination ?? null,
    actions: snapshot.actions ?? {},
    git: snapshot.git ?? null,
    officeCombination: snapshot.officeCombination ?? createInitialOfficeCombinationVisualState(),
    devResume: snapshot.devResume ?? null,
  };
}

function clonePlan(plan: PlanSnapshotSection | null | undefined): PlanSnapshotSection | null {
  if (!plan) return null;
  return {
    ...plan,
    features: plan.features.map((feature) => ({ ...feature, dependsOn: [...feature.dependsOn] })),
    tasks: plan.tasks.map((task) => ({
      ...task,
      writeScope: [...task.writeScope],
      dependsOn: [...task.dependsOn],
      implementsRequirementIds: [...task.implementsRequirementIds],
    })),
    exportedFiles: [...plan.exportedFiles],
  };
}

function cloneRuntime(runtime: RuntimeSnapshotSection | null | undefined): RuntimeSnapshotSection | null {
  if (!runtime) return null;
  return {
    ...runtime,
    activeSessions: runtime.activeSessions.map((session) => ({ ...session })),
    probe: runtime.probe ? { ...runtime.probe } : null,
    auth: runtime.auth ? { ...runtime.auth } : null,
  };
}

function cloneSteering(steering: SteeringSnapshotSection | null | undefined): SteeringSnapshotSection | null {
  if (!steering) return null;
  return {
    ...steering,
    activeHolds: steering.activeHolds.map((hold) => ({ ...hold })),
    pendingClarifications: [...steering.pendingClarifications],
    recentRoutes: steering.recentRoutes.map((route) => ({
      ...route,
      intents: [...route.intents],
      targetIds: [...route.targetIds],
    })),
  };
}

function cloneWelcomeBack(welcomeBack: WelcomeBackSnapshotSection | null | undefined): WelcomeBackSnapshotSection | null {
  if (!welcomeBack) return null;
  return {
    ...welcomeBack,
    whereWeLeftOff: [...welcomeBack.whereWeLeftOff],
    whatChanged: [...welcomeBack.whatChanged],
    readyLines: [...welcomeBack.readyLines],
    interruptedTaskIds: [...welcomeBack.interruptedTaskIds],
  };
}

export class DaemonStoreProvider {
  constructor(readonly store: DaemonStore) {}

  getSnapshot(): DaemonView {
    return this.store.view();
  }

  subscribe(listener: () => void): () => void {
    return this.store.subscribe(listener);
  }

  subscribeEvents(listener: (event: DaemonEvent) => void): () => void {
    return this.store.subscribeEvents(listener);
  }
}

/** Adapts the shell store to the board cockpit port without replacing shell listeners. */
export class BoardDaemonStore implements DaemonStorePort {
  constructor(private readonly store: DaemonStore) {}

  getSnapshot(): DaemonStoreSnapshot {
    return this.store.boardView();
  }

  subscribe(listener: (snapshot: DaemonStoreSnapshot) => void): () => void {
    return this.store.subscribe(() => {
      listener(this.store.boardView());
    });
  }
}

/** Keeps `work` current between snapshots, from the events that start and end planning and building. */
/** The same object when the event changes nothing, so tabs that show it are not redrawn. */
/** Live events that change what one project's screen says it is doing. */
const PROJECT_LIVE_EVENT = /^(board\.snapshot$|pipeline\.|build\.|model\.thinking\.|artifact\.file_created$|preview\.|discovery\.)/;

function currentStepFrom(payload: unknown): CurrentStep | null {
  if (!isRecord(payload)) return null;
  const text = activityLine(payload);
  if (text === null) return null;
  return {
    text,
    stage: typeof payload.stage === "string" ? payload.stage : "",
    ...(typeof payload.index === "number" && typeof payload.total === "number" ? { step: { index: payload.index, total: payload.total } } : {}),
  };
}

/** Events after which "doing now" no longer holds. */
function endsStep(type: string, payload: unknown): boolean {
  if (type === "pipeline.failed" || type === "pipeline.plan_preview" || type === "pipeline.reopen_discovery") return true;
  const status = isRecord(payload) ? payload.status : undefined;
  return type === "pipeline.stage" && (status === "failed" || status === "stopped" || status === "complete" || status === "started");
}

function workAfterEvent(
  current: WorkSnapshotSection | null | undefined,
  type: string,
  payload: unknown,
): WorkSnapshotSection | null {
  const work = current ?? { planning: false, building: false, lastBuild: null };
  const next = nextWork(work, type, payload);
  const same = next.planning === work.planning && next.building === work.building && next.lastBuild === work.lastBuild && next.lastChange === work.lastChange && next.app === work.app;
  return same ? (current ?? null) : next;
}

function nextWork(work: WorkSnapshotSection, type: string, payload: unknown): WorkSnapshotSection {
  const record = isRecord(payload) ? payload : {};
  if (type === "pipeline.stage") {
    // "coding" is the build loop reporting itself, and discovery is the chat: neither is planning.
    if (record.stage === "coding" || record.stage === "discovery") return work;
    const done = record.stage === "stopped" || (record.stage === "plan_preview" && record.status === "complete");
    return { ...work, planning: !done && record.status !== "failed" && record.status !== "stopped" };
  }
  if (type === "pipeline.failed" || type === "pipeline.plan_preview" || type === "pipeline.reopen_discovery") {
    return { ...work, planning: false };
  }
  if (type === "build.task_started" || type === "build.wave_scheduled") return { ...work, building: true, lastBuild: null };
  if (type === "build.completed") {
    const ended = WorkSnapshotSectionSchema.shape.lastBuild.safeParse(record.status);
    return { ...work, building: false, lastBuild: ended.success ? ended.data : work.lastBuild };
  }
  if (type === "build.paused") return { ...work, building: false, lastBuild: "paused" };
  if (type === "build.stopped") return { ...work, building: false, lastBuild: "stopped" };
  if (type === "build.failed") return { ...work, building: false, lastBuild: "failed" };
  return work;
}

export function parseWorkSection(value: unknown): WorkSnapshotSection | null {
  const parsed = WorkSnapshotSectionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Pipeline and build events are the only live signal for a real run, so flatten the latest one into
 * a small view model instead of dropping it (an ignored event left the top bar idle mid-build).
 */
function readBuildActivity(type: string, payload: unknown, seq: number): BuildActivity {
  const record = isRecord(payload) ? payload : {};
  const taskId = typeof record.taskId === "string" ? record.taskId : null;
  const stage = typeof record.stage === "string" ? record.stage : "";
  const status = typeof record.status === "string" ? record.status : "";
  const detail =
    typeof record.message === "string"
      ? record.message
      : status.length > 0
        ? status
        : typeof record.stopReason === "string"
          ? record.stopReason
          : "";
  const running =
    type !== "build.completed" &&
    type !== "build.stopped" &&
    type !== "build.failed" &&
    type !== "pipeline.failed" &&
    type !== "pipeline.reopen_discovery" &&
    type !== "pipeline.plan_preview" &&
    !(type === "pipeline.stage" && status === "complete");
  const label =
    type === "pipeline.stage" && stage.length > 0
      ? stage.replace(/_/g, " ")
      : type.replace(/^(?:build|pipeline)\./, "").replace(/_/g, " ");
  return { type, running, taskId, label, detail, atSeq: seq };
}

function emptyPlanSection(
  status: PlanSnapshotSection["status"],
  stage: string,
  error: string | null,
  failurePacketPath?: string | null,
): PlanSnapshotSection {
  return {
    status,
    planId: null,
    workItemId: null,
    projectKind: null,
    approved: false,
    approvedAt: null,
    stage,
    features: [],
    tasks: [],
    traceabilityPassed: null,
    exportedFiles: [],
    error,
    updatedAt: null,
    ...(failurePacketPath ? { failurePacketPath } : {}),
  };
}

function readPipelineStatePatch(
  type: string,
  payload: unknown,
  current: DaemonView,
): Partial<Pick<DaemonView, "plan" | "projectInfo" | "discovery" | "project">> {
  if (!type.startsWith("pipeline.") || !isRecord(payload)) return {};
  const stage = typeof payload.stage === "string" ? payload.stage : current.plan?.stage ?? "idle";
  const basePlan = current.plan;

  if (type === "pipeline.stage") {
    const status = typeof payload.status === "string" ? payload.status : "started";
    const nextPhase = status === "complete" && stage === "plan_preview" ? "plan_preview" : stage;
    const nextPlanStatus: PlanSnapshotSection["status"] =
      stage === "stopped"
        ? basePlan?.status === "rejected"
          ? "rejected"
          : "idle"
        : stage === "plan_preview" && status === "complete"
          ? "ready"
          : "running";
    return {
      plan: basePlan
        ? { ...basePlan, status: nextPlanStatus, stage, error: null }
        : emptyPlanSection(nextPlanStatus, stage, null),
      ...(current.projectInfo
        ? {
            projectInfo: { ...current.projectInfo, phase: nextPhase },
          }
        : {}),
      ...(current.discovery ? { discovery: { ...current.discovery, phase: nextPhase } } : {}),
    };
  }

  if (type === "pipeline.failed") {
    const message = typeof payload.message === "string" && payload.message.length > 0
      ? payload.message
      : "Planning pipeline failed.";
    const failurePacketPath = typeof payload.failurePacketPath === "string" ? payload.failurePacketPath : null;
    return {
      plan: basePlan
        ? {
            ...basePlan,
            status: "rejected",
            stage,
            error: message,
            ...(failurePacketPath ? { failurePacketPath } : {}),
          }
        : emptyPlanSection("rejected", stage, message, failurePacketPath),
      // The phase keeps the stage that failed; the failure itself is in `plan`.
    };
  }

  if (type === "pipeline.reopen_discovery") {
    const reason = typeof payload.reason === "string" && payload.reason.length > 0
      ? payload.reason
      : "Additional discovery input is needed.";
    return {
      plan: basePlan
        ? { ...basePlan, status: "reopen_discovery", stage, error: reason }
        : emptyPlanSection("reopen_discovery", stage, reason),
      ...(current.projectInfo
        ? {
            projectInfo: { ...current.projectInfo, phase: "discovering" },
          }
        : {}),
      ...(current.discovery ? { discovery: { ...current.discovery, phase: "discovering" } } : {}),
    };
  }

  if (type === "pipeline.plan_preview") {
    return {
      plan: basePlan
        ? { ...basePlan, status: "ready", stage: "plan_preview", error: null }
        : emptyPlanSection("ready", "plan_preview", null),
      ...(current.projectInfo
        ? {
            projectInfo: { ...current.projectInfo, phase: "plan_preview" },
          }
        : {}),
      ...(current.discovery ? { discovery: { ...current.discovery, phase: "plan_preview" } } : {}),
    };
  }

  return {};
}

export function parseGitSection(value: unknown): GitSnapshotSection | null {
  const parsed = GitSnapshotSectionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
