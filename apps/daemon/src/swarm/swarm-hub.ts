import { bindSwarmEvents, type ProjectStateDb } from "@ef-harness/db";
import type { SwarmEventEnvelope } from "@ef-harness/shared-contracts";
import type { ActionThrottleTimers } from "./action-throttle.js";
import {
  mapBusItem,
  mapKnowledgeDeliver,
  mapKnowledgeRequest,
  mapToolCall,
  type BusItem,
  type KnowledgeDeliverSignal,
  type KnowledgeRequestSignal,
  type MapContext,
  type SwarmSignal,
  type ToolCallSignal,
} from "./bus-mapper.js";
import { swarmSnapshotFile } from "./swarm-snapshot.js";
import { SwarmEventEmitter, type SwarmLogLevel } from "./swarm-event-emitter.js";
import { initialSwarmRunState } from "./swarm-state.js";

/**
 * The project whose state database the daemon currently writes to.
 *
 * `readOnly` is true for a project opened read-only. Such a project's swarm events are not written to its
 * state database and are not published: the live stream's envelope needs a persisted seq for `swarm.events.since`
 * to page from, and an ephemeral seq would reset on restart and disagree with the log. The skip is logged once.
 */
export interface SwarmProjectRef {
  readonly projectId: string;
  readonly stateDb: ProjectStateDb;
  readonly readOnly: boolean;
  /** Project name, the goal fallback when there is no discovery purpose yet. */
  readonly projectName: string;
  /** The real goal (discovery purpose answer) for `swarm.started`, when one is settled. */
  readonly purpose?: () => string | null;
  /** Size in bytes of a persisted artifact (`artifact.file_created` payload), or null when it cannot be read. */
  readonly measureArtifact?: (payload: Record<string, unknown>) => number | null;
}

export interface SwarmHubOptions {
  readonly resolveProject: () => SwarmProjectRef | null;
  /** Publishes a persisted event on the daemon's existing live stream (`events.batch`). */
  readonly publish: (type: "swarm.event", payload: Record<string, unknown>) => void;
  readonly log?: (level: SwarmLogLevel, message: string, fields?: Record<string, unknown>) => void;
  readonly now?: () => number;
  readonly actionIntervalMs?: number;
  readonly timers?: ActionThrottleTimers;
  /** The state database of any other open project, so its history can be read while it is not in front. */
  readonly openStateDb?: (projectId: string) => ProjectStateDb | null;
}

interface ProjectRuntime {
  readonly projectId: string;
  readonly stateDb: ProjectStateDb;
  readonly readOnly: boolean;
  readonly emitter: SwarmEventEmitter;
}

/**
 * Entry point for the daemon. It maps real bus events, builder tool calls and knowledge-base calls into the
 * Reef log, and answers `swarm.events.since`. One emitter and one run state per project; each project's state
 * is rebuilt from its own `swarm_events` table the first time the hub sees it. Nothing here throws into the
 * pipeline.
 */
export class SwarmHub {
  private readonly runtimes = new Map<string, ProjectRuntime>();
  private readonly now: () => number;
  private readonly log: (level: SwarmLogLevel, message: string, fields?: Record<string, unknown>) => void;

  constructor(private readonly options: SwarmHubOptions) {
    this.now = options.now ?? (() => Date.now());
    this.log = options.log ?? (() => undefined);
  }

  /** Called from the daemon's `publishBusEvents` for every bus batch. */
  observeBus(items: readonly BusItem[]): void {
    this.observe("bus", (ref, runtime) => {
      for (const item of items) {
        if (item.type === "swarm.event") continue;
        this.apply(runtime, this.safeMap(() => mapBusItem(item, this.mapContext(ref)), item.type));
      }
    });
  }

  /** Called from the native worker driver for every tool call a builder makes. */
  observeToolCall(call: ToolCallSignal): void {
    this.observe("tool_call", (ref, runtime) => {
      this.apply(runtime, this.safeMap(() => mapToolCall(call, this.mapContext(ref)), "tool_call"));
    });
  }

  /** A builder started a knowledge-base call (`kb.*`). */
  observeKnowledgeRequest(signal: KnowledgeRequestSignal): void {
    this.observe("knowledge_request", (ref, runtime) => {
      this.apply(runtime, this.safeMap(() => mapKnowledgeRequest(signal, this.mapContext(ref)), "knowledge_request"));
    });
  }

  /** The knowledge-base call ended. Called exactly once per request, with no items when it failed. */
  observeKnowledgeDeliver(signal: KnowledgeDeliverSignal): void {
    this.observe("knowledge_deliver", (ref, runtime) => {
      this.apply(runtime, this.safeMap(() => mapKnowledgeDeliver(signal, this.mapContext(ref)), "knowledge_deliver"));
    });
  }

  /** Project lookup for `swarm.events.since`: the project in front, else any other open one. */
  rpcContext(): { readonly resolveStateDb: (projectId: string) => ProjectStateDb | null } {
    return {
      resolveStateDb: (projectId) => {
        const ref = this.options.resolveProject();
        if (ref !== null && ref.projectId === projectId) return ref.stateDb;
        return this.options.openStateDb?.(projectId) ?? null;
      },
    };
  }

  /** Emits every pending throttled action now, e.g. before a shutdown. */
  flushPending(): void {
    for (const runtime of this.runtimes.values()) runtime.emitter.flushAll();
  }

  dispose(): void {
    for (const runtime of this.runtimes.values()) runtime.emitter.dispose();
    this.runtimes.clear();
  }

  /** The emitter for a project, for the simulator and tests. Creates and rehydrates it if needed. */
  emitterFor(ref: SwarmProjectRef): SwarmEventEmitter {
    return this.runtimeFor(ref).emitter;
  }

  /** Runs one observation against the active project. Observation never throws into the caller. */
  private observe(source: string, run: (ref: SwarmProjectRef, runtime: ProjectRuntime) => void): void {
    try {
      const ref = this.options.resolveProject();
      if (ref === null) return;
      run(ref, this.runtimeFor(ref));
    } catch (error) {
      this.log("warn", "swarm.observe_failed", { source, message: messageOf(error) });
    }
  }

  private runtimeFor(ref: SwarmProjectRef): ProjectRuntime {
    const existing = this.runtimes.get(ref.projectId);
    if (existing && existing.stateDb === ref.stateDb && existing.readOnly === ref.readOnly) return existing;
    existing?.emitter.dispose();
    const emitter = new SwarmEventEmitter({
      projectId: ref.projectId,
      repo: bindSwarmEvents(ref.stateDb),
      state: initialSwarmRunState(),
      now: this.now,
      readOnly: ref.readOnly,
      snapshots: swarmSnapshotFile(ref.stateDb.databasePath, ref.readOnly),
      onPersisted: (envelope) => this.publish(envelope),
      log: this.log,
      ...(this.options.actionIntervalMs !== undefined ? { actionIntervalMs: this.options.actionIntervalMs } : {}),
      ...(this.options.timers ? { timers: this.options.timers } : {}),
    });
    try {
      const replay = emitter.rehydrate();
      this.log("info", "swarm.rehydrated", { projectId: ref.projectId, ...replay });
    } catch (error) {
      this.log("warn", "swarm.rehydrate_failed", { projectId: ref.projectId, message: messageOf(error) });
    }
    const runtime: ProjectRuntime = {
      projectId: ref.projectId,
      stateDb: ref.stateDb,
      readOnly: ref.readOnly,
      emitter,
    };
    this.runtimes.set(ref.projectId, runtime);
    return runtime;
  }

  private mapContext(ref: SwarmProjectRef): MapContext {
    return {
      now: this.now,
      state: this.runtimeFor(ref).emitter.state,
      goal: () => {
        const purpose = ref.purpose?.() ?? null;
        const name = ref.projectName.trim();
        if (purpose && purpose.trim().length > 0) {
          const text = purpose.trim();
          return { title: text.length > 120 ? `${text.slice(0, 117)}...` : text, summary: text };
        }
        return { title: name.length > 0 ? name : "Project", summary: "" };
      },
      artifactTokens: (payload) => {
        const bytes = ref.measureArtifact?.(payload) ?? null;
        return bytes === null ? null : Math.ceil(bytes / 4);
      },
    };
  }

  private safeMap(map: () => SwarmSignal[], source: string): SwarmSignal[] {
    try {
      return map();
    } catch (error) {
      this.log("warn", "swarm.map_failed", { source, message: messageOf(error) });
      return [];
    }
  }

  private apply(runtime: ProjectRuntime, signals: readonly SwarmSignal[]): void {
    for (const signal of signals) {
      if (signal.kind === "event") runtime.emitter.emit(signal.event);
      else runtime.emitter.emitAction(signal.workerId, signal.verb, signal.object, signal.at);
    }
  }

  private publish(envelope: SwarmEventEnvelope): void {
    this.options.publish("swarm.event", {
      projectId: envelope.projectId,
      seq: envelope.seq,
      event: envelope.event,
    });
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
