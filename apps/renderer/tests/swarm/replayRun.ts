import type {
  ContextItemSummary,
  ContextKind,
  SwarmEvent,
  SwarmEventEnvelope,
  WorkerStatus,
} from "@ef-harness/shared-contracts";
import { envelope, PROJECT, T0 } from "./fixtures.js";

/**
 * A long, deterministic run for the replay tests: 4 threads, 12 workers, and every event type in a seeded order. Seq
 * runs 1..count with no gaps, and each event is one second after the one before it, so event time and seq agree.
 */
export function longRun(count: number, seed = 7): SwarmEventEnvelope[] {
  const random = mulberry32(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  const workerIds = Array.from({ length: 12 }, (_, index) => `w${String(index + 1)}`);
  const threadIds = ["t1", "t2", "t3", "t4"];
  const statuses: readonly WorkerStatus[] = ["working", "idle", "waiting", "done", "error", "sleeping"];
  const kinds: readonly ContextKind[] = ["discovery", "spec", "architecture", "decision", "code", "file"];
  const phases = ["discovery", "spec", "architecture", "planning", "build"] as const;
  const events: SwarmEvent[] = [];
  let requests = 0;
  let usedUsd = 0;
  let tokens = 0;

  events.push({
    t: "swarm.started",
    at: T0,
    goal: { title: "Long run", summary: "A deterministic run for the replay tests." },
    phases: phases.map((phase) => ({ phase, title: phase })),
  });
  for (const threadId of threadIds) {
    events.push({
      t: "thread.upserted",
      at: T0,
      thread: { id: threadId, title: `Thread ${threadId}`, phase: "build", status: "moving", description: "", done: 0, total: 3 },
    });
  }
  workerIds.forEach((id, index) => {
    events.push({
      t: "worker.spawned",
      at: T0,
      worker: {
        id,
        handle: `worker-${String(index + 1)}`,
        hueSlot: index % 10,
        role: index % 2 === 0 ? "builder" : "tester",
        model: "model-z",
        threadId: threadIds[index % threadIds.length] ?? null,
      },
    });
  });

  let phaseIndex = 0;
  while (events.length < count) {
    const at = T0 + events.length * 1_000;
    const worker = pick(workerIds);
    const roll = random();
    if (roll < 0.22) {
      events.push({ t: "worker.action", at, id: worker, verb: pick(["Read", "Write", "Edit", "Run", "Test"] as const), object: `file-${String(events.length % 97)}.ts` });
    } else if (roll < 0.36) {
      events.push({ t: "worker.status", at, id: worker, status: pick(statuses) });
    } else if (roll < 0.44) {
      requests += 1;
      events.push({ t: "context.request", at, id: worker, topic: `topic ${String(requests % 23)}`, requestId: `r${String(requests)}` });
    } else if (roll < 0.52) {
      const requestId = `r${String(Math.max(1, requests - Math.floor(random() * 6)))}`;
      events.push({ t: "context.deliver", at, id: worker, requestId, itemIds: [`item-${String(events.length % 40)}`], kind: pick(kinds) });
    } else if (roll < 0.56) {
      const items: ContextItemSummary[] = [0, 1, 2].map((slot) => ({
        id: `item-${String((events.length + slot) % 40)}`,
        kind: pick(kinds),
        title: `Item ${String(slot)}`,
        tokens: 100 + Math.floor(random() * 500),
        updatedAt: at,
      }));
      events.push({ t: "context.updated", at, fill: Math.min(1, events.length / count), items });
    } else if (roll < 0.62) {
      events.push({
        t: "board.post",
        at,
        post: { seq: events.length, from: worker, to: [pick(workerIds)], body: `Update ${String(events.length)}`, kind: pick(["report", "question", "answer", "brief", "error"] as const) },
      });
    } else if (roll < 0.66) {
      events.push({ t: "task.completed", at, id: worker, taskId: `task-${String(events.length % 60)}`, summary: "done" });
    } else if (roll < 0.69) {
      events.push({ t: "task.failed", at, id: worker, taskId: `task-${String(events.length % 60)}`, error: "tests failed", retrying: random() < 0.5 });
    } else if (roll < 0.74) {
      const on = random() < 0.1 ? "user" : pick(workerIds);
      events.push({ t: "waiting.on", at, id: worker, on, reason: "blocked" });
    } else if (roll < 0.8) {
      usedUsd += 0.25;
      tokens += 200 + Math.floor(random() * 300);
      events.push({ t: "budget.updated", at, usedUsd, limitUsd: 50, tokens });
    } else if (roll < 0.81) {
      events.push({ t: "question.pending", at, questionId: `q${String(events.length)}`, text: "Which file first?" });
    } else if (roll < 0.812 && phaseIndex < phases.length && events.length % 1_000 === 0) {
      events.push({ t: "phase.completed", at, phase: phases[phaseIndex] ?? "build" });
      phaseIndex += 1;
    } else if (roll < 0.9 && events.length % 500 === 0) {
      events.push({ t: "thread.upserted", at, thread: { id: pick(threadIds), title: "Thread", phase: "build", status: pick(["moving", "done", "waiting", "failed"] as const), description: "", done: 1, total: 3 } });
    } else {
      events.push({ t: "worker.status", at, id: worker, status: pick(statuses) });
    }
  }
  return events.slice(0, count).map((event, index) => envelope(index + 1, event, PROJECT));
}

/** A small seeded generator, so the run is the same on every machine and every run. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}
