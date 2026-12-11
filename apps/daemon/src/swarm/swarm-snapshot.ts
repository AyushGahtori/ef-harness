import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ContextItemSummary, ContextReadiness, PipelinePhase, ThreadInfo } from "@ef-harness/shared-contracts";
import type { OpenContextRequest, SwarmRunState, SwarmWorkerState } from "./swarm-state.js";

/** Bump when the shape below changes: an older file is then ignored and the log is replayed in full. */
export const SWARM_SNAPSHOT_VERSION = 1;

/** A new snapshot is written after this many persisted events (and on a clean shutdown). */
export const SWARM_SNAPSHOT_EVERY = 500;

interface SerializedSwarmState {
  readonly started: boolean;
  readonly workers: readonly (readonly [string, SwarmWorkerState])[];
  readonly threads: readonly (readonly [string, ThreadInfo])[];
  readonly phasesCompleted: readonly PipelinePhase[];
  readonly contextItems: readonly (readonly [string, ContextItemSummary])[];
  readonly questionIds: readonly string[];
  readonly assignedTaskIds: readonly string[];
  readonly completedTaskIds: readonly string[];
  readonly openRequests: readonly (readonly [string, OpenContextRequest])[];
  readonly boardPosts: number;
  readonly budget: SwarmRunState["budget"];
  readonly readiness: ContextReadiness | null;
}

/**
 * The reduced run state as of event `seq`. `anchor` is a hash of that event's stored payload: a snapshot whose
 * anchor no longer matches the log (the database was replaced or restored) is never trusted.
 * `observedTokens` is left out on purpose: replay never rebuilt it either (it is the live mapper's own counter).
 */
export interface SwarmSnapshot {
  readonly version: number;
  readonly projectId: string;
  readonly seq: number;
  readonly anchor: string;
  readonly state: SerializedSwarmState;
}

export function anchorOf(payloadJson: string): string {
  return createHash("sha1").update(payloadJson).digest("hex");
}

export function snapshotOf(projectId: string, seq: number, payloadJson: string, state: SwarmRunState): SwarmSnapshot {
  return {
    version: SWARM_SNAPSHOT_VERSION,
    projectId,
    seq,
    anchor: anchorOf(payloadJson),
    state: {
      started: state.started,
      workers: [...state.workers],
      threads: [...state.threads],
      phasesCompleted: [...state.phasesCompleted],
      contextItems: [...state.contextItems],
      questionIds: [...state.questionIds],
      assignedTaskIds: [...state.assignedTaskIds],
      completedTaskIds: [...state.completedTaskIds],
      openRequests: [...state.openRequests],
      boardPosts: state.boardPosts,
      budget: state.budget,
      readiness: state.readiness,
    },
  };
}

function isPair(value: unknown): value is readonly [string, unknown] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === "string";
}

/**
 * Checks a parsed file and returns it as a snapshot, or the reason it cannot be used. Nothing is trusted:
 * a wrong version, project, or shape means "replay the log instead", never an exception.
 */
export function readSnapshot(raw: unknown, projectId: string): SwarmSnapshot | string {
  if (typeof raw !== "object" || raw === null) return "not_an_object";
  const body = raw as Partial<SwarmSnapshot>;
  if (body.version !== SWARM_SNAPSHOT_VERSION) return "version";
  if (body.projectId !== projectId) return "project";
  if (!Number.isSafeInteger(body.seq) || (body.seq as number) < 1) return "seq";
  if (typeof body.anchor !== "string" || typeof body.state !== "object" || body.state === null) return "shape";
  const state = body.state as Partial<Record<keyof SerializedSwarmState, unknown>>;
  const lists = ["workers", "threads", "contextItems", "openRequests"] as const;
  for (const key of lists) if (!Array.isArray(state[key]) || !(state[key] as unknown[]).every(isPair)) return `shape:${key}`;
  const plain = ["phasesCompleted", "questionIds", "assignedTaskIds", "completedTaskIds"] as const;
  for (const key of plain) if (!Array.isArray(state[key])) return `shape:${key}`;
  if (typeof state.started !== "boolean" || typeof state.boardPosts !== "number") return "shape:scalars";
  return body as SwarmSnapshot;
}

/** Puts a checked snapshot's state into `target` (its maps and sets are read-only properties, so they are refilled). */
export function restoreSnapshot(target: SwarmRunState, snapshot: SwarmSnapshot): void {
  const s = snapshot.state;
  target.started = s.started;
  target.workers.clear();
  for (const [id, worker] of s.workers) target.workers.set(id, worker);
  target.threads.clear();
  for (const [id, thread] of s.threads) target.threads.set(id, thread);
  target.phasesCompleted.clear();
  for (const phase of s.phasesCompleted) target.phasesCompleted.add(phase);
  target.contextItems.clear();
  for (const [id, item] of s.contextItems) target.contextItems.set(id, item);
  target.questionIds.clear();
  for (const id of s.questionIds) target.questionIds.add(id);
  target.assignedTaskIds.clear();
  for (const id of s.assignedTaskIds) target.assignedTaskIds.add(id);
  target.completedTaskIds.clear();
  for (const id of s.completedTaskIds) target.completedTaskIds.add(id);
  target.openRequests.clear();
  for (const [id, request] of s.openRequests) target.openRequests.set(id, request);
  target.boardPosts = s.boardPosts;
  target.budget = s.budget;
  target.readiness = s.readiness;
  target.observedTokens = 0;
}

/** Where a project's snapshot lives. A read-only project reads it but never writes. */
export interface SwarmSnapshotStore {
  load(): unknown;
  save(snapshot: SwarmSnapshot): void;
}

/** One JSON file beside the project's state database. Written to a temporary name and renamed, so a crash leaves the old file whole. */
export function swarmSnapshotFile(stateDbPath: string, readOnly: boolean): SwarmSnapshotStore {
  const file = path.join(path.dirname(stateDbPath), "swarm-snapshot.json");
  return {
    load(): unknown {
      try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        return null;
      }
    },
    save(snapshot: SwarmSnapshot): void {
      if (readOnly) return;
      const temporary = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(snapshot));
      fs.renameSync(temporary, file);
    },
  };
}
