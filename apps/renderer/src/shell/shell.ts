import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AnimationFrameClock } from "./clock.js";
import { ManualClock } from "./clock.js";
import { DaemonStore, DaemonStoreProvider, createDaemonSnapshot } from "./daemon-store.js";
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
import { diagnosticsHealthSlot } from "../diagnostics/mount.js";
import { SingleAppShellView } from "./shell-view.js";
import { resolveTheme } from "./theme.js";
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
  private tabScratch = emptyTabScratch();
  private connection: ConnectionState = "live";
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

  constructor(options: SingleAppShellOptions) {
    this.windowId = options.windowId ?? "main";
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
    this.store.setGovernor(options.pressure.snapshot());
    this.daemon = new DaemonStoreProvider(this.store);
    this.stream = new EventStreamSubscriber(
      options.client,
      initial.project.id,
      {
        onEvent: (event) => {
          this.store.ingest(event);
        },
        onDisconnect: () => {
          this.connection = "reconnecting";
          this.refresh();
        },
        onResyncRequired: () => {
          this.connection = "reconnecting";
          this.refresh();
        },
        onSnapshot: (snapshot) => {
          this.connection = "live";
          const fromDaemon = composerLinesFromInbox(snapshot.inbox);
          if (fromDaemon.length > 0) this.chatLines = fromDaemon;
          this.store.hydrate(snapshot);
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

  renderHtml(): string {
    return this.cachedHtml;
  }

  viewModel(): ShellViewModel {
    const daemon = this.store.view();
    const layout = this.currentLayout();
    const tokens = resolveTheme(this.themePreference, this.systemTheme);
    return {
      windowId: this.windowId,
      project: daemon.project,
      projects: this.projects,
      projectMenuOpen: this.projectMenuOpen,
      phase: this.phase,
      centerTab: this.centerTab,
      tabScratch: this.tabScratch,
      connection: this.connection,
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
      stopEnabled: this.connection === "live" && daemon.run === "running",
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

  activate(command: string): void {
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
      if (this.viewModel().pauseEnabled) {
        this.stop.pauseAll({ projectId: this.projectId(), requestedAtMs: this.clock.now() });
        this.store.setRun("paused");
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
    this.refresh();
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

  sendComposer(text: string): boolean {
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
    const pending: ComposerLine[] = [
      ...this.chatLines,
      { id: `user-local-${String(id)}`, role: "user", text: trimmed },
      { id: `assistant-local-${String(id)}`, role: "assistant", text: "Sending..." },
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
      },
    } as unknown as Parameters<PreloadMessagePort["postMessage"]>[0]);
    return true;
  }

  noteChatSend(body: unknown): void {
    const lines = composerLinesFromResult(body);
    if (lines) {
      this.chatLines = lines.slice(-40);
      this.publishChat();
      return;
    }
    const message = chatFailureText(body);
    this.chatLines = this.chatLines.map((line) => (line.text === "Sending..." ? { ...line, text: message } : line));
    this.publishChat();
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
    if (tab) this.centerTab = tab;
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
    this.releaseStore();
    this.releasePressure();
    this.stream.dispose();
    this.store.dispose();
  }

  private publishChat(): void {
    const kept = this.store.view().inbox.filter((item) => !item.id.startsWith("user-") && !item.id.startsWith("assistant-"));
    const chat = this.chatLines.map((line) => ({
      id: line.id,
      bucket: "chat" as const,
      title: line.role === "user" ? `You: ${line.text}` : line.text,
      unread: line.role === "assistant",
    }));
    this.store.setInbox([...kept, ...chat]);
  }

  private fireStop(source: "top-bar" | "shortcut-confirm"): void {
    if (!this.viewModel().stopEnabled) {
      this.refresh();
      return;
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
    this.cachedHtml = renderToStaticMarkup(
      createElement(SingleAppShellView, { model: this.viewModel(), slots: this.slots }),
    );
  }
}

const PRESET_TAB: Readonly<Record<string, CenterTabId>> = {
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
