import type { SwarmEvent, SwarmEventEnvelope } from "@ef-harness/shared-contracts";

/** Shared fixtures for the swarm tests. Event shapes follow packages/shared-contracts/src/swarm-events.ts. */

export const PROJECT = "proj-reef";
export const T0 = 1_750_000_000_000;

export function envelope(seq: number, event: SwarmEvent, projectId: string = PROJECT): SwarmEventEnvelope {
  return { seq, projectId, event };
}

/**
 * A scripted run that uses each of the 16 contract variants at least once, in a realistic order. Seqs are 1..n.
 * `at` values step forward one second per event from T0.
 */
export function scriptedRun(): SwarmEventEnvelope[] {
  const events: SwarmEvent[] = [
    {
      t: "swarm.started",
      at: T0,
      goal: { title: "Ship the model gateway", summary: "Route model calls through one audited gateway." },
      phases: [
        { phase: "discovery", title: "Discovery" },
        { phase: "spec", title: "Spec" },
        { phase: "architecture", title: "Architecture" },
        { phase: "planning", title: "Plan" },
        { phase: "build", title: "Build" },
      ],
    },
    {
      t: "thread.upserted",
      at: T0 + 1_000,
      thread: {
        id: "th-discovery",
        title: "Discovery answers",
        phase: "discovery",
        status: "done",
        description: "The owner answered the open questions.",
        done: 2,
        total: 2,
      },
    },
    {
      t: "thread.upserted",
      at: T0 + 2_000,
      thread: {
        id: "th-spec",
        title: "Gateway spec",
        phase: "spec",
        status: "moving",
        description: "Write the gateway contract.",
        done: 1,
        total: 3,
      },
    },
    {
      t: "worker.spawned",
      at: T0 + 3_000,
      worker: { id: "w-spec", handle: "spec-writer", hueSlot: 1, role: "spec", model: "model-a", threadId: "th-spec" },
    },
    {
      t: "worker.spawned",
      at: T0 + 3_100,
      worker: { id: "w-build", handle: "builder", hueSlot: 2, role: "builder", model: "model-b", threadId: "th-spec" },
    },
    { t: "worker.status", at: T0 + 4_000, id: "w-spec", status: "working" },
    { t: "worker.action", at: T0 + 4_100, id: "w-spec", verb: "Read", object: "state.sql" },
    {
      t: "board.post",
      at: T0 + 4_200,
      post: {
        seq: 1,
        from: "coordinator",
        to: ["spec-writer"],
        body: "Write the **gateway** spec. Use `routes.ts` as the anchor.",
        kind: "brief",
      },
    },
    { t: "context.request", at: T0 + 4_300, id: "w-spec", topic: "database schema", requestId: "req-1" },
    {
      t: "context.deliver",
      at: T0 + 4_400,
      id: "w-spec",
      requestId: "req-1",
      itemIds: ["ctx-schema"],
      kind: "architecture",
    },
    {
      t: "context.updated",
      at: T0 + 4_500,
      fill: 0.42,
      items: [{ id: "ctx-schema", kind: "architecture", title: "Schema", tokens: 1200, updatedAt: T0 + 4_500 }],
    },
    { t: "budget.updated", at: T0 + 5_000, usedUsd: 2, limitUsd: 10, tokens: 15_000 },
    { t: "question.pending", at: T0 + 5_100, questionId: "q-1", text: "Which database should the gateway use?" },
    { t: "waiting.on", at: T0 + 5_200, id: "w-build", on: "w-spec", reason: "needs the route table" },
    { t: "phase.completed", at: T0 + 6_000, phase: "discovery" },
    { t: "task.completed", at: T0 + 6_100, id: "w-spec", taskId: "t-1", summary: "Drafted section one of the spec." },
    { t: "task.failed", at: T0 + 6_200, id: "w-build", taskId: "t-2", error: "tests failed: 2 of 14", retrying: true },
    { t: "worker.status", at: T0 + 6_300, id: "w-build", status: "idle" },
    { t: "worker.removed", at: T0 + 6_400, id: "w-build" },
  ];
  return events.map((event, index) => envelope(index + 1, event));
}

/** Recursively freezes an object graph, so any write throws in strict mode (ES modules are strict). */
export function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  for (const key of Reflect.ownKeys(value)) {
    deepFreeze((value as Record<PropertyKey, unknown>)[key]);
  }
  return Object.freeze(value);
}

/** A deterministic permutation, for the arrival-order tests. */
export function permute<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let state = seed >>> 0 || 1;
  for (let index = out.length - 1; index > 0; index -= 1) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    const swap = state % (index + 1);
    [out[index], out[swap]] = [out[swap] as T, out[index] as T];
  }
  return out;
}
