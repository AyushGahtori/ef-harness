import type {
  AutopilotState,
  ChosenForYouEntry,
  DiscoveryHistorySummary,
  DiscoveryQuestionCard,
  DiscoveryQuestionItem,
  DiscoveryQuestionOption,
  DiscoveryReadiness,
  DiscoverySnapshotSection,
  GovernorPressure,
  ModelRoutingSnapshotSection,
  OpeningReviewSnapshot,
  PlanPreviewSnapshotSection,
  PlanSnapshotSection,
  ProjectSnapshotInfo,
  RuntimeSnapshotSection,
  SteeringSnapshotSection,
  WelcomeBackSnapshotSection,
} from "@ef-harness/shared-contracts";
import type { CSSProperties, ReactNode } from "react";

export type {
  AutopilotState,
  ChosenForYouEntry,
  DiscoveryHistorySummary,
  DiscoveryQuestionCard,
  DiscoveryQuestionItem,
  DiscoveryQuestionOption,
  DiscoveryReadiness,
  DiscoverySnapshotSection,
  ModelRoutingSnapshotSection,
  OpeningReviewSnapshot,
  PlanPreviewSnapshotSection,
  PlanSnapshotSection,
  ProjectSnapshotInfo,
  RuntimeSnapshotSection,
  SteeringSnapshotSection,
  WelcomeBackSnapshotSection,
};

export const TOP_BAR_HEIGHT_PX = 48;
export const LEFT_RAIL_MIN_PX = 300;
export const LEFT_RAIL_MAX_PX = 420;
export const LEFT_RAIL_COLLAPSED_PX = 48;
export const INSPECTOR_MIN_PX = 340;
export const INSPECTOR_MAX_PX = 480;
export const CENTER_MIN_PX = 420;
export const MICROBATCH_MS = 16;
export const SIMULATED_FRAME_MS = 15;
export const STOP_LATENCY_BUDGET_MS = 100;
export const HEARTBEAT_INTERVAL_MS = 1000;

export const PHASES = [
  { id: "discover", label: "Discover", shortcut: "1" },
  { id: "plan", label: "Plan", shortcut: "2" },
  { id: "build", label: "Build", shortcut: "3" },
  { id: "ship", label: "Ship", shortcut: "4" },
] as const;

export type PhaseId = (typeof PHASES)[number]["id"];

export const CENTER_TABS = [
  { id: "now", label: "Now", ownerTask: "EF Center C1" },
  { id: "models", label: "Models & Budget", ownerTask: "EF Center D3" },
  { id: "office", label: "Office", ownerTask: "Task 162" },
  { id: "board", label: "Board", ownerTask: "Task 124" },
  { id: "canvas", label: "Canvas", ownerTask: "Task 153" },
  { id: "spec-plan", label: "Spec / Plan", ownerTask: "Task 159" },
  { id: "preview", label: "Preview", ownerTask: "Task 160" },
  { id: "ship", label: "Ship", ownerTask: "Task 178" },
  { id: "diagnostics", label: "Diagnostics", ownerTask: "Task 133" },
  { id: "xray", label: "X-Ray", ownerTask: "Brownfield B3" },
  { id: "combination", label: "Combination", ownerTask: "Wave 6 CB-25" },
  { id: "projects", label: "All projects", ownerTask: "Fusion M1" },
  { id: "swarm", label: "Swarm", ownerTask: "Reef phase 1" },
  { id: "connections", label: "Connections", ownerTask: "EF Center Connections" },
] as const;

export type CenterTabId = (typeof CENTER_TABS)[number]["id"];

export type ThemePreference = "light" | "dark" | "system";
export type ResolvedThemeName = "light" | "dark";
export type PressureLevel = GovernorPressure;

export interface CanvasViewportState {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
  readonly filters: readonly string[];
}
export type RailFilter = "all" | "needs-you" | "chat";
export type RunMode = "idle" | "running" | "paused" | "stopped";
export type ConnectionState = "live" | "reconnecting";
export type InspectorKind = "worker" | "canvas-node" | "chosen-for-you" | "diff";
export type FocusZone = "shell" | "tablist" | "composer";

export interface ProjectBadge {
  id: string;
  name: string;
  branch: string;
}

export interface InboxItem {
  id: string;
  bucket: "needs-you" | "chat" | "fyi";
  title: string;
  unread: boolean;
}

export interface WorkerView {
  id: string;
  status: string;
  detail: string;
  updatedSeq: number;
}

export interface ApiSpend {
  kind: "api";
  connectionLabel: string;
  spentUsd: number;
  capUsd: number;
}

export interface SubscriptionSpend {
  kind: "subscription";
  connectionLabel: string;
  percentOfWindow: number;
  windowLabel: string;
}

export type SpendEntry = ApiSpend | SubscriptionSpend;

export interface SpendState {
  active: SpendEntry;
  breakdown: readonly SpendEntry[];
}

export interface PressureSnapshot {
  /** "UNKNOWN" outside a build: nothing measures the computer then. */
  level: PressureLevel | "UNKNOWN";
  driver: string;
}

export interface InspectorSelection {
  kind: InspectorKind;
  id: string;
  title: string;
}

export interface ThemeTokens {
  name: ResolvedThemeName;
  canvas: string;
  text: string;
  muted: string;
  topBar: string;
  topBarText: string;
  stopBg: string;
  stopFg: string;
  pauseBg: string;
  pauseFg: string;
  resumeBg: string;
  resumeFg: string;
  greenBg: string;
  greenFg: string;
  yellowBg: string;
  yellowFg: string;
  orangeBg: string;
  orangeFg: string;
  redBg: string;
  redFg: string;
  focusRing: string;
  border: string;
  composerBg: string;
  composerText: string;
  railBg: string;
  inspectorBg: string;
}

export interface PaneRequest {
  viewportWidth: number;
  viewportHeight: number;
  leftWidthPx: number;
  leftCollapsed: boolean;
  leftOpenedAt: number;
  inspectorWidthPx: number;
  inspectorCollapsed: boolean;
  inspectorOpenedAt: number;
}

export interface ResolvedLayout {
  topBarHeightPx: number;
  leftWidthPx: number;
  leftCollapsed: boolean;
  leftForceCollapsed: boolean;
  leftOverlay: boolean;
  inspectorWidthPx: number;
  inspectorCollapsed: boolean;
  inspectorForceCollapsed: boolean;
  inspectorOverlay: boolean;
  centerWidthPx: number;
  centerHeightPx: number;
}

export interface DaemonEvent {
  /** The EF project the event is about; absent for daemon-wide events. */
  projectId?: string;
  seq: number;
  streamEpoch: string;
  topic: string;
  type: string;
  payload: unknown;
  ephemeral?: boolean;
}

export type LiveActivityStageStatus = "pending" | "running" | "completed" | "failed";

export interface LiveStageTry {
  readonly status: LiveActivityStageStatus;
  readonly startedAt: number | null;
  readonly completedAt: number | null;
  readonly elapsedMs: number | null;
}

export interface LiveStageView {
  /** 1 on the first try; absent means 1. */
  readonly attempt?: number;
  readonly earlier?: readonly LiveStageTry[];
  readonly stage: string;
  readonly status: LiveActivityStageStatus;
  readonly startedAt: number | null;
  readonly completedAt: number | null;
  readonly elapsedMs: number | null;
}

export interface LiveThinkingBlockView {
  readonly callId: string;
  readonly projectId: string;
  readonly stage: string;
  readonly role: string;
  readonly feature: string | null;
  readonly label: string;
  readonly model: string;
  readonly reasoningEffort: string;
  readonly status: "thinking" | "completed" | "failed";
  readonly startedAt: number;
  readonly elapsedMs: number;
  readonly reasoningText: string;
  readonly reasoningTokens: number;
  readonly outputTokens: number;
  readonly outputChars?: number;
  readonly errorMessage?: string;
  readonly expanded: boolean;
  readonly userToggled: boolean;
}

export interface LiveCreatedFileView {
  readonly projectId: string;
  readonly stage: string;
  readonly kind: string;
  readonly filePath: string;
  readonly relativePath: string;
  readonly label: string;
  readonly createdAt: number;
}

export interface LiveActivityViewModel {
  readonly stages: readonly LiveStageView[];
  readonly thinkingBlocks: readonly LiveThinkingBlockView[];
  readonly createdFiles: readonly LiveCreatedFileView[];
  readonly totalElapsedMs: number;
  readonly isRunning: boolean;
  readonly timelineExpanded: boolean;
  readonly collapsedStages: Readonly<Record<string, boolean>>;
  readonly activityNowMs: number;
  readonly copiedFilePath: string | null;
}

/** One pipeline or build event, flattened for the top bar and tool surfaces. */
export interface BuildActivity {
  readonly type: string;
  readonly running: boolean;
  readonly taskId: string | null;
  readonly label: string;
  readonly detail: string;
  readonly atSeq: number;
}

/** Live discovery / chat thinking status pushed by the daemon while LLM steps run. */
export interface DiscoveryActivityState {
  readonly active: boolean;
  readonly stage: string;
  readonly label: string;
  readonly detail: string;
  readonly startedAt: number;
}

/** Sandbox availability / opt-in summary from `sections.sandbox`. */
export interface SandboxStatusSummary {
  readonly tier: string;
  readonly provider: string | null;
  readonly unsandboxedOptIn: boolean;
}

export interface DaemonSnapshot {
  asOfSeq: number;
  streamEpoch: string;
  project: ProjectBadge;
  run: RunMode;
  workers: readonly WorkerView[];
  inbox: readonly InboxItem[];
  spend: SpendState;
  governor: PressureSnapshot;
  projectInfo?: ProjectSnapshotInfo | null;
  discovery?: DiscoverySnapshotSection | null;
  models?: ModelRoutingSnapshotSection | null;
  plan?: PlanSnapshotSection | null;
  planPreview?: PlanPreviewSnapshotSection | null;
  runtime?: RuntimeSnapshotSection | null;
  steering?: SteeringSnapshotSection | null;
  welcomeBack?: WelcomeBackSnapshotSection | null;
  /** Raw `sections.board` document (`{ revision, tasks, capacity }`) for the Board cockpit. */
  board?: unknown;
  /** Latest pipeline/build event, so the shell can show live activity and enable Pause. */
  buildActivity?: BuildActivity | null;
  /** Latest discovery / chat LLM thinking state pushed while discovery RPCs execute. */
  discoveryActivity?: DiscoveryActivityState | null;
  /** Raw `sections.architecture` document (`{ revision, layout, outline }`) for the Canvas. */
  architecture?: unknown;
  /** Published live preview URL from `sections.preview`, or null when idle. */
  previewUrl?: string | null;
  /** Active host sandbox tier / explicit unsandboxed opt-in status. */
  sandboxStatus?: SandboxStatusSummary | null;
  /** Reconnect snapshot of live thinking, stage progress, and created files. */
  liveActivity?: LiveActivityViewModel | null;
  xray?: import("../app/xray-surface.js").XraySnapshotView | null;
  combination?: import("../app/combination-surface.js").CombinationSnapshotView | null;
  officeCombination?: import("../office/cast/combination-visuals.js").OfficeCombinationVisualState | null;
  devResume?: import("./dev-resume-controls.js").DevResumeSummary | null;
  /** Buttons pressed in this window and how each went (never from harnessd). */
  actions?: import("./action-tracker.js").ActionStates;
  /** `sections.git`; null or absent means "not checked". */
  git?: import("@ef-harness/shared-contracts/packets/git.js").GitSnapshotSection | null;
  /** Set by this window when the line to harnessd drops. */
  link?: import("./link-state.js").LinkState;
  /** `sections.work`: what harnessd says is running. */
  work?: import("@ef-harness/shared-contracts/packets/work.js").WorkSnapshotSection | null;
  /** Open questions and permission requests. */
  needs?: import("@ef-harness/shared-contracts/packets/needs.js").NeedsSection | null;
  /** The newest patch revision held for each section. */
  revs?: Record<string, number>;
  currentStep?: CurrentStep | null;
  budget?: BudgetReading | null;
  diagnostics?: DiagnosticsReading | null;
  taskDetails?: Readonly<Record<string, TaskDetailReading>>;
  taskLogs?: Record<string, TaskLogReading>;
  /** Answers to the screen's own reads (`shell/controls.ts`), each with the project it was read for. */
  replies?: Readonly<Record<string, { projectId: string; body: Record<string, unknown> }>>;
  /** Counts changes to the saved connections, so the Connections page reads them again. */
  connectionsRev?: number;
}

/** The newest thing the run said it is doing. */
export interface CurrentStep {
  text: string;
  stage: string;
  step?: { index: number; total: number };
}

/** What `task.detail` returns for the task drawer. */
export interface TaskDetailReading {
  taskId: string;
  attempts: readonly { attemptId: string; n: number; state: string; outcome: string | null; model: string | null; startedAt: number | null; endedAt: number | null }[];
  diff: { text: string; files: readonly string[]; truncated: boolean } | null;
}

/** As much of one check's saved output as has been read so far. */
export interface TaskLogReading {
  text: string;
  nextOffset: number | null;
  totalChars: number;
}

/** What the Diagnostics screen has read from harnessd. */
export interface DiagnosticsReading {
  startedAt?: number;
  checkedAt?: number;
  checks?: readonly { id: string; name: string; status: "pass" | "warn" | "fail"; detail: string; fix: readonly string[] }[];
  log?: readonly { at: number | null; level: "info" | "warn" | "error"; text: string }[];
  bundlePath?: string;
  /** What the support file would hold, shown before it is saved. */
  preview?: { readonly id: string; readonly files: readonly { readonly name: string; readonly byteLength: number; readonly text: string }[] };
}

/** The project's spend against its cap, as harnessd reports it; null cap means none is set. */
export interface BudgetReading {
  projectId: string;
  spentMicroUsd: number;
  capMicroUsd: number | null;
  dailySpentMicroUsd: number | null;
  dailyCapMicroUsd: number | null;
}

export interface AssumptionView {
  readonly id: string;
  readonly taskId: string;
  readonly feature: string | null;
  readonly topic: string;
  readonly assumption: string;
  readonly impact: "low" | "medium" | "high";
  readonly status: "open" | "accepted" | "overridden" | "escalated";
  readonly createdAt: number;
}

export interface InstallProgressView {
  readonly active: boolean;
  readonly manager: string;
  readonly ok?: boolean;
  readonly durationMs?: number;
  readonly detail?: string;
}

export interface AuditProofView {
  readonly appState: string | null;
  readonly kbSearchesRecorded: number;
  readonly cachedChecksPassed: number;
  readonly assumptionsOpen: number;
  readonly assumptionsEscalated: number;
}

export interface DaemonView {
  assumptions?: readonly AssumptionView[];
  installProgress?: InstallProgressView | null;
  auditProof?: AuditProofView | null;
  currentStep?: CurrentStep | null;
  budget?: BudgetReading | null;
  diagnostics?: DiagnosticsReading | null;
  taskDetails?: Readonly<Record<string, TaskDetailReading>>;
  taskLogs?: Record<string, TaskLogReading>;
  /** Answers to the screen's own reads (`shell/controls.ts`), each with the project it was read for. */
  replies?: Readonly<Record<string, { projectId: string; body: Record<string, unknown> }>>;
  /** Counts changes to the saved connections, so the Connections page reads them again. */
  connectionsRev?: number;
  needs?: import("@ef-harness/shared-contracts/packets/needs.js").NeedsSection | null;
  revs?: Record<string, number>;
  work?: import("@ef-harness/shared-contracts/packets/work.js").WorkSnapshotSection | null;
  link?: import("./link-state.js").LinkState;
  actions?: import("./action-tracker.js").ActionStates;
  git?: import("@ef-harness/shared-contracts/packets/git.js").GitSnapshotSection | null;
  asOfSeq: number;
  streamEpoch: string;
  project: ProjectBadge;
  run: RunMode;
  workers: readonly WorkerView[];
  inbox: readonly InboxItem[];
  spend: SpendState;
  governor: PressureSnapshot;
  projectInfo: ProjectSnapshotInfo | null;
  discovery: DiscoverySnapshotSection | null;
  models: ModelRoutingSnapshotSection | null;
  plan: PlanSnapshotSection | null;
  planPreview: PlanPreviewSnapshotSection | null;
  runtime: RuntimeSnapshotSection | null;
  steering: SteeringSnapshotSection | null;
  welcomeBack: WelcomeBackSnapshotSection | null;
  board: unknown;
  buildActivity: BuildActivity | null;
  discoveryActivity: DiscoveryActivityState | null;
  architecture: unknown;
  previewUrl: string | null;
  sandboxStatus: SandboxStatusSummary | null;
  liveActivity: LiveActivityViewModel;
  xray: import("../app/xray-surface.js").XraySnapshotView | null;
  combination: import("../app/combination-surface.js").CombinationSnapshotView | null;
  officeCombination: import("../office/cast/combination-visuals.js").OfficeCombinationVisualState;
  devResume: import("./dev-resume-controls.js").DevResumeSummary | null;
}

export interface ShellViewModel {
  windowId: string;
  project: ProjectBadge;
  projects: readonly ProjectBadge[];
  projectMenuOpen: boolean;
  phase: PhaseId;
  centerTab: CenterTabId;
  tabScratch: Readonly<Record<CenterTabId, string>>;
  connection: ConnectionState;
  link?: import("./link-state.js").LinkState;
  run: RunMode;
  spendOpen: boolean;
  spendPrimary: string;
  spendLines: readonly string[];
  governor: PressureSnapshot;
  focusMode: boolean;
  themePreference: ThemePreference;
  tokens: ThemeTokens;
  layout: ResolvedLayout;
  leftRequestedWidthPx: number;
  inspectorRequestedWidthPx: number;
  leftScrollTop: number;
  railFilter: RailFilter;
  needsYouCount: number;
  unreadCount: number;
  inbox: readonly InboxItem[];
  composerDraft: string;
  dictating: boolean;
  composerTarget: string;
  stopEnabled: boolean;
  pauseEnabled: boolean;
  resumeEnabled: boolean;
  sendEnabled: boolean;
  stopConfirmOpen: boolean;
  settingsOpen: boolean;
  keyProvider: string;
  keyStatus: string;
  updatePhase: AppUpdatePhase;
  updateMessage: string;
  inspectorSelection: InspectorSelection | null;
  workers: readonly WorkerView[];
  workerCount: number;
  focusId: string;
  keyboardModality: boolean;
  revision: number;
  projectInfo: ProjectSnapshotInfo | null;
  discovery: DiscoverySnapshotSection | null;
  models: ModelRoutingSnapshotSection | null;
  focusedQuestionId: string | null;
  discoveryFreeText: string;
  discoveryBusy: boolean;
  discoveryError: string;
  discoveryActivity: DiscoveryActivityState | null;
  activityElapsedSec: number;
  chosenForYouOpen: boolean;
  overrideCriterionId: string | null;
  overrideDraft: string;
  projectPickerOpen: boolean;
  projectWorkspaceDraft: string;
  projectTitleDraft: string;
  modelsSpendSummary: string;
  plan: PlanSnapshotSection | null;
  planPreview: PlanPreviewSnapshotSection | null;
  runtime: RuntimeSnapshotSection | null;
  steering: SteeringSnapshotSection | null;
  welcomeBack: WelcomeBackSnapshotSection | null;
  planPreset: string;
  planMessage: string;
  buildStartEnabled: boolean;
  sandboxStatus?: SandboxStatusSummary | null;
  planPresetOptions: readonly string[];
  previewUrl: string | null;
  liveActivity: LiveActivityViewModel;
  xray: import("../app/xray-surface.js").XraySnapshotView | null;
  combination: import("../app/combination-surface.js").CombinationSnapshotView | null;
  devResume: import("./dev-resume-controls.js").DevResumeSummary | null;
}

export type AppUpdatePhase = "hidden" | "behind" | "updating" | "restarting" | "error";

export interface CenterTabSlot {
  ownerTask: string;
  render: (model: ShellViewModel) => ReactNode;
}

export interface InspectorSlot {
  ownerTask: string;
  render: (selection: InspectorSelection, model: ShellViewModel) => ReactNode;
}

export interface LeftRailInboxSlot {
  ownerTask: "Task 127";
  render: (model: ShellViewModel) => ReactNode;
}

export interface PhasePresetSlot {
  ownerTask: "Task 123";
  hintsFor: (phase: PhaseId) => PhaseLayoutHints;
}

export interface PhaseLayoutHints {
  leftCollapsed?: boolean;
  inspectorCollapsed?: boolean;
  centerTab?: CenterTabId;
}

export interface ShellSlotRegistry {
  center?: Partial<Record<CenterTabId, CenterTabSlot>>;
  inspector?: Partial<Record<InspectorKind, InspectorSlot>>;
  inbox?: LeftRailInboxSlot;
  phasePreset?: PhasePresetSlot;
}

export interface ToneAttrs {
  style: CSSProperties;
  "data-fg": string;
  "data-bg": string;
}

export function isPhaseId(value: string): value is PhaseId {
  return PHASES.some((phase) => phase.id === value);
}

export function isCenterTabId(value: string): value is CenterTabId {
  return CENTER_TABS.some((tab) => tab.id === value);
}

export function centerTabById(id: CenterTabId): (typeof CENTER_TABS)[number] {
  const tab = CENTER_TABS.find((item) => item.id === id);
  if (!tab) {
    throw new Error(`Unknown center tab ${id}`);
  }
  return tab;
}

export function phaseById(id: PhaseId): (typeof PHASES)[number] {
  const phase = PHASES.find((item) => item.id === id);
  if (!phase) {
    throw new Error(`Unknown phase ${id}`);
  }
  return phase;
}

export function emptyTabScratch(): Record<CenterTabId, string> {
  return {
    now: "",
    office: "",
    board: "",
    canvas: "",
    "spec-plan": "",
    preview: "",
    ship: "",
    diagnostics: "",
    models: "",
    xray: "",
    combination: "",
    projects: "",
    swarm: "",
    connections: "",
  };
}
