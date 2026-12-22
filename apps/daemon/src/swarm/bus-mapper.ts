import type {
  ActionVerb,
  ContextItemSummary,
  ContextKind,
  ContextReadiness,
  PipelinePhase,
  SwarmEvent,
  ThreadInfo,
  ThreadStatus,
  WorkerRole,
  WorkerStatus,
} from "@ef-harness/shared-contracts";
import {
  builderWorkerId,
  EXPECTED_SPEC_ARCH_ARTIFACTS,
  handleFor,
  hueSlotFor,
  PHASE_LAST_STAGE,
  PHASE_ORDER,
  PHASE_TITLE,
  stageWorkerId,
  STAGE_PHASE,
  STAGE_ROLE,
  threadIdFor,
  toolCallToAction,
} from "./swarm-identity.js";
import { isLiveWorker, type SwarmRunState } from "./swarm-state.js";

/**
 * What the mapper asks the emitter to do. `event` goes straight to the log. `action` is a
 * `worker.action` that the emitter throttles per worker.
 */
export type SwarmSignal =
  | { readonly kind: "event"; readonly event: SwarmEvent }
  | { readonly kind: "action"; readonly workerId: string; readonly verb: ActionVerb; readonly object: string; readonly at: number };

/** One daemon bus event (`publishBusEvents` input). */
export interface BusItem {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

/** One worker tool call as the runtime adapter reports it (native worker driver). */
export interface ToolCallSignal {
  readonly taskId: string;
  readonly model: string;
  readonly name: string;
  readonly args: unknown;
}

/** A knowledge-base call a builder started. `requestId` is unique per call. */
export interface KnowledgeRequestSignal {
  readonly requestId: string;
  readonly taskId: string;
  readonly topic: string;
}

/** The end of a knowledge-base call: the node ids it returned, or none when it failed. */
export interface KnowledgeDeliverSignal {
  readonly requestId: string;
  readonly taskId: string;
  readonly itemIds: readonly string[];
  readonly kind: ContextKind;
}

export interface MapContext {
  readonly now: () => number;
  readonly state: SwarmRunState;
  /** The project's real goal for `swarm.started`: its purpose answer, else its name. Never a work item id. */
  readonly goal: () => { readonly title: string; readonly summary: string };
  /** Token estimate of a persisted artifact from its real size, or null when it cannot be measured. */
  readonly artifactTokens: (payload: Record<string, unknown>) => number | null;
}

/** Context kind for each artifact kind the live activity reports (LiveFileKind). Unlisted kinds are skipped. */
const ARTIFACT_CONTEXT_KIND: Readonly<Record<string, ContextKind>> = {
  spec: "spec",
  research: "discovery",
  architecture: "architecture",
  feature: "spec",
  task: "file",
  plan: "file",
  code: "code",
};

/**
 * Maps one real daemon bus event to Reef signals. Bus types we do not model produce no signal.
 * The mapper may update `state.observedTokens` (its own counter); everything else is derived from the payload.
 */
export function mapBusItem(item: BusItem, ctx: MapContext): SwarmSignal[] {
  const at = ctx.now();
  const payload = item.payload;
  switch (item.type) {
    case "pipeline.stage":
      return mapPipelineStage(payload, ctx, at);
    case "pipeline.failed": {
      const phase = stagePhase(str(payload, "stage"));
      if (!phase) return [];
      return [eventSignal({ t: "thread.upserted", at, thread: threadInfo(ctx.state, phase, "failed") })];
    }
    case "build.task_brief":
      return mapTaskBrief(payload, ctx, at);
    case "build.task_started":
      return mapTaskStarted(payload, ctx, at);
    case "build.task_held":
      return mapTaskHeld(payload, ctx, at);
    case "build.task_blocked":
      return mapTaskBlocked(payload, ctx, at);
    case "build.task_verified":
      return mapTaskVerified(payload, ctx, at);
    case "build.task_accepted":
      return mapTaskAccepted(payload, ctx, at);
    case "build.task_failed":
      return mapTaskFailed(payload, ctx, at);
    case "build.completed":
      return mapBuildCompleted(payload, ctx, at);
    case "build.paused":
    case "build.stopped":
      return removalSignals(ctx, at, "build:");
    case "model.thinking.started":
      return mapThinkingStarted(payload, ctx, at);
    case "model.thinking.completed":
      return mapThinkingCompleted(payload, ctx, at);
    case "spend.updated":
      return mapSpend(payload, ctx, at);
    case "artifact.file_created":
      return mapArtifactCreated(payload, ctx, at);
    case "discovery.card":
      return mapDiscoveryCard(payload, ctx, at);
    case "discovery.readiness":
      return mapDiscoveryReadiness(payload, ctx, at);
    case "discovery.answered":
      return mapDiscoveryAnswered(payload, ctx, at);
    default:
      return [];
  }
}

/** One worker tool call. A builder that has no live worker (no brief yet) produces no action. */
export function mapToolCall(call: ToolCallSignal, ctx: MapContext): SwarmSignal[] {
  const at = ctx.now();
  const workerId = builderWorkerId(call.taskId);
  const worker = ctx.state.workers.get(workerId);
  if (!worker || worker.removed) return [];
  const { verb, object } = toolCallToAction(call.name, call.args);
  return actionSignals(workerId, verb, object, at, worker.status);
}

/** A builder started a knowledge-base call. The request is the context it asked for. */
export function mapKnowledgeRequest(signal: KnowledgeRequestSignal, ctx: MapContext): SwarmSignal[] {
  const workerId = builderWorkerId(signal.taskId);
  if (!isLiveWorker(ctx.state, workerId)) return [];
  return [
    eventSignal({ t: "context.request", at: ctx.now(), id: workerId, topic: signal.topic, requestId: signal.requestId }),
  ];
}

/** The knowledge-base call ended. `itemIds` is empty when the call failed, so the request still closes. */
export function mapKnowledgeDeliver(signal: KnowledgeDeliverSignal, ctx: MapContext): SwarmSignal[] {
  const workerId = builderWorkerId(signal.taskId);
  if (!isLiveWorker(ctx.state, workerId)) return [];
  return [
    eventSignal({
      t: "context.deliver",
      at: ctx.now(),
      id: workerId,
      requestId: signal.requestId,
      itemIds: [...signal.itemIds],
      kind: signal.kind,
    }),
  ];
}

// ---------------------------------------------------------------------------------------------
// Pipeline stages -> phases
// ---------------------------------------------------------------------------------------------

function mapPipelineStage(payload: Record<string, unknown>, ctx: MapContext, at: number): SwarmSignal[] {
  const stage = str(payload, "stage");
  const status = str(payload, "status");
  const phase = stagePhase(stage);
  if (!phase) return [];
  const out: SwarmSignal[] = [];
  const state = ctx.state;
  if (!state.started) {
    out.push(
      eventSignal({
        t: "swarm.started",
        at,
        goal: ctx.goal(),
        phases: PHASE_ORDER.map((p) => ({ phase: p, title: PHASE_TITLE[p] })),
      }),
    );
  }
  if (status === "started") {
    // The pipeline is sequential. A phase that starts closes every earlier phase that was opened and not closed.
    for (const earlier of PHASE_ORDER.slice(0, PHASE_ORDER.indexOf(phase))) {
      if (state.threads.has(threadIdFor(earlier)) && !state.phasesCompleted.has(earlier)) {
        out.push(eventSignal({ t: "thread.upserted", at, thread: threadInfo(state, earlier, "done") }));
        out.push(eventSignal({ t: "phase.completed", at, phase: earlier }));
      }
    }
    out.push(eventSignal({ t: "thread.upserted", at, thread: threadInfo(state, phase, "moving") }));
    return out;
  }
  if (status === "complete") {
    if (stage === PHASE_LAST_STAGE[phase] && !state.phasesCompleted.has(phase)) {
      out.push(eventSignal({ t: "thread.upserted", at, thread: threadInfo(state, phase, "done") }));
      out.push(eventSignal({ t: "phase.completed", at, phase }));
    }
    return out;
  }
  if (status === "failed") {
    out.push(eventSignal({ t: "thread.upserted", at, thread: threadInfo(state, phase, "failed") }));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Build tasks (builder workers)
// ---------------------------------------------------------------------------------------------

/**
 * The coordinator hands a builder its brief when the attempt starts. That is when the builder exists:
 * arriving on spawn, then a context request and its delivery (the slice it received), then the brief post,
 * then idle at the bench. The first tool call comes after all of that, so every builder has its context pair
 * before its first worker.action. A builder that was waiting is unblocked here and goes to working.
 */
function mapTaskBrief(payload: Record<string, unknown>, ctx: MapContext, at: number): SwarmSignal[] {
  const taskId = str(payload, "taskId");
  if (!taskId) return [];
  const workerId = builderWorkerId(taskId);
  const attempt = num(payload, "attemptNumber") ?? 1;
  const title = str(payload, "title") ?? taskId;
  const existing = ctx.state.workers.get(workerId);
  const live = existing !== undefined && !existing.removed;
  const out: SwarmSignal[] = [];
  if (!live) {
    const model = str(payload, "model");
    // No real model means no honest worker: the brief is dropped rather than given a made-up model.
    if (!model) return [];
    out.push(spawnSignal(workerId, "builder", model, threadIdFor("build"), at));
    out.push(statusSignal(at, workerId, "arriving"));
  }
  const unblocking = existing !== undefined && !existing.removed && existing.status === "waiting";
  const requestId = `brief:${taskId}:${attempt}`;
  out.push(eventSignal({ t: "context.request", at, id: workerId, topic: `Brief for ${title}`, requestId }));
  out.push(
    eventSignal({
      t: "context.deliver",
      at,
      id: workerId,
      requestId,
      itemIds: strList(payload, "itemIds"),
      kind: "spec",
    }),
  );
  out.push(boardPost(ctx, out, at, "coordinator", [workerId], `Brief: ${title} (attempt ${attempt})`, "brief"));
  if (!ctx.state.assignedTaskIds.has(taskId)) {
    out.push(eventSignal({ t: "thread.upserted", at, thread: buildThread(ctx.state, "moving", { assigned: 1 }) }));
  }
  out.push(statusSignal(at, workerId, unblocking ? "working" : "idle"));
  return out;
}

function mapTaskStarted(payload: Record<string, unknown>, ctx: MapContext, at: number): SwarmSignal[] {
  const taskId = str(payload, "taskId");
  if (!taskId || ctx.state.assignedTaskIds.has(taskId)) return [];
  return [eventSignal({ t: "thread.upserted", at, thread: buildThread(ctx.state, "moving", { assigned: 1 }) })];
}

/** The coordinator held a task (user hold, pause or stop). The builder waits on the user until it is unblocked. */
function mapTaskHeld(payload: Record<string, unknown>, ctx: MapContext, at: number): SwarmSignal[] {
  const taskId = str(payload, "taskId");
  if (!taskId) return [];
  const workerId = builderWorkerId(taskId);
  if (!isLiveWorker(ctx.state, workerId)) return [];
  return [
    eventSignal({ t: "waiting.on", at, id: workerId, on: "user", reason: heldReason(str(payload, "reason") ?? "hold") }),
    statusSignal(at, workerId, "waiting"),
  ];
}

/**
 * A task whose dependencies are not complete. It waits on its first unmet dependency's builder. The builder is
 * spawned now, with the model the coordinator will use for it, so the wait has a worker to belong to.
 */
function mapTaskBlocked(payload: Record<string, unknown>, ctx: MapContext, at: number): SwarmSignal[] {
  const taskId = str(payload, "taskId");
  const blockedBy = strList(payload, "blockedBy");
  const first = blockedBy[0];
  if (!taskId || first === undefined) return [];
  const workerId = builderWorkerId(taskId);
  const existing = ctx.state.workers.get(workerId);
  const out: SwarmSignal[] = [];
  if (!existing || existing.removed) {
    const model = str(payload, "model");
    if (!model) return [];
    out.push(spawnSignal(workerId, "builder", model, threadIdFor("build"), at));
    out.push(statusSignal(at, workerId, "arriving"));
  }
  out.push(eventSignal({ t: "waiting.on", at, id: workerId, on: builderWorkerId(first), reason: `waiting for ${blockedBy.join(", ")}` }));
  out.push(statusSignal(at, workerId, "waiting"));
  return out;
}

function mapTaskVerified(payload: Record<string, unknown>, ctx: MapContext, at: number): SwarmSignal[] {
  const taskId = str(payload, "taskId");
  if (!taskId) return [];
  const workerId = builderWorkerId(taskId);
  const worker = ctx.state.workers.get(workerId);
  if (!worker || worker.removed) return [];
  if (payload.accepted === true) return actionSignals(workerId, "Test", "verification passed", at, worker.status);
  return [
    statusSignal(at, workerId, "error"),
    eventSignal({ t: "task.failed", at, id: workerId, taskId, error: "verification rejected", retrying: true }),
  ];
}

function mapTaskAccepted(payload: Record<string, unknown>, ctx: MapContext, at: number): SwarmSignal[] {
  const taskId = str(payload, "taskId");
  if (!taskId) return [];
  const workerId = builderWorkerId(taskId);
  if (!isLiveWorker(ctx.state, workerId)) return [];
  const sha = str(payload, "featureSha") ?? str(payload, "commitSha") ?? "";
  const summary = sha.length > 0 ? `merged ${sha.slice(0, 12)}` : "merged";
  const alreadyCompleted = ctx.state.completedTaskIds.has(taskId);
  const out: SwarmSignal[] = [
    statusSignal(at, workerId, "done"),
    eventSignal({ t: "task.completed", at, id: workerId, taskId, summary }),
  ];
  out.push(boardPost(ctx, out, at, workerId, ["coordinator"], `Accepted ${taskId}`, "report"));
  if (!alreadyCompleted) {
    out.push(eventSignal({ t: "thread.upserted", at, thread: buildThread(ctx.state, "moving", { completed: 1 }) }));
  }
  return out;
}

function mapTaskFailed(payload: Record<string, unknown>, ctx: MapContext, at: number): SwarmSignal[] {
  const taskId = str(payload, "taskId");
  if (!taskId) return [];
  const workerId = builderWorkerId(taskId);
  if (!isLiveWorker(ctx.state, workerId)) return [];
  const reason = str(payload, "reason") ?? "task failed";
  const out: SwarmSignal[] = [
    statusSignal(at, workerId, "error"),
    eventSignal({ t: "task.failed", at, id: workerId, taskId, error: reason, retrying: false }),
  ];
  out.push(boardPost(ctx, out, at, workerId, ["coordinator"], `Failed ${taskId}: ${reason}`, "error"));
  return out;
}

/** The wave is done: the build thread closes and every live worker of the run is removed. */
function mapBuildCompleted(payload: unknown, ctx: MapContext, at: number): SwarmSignal[] {
  const out: SwarmSignal[] = [];
  const status = (payload as { status?: unknown } | null)?.status;
  // A build that broke off, was paused or left tasks waiting has not finished its step.
  if (status === "failed" || status === "paused" || status === "stopped") {
    out.push(eventSignal({ t: "thread.upserted", at, thread: buildThread(ctx.state, status === "failed" ? "failed" : "waiting") }));
  } else if (!ctx.state.phasesCompleted.has("build")) {
    out.push(eventSignal({ t: "thread.upserted", at, thread: buildThread(ctx.state, "done") }));
    out.push(eventSignal({ t: "phase.completed", at, phase: "build" }));
  }
  out.push(...removalSignals(ctx, at));
  return out;
}

/** worker.removed for every live worker whose id has the prefix (or every live worker when no prefix). */
function removalSignals(ctx: MapContext, at: number, prefix?: string): SwarmSignal[] {
  const out: SwarmSignal[] = [];
  for (const [id, worker] of ctx.state.workers) {
    if (worker.removed) continue;
    if (prefix !== undefined && !id.startsWith(prefix)) continue;
    out.push(eventSignal({ t: "worker.removed", at, id }));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Pipeline model calls (stage workers)
// ---------------------------------------------------------------------------------------------

function mapThinkingStarted(payload: Record<string, unknown>, ctx: MapContext, at: number): SwarmSignal[] {
  const stage = str(payload, "stage");
  const role = stage ? STAGE_ROLE[stage] : undefined;
  const phase = stagePhase(stage);
  if (!stage || !role || !phase) return [];
  const workerId = stageWorkerId(stage);
  const existing = ctx.state.workers.get(workerId);
  const live = existing !== undefined && !existing.removed;
  const out: SwarmSignal[] = [];
  if (!live) {
    const model = str(payload, "model") ?? "unknown model";
    out.push(spawnSignal(workerId, role, model, threadIdFor(phase), at));
    out.push(statusSignal(at, workerId, "arriving"));
  }
  out.push(...actionSignals(workerId, "Think", str(payload, "label") ?? "model call", at, live ? existing.status : undefined));
  return out;
}

function mapThinkingCompleted(payload: Record<string, unknown>, ctx: MapContext, at: number): SwarmSignal[] {
  ctx.state.observedTokens += (num(payload, "outputTokens") ?? 0) + (num(payload, "reasoningTokens") ?? 0);
  const stage = str(payload, "stage");
  if (!stage || !STAGE_ROLE[stage]) return [];
  const workerId = stageWorkerId(stage);
  if (!isLiveWorker(ctx.state, workerId)) return [];
  if (str(payload, "status") === "failed") {
    const error = str(payload, "errorMessage") ?? "model call failed";
    return [
      statusSignal(at, workerId, "error"),
      eventSignal({
        t: "task.failed",
        at,
        id: workerId,
        taskId: str(payload, "callId") ?? stage,
        error,
        retrying: false,
      }),
    ];
  }
  return [statusSignal(at, workerId, "done")];
}

// ---------------------------------------------------------------------------------------------
// Budget, context, discovery
// ---------------------------------------------------------------------------------------------

function mapSpend(payload: Record<string, unknown>, ctx: MapContext, at: number): SwarmSignal[] {
  const active = obj(payload, "active");
  const usedUsd = active ? num(active, "spentUsd") : undefined;
  const limitUsd = active ? num(active, "capUsd") : undefined;
  if (usedUsd === undefined || limitUsd === undefined || usedUsd < 0 || limitUsd < 0) return [];
  return [eventSignal({ t: "budget.updated", at, usedUsd, limitUsd, tokens: ctx.state.observedTokens })];
}

function mapArtifactCreated(payload: Record<string, unknown>, ctx: MapContext, at: number): SwarmSignal[] {
  const kind = str(payload, "kind");
  const contextKind = kind ? ARTIFACT_CONTEXT_KIND[kind] : undefined;
  const id = str(payload, "relativePath") ?? str(payload, "filePath");
  if (!contextKind || !id) return [];
  const items = new Map<string, ContextItemSummary>(ctx.state.contextItems);
  items.set(id, {
    id,
    kind: contextKind,
    title: str(payload, "label") ?? id,
    tokens: ctx.artifactTokens(payload) ?? 0,
    updatedAt: num(payload, "createdAt") ?? at,
  });
  return [contextUpdated(at, [...items.values()], ctx.state.readiness)];
}

/** Decision readiness from discovery. Emitted only when the settled or active count actually changed. */
function mapDiscoveryReadiness(payload: Record<string, unknown>, ctx: MapContext, at: number): SwarmSignal[] {
  const readiness = obj(payload, "readiness");
  const known = readiness ? obj(readiness, "known") : undefined;
  if (!known) return [];
  const settled = num(known, "settledTotal");
  const total = num(known, "activeDenominator");
  if (settled === undefined || total === undefined) return [];
  const current = ctx.state.readiness;
  if (current && current.settled === settled && current.total === total) return [];
  return [contextUpdated(at, [...ctx.state.contextItems.values()], { settled, total })];
}

/**
 * The fill of the context ring, 0..1. It is the share of what the project needs that exists: settled
 * decisions out of the active decisions, plus the spec and architecture documents out of the two the
 * pipeline produces. No planned-item guess.
 */
export function contextFill(readiness: ContextReadiness | null, items: readonly ContextItemSummary[]): number {
  const total = readiness?.total ?? 0;
  const settled = Math.min(readiness?.settled ?? 0, total);
  const artifacts = items.filter((item) => item.kind === "spec" || item.kind === "architecture").length;
  const done = settled + Math.min(artifacts, EXPECTED_SPEC_ARCH_ARTIFACTS);
  const denominator = total + EXPECTED_SPEC_ARCH_ARTIFACTS;
  return Math.min(1, Math.max(0, done / denominator));
}

function mapDiscoveryCard(payload: Record<string, unknown>, ctx: MapContext, at: number): SwarmSignal[] {
  const card = obj(payload, "card");
  if (!card || card.status !== "open" || !Array.isArray(card.questions)) return [];
  const first = card.questions[0];
  if (typeof first !== "object" || first === null) return [];
  const question = first as Record<string, unknown>;
  const questionId = str(question, "questionId");
  const text = str(question, "text");
  if (!questionId || !text || ctx.state.questionIds.has(questionId)) return [];
  const out: SwarmSignal[] = [eventSignal({ t: "question.pending", at, questionId, text })];
  const discovery = stageWorkerId("discovery");
  if (isLiveWorker(ctx.state, discovery)) {
    out.push(eventSignal({ t: "waiting.on", at, id: discovery, on: "user", reason: "answer needed" }));
    out.push(statusSignal(at, discovery, "waiting"));
  }
  return out;
}

/** The user answered a discovery question: the answer is a board post to discovery, and discovery resumes. */
function mapDiscoveryAnswered(payload: Record<string, unknown>, ctx: MapContext, at: number): SwarmSignal[] {
  const text = str(payload, "text");
  if (!text) return [];
  const discovery = stageWorkerId("discovery");
  const out: SwarmSignal[] = [boardPost(ctx, [], at, "user", [discovery], text, "answer")];
  const worker = ctx.state.workers.get(discovery);
  if (worker && !worker.removed && worker.status === "waiting") out.push(statusSignal(at, discovery, "working"));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

function eventSignal(event: SwarmEvent): SwarmSignal {
  return { kind: "event", event };
}

function statusSignal(at: number, id: string, status: WorkerStatus): SwarmSignal {
  return eventSignal({ t: "worker.status", at, id, status });
}

/** An action, preceded by `working` when the worker is not already working (the first action unblocks it). */
function actionSignals(
  workerId: string,
  verb: ActionVerb,
  object: string,
  at: number,
  status: WorkerStatus | undefined,
): SwarmSignal[] {
  const out: SwarmSignal[] = [];
  if (status !== "working") out.push(statusSignal(at, workerId, "working"));
  out.push({ kind: "action", workerId, verb, object, at });
  return out;
}

/** A board post with the next seq, counting the posts already queued in this batch. */
function boardPost(
  ctx: MapContext,
  queued: readonly SwarmSignal[],
  at: number,
  from: string,
  to: readonly string[],
  body: string,
  kind: "brief" | "report" | "error" | "answer",
): SwarmSignal {
  const queuedPosts = queued.filter((signal) => signal.kind === "event" && signal.event.t === "board.post").length;
  return eventSignal({
    t: "board.post",
    at,
    post: { seq: ctx.state.boardPosts + queuedPosts + 1, from, to: [...to], body, kind },
  });
}

function contextUpdated(
  at: number,
  items: readonly ContextItemSummary[],
  readiness: ContextReadiness | null,
): SwarmSignal {
  return eventSignal({
    t: "context.updated",
    at,
    fill: contextFill(readiness, items),
    items: [...items],
    ...(readiness ? { readiness } : {}),
  });
}

function heldReason(reason: string): string {
  switch (reason) {
    case "paused":
      return "paused by you";
    case "stopped":
      return "stopped by you";
    default:
      return "held by you";
  }
}

function spawnSignal(workerId: string, role: WorkerRole, model: string, threadId: string, at: number): SwarmSignal {
  return eventSignal({
    t: "worker.spawned",
    at,
    worker: {
      id: workerId,
      handle: handleFor(workerId),
      hueSlot: hueSlotFor(workerId),
      role,
      model,
      threadId,
    },
  });
}

function stagePhase(stage: string | undefined): PipelinePhase | undefined {
  return stage ? STAGE_PHASE[stage] : undefined;
}

function threadInfo(state: SwarmRunState, phase: PipelinePhase, status: ThreadStatus): ThreadInfo {
  if (phase === "build") return buildThread(state, status);
  return {
    id: threadIdFor(phase),
    title: PHASE_TITLE[phase],
    phase,
    status,
    description: "",
    // A planning step holds no build tasks, so it adds nothing to "X of Y tasks done".
    done: 0,
    total: 0,
  };
}

function buildThread(
  state: SwarmRunState,
  status: ThreadStatus,
  extra: { readonly assigned?: number; readonly completed?: number } = {},
): ThreadInfo {
  const assigned = state.assignedTaskIds.size + (extra.assigned ?? 0);
  const completed = state.completedTaskIds.size + (extra.completed ?? 0);
  return {
    id: threadIdFor("build"),
    title: PHASE_TITLE.build,
    phase: "build",
    status,
    description: "",
    done: completed,
    total: assigned,
  };
}

function str(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function strList(source: Record<string, unknown>, key: string): string[] {
  const value = source[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

function num(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function obj(source: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const value = source[key];
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
