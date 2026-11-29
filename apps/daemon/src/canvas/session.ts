import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CanvasLayoutInputError,
  CanvasLayoutRepo,
  NODE_KINDS,
  bindKnowledgeGraph,
  viewLevelOf,
  type CanvasLayoutRow,
  type ProjectStateDb,
} from "@ef-harness/db";
import { GpuWhisperPriorityArbiter } from "@ef-harness/governor";
import { WindowsJobObjectManager } from "@ef-harness/sandbox";
import { router } from "@ef-harness/steering";
import { CanvasIntentDaemon } from "./intent-daemon.js";
import type { NodeDraft, OutlineSnapshot } from "./tab-records.js";
import {
  LocalWhisperSttEngine,
  WhisperComponentUnavailable,
  type ComposerDraftSnapshot,
  type DictationDraftUpdate,
  type DictationEngineMode,
  type HypothesisToken,
  type InstalledSignedComponent,
  type LocalWhisperDependencies,
  type MachineCalibrationSnapshot,
  type MicFault,
  type OsSpeechRecognizerPort,
  type SignedComponentDownloaderPort,
  type SingleComposerViewPort,
  type WhisperDecoderPort,
} from "@ef-harness/dictation";

export interface CanvasDaemonSessionOptions {
  readonly state: ProjectStateDb;
  readonly profileDir: string;
  readonly pressure?: () => MachineCalibrationSnapshot["pressure"];
}

export interface ArchitectureCanvasNodeInput {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly text?: string;
  readonly status?: "draft" | "active" | "retired" | "superseded";
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly knowledgeGraphNodeId?: string;
  readonly viewLevel?: 1 | 2 | 3 | 4;
  readonly x?: number;
  readonly y?: number;
}

export interface ArchitectureCanvasEdgeInput {
  readonly src: string;
  readonly type: string;
  readonly dst: string;
}

export interface PublishArchitectureRevisionInput {
  readonly revisionId: string;
  readonly projectId?: string;
  readonly viewLevel?: 1 | 2 | 3 | 4;
  readonly publishedAt?: number;
  readonly nodes: readonly ArchitectureCanvasNodeInput[];
  readonly edges: readonly ArchitectureCanvasEdgeInput[];
}

export interface ArchitectureCanvasNode {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly text: string;
  readonly archRole: string | null;
  readonly featureId: string | null;
  readonly knowledgeGraphNodeId: string;
  readonly viewLevel: 1 | 2 | 3 | 4;
  readonly x: number;
  readonly y: number;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface ArchitectureCanvasEdge {
  readonly src: string;
  readonly type: string;
  readonly dst: string;
}

export interface ArchitectureCanvasLink {
  readonly canvasNodeId: string;
  readonly knowledgeGraphNodeId: string;
  readonly kind: string;
  readonly title: string;
}

export interface ArchitectureCanvasRevision {
  readonly revisionId: string;
  readonly revisionNumber: number;
  readonly projectId: string;
  readonly publishedAt: number;
  readonly viewLevel: 1 | 2 | 3 | 4;
  readonly nodes: readonly ArchitectureCanvasNode[];
  readonly edges: readonly ArchitectureCanvasEdge[];
  readonly knowledgeGraphLinks: readonly ArchitectureCanvasLink[];
}

export interface ArchitectureCanvasSnapshot {
  readonly revision: ArchitectureCanvasRevision | null;
  readonly layout: readonly CanvasLayoutRow[];
  readonly outline: OutlineSnapshot;
}

const VALID_NODE_KINDS = new Set<string>(NODE_KINDS.map((entry) => entry.kind));

const META_CANVAS_ARCH_REVISION = "canvas_architecture_revision";
const CANVAS_EDGE_TYPES = new Set([
  "implements",
  "verifies",
  "consumes_contract",
  "produces_contract",
  "obeys",
  "handles_edge_case",
  "derived_from",
  "depends_on",
  "waives",
  "belongs_to",
  "documents",
  "cites",
  "comments_on",
  "supersedes",
]);

export class CanvasDaemonSession {
  readonly layout: CanvasLayoutRepo;
  readonly intents: CanvasIntentDaemon;
  private readonly state: ProjectStateDb;
  private readonly focusStore: router.RouterStore;
  private readonly jobs: WindowsJobObjectManager;
  private engine: LocalWhisperSttEngine | null = null;
  private readonly deps: LocalWhisperDependencies;
  private architectureRevision: ArchitectureCanvasRevision | null = null;
  private revisionCounter = 0;
  private readonly linkedTabEdges = new Set<string>();

  constructor(options: CanvasDaemonSessionOptions) {
    fs.mkdirSync(options.profileDir, { recursive: true });
    this.state = options.state;
    this.layout = new CanvasLayoutRepo(options.state.writer);
    this.intents = new CanvasIntentDaemon();
    this.focusStore = router.RouterStore.open(path.join(options.profileDir, "steering-focus.sqlite"));
    this.jobs = new WindowsJobObjectManager({
      stateDbPath: path.join(options.profileDir, "job-objects.sqlite"),
    });
    const pressure = options.pressure ?? (() => "GREEN" as const);
    this.deps = {
      jobs: this.jobs,
      gpu: new GpuWhisperPriorityArbiter(8_192),
      components: new UnavailableWhisperDownloader(),
      calibration: {
        snapshot: (): MachineCalibrationSnapshot => ({
          totalRamMb: Math.max(1, Math.round(os.totalmem() / (1024 * 1024))),
          gpuVramMb: 0,
          pressure: pressure(),
        }),
      },
      decoder: new SilentWhisperDecoder(),
      capture: new HostMicrophoneCapture(),
      composer: new DaemonComposerSink(),
      speech: new HostSpeechRecognizer(),
    };
  }

  load(viewLevel: number): readonly CanvasLayoutRow[] {
    return this.layout.loadAll(viewLevel);
  }

  upsert(row: CanvasLayoutRow): void {
    this.layout.upsert(row);
  }

  clearUnpinned(viewLevel: number): void {
    this.layout.clearUnpinned(viewLevel);
  }

  clearLevel(viewLevel: number): void {
    this.layout.clearLevel(viewLevel);
  }

  publishArchitectureRevision(input: PublishArchitectureRevisionInput): ArchitectureCanvasRevision {
    const defaultLevel = viewLevelOf(input.viewLevel ?? 1);
    const publishedAt = input.publishedAt ?? Date.now();
    const projectId = input.projectId ?? this.state.projectId;

    const existingPinned = new Map<string, CanvasLayoutRow>();
    for (const level of [1, 2, 3, 4] as const) {
      for (const row of this.layout.loadAll(level)) {
        if (row.pinnedByUser) existingPinned.set(`${level}:${row.nodeId}`, row);
      }
    }

    const kg = bindKnowledgeGraph(this.state);
    const missingKgNodes = input.nodes
      .filter((node) => VALID_NODE_KINDS.has(node.kind) && kg.getNode(node.id) === null)
      .map((node) => ({
        op: "create" as const,
        id: node.id,
        kind: node.kind,
        title: node.title,
        text: node.text ?? "",
        status: node.status === "draft" ? ("draft" as const) : ("active" as const),
        fields: stripRelationFields(node.fields ?? {}),
      }));
    if (missingKgNodes.length > 0) {
      kg.commitChangeSet({
        origin: "planner",
        author: "canvas-session",
        summary: `architecture revision ${input.revisionId}`,
        nodes: missingKgNodes,
      });
    }

    const canvasNodes: ArchitectureCanvasNode[] = [];
    const links: ArchitectureCanvasLink[] = [];
    const tabsToInsert: NodeDraft[] = [];
    const roleCounts = new Map<string, number>();

    for (const node of input.nodes) {
      const level = viewLevelOf(node.viewLevel ?? defaultLevel);
      const fields = node.fields ?? {};
      const archRole =
        typeof fields.arch_role === "string"
          ? fields.arch_role
          : typeof fields.role === "string"
            ? fields.role
            : null;
      const featureId = typeof fields.feature === "string" ? fields.feature : null;
      const bucket = archRole ?? node.kind;
      const col = roleColumn(bucket);
      const rowIdx = roleCounts.get(bucket) ?? 0;
      roleCounts.set(bucket, rowIdx + 1);

      const pinned = existingPinned.get(`${level}:${node.id}`);
      const x = pinned ? pinned.x : (typeof node.x === "number" && Number.isFinite(node.x) ? node.x : 80 + col * 280);
      const y = pinned ? pinned.y : (typeof node.y === "number" && Number.isFinite(node.y) ? node.y : 80 + rowIdx * 120);

      if (!pinned && kg.getNode(node.id) !== null) {
        this.layout.upsert({ nodeId: node.id, viewLevel: level, x, y, pinnedByUser: false });
      }

      const knowledgeGraphNodeId = node.knowledgeGraphNodeId ?? node.id;
      canvasNodes.push({
        id: node.id,
        kind: node.kind,
        title: node.title,
        text: node.text ?? "",
        archRole,
        featureId,
        knowledgeGraphNodeId,
        viewLevel: level,
        x,
        y,
        fields,
      });
      links.push({
        canvasNodeId: node.id,
        knowledgeGraphNodeId,
        kind: node.kind,
        title: node.title,
      });

      if (this.intents.tabs.getNode(node.id) === null) {
        tabsToInsert.push({
          id: node.id,
          kind: toCanvasTabKind(node.kind),
          title: node.title,
          text: node.text ?? "",
          status: node.status ?? "active",
          fields,
        });
      }
    }

    if (tabsToInsert.length > 0) {
      this.intents.tabs.insertNodes(tabsToInsert);
    }

    const canvasEdges: ArchitectureCanvasEdge[] = [];
    const seenEdges = new Set<string>();
    for (const edge of input.edges) {
      const normalizedType = CANVAS_EDGE_TYPES.has(edge.type) ? edge.type : "cites";
      const key = `${edge.src}\u0000${normalizedType}\u0000${edge.dst}`;
      if (seenEdges.has(key)) continue;
      seenEdges.add(key);
      canvasEdges.push({ src: edge.src, type: edge.type, dst: edge.dst });
      if (
        this.intents.tabs.getNode(edge.src) !== null &&
        this.intents.tabs.getNode(edge.dst) !== null &&
        !this.linkedTabEdges.has(key)
      ) {
        this.intents.tabs.linkEdge(edge.src, normalizedType, edge.dst);
        this.linkedTabEdges.add(key);
      }
    }

    this.revisionCounter += 1;
    const revision: ArchitectureCanvasRevision = {
      revisionId: input.revisionId,
      revisionNumber: this.revisionCounter,
      projectId,
      publishedAt,
      viewLevel: defaultLevel,
      nodes: canvasNodes,
      edges: canvasEdges,
      knowledgeGraphLinks: links,
    };
    this.architectureRevision = revision;
    this.state.setMeta(META_CANVAS_ARCH_REVISION, JSON.stringify(revision));
    return revision;
  }

  latestArchitectureRevision(): ArchitectureCanvasRevision | null {
    if (this.architectureRevision) return this.architectureRevision;
    const raw = this.state.getMeta(META_CANVAS_ARCH_REVISION);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as ArchitectureCanvasRevision;
      this.architectureRevision = parsed;
      this.revisionCounter = Math.max(this.revisionCounter, parsed.revisionNumber ?? 0);
      return parsed;
    } catch {
      return null;
    }
  }

  architectureSnapshot(viewLevel?: 1 | 2 | 3 | 4): ArchitectureCanvasSnapshot {
    const revision = this.latestArchitectureRevision();
    const level = viewLevel ?? revision?.viewLevel ?? 1;
    return {
      revision,
      layout: this.layout.loadAll(level),
      outline: this.intents.readOutline(),
    };
  }

  noteTabEdge(src: string, type: string, dst: string): void {
    this.linkedTabEdges.add(`${src}\u0000${type}\u0000${dst}`);
  }

  beginFocus(input: FocusBeginInput): { readonly draftId: string; readonly selectedCanvasNodeIds: readonly string[] } {
    const preview = input.previewSelectedElement;
    const focus: router.InputStartFocus = {
      activeTab: input.activeTab,
      selectedCanvasNodeIds: input.selectedCanvasNodeIds,
      openQuestionCardId: input.openQuestionCardId,
      openQuestionOptionsVersion: input.openQuestionOptionsVersion,
      focusedFeatureId: input.focusedFeatureId,
      inspectedTaskId: input.inspectedTaskId,
      ...(preview === null || preview.length === 0 ? {} : { previewSelectedElement: preview }),
    };
    const capturedAt = Date.parse(input.inputStartedAt);
    const binding = new router.InputStartFocusSnapshotter(this.focusStore, () => Date.now()).begin({
      draftId: input.draftId,
      focus,
      ...(Number.isFinite(capturedAt) ? { at: capturedAt } : {}),
    });
    return { draftId: binding.draftId, selectedCanvasNodeIds: binding.focus.selectedCanvasNodeIds };
  }

  async setRecording(active: boolean): Promise<{ readonly recording: boolean; readonly mode: DictationEngineMode }> {
    const engine = this.whisper();
    const current = engine.snapshot().mode;
    if (active && current === "idle") await engine.toggle();
    if (!active && engine.snapshot().mode !== "idle") engine.stop();
    const mode = engine.snapshot().mode;
    return { recording: mode !== "idle", mode };
  }

  async close(): Promise<void> {
    this.engine?.stop();
    this.engine = null;
    this.intents.close();
    await this.jobs.dispose();
    this.focusStore.close();
  }

  private whisper(): LocalWhisperSttEngine {
    if (this.engine) return this.engine;
    this.engine = new LocalWhisperSttEngine(this.deps);
    return this.engine;
  }
}

export function openCanvasDaemonSession(options: CanvasDaemonSessionOptions): CanvasDaemonSession {
  return new CanvasDaemonSession(options);
}

export interface FocusBeginInput {
  readonly draftId: string;
  readonly inputStartedAt: string;
  readonly activeTab: string;
  readonly selectedCanvasNodeIds: readonly string[];
  readonly openQuestionCardId: string | null;
  readonly openQuestionOptionsVersion: number | null;
  readonly focusedFeatureId: string | null;
  readonly inspectedTaskId: string | null;
  readonly previewSelectedElement: string | null;
}

export function dispatchCanvasDaemon(
  session: CanvasDaemonSession,
  method: string,
  params: Record<string, unknown>,
): { readonly handled: true; readonly result: unknown } | { readonly handled: false } {
  if (method === "canvas.layout.load") {
    return { handled: true, result: { rows: session.load(requiredLevel(params.viewLevel)) } };
  }
  if (method === "canvas.layout.upsert") {
    session.upsert(requiredRow(params));
    return { handled: true, result: { ok: true } };
  }
  if (method === "canvas.layout.clearUnpinned") {
    session.clearUnpinned(requiredLevel(params.viewLevel));
    return { handled: true, result: { ok: true } };
  }
  if (method === "canvas.layout.clearLevel") {
    session.clearLevel(requiredLevel(params.viewLevel));
    return { handled: true, result: { ok: true } };
  }
  if (method === "composer.focus.begin") {
    return { handled: true, result: session.beginFocus(requiredFocus(params)) };
  }
  if (method === "composer.dictation.setRecording") {
    const active = params.active === true;
    void session.setRecording(active);
    return { handled: true, result: { accepted: true, active } };
  }
  if (method === "canvas.intent.ask") {
    return { handled: true, result: session.intents.ask(params) };
  }
  if (method === "canvas.intent.impact") {
    return { handled: true, result: session.intents.impact(params) };
  }
  if (method === "canvas.intent.vocabulary") {
    return { handled: true, result: session.intents.vocabularyPair(params) };
  }
  if (method === "canvas.intent.autoStart") {
    return { handled: true, result: session.intents.autoStartDecision(params) };
  }
  if (method === "canvas.intent.reopen" || method === "canvas.intent.highlight") {
    return { handled: true, result: { accepted: true } };
  }
  if (method === "canvas.tabs.readOutline") {
    return { handled: true, result: session.intents.readOutline() };
  }
  if (method === "canvas.tabs.readiness") {
    return { handled: true, result: session.intents.readiness() };
  }
  if (method === "canvas.tabs.insertNodes") {
    return { handled: true, result: session.intents.insertNodes(params) };
  }
  if (method === "canvas.tabs.linkEdge") {
    const linked = session.intents.linkEdge(params);
    if (linked.linked && typeof params.src === "string" && typeof params.type === "string" && typeof params.dst === "string") {
      session.noteTabEdge(params.src, params.type, params.dst);
    }
    return { handled: true, result: linked };
  }
  if (method === "canvas.architecture.snapshot") {
    const viewLevel = typeof params.viewLevel === "number" ? viewLevelOf(params.viewLevel) : undefined;
    return { handled: true, result: session.architectureSnapshot(viewLevel) };
  }
  if (method === "canvas.architecture.publish") {
    return { handled: true, result: session.publishArchitectureRevision(requiredArchitectureRevision(params)) };
  }
  return { handled: false };
}

function requiredLevel(value: unknown): number {
  if (typeof value !== "number") throw new CanvasLayoutInputError("viewLevel is required");
  return viewLevelOf(value);
}

function requiredRow(params: Record<string, unknown>): CanvasLayoutRow {
  const nodeId = params.nodeId;
  const viewLevel = params.viewLevel;
  const x = params.x;
  const y = params.y;
  if (typeof nodeId !== "string" || typeof viewLevel !== "number" || typeof x !== "number" || typeof y !== "number") {
    throw new CanvasLayoutInputError("canvas layout upsert is incomplete");
  }
  return {
    nodeId,
    viewLevel: viewLevelOf(viewLevel),
    x,
    y,
    pinnedByUser: params.pinnedByUser === true,
  };
}

function requiredFocus(params: Record<string, unknown>): FocusBeginInput {
  const draftId = params.draftId;
  const inputStartedAt = params.inputStartedAt;
  const activeTab = params.activeTab;
  const ids = params.selectedCanvasNodeIds;
  if (typeof draftId !== "string" || draftId.length === 0) {
    throw new CanvasLayoutInputError("draftId is required");
  }
  if (typeof inputStartedAt !== "string" || typeof activeTab !== "string" || !Array.isArray(ids)) {
    throw new CanvasLayoutInputError("focus capture is incomplete");
  }
  const selectedCanvasNodeIds = ids.filter((id): id is string => typeof id === "string");
  return {
    draftId,
    inputStartedAt,
    activeTab,
    selectedCanvasNodeIds,
    openQuestionCardId: typeof params.openQuestionCardId === "string" ? params.openQuestionCardId : null,
    openQuestionOptionsVersion:
      typeof params.openQuestionOptionsVersion === "number" ? params.openQuestionOptionsVersion : null,
    focusedFeatureId: typeof params.focusedFeatureId === "string" ? params.focusedFeatureId : null,
    inspectedTaskId: typeof params.inspectedTaskId === "string" ? params.inspectedTaskId : null,
    previewSelectedElement:
      typeof params.previewSelectedElement === "string" ? params.previewSelectedElement : null,
  };
}

class UnavailableWhisperDownloader implements SignedComponentDownloaderPort {
  async download(componentId: string): Promise<InstalledSignedComponent> {
    throw new WhisperComponentUnavailable("not_downloaded", `whisper component ${componentId} is not installed`);
  }
}

class SilentWhisperDecoder implements WhisperDecoderPort {
  decode(): readonly HypothesisToken[] {
    return [];
  }
}

class HostMicrophoneCapture {
  private fault: ((reason: MicFault) => void) | null = null;

  listDevices(): readonly { readonly id: string; readonly label: string }[] {
    return [{ id: "default", label: "Default microphone" }];
  }

  start(): { ok: true } | { ok: false; reason: MicFault } {
    return { ok: true };
  }

  stop(): void {
    void this.fault;
  }

  onFault(listener: (reason: MicFault) => void): void {
    this.fault = listener;
  }
}

class HostSpeechRecognizer implements OsSpeechRecognizerPort {
  running = false;

  start(): void {
    this.running = true;
  }

  stop(): void {
    this.running = false;
  }

  transcribe(): readonly HypothesisToken[] {
    return [];
  }
}

class DaemonComposerSink implements SingleComposerViewPort {
  readonly targetKey = "single-composer";
  confirmed = "";
  tentative = "";
  cursor = 0;
  hint: string | null = null;
  status: string | null = null;
  submitCount = 0;
  lastSubmitted: string | null = null;

  applyDictationDraft(draft: DictationDraftUpdate): void {
    this.confirmed = draft.confirmed;
    this.tentative = draft.tentative;
    this.cursor = draft.cursor;
    this.hint = draft.hint;
    this.status = draft.status;
  }

  submitExplicit(text: string): void {
    this.submitCount += 1;
    this.lastSubmitted = text;
  }

  snapshot(): ComposerDraftSnapshot {
    return {
      targetKey: this.targetKey,
      confirmed: this.confirmed,
      tentative: this.tentative,
      cursor: this.cursor,
      hint: this.hint,
      status: this.status,
      submitCount: this.submitCount,
      lastSubmitted: this.lastSubmitted,
    };
  }
}

function roleColumn(bucket: string): number {
  if (bucket === "feature") return 0;
  if (bucket === "module" || bucket === "component" || bucket === "stack" || bucket === "topology") return 1;
  if (bucket === "entity") return 2;
  if (bucket === "contract" || bucket === "seam" || bucket === "auth" || bucket === "event") return 3;
  if (bucket === "rule" || bucket === "convention") return 4;
  return 5;
}

function toCanvasTabKind(kind: string): NodeDraft["kind"] {
  if (
    kind === "decision" ||
    kind === "spec_item" ||
    kind === "edge_case" ||
    kind === "rule" ||
    kind === "journey" ||
    kind === "contract" ||
    kind === "arch_node" ||
    kind === "research_fact" ||
    kind === "plan" ||
    kind === "feature" ||
    kind === "task" ||
    kind === "check" ||
    kind === "waiver" ||
    kind === "ccr" ||
    kind === "source" ||
    kind === "asset" ||
    kind === "comment"
  ) {
    return kind;
  }
  return "arch_node";
}

function stripRelationFields(fields: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (key === "depends_on" || key === "implements" || key === "verifies" || key === "consumes") {
      continue;
    }
    next[key] = value;
  }
  return next;
}

function requiredArchitectureRevision(params: Record<string, unknown>): PublishArchitectureRevisionInput {
  const revisionId = typeof params.revisionId === "string" ? params.revisionId.trim() : "";
  if (revisionId.length === 0) {
    throw new CanvasLayoutInputError("revisionId is required");
  }
  const rawNodes = Array.isArray(params.nodes) ? params.nodes : [];
  const rawEdges = Array.isArray(params.edges) ? params.edges : [];
  const nodes: ArchitectureCanvasNodeInput[] = rawNodes.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
    const rec = entry as Record<string, unknown>;
    if (typeof rec.id !== "string" || typeof rec.kind !== "string" || typeof rec.title !== "string") return [];
    return [
      {
        id: rec.id,
        kind: rec.kind,
        title: rec.title,
        ...(typeof rec.text === "string" ? { text: rec.text } : {}),
        ...(rec.status === "draft" || rec.status === "active" || rec.status === "retired" || rec.status === "superseded"
          ? { status: rec.status }
          : {}),
        ...(typeof rec.fields === "object" && rec.fields !== null && !Array.isArray(rec.fields)
          ? { fields: rec.fields as Record<string, unknown> }
          : {}),
        ...(typeof rec.knowledgeGraphNodeId === "string" ? { knowledgeGraphNodeId: rec.knowledgeGraphNodeId } : {}),
        ...(typeof rec.viewLevel === "number" ? { viewLevel: viewLevelOf(rec.viewLevel) } : {}),
        ...(typeof rec.x === "number" ? { x: rec.x } : {}),
        ...(typeof rec.y === "number" ? { y: rec.y } : {}),
      },
    ];
  });
  const edges: ArchitectureCanvasEdgeInput[] = rawEdges.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
    const rec = entry as Record<string, unknown>;
    if (typeof rec.src !== "string" || typeof rec.type !== "string" || typeof rec.dst !== "string") return [];
    return [{ src: rec.src, type: rec.type, dst: rec.dst }];
  });
  return {
    revisionId,
    ...(typeof params.projectId === "string" ? { projectId: params.projectId } : {}),
    ...(typeof params.viewLevel === "number" ? { viewLevel: viewLevelOf(params.viewLevel) } : {}),
    nodes,
    edges,
  };
}
