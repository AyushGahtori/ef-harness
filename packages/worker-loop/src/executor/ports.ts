import type {
  AttemptRecord,
  CheckpointRow,
  CheckObservation,
  CrashPoint,
  CrashSite,
  ModelProfileView,
  PendingEffect,
  ProviderItem,
  TaskPacketView,
  ToolBody,
  ToolCall,
  TurnLogRow,
  WorkingMemory,
} from "./types.js";

export interface AttemptCoordinator {
  getAttempt(id: string): AttemptRecord;
  turns(id: string): readonly TurnLogRow[];
  checkpoint(id: string): CheckpointRow | null;
  items(artifactId: string): readonly ProviderItem[] | null;
  transaction<T>(fn: () => T): T;
  updateAttempt(id: string, patch: Partial<AttemptRecord>): void;
  appendTurn(row: TurnLogRow): void;
  saveCheckpoint(row: CheckpointRow): void;
  putItems(artifactId: string, items: readonly ProviderItem[]): void;
}

export interface HistoryView {
  step: number;
  toolCall: string | null;
  resultSummary: string | null;
  items: readonly ProviderItem[];
}

export interface ContextBuildInput {
  /** The attempt whose conversation this request continues. The builder keeps its notes per attempt. */
  attemptId: string;
  packet: TaskPacketView;
  profile: ModelProfileView;
  workingMemory: WorkingMemory;
  history: readonly HistoryView[];
  step: number;
  briefVersion: number;
  /** True only on the first request of a conversation restarted after a brief contradiction (no steps yet). */
  contradiction: boolean;
  /** True once the attempt's conversation has been restarted after a brief contradiction, for good. */
  restarted: boolean;
  wipDiff: string | null;
  wipRef: string | null;
  /** An unacknowledged additive steer. Its notice is logged once per id. */
  steer: { readonly id: string; readonly notice: string } | null;
  /** The write-scope nudge for this step, or null. Its text names the step, so it is logged when it is due. */
  budgetNudge: string | null;
  contextOverflow: boolean;
}

/** A note the builder appends after a step, in the order it was logged. Its text is frozen when logged. */
export interface ContextNote {
  readonly afterStep: number;
  readonly kind: "restart" | "memory" | "steer" | "nudge" | "reminder" | "wip";
  readonly text: string;
  /** The steer id for a steer note, so a note for a pending steer survives an epoch. */
  readonly key?: string;
}

export interface BuiltContext {
  status: "ok";
  requestDigest: string;
  /** `segments.join("\n")`. Digests and readers of the whole prompt use this. */
  body: string;
  /**
   * The prompt as separate pieces, in order: segment 0 is the pinned part, then one per recorded step and the notes
   * logged after it. Each request extends the one before it by appending segments.
   */
  segments: readonly string[];
  /** Reasoning items that go directly before each segment (same index as `segments`). */
  segmentItems: readonly (readonly ProviderItem[])[];
  zones: readonly ["kernel", "must", "should", "history", "working_memory"];
  rebuiltFromContradiction: boolean;
  briefVersion: number;
  /** Every recorded step's reasoning items, as one list. The request carries them per segment instead. */
  replayItems: ProviderItem[];
  store: false;
  tightened: boolean;
}

export type ContextBuildResult =
  | BuiltContext
  | { status: "task_too_large_for_model"; mustTokens: number; windowTokens: number }
  | { status: "park_after_context_overflow"; mustTokens: number; windowTokens: number };

export interface ContextBuilderPort {
  buildRequest(input: ContextBuildInput): ContextBuildResult;
}

export interface ModelTurnRequest {
  attemptId: string;
  step: number;
  store: false;
  model: string;
  requestDigest: string;
  body: string;
  segments: readonly string[];
  segmentItems: readonly (readonly ProviderItem[])[];
  replayItems: readonly ProviderItem[];
  tools: readonly string[];
  clientRequestId: string;
  idempotencyKey: string;
  briefVersion: number;
  rebuiltFromContradiction: boolean;
  zones: BuiltContext["zones"];
}

export interface ModelInvokeOptions {
  signal: AbortSignal;
  stallTimeoutMs: number;
}

export type LoopStreamEvent =
  | { type: "text_delta"; text: string }
  | { type: "reasoning_delta"; text: string }
  | { type: "heartbeat" }
  | { type: "reasoning_item"; encryptedContent: string; canonicalJson: string }
  | { type: "tool_call"; callId: string; name: string; arguments: Record<string, unknown>; rawArguments: string }
  | { type: "malformed_tool_args"; callId: string; name: string; rawArguments: string; error: string }
  | { type: "usage"; inputTokens: number; outputTokens: number }
  | { type: "stop"; stopReason: "end_turn" | "tool_use" | "output_budget_cutoff" }
  | { type: "error"; error: unknown };

export interface ModelStreamPort {
  stream(request: ModelTurnRequest, options: ModelInvokeOptions): AsyncIterable<LoopStreamEvent>;
}

export interface BudgetLedgerPort {
  reserveAcrossScopes(input: {
    attemptId: string;
    amountUnits: number;
    purpose: "model_call";
  }): Promise<
    { ok: true; reservationId: string } | { ok: false; blockingScopes: string[] }
  >;
  settleReservation(
    reservationId: string,
    actualUnits: number,
  ): Promise<{ spentUnits: number; overrunUnits: number }>;
  releaseReservation(reservationId: string): Promise<void>;
  markReservationUnknown(reservationId: string): Promise<void>;
  reconcileUnknownReservation(
    reservationId: string,
  ): Promise<{ action: "settle" | "release"; actualUnits: number }>;
  listUnknownReservations(attemptId: string): Promise<readonly string[]>;
  getSpentUnits(attemptId: string): Promise<number>;
}

export interface CheckpointCommit {
  ref: string | null;
  wipRef: string | null;
  commitSha: string | null;
  treeSha: string;
  noChanges: boolean;
  reused: boolean;
  changedFiles: string[];
}

export interface CheckpointSnapshotPort {
  createCheckpointWipCommit(input: {
    attemptId: string;
    step: number;
    taskId: string;
    previousWipRef: string | null;
  }): Promise<CheckpointCommit>;
  resetWorktreeToRef(ref: string | null): Promise<{ treeSha: string }>;
  treeSha(): Promise<string>;
  diffFromRef(ref: string | null): Promise<string>;
  changedPathsSinceBase(): Promise<string[]>;
}

export interface EditFilesWritten {
  filesWritten: string[];
}

export interface EditToolDispatcherPort {
  availableTools(relativePath?: string): readonly string[];
  applyPatch(patchText: string): Promise<EditFilesWritten>;
  strReplace(path: string, oldText: string, newText: string): Promise<EditFilesWritten>;
  searchReplace(input: string): Promise<EditFilesWritten>;
  writeNewFile(path: string, content: string): Promise<EditFilesWritten>;
  deleteFile?(path: string): Promise<EditFilesWritten>;
  renameFile?(from: string, to: string): Promise<EditFilesWritten>;
  replaceLines(
    path: string,
    start: number,
    end: number,
    text: string,
    rangeHash: string,
  ): Promise<EditFilesWritten>;
}

export interface WindowedFileReaderPort {
  readFile(path: string, range: { start: number; end: number } | null): Promise<ToolBody>;
  listFiles(glob: string): Promise<ToolBody>;
  grepFiles(pattern: string, glob: string | null): Promise<ToolBody>;
}

export interface HarnessRunPort {
  run(command: string): Promise<ToolBody>;
}

export interface ReadLogPort {
  readLog(artifactId: string, query: string | null): Promise<ToolBody>;
}

export interface KnowledgeToolPort {
  call(name: string, args: Record<string, unknown>): Promise<ToolBody>;
}

export interface NotesUpdatePort {
  apply(current: WorkingMemory, patch: Record<string, unknown>): WorkingMemory;
}

export interface AskOwnerPort {
  ask(question: string, criterionId: string | null): Promise<ToolBody>;
}

export interface RecordAssumptionPort {
  record(input: {
    topic: string;
    assumption: string;
    impact: string;
    kbQuery: string | null;
  }): Promise<ToolBody>;
}

export interface RequestDependencyPort {
  request(input: {
    packageName: string;
    version: string | null;
    reason: string;
    dev: boolean;
  }): Promise<ToolBody>;
}

export interface FlagBlockedPort {
  flag(reason: string): Promise<ToolBody>;
}

export interface DisputeTestPort {
  dispute(checkId: string, counterexample: string): Promise<ToolBody>;
}

export interface SubmitCandidatePort {
  submit(input: { commitSha: string | null; changedPaths: readonly string[] }): Promise<ToolBody>;
}

export interface FormatterPort {
  format(paths: readonly string[]): Promise<readonly string[]>;
}

export interface PacingPort {
  /** Returns false when the wait is too long or has gone on too often: the attempt parks. */
  waitForRateLimit(retryAfterMs: number): Promise<boolean | void>;
}

export interface ClockPort {
  now(): number;
}

export interface CrashInjectorPort {
  shouldCrash(point: CrashPoint, site: CrashSite): boolean;
  onCrash?(point: CrashPoint, site: CrashSite): void;
}

export interface NativeWorkerLoopDependencies {
  coordinator: AttemptCoordinator;
  model: ModelStreamPort;
  context: ContextBuilderPort;
  budget: BudgetLedgerPort;
  snapshots: CheckpointSnapshotPort;
  reader: WindowedFileReaderPort;
  edits: EditToolDispatcherPort;
  runner: HarnessRunPort;
  readLog: ReadLogPort;
  kb: KnowledgeToolPort;
  notes: NotesUpdatePort;
  askOwner: AskOwnerPort;
  recordAssumption?: RecordAssumptionPort;
  requestDependency?: RequestDependencyPort;
  flagBlocked: FlagBlockedPort;
  disputeTest: DisputeTestPort;
  submit: SubmitCandidatePort;
  formatter: FormatterPort;
  pacing: PacingPort;
  clock: ClockPort;
  crash?: CrashInjectorPort;
}

export interface CollectedTurn {
  items: ProviderItem[];
  toolCalls: ToolCall[];
  text: string;
  tokensIn: number;
  tokensOut: number;
  stopReason: "end_turn" | "tool_use" | "output_budget_cutoff";
}

export type { CheckObservation, PendingEffect };
