import { createHash } from "node:crypto";
import { serializeForPrompt } from "./prompt-serialize.js";
import type { SnapshotDelta } from "./prompt-layout.js";

/**
 * Snapshot epochs (fusion plan section 16.3 B). A project snapshot changes whenever a decision
 * settles. Rewriting it in place breaks the cache for everything after the change (measured on
 * DeepSeek: 15% hits for a rewrite, 98% for the same change appended), so the snapshot is sent once
 * as an immutable baseline (T1) and every later change is appended as a small `<snapshot_delta>`
 * message (T2) at the point in the conversation where it happened.
 *
 * The baseline moves forward ("re-baselines") only when that costs nothing or pays for itself:
 *  - the provider cache has gone cold (more than its lifetime since the last call), so a miss costs
 *    the same as starting fresh;
 *  - a compaction boundary was marked with {@link ProjectSnapshotEpochs.compact};
 *  - the deltas grew past about 15% of the baseline (and an absolute floor, so a nearly empty
 *    baseline does not re-baseline on every answer and throw away a long warm history).
 */

export interface SnapshotInput {
  readonly revision: string;
  readonly body: unknown;
}

export type RebaselineReason = "first" | "cold" | "compaction" | "size";

export interface EpochResolution {
  /** The baseline to send as T1. Identical for every stream of the project until it re-baselines. */
  readonly snapshot: SnapshotInput;
  /** The changes since the baseline for this stream, oldest first, each placed where it happened. */
  readonly deltas: readonly SnapshotDelta[];
  readonly rebaselined: boolean;
  readonly reason?: RebaselineReason;
}

export interface EpochOptions {
  /** Re-baseline when this stream's deltas exceed this share of the baseline size. Default 0.15. */
  readonly maxDeltaRatio?: number;
  /** ...and are also at least this many characters. Default 6000 (about 1500 tokens). */
  readonly deltaFloorChars?: number;
}

interface StoredDelta {
  readonly revision: string;
  readonly text: string;
  readonly atHistoryIndex: number;
}

interface StreamState {
  lastRevision: string;
  lastBody: unknown;
  lastHistoryLength: number;
  deltas: StoredDelta[];
}

interface ProjectEpoch {
  baseline: SnapshotInput;
  baselineChars: number;
  lastCallAt: number;
  compactNext: boolean;
  streams: Map<string, StreamState>;
}

/** A short content hash of a snapshot body, used as its revision when a caller has no better id. */
export function snapshotRevisionOf(body: unknown): string {
  return createHash("sha256").update(serializeForPrompt(body)).digest("hex").slice(0, 12);
}

type JsonObject = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Array items are matched by `id` (or `criterion`) when every item has one, so a list diff stays small. */
function keyFieldOf(items: readonly unknown[]): "id" | "criterion" | undefined {
  for (const field of ["id", "criterion"] as const) {
    if (items.length > 0 && items.every((item) => isObject(item) && typeof item[field] === "string")) return field;
  }
  return undefined;
}

interface DeltaOp {
  readonly op: "add" | "replace" | "remove";
  readonly path: string;
  readonly value?: unknown;
}

const pointer = (base: string, key: string): string => `${base}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;

/** A deterministic structural diff: objects by key, keyed arrays by id, anything else replaced whole. */
export function diffSnapshots(before: unknown, after: unknown, path = ""): DeltaOp[] {
  if (serializeForPrompt(before) === serializeForPrompt(after)) return [];
  if (isObject(before) && isObject(after)) {
    const ops: DeltaOp[] = [];
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const key of keys) {
      const child = pointer(path, key);
      if (!(key in before)) ops.push({ op: "add", path: child, value: after[key] });
      else if (!(key in after)) ops.push({ op: "remove", path: child });
      else ops.push(...diffSnapshots(before[key], after[key], child));
    }
    return ops;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const field = keyFieldOf(before.length > 0 ? before : after);
    if (field !== undefined && keyFieldOf(after) === field && (before.length === 0 || keyFieldOf(before) === field)) {
      const byKey = (items: readonly unknown[]) => new Map(items.map((item) => [String((item as JsonObject)[field]), item]));
      const was = byKey(before);
      const now = byKey(after);
      const ops: DeltaOp[] = [];
      for (const key of [...new Set([...was.keys(), ...now.keys()])].sort()) {
        const child = `${path}/${field}=${key}`;
        if (!was.has(key)) ops.push({ op: "add", path: child, value: now.get(key) });
        else if (!now.has(key)) ops.push({ op: "remove", path: child });
        else ops.push(...diffSnapshots(was.get(key), now.get(key), child));
      }
      return ops;
    }
  }
  return [{ op: "replace", path: path === "" ? "/" : path, value: after }];
}

/** The appended message for one revision step. Same inputs always give the same bytes. */
export function renderSnapshotDelta(previousRevision: string, revision: string, ops: readonly DeltaOp[]): string {
  const lines = ops.map((op) => serializeForPrompt(op));
  return `<snapshot_delta revision="${revision}" previous="${previousRevision}">\n${lines.join("\n")}\n</snapshot_delta>`;
}

/**
 * Tracks one baseline per project and, for each conversation stream (discovery, chat, a reviewer),
 * the deltas since that baseline. State is in memory: after a restart the first call starts a new
 * baseline, which costs a cold cache at most once.
 */
export class ProjectSnapshotEpochs {
  private readonly projects = new Map<string, ProjectEpoch>();
  private readonly maxDeltaRatio: number;
  private readonly deltaFloorChars: number;

  constructor(options: EpochOptions = {}) {
    this.maxDeltaRatio = options.maxDeltaRatio ?? 0.15;
    this.deltaFloorChars = options.deltaFloorChars ?? 6_000;
  }

  /**
   * Resolves what to send for one call. `stream` names the conversation (its history is what
   * `historyLength` counts), `ttlMs` is the provider's cache lifetime for this call.
   */
  resolve(input: {
    readonly projectId: string;
    readonly stream: string;
    readonly current: SnapshotInput;
    readonly historyLength: number;
    readonly now: number;
    readonly ttlMs: number;
  }): EpochResolution {
    let project = this.projects.get(input.projectId);
    let reason: RebaselineReason | undefined;
    if (project === undefined) {
      project = this.start(input.current, input.now);
      this.projects.set(input.projectId, project);
      reason = "first";
    } else {
      const changed = project.baseline.revision !== input.current.revision || [...project.streams.values()].some((s) => s.deltas.length > 0);
      if (changed && project.compactNext) reason = "compaction";
      else if (changed && input.now - project.lastCallAt > input.ttlMs) reason = "cold";
      if (reason !== undefined) {
        project = this.start(input.current, input.now);
        this.projects.set(input.projectId, project);
      }
    }
    project.compactNext = false;

    let stream = project.streams.get(input.stream);
    if (stream === undefined || input.historyLength < stream.lastHistoryLength) {
      // A new stream, or one whose history was cut: its old delta positions no longer mean anything.
      stream = { lastRevision: project.baseline.revision, lastBody: project.baseline.body, lastHistoryLength: 0, deltas: [] };
      project.streams.set(input.stream, stream);
    }
    if (input.current.revision !== stream.lastRevision) {
      const ops = diffSnapshots(stream.lastBody, input.current.body);
      if (ops.length > 0) {
        stream.deltas.push({
          revision: input.current.revision,
          text: renderSnapshotDelta(stream.lastRevision, input.current.revision, ops),
          atHistoryIndex: input.historyLength,
        });
      }
      stream.lastRevision = input.current.revision;
      stream.lastBody = input.current.body;
    }

    const deltaChars = stream.deltas.reduce((sum, delta) => sum + delta.text.length, 0);
    if (reason === undefined && deltaChars > Math.max(project.baselineChars * this.maxDeltaRatio, this.deltaFloorChars)) {
      reason = "size";
      const restarted = this.start(input.current, input.now);
      this.projects.set(input.projectId, restarted);
      stream = restarted.streams.get(input.stream) ?? this.addStream(restarted, input.stream, input.historyLength);
      project = restarted;
    }
    stream.lastHistoryLength = input.historyLength;
    project.lastCallAt = input.now;

    return {
      snapshot: project.baseline,
      deltas: stream.deltas.map((delta) => ({ revision: delta.revision, text: delta.text, atHistoryIndex: delta.atHistoryIndex })),
      rebaselined: reason !== undefined,
      ...(reason !== undefined ? { reason } : {}),
    };
  }

  /** Marks a compaction boundary: the next call that sees changes folds them into a fresh baseline. */
  compact(projectId: string): void {
    const project = this.projects.get(projectId);
    if (project !== undefined) project.compactNext = true;
  }

  private start(baseline: SnapshotInput, now: number): ProjectEpoch {
    return {
      baseline,
      baselineChars: serializeForPrompt(baseline.body).length,
      lastCallAt: now,
      compactNext: false,
      streams: new Map(),
    };
  }

  private addStream(project: ProjectEpoch, name: string, historyLength: number): StreamState {
    const stream: StreamState = {
      lastRevision: project.baseline.revision,
      lastBody: project.baseline.body,
      lastHistoryLength: historyLength,
      deltas: [],
    };
    project.streams.set(name, stream);
    return stream;
  }
}
