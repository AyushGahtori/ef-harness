import { createHash } from "node:crypto";
import { canonicalJson } from "./normalize.js";
import type {
  BuiltContext,
  ContextBuildInput,
  ContextBuilderPort,
  ContextBuildResult,
  ContextNote,
  HistoryView,
} from "./ports.js";
import { emptyWorkingMemory, type ProviderItem, type TaskPacketView } from "./types.js";

// Everything in a request is either pinned or appended: request N+1 is request N plus new segments at the end. A
// provider's prompt cache reuses a request up to its first changed character, so nothing already sent may change
// except at a deliberate epoch (see `runEpoch`) or a restart of the conversation.
const ZONES = ["kernel", "must", "should", "history", "working_memory"] as const;
const NUDGE_EVERY_STEPS = 5;
const REMINDER_EVERY_STEPS = 20;

/**
 * Kept so existing callers still compile. A worker body is append-only now, so none of it is volatile and there is
 * nothing to split off: this always returns null, and callers mark the whole text.
 */
export function cacheSegments(_body: string): { readonly stable: readonly string[]; readonly volatile: string } | null {
  return null;
}

export interface HybridMaskingPolicy {
  /** Most recent steps kept verbatim when an epoch masks (`10`). */
  readonly keepRecentObs: number;
  /** Only results longer than this are masked (`240`), so short results stay verbatim. */
  readonly minSummaryCharsToMask: number;
  /** An epoch runs once the estimated prompt is over this share of the window (`0.55`) ... */
  readonly pressureRatio: number;
  /** ... or over this many tokens, whichever is smaller (`160_000`). */
  readonly pressureCapTokens: number;
  /** Over this share of the window an epoch may run before `minStepsBetweenEpochs` has passed (`0.85`). */
  readonly forceRatio: number;
  /** Steps that must pass between two epochs (`10`). */
  readonly minStepsBetweenEpochs: number;
}

export const DEFAULT_HYBRID_MASKING_POLICY: HybridMaskingPolicy = {
  keepRecentObs: 10,
  minSummaryCharsToMask: 240,
  pressureRatio: 0.55,
  pressureCapTokens: 160_000,
  forceRatio: 0.85,
  minStepsBetweenEpochs: 10,
};

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

interface EpochMark {
  readonly step: number;
  readonly cutoff: number;
}

/** What the builder has logged for one attempt's conversation. Notes are never rewritten, only dropped at an epoch. */
interface AttemptLog {
  notes: ContextNote[];
  restarted: boolean;
  lastMemoryJson: string | null;
  seenSteers: Set<string>;
  lastNudgeStep: number | null;
  lastReminderAfter: number | null;
  lastWipDiff: string | null;
  epochs: EpochMark[];
  /** Steps numbered at or below this are masked. Only ever raised, and only at an epoch. */
  cutoff: number;
  tightened: boolean;
}

function emptyLog(): AttemptLog {
  return {
    notes: [],
    restarted: false,
    lastMemoryJson: null,
    seenSteers: new Set<string>(),
    lastNudgeStep: null,
    lastReminderAfter: null,
    lastWipDiff: null,
    epochs: [],
    cutoff: 0,
    tightened: false,
  };
}

function renderPinned(input: ContextBuildInput, tightened: boolean): string {
  const packet: TaskPacketView = input.packet;
  const kernel = `[zone:kernel]\n${packet.kernelRules}\nrole: leaf-worker`;
  const must = `[zone:must]\nbrief ${String(input.briefVersion)}\n${packet.goal}\n${packet.must.join("\n")}`;
  // Context overflow drops the soft part once, at an epoch; it stays dropped after that.
  const should = `[zone:should]\n${tightened ? "" : packet.should.join("\n")}`;
  return [
    kernel,
    must,
    should,
    `checks ${packet.checks.join(",")}`,
    `write scope ${packet.writeScope.join(",")}`,
  ].join("\n");
}

function reminderText(packet: TaskPacketView): string {
  return [
    `reminder: MUST ${packet.must.join(" | ")}`,
    `checks ${packet.checks.join(",")}`,
    `write scope ${packet.writeScope.join(",")}`,
  ].join("\n");
}

function stepSegment(row: HistoryView, cutoff: number, policy: HybridMaskingPolicy): string {
  const raw = row.resultSummary ?? "";
  const summary =
    row.step <= cutoff && raw.length > policy.minSummaryCharsToMask
      ? `[masked output: ${String(raw.length)} chars]`
      : raw;
  return `step ${String(row.step)} tool=${row.toolCall ?? "(none)"} result=${summary}`;
}

interface Assembled {
  readonly segments: string[];
  readonly segmentItems: ProviderItem[][];
}

/**
 * Lays out the pinned part, then each history step, with every note placed after the last step at or before its
 * `afterStep`. Notes are in log order, which is also `afterStep` order, so a note keeps its place as steps are added.
 */
function assemble(
  pinned: string,
  notes: readonly ContextNote[],
  history: readonly HistoryView[],
  cutoff: number,
  policy: HybridMaskingPolicy,
): Assembled {
  const segments: string[] = [pinned];
  const segmentItems: ProviderItem[][] = [[]];
  let next = 0;
  const emitNotesBefore = (step: number): void => {
    while (next < notes.length) {
      const note = notes[next];
      if (note === undefined || note.afterStep >= step) break;
      segments.push(note.text);
      segmentItems.push([]);
      next += 1;
    }
  };
  for (const row of history) {
    emitNotesBefore(row.step);
    segments.push(stepSegment(row, cutoff, policy));
    segmentItems.push([...row.items]);
  }
  emitNotesBefore(Number.POSITIVE_INFINITY);
  return { segments, segmentItems };
}

/**
 * Worker context builder. Each attempt's conversation is a list of segments that only grows: the pinned part, one
 * segment per recorded step, and notes (memory, steers, nudges, reminders, the WIP diff after a restart) logged once
 * when they change. Building again for the same state returns the same segments, so a retry keeps its digest.
 *
 * The log lives in this instance. After a process restart the first request is built from what is known, which
 * costs one cold call.
 */
export class LocalSixZoneContextBuilder implements ContextBuilderPort {
  private readonly attempts = new Map<string, AttemptLog>();

  constructor(private readonly masking: HybridMaskingPolicy = DEFAULT_HYBRID_MASKING_POLICY) {}

  buildRequest(input: ContextBuildInput): ContextBuildResult {
    const log = this.logFor(input.attemptId);
    const history = [...input.history].sort((a, b) => a.step - b.step);
    const completed = input.step - 1;
    if (input.restarted && !log.restarted) restartConversation(log);
    if (input.restarted) logWipDiff(log, input, completed);
    logMemory(log, input, completed);
    logSteer(log, input, completed);
    logNudge(log, input);
    logReminder(log, input, completed);

    const window = input.profile.contextWindow;
    const lastEpoch = log.epochs[log.epochs.length - 1];
    // A pressure epoch is decided once per step: a retry of the same step finds it already made. A context overflow
    // is not a pressure epoch, and a retry after one still gets its tightening even if the step had an epoch.
    const forced = input.contextOverflow && !log.tightened;
    const sameStepEpoch = lastEpoch?.step === input.step;
    if (forced) {
      this.runEpoch(log, input, true);
    } else if (!sameStepEpoch) {
      const before = assemble(renderPinned(input, log.tightened), log.notes, history, log.cutoff, this.masking);
      const beforeTokens = estimateTokens(before.segments.join("\n"));
      const threshold = Math.min(this.masking.pressureRatio * window, this.masking.pressureCapTokens);
      const gapPassed =
        lastEpoch === undefined ||
        input.step - lastEpoch.step >= this.masking.minStepsBetweenEpochs ||
        beforeTokens > this.masking.forceRatio * window;
      if (beforeTokens > threshold && gapPassed) this.runEpoch(log, input, false);
    }

    const pinned = renderPinned(input, log.tightened);
    const pinnedTokens = estimateTokens(pinned);
    if (pinnedTokens > window) {
      return { status: "task_too_large_for_model", mustTokens: pinnedTokens, windowTokens: window };
    }
    const assembled = assemble(pinned, log.notes, history, log.cutoff, this.masking);
    const body = assembled.segments.join("\n");
    if (input.contextOverflow && estimateTokens(body) > window) {
      return { status: "park_after_context_overflow", mustTokens: pinnedTokens, windowTokens: window };
    }
    const built: BuiltContext = {
      status: "ok",
      requestDigest: createHash("sha256").update(body).digest("hex"),
      body,
      segments: assembled.segments,
      segmentItems: assembled.segmentItems,
      zones: ZONES,
      rebuiltFromContradiction: input.contradiction,
      briefVersion: input.briefVersion,
      replayItems: input.contradiction ? [] : history.flatMap((step) => [...step.items]),
      store: false,
      tightened: log.tightened,
    };
    return built;
  }

  private logFor(attemptId: string): AttemptLog {
    const existing = this.attempts.get(attemptId);
    if (existing) return existing;
    const created = emptyLog();
    this.attempts.set(attemptId, created);
    return created;
  }

  /**
   * One deliberate break in the prompt: results older than the last `keepRecentObs` steps are masked, and notes are
   * dropped except the newest memory and WIP diff, the restart header, and a steer still waiting for an answer.
   */
  private runEpoch(log: AttemptLog, input: ContextBuildInput, forced: boolean): void {
    log.cutoff = Math.max(log.cutoff, input.step - 1 - this.masking.keepRecentObs);
    if (forced) log.tightened = true;
    const last = log.epochs[log.epochs.length - 1];
    if (last?.step !== input.step) log.epochs.push({ step: input.step, cutoff: log.cutoff });
    const newestMemory = lastIndexWhere(log.notes, (note) => note.kind === "memory");
    const newestWip = lastIndexWhere(log.notes, (note) => note.kind === "wip");
    log.notes = log.notes.filter((note, index) => {
      if (note.kind === "restart") return true;
      if (note.kind === "memory") return index === newestMemory;
      if (note.kind === "wip") return index === newestWip;
      if (note.kind === "steer") return input.steer !== null && note.key === input.steer.id;
      return false;
    });
  }
}

function restartConversation(log: AttemptLog): void {
  // A brief contradiction starts a new conversation: nothing logged for the old one carries over.
  const fresh = emptyLog();
  Object.assign(log, fresh, { restarted: true });
  log.notes.push({
    afterStep: 0,
    kind: "restart",
    text: "[zone:history]\nFresh conversation after a contradictory brief change.",
  });
}

function logWipDiff(log: AttemptLog, input: ContextBuildInput, completed: number): void {
  const diff = input.wipDiff ?? "";
  if (log.lastWipDiff !== null && diff === log.lastWipDiff) return;
  log.lastWipDiff = diff;
  log.notes.push({
    afterStep: completed,
    kind: "wip",
    text: `WIP diff from ${input.wipRef ?? "(none)"}:\n${diff.length > 0 ? diff : "(empty)"}`,
  });
}

function logMemory(log: AttemptLog, input: ContextBuildInput, completed: number): void {
  const json = canonicalJson(input.workingMemory);
  if (json === canonicalJson(emptyWorkingMemory()) || json === log.lastMemoryJson) return;
  log.lastMemoryJson = json;
  log.notes.push({ afterStep: completed, kind: "memory", text: `[zone:working_memory]\n${json}` });
}

function logSteer(log: AttemptLog, input: ContextBuildInput, completed: number): void {
  const steer = input.steer;
  if (steer === null || log.seenSteers.has(steer.id)) return;
  log.seenSteers.add(steer.id);
  log.notes.push({ afterStep: completed, kind: "steer", text: `steer: ${steer.notice}`, key: steer.id });
}

function logNudge(log: AttemptLog, input: ContextBuildInput): void {
  if (input.budgetNudge === null) return;
  if (log.lastNudgeStep !== null && input.step - log.lastNudgeStep < NUDGE_EVERY_STEPS) return;
  log.lastNudgeStep = input.step;
  log.notes.push({ afterStep: input.step - 1, kind: "nudge", text: input.budgetNudge });
}

function logReminder(log: AttemptLog, input: ContextBuildInput, completed: number): void {
  if (completed <= 0 || completed % REMINDER_EVERY_STEPS !== 0 || log.lastReminderAfter === completed) return;
  log.lastReminderAfter = completed;
  log.notes.push({ afterStep: completed, kind: "reminder", text: reminderText(input.packet) });
}

function lastIndexWhere<T>(items: readonly T[], predicate: (item: T) => boolean): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item !== undefined && predicate(item)) return index;
  }
  return -1;
}
