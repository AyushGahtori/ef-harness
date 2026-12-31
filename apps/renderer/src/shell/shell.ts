import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AnimationFrameClock } from "./clock.js";
import { ManualClock } from "./clock.js";
import {
  DaemonStore,
  DaemonStoreProvider,
  createDaemonSnapshot,
  emptyDiscoverySection,
  parseDiscoverySection,
  parseModelsSection,
  parsePlanPreviewSection,
  parsePlanSection,
  parseProjectInfo,
  parseRuntimeSection,
  parseWelcomeBackSection,
  spendFromModels,
} from "./daemon-store.js";
import { CREW_PRESETS } from "@ef-harness/shared-contracts/vocabularies/runtime.js";
import { DiscoveryQuestionCardSchema, DiscoveryReadinessSchema } from "@ef-harness/shared-contracts/packets/discovery-rpc.js";
import { needsYouCount, spendLines, spendPrimary, unreadActionableCount } from "./format.js";
import { UiLatencyHeartbeatMonitor } from "./heartbeat.js";
import { clampInspectorWidth, clampLeftWidth, resolveLayout } from "./layout.js";
import {
  BridgeKernelStopController,
  EventStreamSubscriber,
  MemoryLatencySink,
  MemoryPreloadPort,
  MemoryPressureHysteresis,
  defaultProject,
  type HardwareGovernorLatencySink,
  type ImmediateKernelStopController,
  type KernelStopResult,
  type PreloadMessagePort,
  type PressureHysteresisStateMachine,
} from "./ports.js";
import {
  DEFAULT_PREFERENCES,
  MemoryPreferenceStore,
  type ShellPreferenceStore,
} from "./preferences.js";
import { commandForKey, type KeyInput } from "./shortcuts.js";
import { ActionTracker, type ReplyReader } from "./action-tracker.js";
import { diagnosticsHealthSlot } from "../diagnostics/mount.js";
import { SingleAppShellView } from "./shell-view.js";
import { EmbeddedSurfaceView } from "./embedded-view.js";
import { resolveTheme } from "./theme.js";
import { control, CONTROLS, parseControl } from "./controls.js";
import type { AppliedPhasePreset, CenterTab, LifecyclePhase } from "../presets/types.js";
import {
  CENTER_TABS,
  STOP_LATENCY_BUDGET_MS,
  emptyTabScratch,
  isCenterTabId,
  isPhaseId,
  type AppUpdatePhase,
  type CanvasViewportState,
  type CenterTabId,
  type ConnectionState,
  type DaemonSnapshot,
  type DiscoveryQuestionCard,
  type FocusZone,
  type InspectorSelection,
  type PhaseId,
  type PhaseLayoutHints,
  type ProjectBadge,
  type RailFilter,
  type ResolvedThemeName,
  type ShellSlotRegistry,
  type ShellViewModel,
  type ThemePreference,
} from "./types.js";

export interface SingleAppShellOptions {
  windowId?: string;
  clock: AnimationFrameClock;
  client: PreloadMessagePort;
  bridge: PreloadMessagePort;
  stop?: ImmediateKernelStopController;
  pressure: PressureHysteresisStateMachine;
  heartbeatSink: HardwareGovernorLatencySink;
  preferences: ShellPreferenceStore;
  initialSnapshot?: DaemonSnapshot;
  viewport?: { width: number; height: number };
  systemTheme?: ResolvedThemeName;
  projects?: readonly ProjectBadge[];
  composerTarget?: string;
  onOpenProject?: (projectId: string) => void;
  onOpenSettings?: () => void;
  onComposerSubmit?: (draft: string) => void;
  slots?: ShellSlotRegistry;
  settingsOpen?: boolean;
  /** Embed mode (fusion plan D8): draw only this center tab, for an OpenCode side panel. */
  embed?: { readonly tab: CenterTabId };
}

export class SingleAppShell {
  readonly windowId: string;
  readonly daemon: DaemonStoreProvider;
  readonly stream: EventStreamSubscriber;
  readonly context: ShellLayoutContext;
  reactCommitCount = 0;
  lastStop: KernelStopResult | null = null;
  lastStopLatencyMs = 0;
  stopOverBudget = false;
  lastInputToPaintMs = 0;
  projectOpenRequests: string[] = [];
  submittedDrafts: string[] = [];
  settingsOpens = 0;

  private readonly clock: AnimationFrameClock;
  private readonly store: DaemonStore;
  private readonly stop: ImmediateKernelStopController;
  private readonly heartbeat: UiLatencyHeartbeatMonitor;
  private readonly preferences: ShellPreferenceStore;
  private readonly onOpenProject: ((projectId: string) => void) | null;
  private readonly onOpenSettings: (() => void) | null;
  private readonly onComposerSubmit: ((draft: string) => void) | null;
  private slots: ShellSlotRegistry;
  private viewport: { width: number; height: number };
  private systemTheme: ResolvedThemeName;
  private projects: readonly ProjectBadge[];
  private composerTarget: string;
  private phase: PhaseId = "discover";
  private centerTab: CenterTabId = "office";
  private readonly embedTab: CenterTabId | null;
  private commandInterceptor: ((command: string) => boolean) | null = null;
  private readonly actions: ActionTracker;
  private readonly opIdSalt = Math.random().toString(36).slice(2, 8);
  private tabScratch = emptyTabScratch();
  private connection: ConnectionState = "live";
  private snapshotAnswered = false;
  private lastUpdateAtMs: number | null = null;
  private themePreference: ThemePreference;
  private focusMode: boolean;
  private leftWidth: number;
  private inspectorWidth: number;
  private userLeftCollapsed: boolean;
  private userInspectorCollapsed: boolean;
  private leftOpenedAt = 1;
  private inspectorOpenedAt = 2;
  private openedTick = 2;
  private leftScrollTop = 0;
  private railFilter: RailFilter = "all";
  private composerDraft = "";
  private chatLines: ComposerLine[] = [];
  private dictating = false;
  private projectMenuOpen = false;
  private spendOpen = false;
  private stopConfirmOpen = false;
  private settingsOpen: boolean;
  private keyProvider = "deepseek";
  private keyStatus = "";
  private updatePhase: AppUpdatePhase = "hidden";
  private updateMessage = "";
  private keyRpcId = 9000;
  private readonly client: PreloadMessagePort;
  private inspectorSelection: InspectorSelection | null = null;
  private focusId = "topbar-stop";
  private focusZone: FocusZone = "shell";
  private keyboardModality = false;
  private pendingUiInput: number | null = null;
  private canvasState: CanvasViewportState = { x: 0, y: 0, zoom: 1, filters: [] };
  private revision = 0;
  private cachedHtml = "";
  private readonly releaseStore: () => void;
  private readonly releasePressure: () => void;
  private architectureCanvas: ArchitectureCanvasMount | null = null;
  private focusedQuestionId: string | null = null;
  private discoveryFreeText = "";
  private discoveryBusy = false;
  private discoveryError = "";
  private pendingChatLineId: string | null = null;
  private activityStartedAt: number | null = null;
  private activityTimer: ReturnType<typeof setInterval> | null = null;
  private chosenForYouOpen = false;
  private overrideCriterionId: string | null = null;
  private overrideDraft = "";
  private projectPickerOpen = false;
  private projectWorkspaceDraft = "";
  private projectTitleDraft = "";
  private planPreset = "Balanced";
  private planMessage = "";
  private liveActivityTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: SingleAppShellOptions) {
    this.windowId = options.windowId ?? "main";
    this.embedTab = options.embed?.tab ?? null;
    if (this.embedTab !== null) this.centerTab = this.embedTab;
    this.clock = options.clock;
    this.preferences = options.preferences;
    this.stop =
      options.stop ?? new BridgeKernelStopController(options.bridge, options.clock);
    this.heartbeat = new UiLatencyHeartbeatMonitor(options.heartbeatSink);
    this.onOpenProject = options.onOpenProject ?? null;
    this.onOpenSettings = options.onOpenSettings ?? null;
    this.onComposerSubmit = options.onComposerSubmit ?? null;
    this.slots = options.slots ?? {};
    this.viewport = options.viewport ?? { width: 1440, height: 900 };
    this.systemTheme = options.systemTheme ?? "light";
    this.composerTarget = options.composerTarget ?? "Composer";
    const saved = this.preferences.read(this.windowId) ?? DEFAULT_PREFERENCES;
    this.leftWidth = clampLeftWidth(saved.leftWidthPx);
    this.inspectorWidth = clampInspectorWidth(saved.inspectorWidthPx);
    this.userLeftCollapsed = saved.leftCollapsed;
    this.userInspectorCollapsed = saved.inspectorCollapsed;
    this.themePreference = saved.theme;
    this.focusMode = saved.focusMode;
    this.client = options.client;
    this.settingsOpen = options.settingsOpen === true;
    const initial = options.initialSnapshot ?? createDaemonSnapshot();
    this.projects = options.projects ?? [initial.project];
    this.store = new DaemonStore({
      clock: this.clock,
      heartbeat: this.heartbeat,
      initial,
    });
    // This window's memory monitor starts at GREEN before it has read anything; only a raised level is news.
    const firstPressure = options.pressure.snapshot();
    if (firstPressure.level !== "GREEN") this.store.setGovernor(firstPressure);
    this.actions = new ActionTracker(
      () => this.clock.now(),
      (states) => this.store.setActions(states),
    );
    this.store.subscribeEvents((event) => {
      const shown = this.store.view().projectInfo?.projectId;
      if (shown !== undefined && event.projectId !== undefined && event.projectId !== shown) return;
      // A resume is answered only when the build ends, so the first sign of work confirms it.
      if (event.type === "build.wave_scheduled" || event.type === "build.task_started") {
        this.actions.confirm("resume-build", "The build is running again.");
        // What was said about an earlier pause or stop is over.
        this.actions.dismiss("pause-build");
        this.actions.dismiss("stop-build");
      }
      if (event.type === "build.paused") this.actions.confirm("pause-build", "Build paused.");
      if (event.type === "build.paused" || event.type === "build.stopped" || event.type === "build.completed" || event.type === "build.failed") {
        this.actions.dismiss("resume-build");
      }
    });
    this.daemon = new DaemonStoreProvider(this.store);
    this.stream = new EventStreamSubscriber(
      options.client,
      initial.project.id,
      {
        onEvent: (event) => {
          this.lastUpdateAtMs = Date.now();
          this.store.ingest(event);
          if (event.type === "discovery.activity") {
            const activity = this.store.view().discoveryActivity;
            if (activity?.active) {
              this.ensureActivityTimer(activity.startedAt);
            } else if (!this.discoveryBusy && !this.pendingChatLineId) {
              this.stopActivityTimer();
            }
            this.syncPendingChatActivity();
          }
          if (event.type === "pipeline.plan_preview" && this.connection === "live") {
            this.requestPlanRpc("plan.get", {});
          }
          // Answers read from the owner's text, plan changes and "plan only" come only with a snapshot.
          const payload = event.payload as { status?: unknown; active?: unknown } | null | undefined;
          if (
            this.connection === "live" &&
            (event.type === "pipeline.plan_preview" ||
              (event.type === "pipeline.stage" && payload?.status === "started") ||
              (event.type === "discovery.activity" && payload?.active === false))
          ) {
            this.stream.requestSnapshot();
          }
        },
        onDisconnect: () => {
          this.connection = "reconnecting";
          this.actions.failAll("Connection lost. Check the result after it reconnects, then press again.");
          this.store.setLink({ offline: true, lastUpdateAtMs: this.lastUpdateAtMs });
          this.refresh();
        },
        onSnapshotRefused: (message) => {
          this.connection = "live";
          this.snapshotAnswered = true;
          // Having no project open is not a problem to report; anything else is.
          const problem = /^No project is open/.test(message)
            ? null
            : /^Unknown project/.test(message)
              ? "It was removed from EF. Open its folder again to start over."
              : message;
          this.store.setLink({ offline: false, lastUpdateAtMs: this.lastUpdateAtMs, problem });
          this.refresh();
        },
        onResyncRequired: () => {
          this.connection = "reconnecting";
          this.refresh();
        },
        onSnapshot: (snapshot) => {
          this.connection = "live";
          this.snapshotAnswered = true;
          const fromDaemon = composerLinesFromInbox(snapshot.inbox);
          if (fromDaemon.length > 0) this.chatLines = fromDaemon;
          this.store.hydrate(snapshot);
          this.lastUpdateAtMs = Date.now();
          if (this.store.view().link?.offline || this.store.view().link?.problem) this.store.setLink({ offline: false, lastUpdateAtMs: this.lastUpdateAtMs });
          if (fromDaemon.length === 0 && this.chatLines.length > 0) this.publishChat();
        },
      },
      this.store.cursor,
    );
    this.stream.start();
    this.releaseStore = this.store.subscribe(() => {
      this.refresh();
    });
    this.releasePressure = options.pressure.subscribe((snapshot) => {
      this.store.setGovernor(snapshot);
    });
    this.context = new ShellLayoutContext(this);
    this.refresh();
  }

  /** Connected with no project on screen: worth asking again once harnessd has one. */
  needsSnapshot(): boolean {
    const view = this.store.view();
    // Before the first answer a snapshot is already on its way.
    return this.snapshotAnswered && this.connection === "live" && (!view.projectInfo || Boolean(view.link?.problem));
  }

  renderHtml(): string {
    return this.cachedHtml;
  }

  viewModel(): ShellViewModel {
    const daemon = this.store.view();
    const layout = this.currentLayout();
    const tokens = resolveTheme(this.themePreference, this.systemTheme);
    const card = daemon.discovery?.currentCard ?? null;
    const focusedQuestionId = resolveFocusedQuestionId(card, this.focusedQuestionId);
    const modelsSpendSummary = daemon.models
      ? spendPrimary(spendFromModels(daemon.models))
      : spendPrimary(daemon.spend);
    const planPreset = daemon.planPreview?.preset ?? this.planPreset;
    return {
      windowId: this.windowId,
      project: daemon.project,
      projects: this.projects,
      projectMenuOpen: this.projectMenuOpen,
      phase: this.phase,
      centerTab: this.centerTab,
      tabScratch: this.tabScratch,
      connection: this.connection,
      ...(daemon.link ? { link: daemon.link } : {}),
      run: daemon.run,
      spendOpen: this.spendOpen,
      spendPrimary: spendPrimary(daemon.spend),
      spendLines: spendLines(daemon.spend),
      governor: daemon.governor,
      focusMode: this.focusMode,
      themePreference: this.themePreference,
      tokens,
      layout,
      leftRequestedWidthPx: this.leftWidth,
      inspectorRequestedWidthPx: this.inspectorWidth,
      leftScrollTop: this.leftScrollTop,
      railFilter: this.railFilter,
      needsYouCount: needsYouCount(daemon.inbox),
      unreadCount: unreadActionableCount(daemon.inbox),
      inbox: daemon.inbox,
      composerDraft: this.composerDraft,
      dictating: this.dictating,
      composerTarget: this.composerTarget,
      stopEnabled: this.connection === "live" && (daemon.run === "running" || Boolean(daemon.discovery)),
      pauseEnabled: this.connection === "live" && daemon.run === "running",
      resumeEnabled:
        this.connection === "live" && (daemon.run === "paused" || daemon.run === "stopped"),
      sendEnabled: this.connection === "live" && this.composerDraft.trim().length > 0,
      stopConfirmOpen: this.stopConfirmOpen,
      settingsOpen: this.settingsOpen,
      keyProvider: this.keyProvider,
      keyStatus: this.keyStatus,
      updatePhase: this.updatePhase,
      updateMessage: this.updateMessage,
      inspectorSelection: this.inspectorSelection,
      workers: daemon.workers,
      workerCount: daemon.workers.length,
      focusId: this.focusId,
      keyboardModality: this.keyboardModality,
      revision: this.revision,
      projectInfo: daemon.projectInfo,
      discovery: daemon.discovery,
      models: daemon.models,
      focusedQuestionId,
      discoveryFreeText: this.discoveryFreeText,
      discoveryBusy: this.discoveryBusy,
      discoveryError: this.discoveryError,
      discoveryActivity: daemon.discoveryActivity,
      activityElapsedSec: this.elapsedActivitySeconds(),
      chosenForYouOpen: this.chosenForYouOpen,
      overrideCriterionId: this.overrideCriterionId,
      overrideDraft: this.overrideDraft,
      projectPickerOpen: this.projectPickerOpen,
      projectWorkspaceDraft: this.projectWorkspaceDraft,
      projectTitleDraft: this.projectTitleDraft,
      modelsSpendSummary,
      plan: daemon.plan,
      planPreview: daemon.planPreview,
      runtime: daemon.runtime,
      steering: daemon.steering,
      welcomeBack: daemon.welcomeBack,
      planPreset: planPreset,
      planMessage: this.planMessage,
      buildStartEnabled: this.connection === "live" && daemon.planPreview !== null && daemon.planPreview.available,
      sandboxStatus: daemon.sandboxStatus,
      planPresetOptions: CREW_PRESETS,
      previewUrl: daemon.previewUrl,
      liveActivity: daemon.liveActivity,
      xray: daemon.xray,
      combination: daemon.combination,
      devResume: daemon.devResume,
    };
  }

  handleKey(input: KeyInput): void {
    this.keyboardModality = true;
    this.pendingUiInput = this.clock.now();
    const command = commandForKey(input, this.focusZone);
    if (!command) {
      this.refresh();
      return;
    }
    this.activate(command);
  }

  /** A surface that owns its own commands (All projects) sees each command first; true means it handled it. */
  setCommandInterceptor(handler: ((command: string) => boolean) | null): void {
    this.commandInterceptor = handler;
  }

  activate(command: string): void {
    if (this.commandInterceptor?.(command) === true) {
      this.refresh();
      return;
    }
    if (command === "dismiss") {
      this.dismiss();
      return;
    }
    if (command === "stop") {
      this.fireStop("top-bar");
      return;
    }
    if (command === "stop-confirm") {
      this.stopConfirmOpen = true;
      this.refresh();
      return;
    }
    if (command === "confirm-stop") {
      this.stopConfirmOpen = false;
      this.fireStop("shortcut-confirm");
      return;
    }
    if (command === "cancel-stop") {
      this.stopConfirmOpen = false;
      this.refresh();
      return;
    }
    if (command === "pause") {
      // The run shows "paused" when harnessd says build.paused, not on the key press.
      if (this.viewModel().pauseEnabled) {
        this.stop.pauseAll({ projectId: this.projectId(), requestedAtMs: this.clock.now() });
      } else {
        this.refresh();
      }
      return;
    }
    if (command === "resume") {
      if (this.viewModel().resumeEnabled) {
        this.stop.resume({ projectId: this.projectId(), requestedAtMs: this.clock.now() });
        this.store.setRun("running");
      } else {
        this.refresh();
      }
      return;
    }
    if (command === "toggle-left") {
      if (this.currentLayout().leftCollapsed) {
        this.userLeftCollapsed = false;
        this.touchOpened("left");
      } else {
        this.userLeftCollapsed = true;
      }
      this.persist();
      this.refresh();
      return;
    }
    if (command === "toggle-inspector") {
      if (this.currentLayout().inspectorCollapsed) {
        this.userInspectorCollapsed = false;
        this.touchOpened("inspector");
      } else {
        this.userInspectorCollapsed = true;
      }
      this.persist();
      this.refresh();
      return;
    }
    if (command === "toggle-focus") {
      this.focusMode = !this.focusMode;
      this.persist();
      this.refresh();
      return;
    }
    if (command === "toggle-project-menu") {
      this.projectMenuOpen = !this.projectMenuOpen;
      this.focusId = "project-switcher";
      this.refresh();
      return;
    }
    if (command === "toggle-spend") {
      this.spendOpen = !this.spendOpen;
      this.refresh();
      return;
    }
    if (command === "open-settings") {
      this.settingsOpen = !this.settingsOpen;
      if (this.settingsOpen) {
        this.settingsOpens += 1;
        this.onOpenSettings?.();
      }
      this.refresh();
      return;
    }
    if (command === "close-settings") {
      this.settingsOpen = false;
      this.refresh();
      return;
    }
    if (command === "save-provider-key") {
      this.refresh();
      return;
    }
    if (command === "dictate") {
      if (this.currentLayout().leftCollapsed) {
        this.userLeftCollapsed = false;
        this.touchOpened("left");
      }
      this.dictating = !this.dictating;
      this.focusZone = "composer";
      this.focusId = "composer-input";
      this.keyRpcId += 1;
      this.client.postMessage({
        jsonrpc: "2.0",
        id: this.keyRpcId,
        method: "composer.dictation.setRecording",
        params: { active: this.dictating },
      } as unknown as Parameters<PreloadMessagePort["postMessage"]>[0]);
      this.refresh();
      return;
    }
    if (command === "send-composer") {
      this.sendComposer(this.composerDraft);
      return;
    }
    if (command === "tab-next") {
      this.moveTab(1);
      return;
    }
    if (command === "tab-previous") {
      this.moveTab(-1);
      return;
    }
    if (command === "tab-first") {
      this.selectTab(CENTER_TABS[0]?.id ?? "office");
      return;
    }
    if (command === "tab-last") {
      this.selectTab(CENTER_TABS[CENTER_TABS.length - 1]?.id ?? "diagnostics");
      return;
    }
    if (command.startsWith("phase:")) {
      const phase = command.slice("phase:".length);
      if (isPhaseId(phase)) {
        this.phase = phase;
        this.focusId = `phase-${phase}`;
      }
      this.refresh();
      return;
    }
    if (command.startsWith("tab:")) {
      const tab = command.slice("tab:".length);
      if (isCenterTabId(tab)) this.selectTab(tab);
      else this.refresh();
      return;
    }
    if (command.startsWith("filter:")) {
      const filter = command.slice("filter:".length);
      if (filter === "all" || filter === "needs-you" || filter === "chat") this.railFilter = filter;
      this.refresh();
      return;
    }
    if (command.startsWith("theme:")) {
      const theme = command.slice("theme:".length);
      if (theme === "light" || theme === "dark" || theme === "system") {
        this.themePreference = theme;
        this.persist();
      }
      this.refresh();
      return;
    }
    if (command.startsWith("project:")) {
      const projectId = command.slice("project:".length);
      this.projectMenuOpen = false;
      this.projectOpenRequests.push(projectId);
      this.onOpenProject?.(projectId);
      this.refresh();
      return;
    }
    if (command === "toggle-project-picker") {
      this.projectPickerOpen = !this.projectPickerOpen;
      if (this.projectPickerOpen && this.projectWorkspaceDraft.length === 0) {
        const currentDir = this.store.view().projectInfo?.workspaceDir;
        if (currentDir) {
          const sep = currentDir.includes("\\") ? "\\" : "/";
          const parts = currentDir.split(/[\\/]+/).filter(Boolean);
          const parent = parts.length > 1 ? parts.slice(0, -1).join(sep) : currentDir;
          const prefix = currentDir.startsWith("/") ? "/" : "";
          this.projectWorkspaceDraft = `${prefix}${parent}${sep}new-project`;
        }
      }
      this.refresh();
      return;
    }
    if (command === "close-project-picker") {
      this.projectPickerOpen = false;
      this.refresh();
      return;
    }
    if (command === "project-open") {
      this.openProjectWorkspace(this.projectWorkspaceDraft);
      return;
    }
    if (command === "project-create") {
      const workspaceDir = this.projectWorkspaceDraft.trim();
      const title =
        this.projectTitleDraft.trim() ||
        workspaceDir.split(/[\\/]/).filter((part) => part.length > 0).pop() ||
        "Untitled Project";
      this.createProjectWorkspace(workspaceDir, title);
      return;
    }
    if (command === "session-clear") {
      this.clearCurrentSession();
      return;
    }
    if (command === "toggle-chosen-for-you") {
      this.chosenForYouOpen = !this.chosenForYouOpen;
      this.refresh();
      return;
    }
    if (command === "toggle-activity-timeline") {
      this.store.toggleActivityTimeline();
      return;
    }
    if (command.startsWith("toggle-activity-stage:")) {
      this.store.toggleActivityStage(decodePart(command.slice("toggle-activity-stage:".length)));
      return;
    }
    if (command.startsWith("toggle-thinking-block:")) {
      this.store.toggleThinkingBlock(decodePart(command.slice("toggle-thinking-block:".length)));
      return;
    }
    if (command.startsWith("copy-file-path:")) {
      const filePath = decodePart(command.slice("copy-file-path:".length));
      this.store.noteCopiedFile(filePath);
      writeClipboard(filePath);
      return;
    }
    if (command === "plan-approve-start" || command === "plan-approve-start-noinstall") {
      if (this.actions.isWorking("plan-approve-start")) return;
      const body = this.store.view();
      this.approvePlanStart(body.planPreview?.preset ?? this.planPreset, command === "plan-approve-start");
      return;
    }
    if (command === "land:mine") {
      this.putInFolder();
      return;
    }
    if (command === "plan:forecast") {
      if (this.connection !== "live") return;
      const id = this.requestPlanRpc("plan.get", {});
      this.actions.begin(command, id, "Working out the estimate…", () => ({ ok: true, message: "Estimate updated." }));
      return;
    }
    if (command === "pause-build") {
      this.runAction(command, "build.pauseProject", { projectId: this.projectId() }, "Pausing…", (body) =>
        replyRecord(body).paused === true
          ? { ok: true, message: "Build paused." }
          : { ok: false, message: "The build did not pause." },
      );
      return;
    }
    if (command === "resume-build") {
      this.runAction(command, "build.resume", { action: "Resume" }, "Resuming…", (body) =>
        replyRecord(body).blockedUntilResume === true
          ? { ok: false, message: "The build is still paused." }
          : { ok: true, message: "Build resumed." },
      );
      return;
    }
    if (command === "stop-build") {
      this.runAction(command, "build.stop", { projectId: this.projectId() }, "Stopping…", (body) =>
        replyRecord(body).stopped === true ? { ok: true, message: "Build stopped." } : { ok: false, message: "The build did not stop." },
      );
      return;
    }
    if (command.startsWith("permission:")) {
      const [, decision, attemptId, ...rest] = command.split(":");
      this.runAction(command, "build.permissionAnswer", { attemptId, requestId: rest.join(":"), decision }, "Sending…", () => ({
        ok: true,
        message: decision === "allow" ? "Allowed once." : "Denied.",
      }));
      return;
    }
    if (command === "activity:load") {
      if (this.connection === "live") this.requestPlanRpc("activity.since", { after: 0, limit: 500 });
      return;
    }
    if (command === "state:refresh") {
      if (this.connection === "live") this.stream.requestSnapshot();
      return;
    }
    if (command === "budget:refresh") {
      if (this.connection === "live") this.requestPlanRpc("budget.status", {});
      return;
    }
    if (command.startsWith("task:detail:")) {
      const taskId = command.slice("task:detail:".length);
      this.runAction(command, "task.detail", { projectId: this.projectId(), taskId }, "Loading…", (body) => {
        const reply = replyRecord(body);
        if (!Array.isArray(reply.attempts)) return { ok: false, message: "The task could not be read." };
        this.store.setTaskDetail(reply as never);
        this.refresh();
        return { ok: true, message: "Loaded." };
      });
      return;
    }
    if (command.startsWith("task:log:")) {
      // `task:log:<offset>:<artifactId>`; the artifact id has a colon of its own.
      const rest = command.slice("task:log:".length);
      const offset = Number(rest.slice(0, rest.indexOf(":")));
      const artifactId = rest.slice(rest.indexOf(":") + 1);
      this.runAction(command, "task.log", { projectId: this.projectId(), artifactId, offset }, "Loading…", (body) => {
        const reply = replyRecord(body);
        if (typeof reply.text !== "string") return { ok: false, message: typeof reply.message === "string" ? reply.message : "The output could not be read." };
        this.store.addTaskLog(artifactId, offset, {
          text: reply.text,
          nextOffset: typeof reply.nextOffset === "number" ? reply.nextOffset : null,
          totalChars: typeof reply.totalChars === "number" ? reply.totalChars : reply.text.length,
        });
        this.refresh();
        return { ok: true, message: "Loaded." };
      });
      return;
    }
    if (command.startsWith("task:humanfix:")) {
      const taskId = command.slice("task:humanfix:".length);
      this.runAction(command, "humanFix.start", { projectId: this.projectId(), taskId }, "Checking your edits…", (body) => {
        const reply = replyRecord(body);
        const reason = typeof reply.reason === "string" ? reply.reason : "The check did not run.";
        return { ok: reply.status === "pass", message: reason };
      });
      return;
    }
    const call = parseControl(command);
    if (call) {
      const spec = CONTROLS[call.method];
      const projectId = typeof call.params.projectId === "string" ? call.params.projectId : this.projectId();
      this.runAction(command, call.method, { projectId, ...call.params }, spec.working, (body) => {
        const reply = replyRecord(body);
        const outcome = spec.result?.(reply) ?? { ok: true, message: "Done." };
        if (spec.keep) {
          this.store.setReply(spec.keep, projectId, reply);
          this.refresh();
        }
        // After the tracker has settled this press, so a read that shares its name is not mistaken for it.
        // Both replace what is on screen with other records.
        if (outcome.ok && (call.method === "backups.restore" || call.method === "backups.restoreNewer" || call.method === "project.useHere")) this.stream.requestSnapshot();
        if (outcome.ok || spec.always) for (const next of spec.then ?? []) queueMicrotask(() => this.activate(next === "budget:refresh" || next === "projects:refresh" ? next : control(next, { projectId })));
        return outcome;
      });
      return;
    }
    if (command === "xray:scan") {
      this.runAction(command, "brownfield.rescan", { projectId: this.projectId() }, "Starting the scan…", (body) =>
        replyRecord(body).started === true ? { ok: true, message: "Scan started." } : { ok: false, message: "The scan did not start." },
      );
      return;
    }
    if (command === "xray:cancel") {
      this.runAction(command, "brownfield.cancel", { projectId: this.projectId() }, "Cancelling…", (body) =>
        replyRecord(body).cancelled === true ? { ok: true, message: "Scan cancelled." } : { ok: false, message: "No scan was running." },
      );
      return;
    }
    if (command === "diagnostics:check") {
      this.runAction(command, "diagnostics.selfCheck", {}, "Checking…", (body) => {
        const reply = replyRecord(body);
        if (!Array.isArray(reply.checks)) return { ok: false, message: "The check did not run." };
        this.store.setDiagnostics({ checks: reply.checks as never, startedAt: Number(reply.startedAt), checkedAt: Number(reply.checkedAt) });
        this.refresh();
        return { ok: true, message: "Checked." };
      });
      return;
    }
    if (command === "diagnostics:preview") {
      this.runAction(command, "diagnostics.bundle", { preview: true }, "Preparing…", (body) => {
        const reply = replyRecord(body);
        if (typeof reply.previewId !== "string" || !Array.isArray(reply.files)) return { ok: false, message: "The support file could not be prepared." };
        this.store.setDiagnostics({ preview: { id: reply.previewId, files: reply.files as never } });
        this.refresh();
        return { ok: true, message: "Nothing is saved yet." };
      });
      return;
    }
    if (command === "diagnostics:export") {
      this.runAction(command, "diagnostics.bundle", { previewId: this.store.view().diagnostics?.preview?.id }, "Saving…", (body) => {
        const path = replyRecord(body).path;
        if (typeof path !== "string" || !path) return { ok: false, message: "The bundle was not saved." };
        this.store.setDiagnostics({ bundlePath: path });
        this.refresh();
        return { ok: true, message: "Saved." };
      });
      return;
    }
    if (command.startsWith("diagnostics:log:")) {
      const [, , level, ...search] = command.split(":");
      this.runAction(command, "diagnostics.logTail", { level, search: search.join(":"), limit: 200 }, "Reading…", (body) => {
        const lines = replyRecord(body).lines;
        if (!Array.isArray(lines)) return { ok: false, message: "The log could not be read." };
        this.store.setDiagnostics({ log: lines as never });
        this.refresh();
        return { ok: true, message: "Shown." };
      });
      return;
    }
    if (command === "setup-git") {
      const folder = this.store.view().projectInfo?.workspaceDir;
      if (!folder) {
        this.actions.fail(command, "No project folder is open yet.");
        return;
      }
      this.runAction(command, "workspace.setupGit", { folder }, "Setting up git…", (body) => {
        const leftOut = replyRecord(body).leftOut;
        if (!Array.isArray(leftOut)) return { ok: false, message: "Git was not set up." };
        this.stream.requestSnapshot();
        return {
          ok: true,
          message: leftOut.length === 0 ? "Git is set up." : `Git is set up. Left out of the first commit: ${leftOut.slice(0, 5).join(", ")}`,
        };
      });
      return;
    }
    if (command === "combination:start") {
      this.runAction(command, "combination.audit.start", { projectId: this.projectId() }, "Checking the code…", (body) => {
        const record = replyRecord(body);
        return record.ok === true
          ? { ok: true, message: `Check finished: ${String(record.findingsCount ?? 0)} findings.` }
          : { ok: false, message: "The check did not start." };
      });
      return;
    }
    if (command === "combination:export-handoff") {
      this.runAction(command, "combination.handoff.export", { projectId: this.projectId() }, "Writing the handoff file…", (body) => {
        const handoff = replyRecord(replyRecord(body).handoff);
        return typeof handoff.exportPath === "string"
          ? { ok: true, message: `Handoff saved to ${handoff.exportPath}` }
          : { ok: false, message: "The handoff file was not written." };
      });
      return;
    }
    if (command === "plan-retry") {
      if (this.actions.isWorking(command)) return;
      this.retryPlanning();
      return;
    }
    if (command === "dev-resume") {
      this.requestPlanRpc("resume.run", {});
      return;
    }
    if (command.startsWith("dev-resume-from:")) {
      this.requestPlanRpc("resume.run", {
        fromStage: command.slice("dev-resume-from:".length),
        resetFromStage: true,
      });
      return;
    }
    if (command === "dev-export-context") {
      this.requestPlanRpc("resume.exportContextBundle", {});
      return;
    }
    if (command === "dev-clear-checkpoints") {
      this.requestPlanRpc("dev.clearCheckpoints", {});
      return;
    }
    if (command === "copy-plan-diagnostics") {
      const plan = this.store.view().plan;
      const payload = JSON.stringify({
        stage: plan?.stage ?? "",
        error: plan?.error ?? "",
        failurePacketPath: plan?.failurePacketPath ?? null,
      });
      const clipboard = navigator.clipboard;
      if (clipboard) void clipboard.writeText(payload);
      return;
    }
    if (command === "sandbox-opt-in") {
      if (this.actions.isWorking(command)) return;
      this.enableUnsandboxedExecution();
      return;
    }
    if (command.startsWith("plan-preset:")) {
      this.planPreset = decodePart(command.slice("plan-preset:".length));
      this.refresh();
      return;
    }
    if (command.startsWith("build-resume:")) {
      this.resumeBuild(decodePart(command.slice("build-resume:".length)));
      return;
    }
    if (command === "runtime-probe") {
      if (this.actions.isWorking(command)) return;
      this.probeRuntime();
      return;
    }
    if (command === "discovery-accept-recommended") {
      const card = this.store.view().discovery?.currentCard;
      this.acceptAllRecommended(card?.batchId, card ? "batch" : "open");
      return;
    }
    if (command === "discovery-autopilot") {
      this.toggleDiscoveryAutopilot();
      return;
    }
    if (command === "discovery-skip-defer") {
      const questionId = this.viewModel().focusedQuestionId;
      if (questionId) this.skipOrDeferDiscoveryQuestion(questionId);
      else this.refresh();
      return;
    }
    if (command === "discovery-rephrase") {
      const questionId = this.viewModel().focusedQuestionId;
      if (questionId) this.rephraseDiscoveryQuestion(questionId);
      else this.refresh();
      return;
    }
    if (command === "discovery-submit-freetext") {
      const model = this.viewModel();
      const questionId = model.focusedQuestionId;
      const item = model.discovery?.currentCard?.questions.find((q) => q.questionId === questionId);
      if (questionId) {
        this.answerDiscoveryFreeText(questionId, this.discoveryFreeText, item?.optionsVersion);
      } else {
        this.refresh();
      }
      return;
    }
    if (command.startsWith("discovery-focus:")) {
      const questionId = decodePart(command.slice("discovery-focus:".length));
      this.focusedQuestionId = questionId;
      this.refresh();
      return;
    }
    if (command.startsWith("discovery-option:")) {
      const rest = command.slice("discovery-option:".length);
      const parts = rest.split(":");
      const questionId = decodePart(parts[0] ?? "");
      const rawVersion = parts[1] ?? "";
      const optionId = decodePart(parts.slice(2).join(":"));
      const parsedVersion = /^\d+$/.test(rawVersion) ? Number(rawVersion) : undefined;
      if (questionId && optionId) {
        this.answerDiscoveryOption(questionId, optionId, parsedVersion);
      } else {
        this.refresh();
      }
      return;
    }
    if (command === "discovery-override-cancel") {
      this.overrideCriterionId = null;
      this.overrideDraft = "";
      this.refresh();
      return;
    }
    if (command.startsWith("discovery-override:")) {
      const criterionId = decodePart(command.slice("discovery-override:".length));
      this.overrideCriterionId = this.overrideCriterionId === criterionId ? null : criterionId;
      this.overrideDraft = "";
      this.refresh();
      return;
    }
    if (command.startsWith("discovery-override-submit:")) {
      const criterionId = decodePart(command.slice("discovery-override-submit:".length));
      if (criterionId) {
        this.overrideChosenForYou(criterionId, this.overrideDraft);
      } else {
        this.refresh();
      }
      return;
    }
    if (command.startsWith("discovery-override-chat:")) {
      const criterionId = decodePart(command.slice("discovery-override-chat:".length));
      if (criterionId) {
        this.overrideChosenForYou(criterionId);
      } else {
        this.refresh();
      }
      return;
    }
    this.actions.fail(command, "This action is not available.");
    this.refresh();
  }

  /** Sends one button's request and tracks it; a second press while it is working is ignored. */
  private runAction(
    command: string,
    method: string,
    params: Record<string, unknown>,
    workingText: string,
    read: ReplyReader,
  ): void {
    if (this.actions.isWorking(command)) return;
    if (this.connection !== "live") {
      this.actions.fail(command, "Not connected to the EF backend. Try again once it reconnects.");
      return;
    }
    const id = this.requestPlanRpc(method, params);
    this.actions.begin(command, id, workingText, read);
  }

  /** Settles the button waiting on this request id, if there is one. */
  noteActionReply(requestId: number, body: unknown): void {
    this.actions.settle(requestId, body);
  }

  dismissAction(command: string): void {
    this.actions.dismiss(command);
  }

  saveProviderKey(provider: string, rawKey: string): void {
    const trimmed = rawKey.trim();
    this.keyProvider = provider;
    this.settingsOpen = true;
    if (trimmed.length === 0) {
      this.keyStatus = "Enter an API key.";
      this.refresh();
      return;
    }
    this.keyStatus = "Saving key…";
    this.refresh();
    this.keyRpcId += 1;
    this.client.postMessage({
      jsonrpc: "2.0",
      id: this.keyRpcId,
      method: "connections.saveKey",
      params: {
        projectId: this.viewModel().project.id,
        label: provider,
        rawKey: trimmed,
        provider,
      },
    } as unknown as Parameters<PreloadMessagePort["postMessage"]>[0]);
  }

  noteProviderKeySave(body: unknown): void {
    const record = body && typeof body === "object" ? (body as { outcome?: unknown; provider?: unknown; message?: unknown }) : {};
    if (record.outcome === "saved") {
      const provider = typeof record.provider === "string" ? record.provider : this.keyProvider;
      this.keyProvider = provider;
      this.keyStatus = `Saved. ${providerLabel(provider)} uses this key.`;
    } else {
      const message = typeof record.message === "string" ? record.message : "";
      this.keyStatus = message.length > 0 ? message : "The key was not saved.";
    }
    this.refresh();
  }

  /** The last Start click: whether the app's packages may be downloaded and the app tried. */
  private installOnStart = true;

  /** Explicit `Start build` click: approves the plan preview, then asks the coordinator to run. */
  approvePlanStart(preset: string, install = true): void {
    this.installOnStart = install;
    this.planPreset = preset;
    this.planMessage = "Approving the plan…";
    this.refresh();
    const id = this.requestPlanRpc("plan.approveStart", {
      preset,
      explicitStartBuildClick: true,
    });
    // Two requests behind one button: an approved reply moves the same button on to the build start.
    this.actions.begin("plan-approve-start", id, "Approving the plan…", (body) =>
      replyRecord(body).approved === true
        ? { ok: true, message: "Plan approved." }
        : { ok: false, message: approvalRefusal(replyRecord(body)) },
    );
  }

  retryPlanning(): void {
    if (this.connection !== "live") return;
    this.planMessage = "Retrying planning pipeline…";
    this.refresh();
    const id = this.requestPlanRpc("plan.retry", { wait: false });
    this.actions.begin("plan-retry", id, "Starting planning again…", (body) => {
      const record = replyRecord(body);
      return record.triggered === true
        ? { ok: true, message: "Planning started again." }
        : { ok: false, message: typeof record.reason === "string" ? record.reason : "Planning did not restart." };
    });
  }

  resumeBuild(action: string): void {
    this.planMessage = action === "Resume" ? "Resuming the build…" : "Applying your resume choice…";
    this.refresh();
    this.requestPlanRpc("build.resume", { action });
  }

  probeRuntime(): void {
    this.planMessage = "Probing the coding runtime…";
    this.refresh();
    const id = this.requestPlanRpc("connections.runtimeProbe", {});
    this.actions.begin("runtime-probe", id, "Checking the coding tool…", () => ({ ok: true, message: "Coding tool checked." }));
  }

  enableUnsandboxedExecution(): void {
    if (this.connection !== "live") return;
    this.planMessage = "Enabling unsandboxed local execution for this project…";
    this.refresh();
    const id = this.requestPlanRpc("project.setSandboxOptIn", { allowNetwork: true });
    this.actions.begin("sandbox-opt-in", id, "Saving your choice…", (body) =>
      replyRecord(body).unsandboxedOptIn === true
        ? { ok: true, message: "Saved. You can now start the build." }
        : { ok: false, message: "The choice was not saved." },
    );
  }

  /**
   * "Put it in my folder", the same two calls as the chat's card: look first, and touch nothing when the person's own
   * edits and the build changed the same files. The screen then offers a new branch instead.
   */
  private putInFolder(): void {
    const projectId = this.projectId();
    this.runAction("land:mine", "landing.preflight", { projectId }, "Looking at your folder…", (body) => {
      const look = replyRecord(body);
      if (typeof look.unlandedCommits !== "number") return { ok: false, message: typeof look.reason === "string" ? look.reason : "Your folder could not be read. Nothing was changed." };
      this.store.setReply("landing.preflight", projectId, look);
      this.refresh();
      if (look.unlandedCommits === 0) return { ok: true, message: "Your app is already in your folder." };
      if (look.path === "C" && look.detachedHead !== true) return { ok: false, message: "Nothing was changed yet. Choose what to do below." };
      // After this answer is settled, so the next one reports on the same button.
      queueMicrotask(() =>
        this.runAction("land:mine", "landing.execute", { projectId, commit: look.harnessIntegrationSha }, "Putting it in your folder…", (done) => {
          const result = replyRecord(done);
          queueMicrotask(() => this.activate(control("landing.status", { projectId })));
          return result.ok === true
            ? { ok: true, message: "Done. Your app is in your folder." }
            : { ok: false, message: typeof result.reason === "string" ? result.reason : "Nothing in your folder was changed." };
        }),
      );
      return { ok: true, message: "Putting it in your folder…" };
    });
  }

  notePlanRpcResult(method: string, body: unknown): void {
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    // Background reads: a failure leaves what is on screen as it was, and is not a planning message.
    if (method === "activity.since") {
      const projectId = this.store.view().projectInfo?.projectId ?? "";
      this.store.activity.show(projectId);
      if (Array.isArray(record.items)) this.store.activity.add(projectId, record.items);
      return;
    }
    if (method === "budget.status") {
      if (typeof record.spentMicroUsd === "number") {
        this.store.setBudget({ projectId: this.store.view().projectInfo?.projectId ?? "", spentMicroUsd: record.spentMicroUsd, capMicroUsd: typeof record.capMicroUsd === "number" ? record.capMicroUsd : null, dailySpentMicroUsd: typeof record.dailySpentMicroUsd === "number" ? record.dailySpentMicroUsd : null, dailyCapMicroUsd: typeof record.dailyCapMicroUsd === "number" ? record.dailyCapMicroUsd : null });
        this.refresh();
      }
      return;
    }
    if (isRpcFailure(record)) {
      this.planMessage = rpcFailureText(record);
      this.refresh();
      return;
    }
    if (method === "plan.get") {
      const plan = parsePlanSection(record.plan);
      if (plan) this.store.setPlan(plan);
      const preview = parsePlanPreviewSection(record.planPreview);
      if (preview) this.store.setPlanPreview(preview);
      if (record.forecast && typeof record.forecast === "object") {
        this.store.setReply("plan.forecast", this.store.view().projectInfo?.projectId ?? "", record.forecast as Record<string, unknown>);
        // The plan screen puts the money spent and the limit next to this estimate.
        this.requestPlanRpc("budget.status", {});
      }
      const runtime = parseRuntimeSection(record.runtime);
      if (runtime) this.store.setRuntime(runtime);
      this.refresh();
      return;
    }
    if (method === "plan.retry") {
      if (record.triggered === true) {
        this.planMessage = "Retrying planning pipeline…";
      } else {
        this.planMessage =
          typeof record.reason === "string" && record.reason.length > 0
            ? record.reason
            : "Retry request acknowledged.";
      }
      this.refresh();
      return;
    }
    if (method === "project.setSandboxOptIn") {
      if (typeof record.tier === "string") {
        this.store.setSandboxStatus({
          tier: record.tier,
          provider: typeof record.provider === "string" ? record.provider : null,
          unsandboxedOptIn: record.unsandboxedOptIn === true,
        });
      }
      this.planMessage =
        record.unsandboxedOptIn === true
          ? "Unsandboxed execution enabled for this project. You can now Start build."
          : "Sandbox preference updated.";
      this.refresh();
      return;
    }
    if (method === "plan.approveStart") {
      if (record.approved === true) {
        this.planMessage = "Plan approved. Sending the build start signal…";
        const id = this.requestPlanRpc("build.start", { wait: false, ...(this.installOnStart ? { crew: "install" } : {}) });
        this.actions.begin("plan-approve-start", id, "Starting the build…", (reply) =>
          replyRecord(reply).started === true
            ? { ok: true, message: "Build started." }
            : { ok: false, message: "The build did not start." },
        );
      } else {
        const approval = record.approval && typeof record.approval === "object" ? (record.approval as Record<string, unknown>) : {};
        const decision = approval.decision && typeof approval.decision === "object" ? (approval.decision as Record<string, unknown>) : {};
        this.planMessage =
          typeof decision.message === "string" && decision.message.length > 0
            ? decision.message
            : "The plan was not approved.";
      }
      this.refresh();
      return;
    }
    if (method === "build.start") {
      this.planMessage = record.started === true ? "Build started." : "The build did not start.";
      this.refresh();
      return;
    }
    if (method === "build.resume") {
      const welcomeBack = parseWelcomeBackSection(record.welcomeBack);
      if (welcomeBack) this.store.setWelcomeBack(welcomeBack);
      const resumed = typeof record.resumedBuildStatus === "string" ? record.resumedBuildStatus : "";
      this.planMessage =
        resumed.length > 0
          ? `Build ${resumed}.`
          : record.blockedUntilResume === true
            ? "Still paused. Choose Resume when you are ready."
            : "Welcome-back gate cleared.";
      this.refresh();
      return;
    }
    if (method === "connections.runtimeProbe") {
      const runtime = parseRuntimeSection(body);
      if (runtime) this.store.setRuntime(runtime);
      this.planMessage =
        runtime && runtime.fallbackActive
          ? (runtime.fallbackNotice ?? "Falling back to @ef-harness/worker-loop.")
          : runtime
            ? `Runtime ready: ${runtime.activeRuntime}.`
            : "The runtime probe returned no status.";
      this.refresh();
    }
  }

  private requestPlanRpc(method: string, params: Record<string, unknown>): number {
    this.keyRpcId += 1;
    const id = this.keyRpcId;
    this.client.postMessage({
      jsonrpc: "2.0",
      id,
      method,
      // Unique per window load: harnessd stores op ids, so a counter that restarts with the page would collide.
      op_id: `plan-${this.opIdSalt}-${String(id)}`,
      // harnessd takes no `project` key on a discovery call; the live port names the project itself.
      params: method.startsWith("discovery.") ? params : { project: this.viewModel().project.id, ...params },
    } as unknown as Parameters<PreloadMessagePort["postMessage"]>[0]);
    return id;
  }

  noteUpdateStatus(notice: { phase?: unknown; behind?: unknown; message?: unknown }): void {
    const message = typeof notice.message === "string" ? notice.message.replace(/\s+/g, " ").trim().slice(0, 160) : "";
    if (notice.phase === "behind") {
      const behind = typeof notice.behind === "number" && Number.isFinite(notice.behind) ? Math.max(0, Math.floor(notice.behind)) : 0;
      this.updatePhase = "behind";
      this.updateMessage = message.length > 0 ? message : behind === 1 ? "1 commit behind" : `${String(behind)} commits behind`;
    } else if (notice.phase === "updating" || notice.phase === "restarting") {
      this.updatePhase = notice.phase;
      this.updateMessage = message.length > 0 ? message : "Updating...";
    } else if (notice.phase === "error") {
      this.updatePhase = "error";
      this.updateMessage = message.length > 0 ? message : "Update failed.";
    } else {
      this.updatePhase = "hidden";
      this.updateMessage = "";
    }
    this.refresh();
  }

  setComposerDraft(draft: string): void {
    this.composerDraft = draft;
    this.refresh();
  }

  sendComposer(
    text: string,
    attachments?: readonly { fileName: string; mimeType?: string; base64Data: string }[],
  ): boolean {
    const trimmed = text.trim().slice(0, 4_000);
    if (trimmed.length === 0 || this.connection !== "live") {
      this.composerDraft = text.slice(0, 4_000);
      this.refresh();
      return false;
    }
    this.submittedDrafts.push(trimmed);
    this.onComposerSubmit?.(trimmed);
    this.composerDraft = "";
    this.keyRpcId += 1;
    const id = this.keyRpcId;
    const pendingId = `assistant-local-${String(id)}`;
    this.pendingChatLineId = pendingId;
    this.ensureActivityTimer(this.clock.now());
    const pending: ComposerLine[] = [
      ...this.chatLines,
      { id: `user-local-${String(id)}`, role: "user", text: trimmed },
      { id: pendingId, role: "assistant", text: "Sending... Thinking through your request..." },
    ];
    this.chatLines = pending.slice(-40);
    this.publishChat();
    this.client.postMessage({
      jsonrpc: "2.0",
      id,
      method: "chat.send",
      op_id: `chat-${String(id)}`,
      params: {
        project: this.viewModel().project.id,
        target: null,
        text: trimmed,
        clauses: [],
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
      },
    } as unknown as Parameters<PreloadMessagePort["postMessage"]>[0]);
    return true;
  }

  sendPointToFix(input: {
    readonly instruction: string;
    readonly target: string;
    readonly selector?: string;
    readonly efSource?: string | null;
    readonly route?: string;
  }): boolean {
    if (this.connection !== "live") return false;
    this.keyRpcId += 1;
    this.client.postMessage({
      jsonrpc: "2.0",
      id: this.keyRpcId,
      method: "preview.pointToFix",
      op_id: `ptf-${String(this.keyRpcId)}`,
      params: {
        project: this.viewModel().project.id,
        target: input.target,
        instruction: input.instruction,
        ...(input.selector !== undefined ? { selector: input.selector } : {}),
        ...(input.efSource !== undefined ? { efSource: input.efSource } : {}),
        ...(input.route !== undefined ? { route: input.route } : {}),
      },
    } as unknown as Parameters<PreloadMessagePort["postMessage"]>[0]);
    return true;
  }

  /** Returns the request id, so the caller can tell its own reply from an older one. */
  dispatchCanvasRpc(method: string, params: Record<string, unknown>): number {
    this.keyRpcId += 1;
    const id = this.keyRpcId;
    this.client.postMessage({
      jsonrpc: "2.0",
      id,
      method,
      params,
    } as unknown as Parameters<PreloadMessagePort["postMessage"]>[0]);
    return id;
  }

  noteChatSend(body: unknown): void {
    const pendingId = this.pendingChatLineId;
    this.pendingChatLineId = null;
    if (!this.discoveryBusy) {
      this.stopActivityTimer();
      this.store.setDiscoveryActivity(null);
    }
    const lines = composerLinesFromResult(body);
    if (lines) {
      this.chatLines = lines.slice(-40);
      this.publishChat();
      this.noteDiscoveryRpcResult("chat.send", body);
      return;
    }
    const message = chatFailureText(body);
    this.chatLines = this.chatLines.map((line) =>
      line.id === pendingId || line.text === "Sending..." || line.text.startsWith("Sending...")
        ? { ...line, text: message }
        : line,
    );
    this.publishChat();
  }

  setDiscoveryFreeText(text: string): void {
    this.discoveryFreeText = text;
    this.refresh();
  }

  setOverrideDraft(text: string): void {
    this.overrideDraft = text;
    this.refresh();
  }

  setProjectWorkspaceDraft(text: string): void {
    this.projectWorkspaceDraft = text;
    this.refresh();
  }

  setProjectTitleDraft(text: string): void {
    this.projectTitleDraft = text;
    this.refresh();
  }

  applySnapshotSections(sections: unknown): void {
    this.store.applySections(sections);
  }

  noteDiscoveryRpcResult(method: string, body: unknown): void {
    this.discoveryBusy = false;
    if (this.pendingChatLineId === null) {
      this.stopActivityTimer();
      this.store.setDiscoveryActivity(null);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      this.refresh();
      return;
    }
    const record = body as Record<string, unknown>;
    if (isRpcFailure(record)) {
      this.discoveryError = rpcFailureText(record);
      // Data from a newer EF: ask for the older copies, so the restore offer appears.
      if (this.discoveryError.includes("newer EF")) queueMicrotask(() => this.activate(control("backups.newer")));
      this.refresh();
      return;
    }
    this.discoveryError = "";
    if ((method === "snapshot.get" || method === "project.resetSession") && "sections" in record) {
      if (method === "project.resetSession") {
        this.planMessage = "";
        this.discoveryFreeText = "";
        this.chosenForYouOpen = false;
      }
      const sections = record.sections;
      if (sections && typeof sections === "object" && !Array.isArray(sections)) {
        const chatLines = composerLinesFromResult((sections as Record<string, unknown>).chat);
        if (chatLines) {
          this.chatLines = chatLines.slice(-40);
          this.publishChat();
        }
      }
      this.store.applySections(sections);
      this.refresh();
      return;
    }
    if ("messages" in record) {
      const chatLines = composerLinesFromResult(record);
      if (chatLines) {
        this.chatLines = chatLines.slice(-40);
        this.publishChat();
      }
    }
    if ("project" in record) {
      const info = parseProjectInfo(record.project);
      if (info) this.store.setProjectInfo(info);
    }
    if ("models" in record) {
      const models = parseModelsSection(record.models);
      if (models) this.store.setModels(models);
    }
    if ("discovery" in record) {
      const discovery = parseDiscoverySection(record.discovery);
      if (discovery) {
        this.store.setDiscovery(discovery);
        this.refresh();
        return;
      }
    }
    if ("questionCard" in record || "card" in record || "readiness" in record) {
      const current = this.store.view().discovery ?? emptyDiscoverySection();
      const rawCard = "card" in record ? record.card : record.questionCard;
      const parsedCard = rawCard === null ? null : DiscoveryQuestionCardSchema.safeParse(rawCard);
      const nextCard =
        rawCard === null
          ? null
          : parsedCard && parsedCard.success
            ? parsedCard.data
            : current.currentCard;
      const parsedReadiness = "readiness" in record ? DiscoveryReadinessSchema.safeParse(record.readiness) : null;
      const nextReadiness = parsedReadiness && parsedReadiness.success ? parsedReadiness.data : current.readiness;
      this.store.setDiscovery({
        ...current,
        currentCard: nextCard,
        readiness: nextReadiness,
      });
    }
    this.refresh();
  }

  answerDiscoveryOption(questionId: string, optionId: string, optionsVersion?: number): boolean {
    if (this.connection !== "live" || !questionId || !optionId) return false;
    const workItemId = this.activeWorkItemId();
    this.discoveryBusy = true;
    this.discoveryError = "";
    this.postDiscoveryRpc("discovery.answer", {
      ...(workItemId ? { workItemId } : {}),
      questionId,
      ...(optionsVersion !== undefined ? { optionsVersion } : {}),
      selectedOptionIds: [optionId],
    });
    this.refresh();
    return true;
  }

  answerDiscoveryFreeText(questionId: string, freeText: string, optionsVersion?: number): boolean {
    const trimmed = freeText.trim().slice(0, 4_000);
    if (this.connection !== "live" || !questionId || trimmed.length === 0) return false;
    const workItemId = this.activeWorkItemId();
    this.discoveryFreeText = "";
    this.discoveryBusy = true;
    this.discoveryError = "";
    this.postDiscoveryRpc("discovery.answer", {
      ...(workItemId ? { workItemId } : {}),
      questionId,
      ...(optionsVersion !== undefined ? { optionsVersion } : {}),
      freeText: trimmed,
    });
    this.refresh();
    return true;
  }

  acceptAllRecommended(batchId?: string, scope: "batch" | "open" = "batch"): void {
    if (this.connection !== "live") return;
    const workItemId = this.activeWorkItemId();
    this.discoveryBusy = true;
    this.discoveryError = "";
    this.postDiscoveryRpc("discovery.acceptRecommended", {
      ...(workItemId ? { workItemId } : {}),
      ...(batchId ? { batchId } : {}),
      scope,
      includeMustAsk: true,
    });
    this.refresh();
  }

  toggleDiscoveryAutopilot(enabled?: boolean): void {
    if (this.connection !== "live") return;
    const workItemId = this.activeWorkItemId();
    const currentEnabled = this.store.view().discovery?.autopilotState.enabled ?? false;
    const nextEnabled = enabled ?? !currentEnabled;
    this.discoveryBusy = true;
    this.discoveryError = "";
    this.postDiscoveryRpc("discovery.autopilot", {
      ...(workItemId ? { workItemId } : {}),
      enabled: nextEnabled,
    });
    this.refresh();
  }

  skipOrDeferDiscoveryQuestion(questionId: string, reason?: string): void {
    if (this.connection !== "live" || !questionId) return;
    const workItemId = this.activeWorkItemId();
    this.discoveryBusy = true;
    this.discoveryError = "";
    this.postDiscoveryRpc("discovery.skipOrDefer", {
      ...(workItemId ? { workItemId } : {}),
      questionId,
      ...(reason && reason.trim().length > 0 ? { reason: reason.trim() } : {}),
    });
    this.refresh();
  }

  rephraseDiscoveryQuestion(questionId: string): void {
    if (this.connection !== "live" || !questionId) return;
    const workItemId = this.activeWorkItemId();
    this.discoveryBusy = true;
    this.discoveryError = "";
    this.postDiscoveryRpc("discovery.rephrase", {
      ...(workItemId ? { workItemId } : {}),
      questionId,
    });
    this.refresh();
  }

  overrideChosenForYou(criterionId: string, customValue?: string): boolean {
    if (this.connection !== "live" || !criterionId) return false;
    const trimmed = customValue?.trim().slice(0, 4_000) ?? "";
    const workItemId = this.activeWorkItemId();
    this.overrideCriterionId = null;
    this.overrideDraft = "";
    if (trimmed.length > 0) {
      this.postDiscoveryRpc("discovery.answer", {
        ...(workItemId ? { workItemId } : {}),
        questionId: criterionId,
        freeText: trimmed,
      });
      this.refresh();
      return true;
    }
    const label = this.store.view().discovery?.chosenForYou.find((entry) => entry.criterionId === criterionId)?.criterionLabel;
    const prompt = `Override ${label ?? "this choice"}: let me specify it myself.`;
    this.keyRpcId += 1;
    const id = this.keyRpcId;
    this.client.postMessage({
      jsonrpc: "2.0",
      id,
      method: "chat.send",
      op_id: `chat-${String(id)}`,
      params: {
        project: this.viewModel().project.id,
        target: criterionId,
        text: prompt,
        clauses: [],
      },
    } as unknown as Parameters<PreloadMessagePort["postMessage"]>[0]);
    this.refresh();
    return true;
  }

  openProjectWorkspace(workspaceDir: string): boolean {
    const trimmed = workspaceDir.trim();
    if (this.connection !== "live" || trimmed.length === 0) return false;
    this.projectPickerOpen = false;
    this.projectWorkspaceDraft = "";
    this.postDiscoveryRpc("project.open", { workspaceDir: trimmed });
    this.refresh();
    return true;
  }

  createProjectWorkspace(workspaceDir: string, title: string): boolean {
    const trimmedDir = workspaceDir.trim();
    const trimmedTitle = title.trim();
    if (this.connection !== "live" || trimmedDir.length === 0 || trimmedTitle.length === 0) return false;
    this.projectPickerOpen = false;
    this.projectWorkspaceDraft = "";
    this.projectTitleDraft = "";
    this.postDiscoveryRpc("project.create", {
      workspaceDir: trimmedDir,
      title: trimmedTitle,
    });
    this.refresh();
    return true;
  }

  clearCurrentSession(): boolean {
    if (this.connection !== "live") return false;
    this.projectPickerOpen = false;
    this.discoveryBusy = true;
    this.discoveryError = "";
    this.discoveryFreeText = "";
    this.pendingChatLineId = null;
    this.stopActivityTimer();
    this.store.setDiscoveryActivity(null);
    this.planMessage = "";
    this.chosenForYouOpen = false;
    this.chatLines = [];
    this.publishChat();
    this.postDiscoveryRpc("project.resetSession", {});
    this.refresh();
    return true;
  }

  applyKey(input: KeyInput): boolean {
    const command = commandForKey(input, this.focusZone);
    if (!command) return false;
    this.keyboardModality = true;
    this.pendingUiInput = this.clock.now();
    this.activate(command);
    return true;
  }

  setTabScratch(tab: CenterTabId, scratch: string): void {
    this.tabScratch = { ...this.tabScratch, [tab]: scratch };
    this.refresh();
  }

  setRailScroll(scrollTop: number): void {
    this.leftScrollTop = scrollTop;
    this.refresh();
  }

  setViewport(width: number, height: number): void {
    this.viewport = { width, height };
    this.refresh();
  }

  setSystemTheme(theme: ResolvedThemeName): void {
    this.systemTheme = theme;
    this.refresh();
  }

  dragLeftRail(widthPx: number): void {
    this.leftWidth = clampLeftWidth(widthPx);
    this.userLeftCollapsed = false;
    this.touchOpened("left");
    this.persist();
    this.refresh();
  }

  dragInspector(widthPx: number): void {
    this.inspectorWidth = clampInspectorWidth(widthPx);
    this.userInspectorCollapsed = false;
    this.touchOpened("inspector");
    this.persist();
    this.refresh();
  }

  openInspector(selection: InspectorSelection): void {
    this.inspectorSelection = selection;
    this.userInspectorCollapsed = false;
    this.touchOpened("inspector");
    this.refresh();
  }

  /** Re-renders after a surface's own data changed (the page repaints on the port's next activity). */
  refreshView(): void {
    this.refresh();
  }

  registerSlots(slots: ShellSlotRegistry): void {
    this.slots = slots;
    this.refresh();
  }

  phaseHints(): PhaseLayoutHints | null {
    const slot = this.slots.phasePreset;
    return slot ? slot.hintsFor(this.phase) : null;
  }

  applyLayoutPreset(preset: AppliedPhasePreset): void {
    if (isPhaseId(preset.phase)) this.phase = preset.phase;
    const tab = shellTabForPreset(preset.center.primaryTab);
    // An embedded panel shows one tab for good; phase presets only move the full shell's tabs.
    if (tab && this.embedTab === null) this.centerTab = tab;
    this.userLeftCollapsed = preset.leftRail.presentation === "compact";
    this.userInspectorCollapsed = preset.inspector.collapsed;
    this.persist();
    this.refresh();
  }

  mountArchitectureCanvas(binding: ArchitectureCanvasMount): void {
    this.architectureCanvas = binding;
  }

  readArchitectureCanvas(): ArchitectureCanvasMount | null {
    return this.architectureCanvas;
  }

  readCanvas(): CanvasViewportState {
    return {
      x: this.canvasState.x,
      y: this.canvasState.y,
      zoom: this.canvasState.zoom,
      filters: [...this.canvasState.filters],
    };
  }

  writeCanvas(state: CanvasViewportState): void {
    this.canvasState = {
      x: state.x,
      y: state.y,
      zoom: state.zoom,
      filters: [...state.filters],
    };
  }

  focusTablist(): void {
    this.focusZone = "tablist";
    this.focusId = `tab-${this.centerTab}`;
    this.keyboardModality = true;
    this.refresh();
  }

  dispose(): void {
    this.stopActivityTimer();
    if (this.liveActivityTimer !== null) {
      clearInterval(this.liveActivityTimer);
      this.liveActivityTimer = null;
    }
    this.releaseStore();
    this.releasePressure();
    this.stream.dispose();
    this.store.dispose();
  }

  private ensureActivityTimer(startedAt?: number): void {
    if (this.activityStartedAt === null || (typeof startedAt === "number" && startedAt < this.activityStartedAt)) {
      this.activityStartedAt = startedAt ?? Date.now();
    }
    if (this.activityTimer !== null) return;
    this.activityTimer = setInterval(() => {
      const active =
        this.pendingChatLineId !== null ||
        this.discoveryBusy ||
        this.store.view().discoveryActivity?.active === true;
      if (!active) {
        this.stopActivityTimer();
        return;
      }
      this.syncPendingChatActivity();
      this.refresh();
    }, 1000);
    if (typeof (this.activityTimer as { unref?: () => void }).unref === "function") {
      (this.activityTimer as { unref: () => void }).unref();
    }
  }

  private stopActivityTimer(): void {
    if (this.activityTimer !== null) {
      clearInterval(this.activityTimer);
      this.activityTimer = null;
    }
    this.activityStartedAt = null;
  }

  private elapsedActivitySeconds(): number {
    if (this.activityStartedAt === null) return 0;
    const nowMs = Date.now();
    return Math.max(0, Math.floor((nowMs - this.activityStartedAt) / 1000));
  }

  private syncPendingChatActivity(): void {
    if (!this.pendingChatLineId) return;
    const activity = this.store.view().discoveryActivity;
    const elapsed = this.elapsedActivitySeconds();
    const suffix = elapsed > 0 ? ` (${String(elapsed)}s)` : "";
    const statusText = activity?.active
      ? `${activity.label}${activity.detail ? ` — ${activity.detail}` : ""}${suffix}`
      : `Sending... Thinking through your request...${suffix}`;
    let changed = false;
    this.chatLines = this.chatLines.map((line) => {
      if (line.id !== this.pendingChatLineId) return line;
      if (line.text === statusText) return line;
      changed = true;
      return { ...line, text: statusText };
    });
    if (changed) this.publishChat();
  }

  private publishChat(): void {
    const kept = this.store.view().inbox.filter((item) => item.bucket !== "chat");
    const chat = this.chatLines.map((line) => ({
      id: line.id,
      bucket: "chat" as const,
      title: line.role === "user" ? `You: ${line.text}` : line.text,
      unread: false,
    }));
    this.store.setInbox([...kept, ...chat]);
  }

  private postDiscoveryRpc(method: string, params: Record<string, unknown>): void {
    this.keyRpcId += 1;
    const id = this.keyRpcId;
    this.client.postMessage({
      jsonrpc: "2.0",
      id,
      method,
      op_id: `${method.replaceAll(".", "-")}-${String(id)}`,
      params,
    } as unknown as Parameters<PreloadMessagePort["postMessage"]>[0]);
  }

  private activeWorkItemId(): string | undefined {
    const id = this.store.view().projectInfo?.workItemId;
    return typeof id === "string" && id.trim().length > 0 ? id : undefined;
  }

  private fireStop(source: "top-bar" | "shortcut-confirm"): void {
    if (!this.viewModel().stopEnabled) {
      this.refresh();
      return;
    }
    if (this.store.view().discovery?.autopilotState.enabled) {
      this.toggleDiscoveryAutopilot(false);
    }
    const result = this.stop.stopNow({
      projectId: this.projectId(),
      source,
      requestedAtMs: this.clock.now(),
    });
    this.lastStop = result;
    this.lastStopLatencyMs = result.latencyMs;
    this.stopOverBudget = result.latencyMs >= STOP_LATENCY_BUDGET_MS;
    this.focusId = "topbar-stop";
    this.store.setRun("stopped");
  }

  private dismiss(): void {
    if (this.stopConfirmOpen) {
      this.stopConfirmOpen = false;
    } else if (this.spendOpen) {
      this.spendOpen = false;
    } else if (this.projectMenuOpen) {
      this.projectMenuOpen = false;
    } else if (this.projectPickerOpen) {
      this.projectPickerOpen = false;
    } else if (this.overrideCriterionId) {
      this.overrideCriterionId = null;
      this.overrideDraft = "";
    } else if (this.settingsOpen) {
      this.settingsOpen = false;
    } else if (!this.currentLayout().inspectorCollapsed) {
      this.userInspectorCollapsed = true;
      this.persist();
    } else if (this.dictating) {
      this.dictating = false;
    }
    this.refresh();
  }

  private selectTab(tab: CenterTabId): void {
    // Allow switching tabs in both full shell and unified embedded EF Dashboard mode.
    this.centerTab = tab;
    this.focusZone = "tablist";
    this.focusId = `tab-${tab}`;
    this.refresh();
  }

  private moveTab(delta: number): void {
    const index = CENTER_TABS.findIndex((tab) => tab.id === this.centerTab);
    const count = CENTER_TABS.length;
    const next = CENTER_TABS[(index + delta + count) % count];
    this.selectTab(next?.id ?? this.centerTab);
  }

  private touchOpened(pane: "left" | "inspector"): void {
    this.openedTick += 1;
    if (pane === "left") this.leftOpenedAt = this.openedTick;
    else this.inspectorOpenedAt = this.openedTick;
  }

  private currentLayout() {
    return resolveLayout({
      viewportWidth: this.viewport.width,
      viewportHeight: this.viewport.height,
      leftWidthPx: this.leftWidth,
      leftCollapsed: this.userLeftCollapsed,
      leftOpenedAt: this.leftOpenedAt,
      inspectorWidthPx: this.inspectorWidth,
      inspectorCollapsed: this.userInspectorCollapsed,
      inspectorOpenedAt: this.inspectorOpenedAt,
    });
  }

  private projectId(): string {
    return this.store.view().project.id;
  }

  private persist(): void {
    this.preferences.write(this.windowId, {
      leftWidthPx: this.leftWidth,
      leftCollapsed: this.userLeftCollapsed,
      inspectorWidthPx: this.inspectorWidth,
      inspectorCollapsed: this.userInspectorCollapsed,
      theme: this.themePreference,
      focusMode: this.focusMode,
    });
  }

  private refresh(): void {
    if (this.pendingUiInput !== null) {
      this.lastInputToPaintMs = this.clock.now() - this.pendingUiInput;
      this.heartbeat.noteSample(this.lastInputToPaintMs, this.clock.now(), this.clock.hidden());
      this.pendingUiInput = null;
    }
    this.revision += 1;
    this.reactCommitCount += 1;
    this.syncActivityClock();
    this.cachedHtml = renderToStaticMarkup(
      this.embedTab !== null
        ? createElement(EmbeddedSurfaceView, { model: this.viewModel(), slots: this.slots, tab: this.centerTab })
        : createElement(SingleAppShellView, { model: this.viewModel(), slots: this.slots }),
    );
  }

  private syncActivityClock(): void {
    const running = this.store.view().liveActivity.isRunning;
    if (running && this.liveActivityTimer === null) {
      const timer = setInterval(() => {
        this.store.noteActivityNow(Date.now());
      }, 1_000);
      timer.unref?.();
      this.liveActivityTimer = timer;
      return;
    }
    if (!running && this.liveActivityTimer !== null) {
      clearInterval(this.liveActivityTimer);
      this.liveActivityTimer = null;
    }
  }
}

const PRESET_TAB: Readonly<Record<string, CenterTabId>> = {
  // Build's default monitor is the Reef panel: the Swarm tab, which carries the Reef | Swarm | Office | Board switcher.
  reef: "swarm",
  office: "office",
  board: "board",
  canvas: "canvas",
  "architecture-canvas": "canvas",
  "spec-plan": "spec-plan",
  "plan-preview": "spec-plan",
  "spec-tree": "spec-plan",
  preview: "preview",
  "live-preview": "preview",
  ship: "ship",
  "landing-summary": "ship",
  "pr-ci-loop": "ship",
  "deploy-pipeline": "ship",
  diagnostics: "diagnostics",
  models: "models",
};

function shellTabForPreset(tab: string): CenterTabId | null {
  return PRESET_TAB[tab] ?? null;
}

export interface ArchitectureCanvasMount {
  readonly kind: "architecture-canvas";
}

export class ShellLayoutContext {
  private applied: AppliedPhasePreset | null = null;
  lastReason: "initial" | "user-switch" | null = null;

  constructor(private readonly shell: SingleAppShell) {}

  applyPreset(preset: AppliedPhasePreset, reason: "initial" | "user-switch" = "user-switch"): void {
    this.applied = preset;
    this.lastReason = reason;
    this.shell.applyLayoutPreset(preset);
  }

  currentPhase(): LifecyclePhase | null {
    return this.applied?.phase ?? null;
  }

  currentTab(): CenterTab | null {
    return this.applied?.center.primaryTab ?? null;
  }

  readCanvas(): CanvasViewportState {
    return this.shell.readCanvas();
  }

  writeCanvas(state: CanvasViewportState): void {
    this.shell.writeCanvas(state);
  }

  get phase(): PhaseId {
    return this.shell.viewModel().phase;
  }

  setPhase(phase: PhaseId): void {
    this.shell.activate(`phase:${phase}`);
  }

  get centerTab(): CenterTabId {
    return this.shell.viewModel().centerTab;
  }

  setCenterTab(tab: CenterTabId): void {
    this.shell.activate(`tab:${tab}`);
  }

  get focusMode(): boolean {
    return this.shell.viewModel().focusMode;
  }

  toggleFocusMode(): void {
    this.shell.activate("toggle-focus");
  }

  toggleLeftRail(): void {
    this.shell.activate("toggle-left");
  }

  toggleInspector(): void {
    this.shell.activate("toggle-inspector");
  }

  get composerDraft(): string {
    return this.shell.viewModel().composerDraft;
  }

  setComposerDraft(draft: string): void {
    this.shell.setComposerDraft(draft);
  }

  get connection(): ConnectionState {
    return this.shell.viewModel().connection;
  }

  get centerWidthPx(): number {
    return this.shell.viewModel().layout.centerWidthPx;
  }

  get leftCollapsed(): boolean {
    return this.shell.viewModel().layout.leftCollapsed;
  }

  get inspectorCollapsed(): boolean {
    return this.shell.viewModel().layout.inspectorCollapsed;
  }

  get inspectorOverlay(): boolean {
    return this.shell.viewModel().layout.inspectorOverlay;
  }
}

export interface ConnectedShell {
  shell: SingleAppShell;
  clock: ManualClock;
  client: MemoryPreloadPort;
  bridge: MemoryPreloadPort;
  stop: BridgeKernelStopController;
  pressure: MemoryPressureHysteresis;
  sink: MemoryLatencySink;
  preferences: MemoryPreferenceStore;
}

export function createConnectedShell(options?: {
  snapshot?: DaemonSnapshot;
  viewport?: { width: number; height: number };
  systemTheme?: ResolvedThemeName;
  preferences?: MemoryPreferenceStore;
  windowId?: string;
  slots?: ShellSlotRegistry;
}): ConnectedShell {
  const clock = new ManualClock();
  const client = new MemoryPreloadPort();
  const bridge = new MemoryPreloadPort();
  const stop = new BridgeKernelStopController(bridge, clock);
  const pressure = new MemoryPressureHysteresis();
  const sink = new MemoryLatencySink();
  const preferences = options?.preferences ?? new MemoryPreferenceStore();
  const shell = new SingleAppShell({
    windowId: options?.windowId ?? "main",
    clock,
    client,
    bridge,
    stop,
    pressure,
    heartbeatSink: sink,
    preferences,
    initialSnapshot: options?.snapshot ?? createDaemonSnapshot(),
    viewport: options?.viewport ?? { width: 1440, height: 900 },
    systemTheme: options?.systemTheme ?? "light",
    projects: [options?.snapshot?.project ?? defaultProject(), { id: "other", name: "other-app", branch: "main" }],
  });
  const slots = options?.slots;
  shell.registerSlots({
    ...slots,
    center: { diagnostics: diagnosticsHealthSlot(), ...slots?.center },
  });
  return { shell, clock, client, bridge, stop, pressure, sink, preferences };
}

function writeClipboard(text: string): void {
  const nav = globalThis.navigator as { clipboard?: { writeText?: (value: string) => Promise<void> } } | undefined;
  const write = nav?.clipboard?.writeText;
  if (!write) return;
  try {
    const pending = write.call(nav.clipboard, text);
    if (pending && typeof pending.catch === "function") void pending.catch(() => undefined);
  } catch {
    // Copy feedback is already stored; a missing clipboard must not break the shell.
  }
}

const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  deepseek: "DeepSeek",
  anthropic: "Anthropic",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  gemini: "Gemini",
  custom: "Custom",
};

function providerLabel(provider: string): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

interface ComposerLine {
  id: string;
  role: "user" | "assistant";
  text: string;
}

function composerLinesFromInbox(items: readonly { id: string; title: string }[]): ComposerLine[] {
  const lines: ComposerLine[] = [];
  for (const item of items) {
    if (item.id.startsWith("user-")) {
      const text = item.title.startsWith("You: ") ? item.title.slice("You: ".length) : item.title;
      lines.push({ id: item.id, role: "user", text });
      continue;
    }
    if (item.id.startsWith("assistant-")) lines.push({ id: item.id, role: "assistant", text: item.title });
  }
  return lines;
}

function composerLinesFromResult(body: unknown): ComposerLine[] | null {
  if (!body || typeof body !== "object" || !("messages" in body)) return null;
  const messages = (body as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return null;
  const lines: ComposerLine[] = [];
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const record = message as { id?: unknown; role?: unknown; text?: unknown };
    if (typeof record.id !== "string" || typeof record.text !== "string") continue;
    if (record.role !== "user" && record.role !== "assistant") continue;
    lines.push({ id: record.id, role: record.role, text: record.text });
  }
  return lines;
}

function chatFailureText(body: unknown): string {
  if (body && typeof body === "object" && "message" in body && typeof body.message === "string") {
    const message = body.message.replace(/\s+/g, " ").trim().slice(0, 240);
    if (message.length > 0 && !message.includes("sk-")) return message;
  }
  return "The message could not be sent.";
}

/** JSON-RPC error object forwarded by the preload bridge. */
function replyRecord(body: unknown): Record<string, unknown> {
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

function approvalRefusal(record: Record<string, unknown>): string {
  const decision = replyRecord(replyRecord(record.approval).decision);
  return typeof decision.message === "string" && decision.message.length > 0 ? decision.message : "The plan was not approved.";
}

function isRpcFailure(record: Record<string, unknown>): boolean {
  return typeof record.code === "number" && typeof record.message === "string" && !("approved" in record);
}

function rpcFailureText(record: Record<string, unknown>): string {
  const message = typeof record.message === "string" ? record.message.replace(/\s+/g, " ").trim().slice(0, 240) : "";
  return message.length > 0 ? message : "The daemon rejected that request.";
}

function resolveFocusedQuestionId(
  card: DiscoveryQuestionCard | null,
  preferredId: string | null,
): string | null {
  if (!card || card.questions.length === 0) return null;
  if (preferredId && card.questions.some((q) => q.questionId === preferredId)) {
    return preferredId;
  }
  const byCursor = card.questions[card.cursor];
  if (byCursor && byCursor.status !== "settled") return byCursor.questionId;
  const firstOpen = card.questions.find((q) => q.status !== "settled");
  return (firstOpen ?? byCursor ?? card.questions[0])?.questionId ?? null;
}

function decodePart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
