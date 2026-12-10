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
import type { AnimationFrameClock } from "./clock.js";
import type { UiLatencyHeartbeatMonitor } from "./heartbeat.js";
import { cloneLiveActivity, emptyLiveActivity, parseLiveActivity, reduceLiveActivity } from "./live-activity-state.js";
import type {
  ApiSpend,
  BuildActivity,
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
      ? { id: projectInfo.projectId, name: projectInfo.title, branch: projectInfo.phase }
      : defaultProject());
  return {
    asOfSeq: patch.asOfSeq ?? 0,
    streamEpoch: patch.streamEpoch ?? "epoch-1",
    project,
    run: patch.run ?? "idle",
    workers: patch.workers ?? [],
    inbox: patch.inbox ?? [],
    spend,
    governor: patch.governor ?? { level: "GREEN", driver: "Normal" },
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

  view(): DaemonView {
    return cloneSnapshot(this.viewState);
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
    this.viewState = cloneSnapshot(snapshot);
    this.viewState = {
      ...this.viewState,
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
              branch: projectInfo.phase,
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
    if (!isRecord(sections)) return;
    let changed = false;
    let next = this.viewState;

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
            project: { id: info.projectId, name: info.title, branch: info.phase },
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
        next = { ...next, runtime: applied };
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
    if (changed) {
      this.viewState = next;
      this.emit();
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
    for (const event of batch) {
      this.apply(event);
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
    this.emit();
  }

  private apply(event: DaemonEvent): void {
    this.viewState = { ...this.viewState, asOfSeq: event.seq, streamEpoch: event.streamEpoch };
    const payload = event.payload;
    if (event.type === "worker.status" && isRecord(payload) && typeof payload.id === "string") {
      const next: WorkerView = {
        id: payload.id,
        status: typeof payload.status === "string" ? payload.status : "working",
        detail: typeof payload.detail === "string" ? payload.detail : "",
        updatedSeq: event.seq,
      };
      const workers = this.viewState.workers.filter((worker) => worker.id !== next.id);
      workers.push(next);
      this.viewState = { ...this.viewState, workers };
      return;
    }
    if (event.type === "run.state" && isRecord(payload) && typeof payload.mode === "string") {
      if (isRunMode(payload.mode)) this.viewState = { ...this.viewState, run: payload.mode };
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
    if (event.type === "inbox.updated" && isRecord(payload) && Array.isArray(payload.items)) {
      const items = payload.items.filter(isInboxItem);
      this.viewState = { ...this.viewState, inbox: items };
      return;
    }
    if (event.type === "governor.updated") {
      const governor = readPressure(payload);
      if (governor) this.viewState = { ...this.viewState, governor };
      return;
    }
    if (event.type === "board.snapshot") {
      const board = boardSnapshotFromPayload(payload);
      if (board) this.boardState = board;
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
      const activity = readBuildActivity(event.type, payload, event.seq);
      const patch = readPipelineStatePatch(event.type, payload, this.viewState);
      const liveActivity =
        event.type === "pipeline.stage" || event.type === "pipeline.failed" || event.type === "pipeline.reopen_discovery"
          ? reduceLiveActivity(this.viewState.liveActivity, event.type, payload)
          : this.viewState.liveActivity;
      this.viewState = {
        ...this.viewState,
        run: activity.running
          ? "running"
          : this.viewState.run === "running"
            ? "idle"
            : this.viewState.run,
        buildActivity: activity,
        liveActivity,
        ...patch,
      };
      return;
    }
    if (event.type === "runtime.probed") {
      const runtime = parseRuntimeSection(payload);
      if (runtime) this.viewState = { ...this.viewState, runtime };
      return;
    }
    if (event.type === "steering.applied" || event.type === "steering.hold") {
      const steering = parseSteeringSection(payload);
      if (steering) this.viewState = { ...this.viewState, steering };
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

function cloneSnapshot(snapshot: DaemonSnapshot): DaemonView {
  return {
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
    const nextPlanStatus: PlanSnapshotSection["status"] = stage === "plan_preview" && status === "complete" ? "ready" : "running";
    return {
      plan: basePlan
        ? { ...basePlan, status: nextPlanStatus, stage, error: null }
        : emptyPlanSection(nextPlanStatus, stage, null),
      ...(current.projectInfo
        ? {
            projectInfo: { ...current.projectInfo, phase: nextPhase },
            project: { ...current.project, branch: nextPhase },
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
      ...(current.projectInfo
        ? {
            projectInfo: { ...current.projectInfo, phase: "discovering" },
            project: { ...current.project, branch: "discovering" },
          }
        : {}),
      ...(current.discovery ? { discovery: { ...current.discovery, phase: "discovering" } } : {}),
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
            project: { ...current.project, branch: "discovering" },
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
            project: { ...current.project, branch: "plan_preview" },
          }
        : {}),
      ...(current.discovery ? { discovery: { ...current.discovery, phase: "plan_preview" } } : {}),
    };
  }

  return {};
}
