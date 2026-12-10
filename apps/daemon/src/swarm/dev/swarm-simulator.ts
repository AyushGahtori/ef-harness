import type { SwarmProjectRef, SwarmHub } from "../swarm-hub.js";
import type { BusItem } from "../bus-mapper.js";

/**
 * DEV DOUBLE. This is a scripted stand-in for a real pipeline run, named as a double on purpose.
 *
 * It produces the same bus-shaped events the daemon emits (`pipeline.stage`, `build.task_*`,
 * `model.thinking.*`, `artifact.file_created`, `spend.updated`, `discovery.card`) and the same tool
 * calls the native worker driver reports. It feeds them through `SwarmHub.observeBus` and
 * `observeToolCall`, which is the production path into the emitter and the `swarm_events` table. Only the
 * inputs are scripted. Mapping, throttling, persistence and seq assignment are the real code.
 *
 * It refuses to run unless `EF_HARNESS_SWARM_DEV_SIMULATOR=1` is set. Nothing in the production bootstrap
 * imports or calls it.
 */
export const SWARM_DEV_SIMULATOR_ENV = "EF_HARNESS_SWARM_DEV_SIMULATOR";

export class SwarmSimulatorDisabledError extends Error {
  readonly code = "SWARM_SIMULATOR_DISABLED" as const;

  constructor() {
    super(`the swarm simulator is a dev double; set ${SWARM_DEV_SIMULATOR_ENV}=1 to run it`);
    this.name = "SwarmSimulatorDisabledError";
  }
}

/** A clock the caller can move. Tests share it with the hub so `at` and `appendedAt` are deterministic. */
export interface SimClock {
  now(): number;
  advance(ms: number): void;
  /** Moves the clock backwards, to exercise the wall-clock-goes-backwards edge case. */
  rewind(ms: number): void;
}

export function createSimClock(start: number): SimClock {
  let current = start;
  return {
    now: () => current,
    advance: (ms) => {
      current += ms;
    },
    rewind: (ms) => {
      current -= ms;
    },
  };
}

export interface SwarmSimulatorOptions {
  readonly hub: SwarmHub;
  readonly project: SwarmProjectRef;
  readonly clock: SimClock;
  /** Seeds the failure script, so a run is reproducible. */
  readonly seed: number;
  readonly taskCount?: number;
  /** Chance that a task's first verification is rejected (retry), plus a single hard failure per run. */
  readonly failureRate?: number;
  /** Tool calls per attempt. Sent in a burst with no clock advance, to exercise the action throttle. */
  readonly toolCallsPerTask?: number;
  /** Override for the env check. Defaults to process.env. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface SwarmSimulatorResult {
  readonly busItems: number;
  readonly toolCalls: number;
  readonly tasks: number;
  readonly retries: number;
  readonly hardFailures: number;
  readonly clockRewinds: number;
}

const TOOL_CYCLE = ["read_file", "grep", "str_replace", "harness.run", "notes.update"] as const;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function runSwarmSimulation(options: SwarmSimulatorOptions): SwarmSimulatorResult {
  const env = options.env ?? process.env;
  if (env[SWARM_DEV_SIMULATOR_ENV] !== "1") throw new SwarmSimulatorDisabledError();

  const random = mulberry32(options.seed);
  const taskCount = options.taskCount ?? 10;
  const failureRate = options.failureRate ?? 0.3;
  const toolCallsPerTask = options.toolCallsPerTask ?? 24;
  const clock = options.clock;
  const { hub, project } = options;
  const workItemId = `wi-sim-${options.seed}`;
  let busItems = 0;
  let toolCalls = 0;
  let retries = 0;
  let hardFailures = 0;
  let clockRewinds = 0;
  let spent = 0;

  const bus = (item: BusItem): void => {
    busItems += 1;
    hub.observeBus([item]);
  };
  const pass = (ms: number): void => clock.advance(ms);

  // Discovery: one open question, so the Head asks the user once.
  bus({ type: "pipeline.stage", payload: { projectId: project.projectId, workItemId, stage: "discovery", status: "started" } });
  pass(20);
  bus({
    type: "discovery.card",
    payload: {
      workItemId,
      card: {
        batchId: "batch-sim-1",
        cursor: 0,
        status: "open",
        questions: [
          {
            decisionId: "dec-sim-1",
            questionId: "q-sim-1",
            criterionId: "crit-sim-1",
            text: "Which database should the app use?",
            whyAsking: null,
            status: "open",
            options: [],
            optionsVersion: 0,
          },
        ],
      },
    },
  });
  pass(40);
  bus({ type: "pipeline.stage", payload: { projectId: project.projectId, workItemId, stage: "discovery", status: "complete", elapsedMs: 60 } });

  // Spec, research, architecture, planning: model calls by stage, one artifact each, spend ticking up.
  const stages: ReadonlyArray<{ stage: string; artifact: { kind: string; relativePath: string; label: string } | null }> = [
    { stage: "spec_expansion", artifact: { kind: "spec", relativePath: "spec/spec.md", label: "Spec" } },
    { stage: "research", artifact: { kind: "research", relativePath: "research/research.md", label: "Research" } },
    { stage: "architecture", artifact: { kind: "architecture", relativePath: "architecture/architecture.md", label: "Architecture" } },
    { stage: "planning", artifact: { kind: "plan", relativePath: "plan/plan.md", label: "Plan" } },
  ];
  for (const { stage, artifact } of stages) {
    bus({ type: "pipeline.stage", payload: { projectId: project.projectId, workItemId, stage, status: "started" } });
    pass(30);
    const callId = `call-${stage}`;
    bus({
      type: "model.thinking.started",
      payload: { callId, projectId: project.projectId, stage, role: stage, feature: null, label: `Working on ${stage}`, model: "sim-model", reasoningEffort: "low", startedAt: clock.now() },
    });
    pass(120);
    bus({
      type: "model.thinking.completed",
      payload: { callId, projectId: project.projectId, stage, role: stage, feature: null, model: "sim-model", reasoningEffort: "low", elapsedMs: 120, reasoningTokens: 200, outputTokens: 800, status: "completed" },
    });
    spent += 0.02;
    bus({ type: "spend.updated", payload: { active: { kind: "api", connectionLabel: "sim", spentUsd: spent, capUsd: 5 }, breakdown: [] } });
    if (artifact) {
      bus({
        type: "artifact.file_created",
        payload: { projectId: project.projectId, stage, kind: artifact.kind, filePath: `/sim/${artifact.relativePath}`, relativePath: artifact.relativePath, label: artifact.label, createdAt: clock.now() },
      });
    }
    bus({ type: "pipeline.stage", payload: { projectId: project.projectId, workItemId, stage, status: "complete", elapsedMs: 150 } });
    pass(10);
  }

  // Build: coding starts, then every task runs its attempts. Failures are scripted from the seed.
  bus({ type: "pipeline.stage", payload: { projectId: project.projectId, workItemId, stage: "coding", status: "started", elapsedMs: 0 } });
  for (let index = 1; index <= taskCount; index += 1) {
    const taskId = `t-${String(index).padStart(3, "0")}`;
    const rejectFirst = random() < failureRate;
    const hardFail = index === 4 && random() < failureRate;
    const attempts = rejectFirst ? 2 : 1;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      bus({ type: "build.task_started", payload: { taskId, attemptId: `att-${taskId}-${attempt}`, attemptNumber: attempt } });
      // The brief comes before the builder's first tool call, as in the native run (see build-coordinator-task).
      bus({
        type: "build.task_brief",
        payload: { taskId, title: `Task ${taskId}`, attemptId: `att-${taskId}-${attempt}`, attemptNumber: attempt, model: "sim-coder", itemIds: [taskId] },
      });
      const calls = attempt === 1 ? toolCallsPerTask : Math.max(1, Math.floor(toolCallsPerTask / 2));
      for (let call = 0; call < calls; call += 1) {
        const name = TOOL_CYCLE[call % TOOL_CYCLE.length] ?? "read_file";
        hub.observeToolCall({
          taskId,
          model: "sim-coder",
          name,
          args: name === "harness.run" ? { checkId: `check-${taskId}-${call}` } : { path: `src/${taskId}/file-${call}.ts` },
        });
        toolCalls += 1;
      }
      if (attempt < attempts) {
        retries += 1;
        bus({ type: "build.task_verified", payload: { taskId, attemptId: `att-${taskId}-${attempt}`, accepted: false } });
        pass(15);
      }
    }
    pass(25);
    if (hardFail) {
      hardFailures += 1;
      bus({ type: "build.task_failed", payload: { taskId, attemptId: `att-${taskId}-${attempts}`, reason: "empty_candidate_diff" } });
    } else {
      bus({ type: "build.task_verified", payload: { taskId, attemptId: `att-${taskId}-${attempts}`, accepted: true } });
      bus({
        type: "build.task_accepted",
        payload: { taskId, attemptId: `att-${taskId}-${attempts}`, commitSha: `c${index}aaaaaaaaaaaa`, featureSha: `f${index}bbbbbbbbbbbb`, checkId: "chk", requirementId: "req" },
      });
    }
    spent += 0.05;
    bus({ type: "spend.updated", payload: { active: { kind: "api", connectionLabel: "sim", spentUsd: spent, capUsd: 5 }, breakdown: [] } });
    pass(50);
    if (index === Math.ceil(taskCount / 2)) {
      // Wall clock steps backwards once (NTP correction). Ordering must still follow seq.
      clock.rewind(5_000);
      clockRewinds += 1;
    }
  }
  pass(10);
  bus({ type: "pipeline.stage", payload: { projectId: project.projectId, workItemId, stage: "coding", status: "complete", elapsedMs: 9_000 } });
  bus({ type: "build.completed", payload: { projectId: project.projectId, workItemId, summary: "sim" } });

  hub.flushPending();
  return { busItems, toolCalls, tasks: taskCount, retries, hardFailures, clockRewinds };
}
