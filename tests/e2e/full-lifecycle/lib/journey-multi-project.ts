import fs from "node:fs";
import path from "node:path";
import { openProjectStateDb } from "@ef-harness/db";
import { broker } from "@ef-harness/portability";
import { pragmaText } from "./sqlite.js";
import type { LifecycleContext } from "./runtime.js";

export const MULTI_PROJECT_EVIDENCE = [
  "shared-global-db",
  "interactive-fast-lane",
  "chatgpt-grant-bounded",
  "pool2-bounded",
  "heavy-lane-serial",
  "distinct-preview-ports",
  "zero-starvation",
] as const;

export async function runMultiProjectJourney(ctx: LifecycleContext): Promise<string[]> {
  const globalRoot = ctx.temp("multi-global-");
  const stamp = path.basename(globalRoot);
  const projectA = openProjectStateDb({ projectId: `c78-a-${stamp}`, rootDir: path.join(globalRoot, "a") });
  const projectB = openProjectStateDb({ projectId: `c78-b-${stamp}`, rootDir: path.join(globalRoot, "b") });
  const evidence: string[] = [];
  try {
    const modeA = pragmaText(projectA.writer.pragma("journal_mode"));
    const modeB = pragmaText(projectB.writer.pragma("journal_mode"));
    if (modeA !== "wal" || modeB !== "wal") throw new Error("shared project state is not WAL");
    projectA.setMeta("lane", "foreground");
    projectB.setMeta("lane", "interactive");
    evidence.push("shared-global-db");

    const now = Date.now();
    const store = new broker.InMemoryGlobalGrantStore();
    const limits = { pool2WarmSlots: 2, heavyLanePermits: 1, sessionProcessCap: 4 };
    const global = new broker.GlobalMultiProjectBroker(store, { getCwnd: () => 4 }, limits);
    global.registerProject("proj-a", "background");
    global.registerProject("proj-b", "interactive");
    global.enqueueProviderRequest({
      requestId: "bg-1",
      projectId: "proj-a",
      connectionId: "worker-a",
      priorityClass: "background",
      enqueuedAtMs: now,
    });
    global.enqueueProviderRequest({
      requestId: "ix-1",
      projectId: "proj-b",
      connectionId: "chatgpt-1",
      priorityClass: "interactive",
      enqueuedAtMs: now + 1,
    });
    const started = performance.now();
    const interactive = global.dispatchProviderTurn(now + 2);
    const latency = performance.now() - started;
    if (interactive?.requestId !== "ix-1" || interactive.projectId !== "proj-b") {
      throw new Error("interactive lane did not preempt the shared queue");
    }
    if (latency >= 100) throw new Error(`interactive latency ${latency}ms`);
    global.releaseProviderTurn("chatgpt-1");
    evidence.push("interactive-fast-lane");

    store.seedPool("chatgpt-1", "micro_usd", 100);
    const bounded = global.requestBudgetGrant({
      grantId: "grant-1",
      projectId: "proj-b",
      connectionId: "chatgpt-1",
      currency: "micro_usd",
      requestedAmount: 80,
      nowMs: now,
    });
    if (bounded.grantedAmount !== 80 || bounded.partial) throw new Error("grant was not bounded by the seeded pool");
    const partial = global.requestBudgetGrant({
      grantId: "grant-2",
      projectId: "proj-a",
      connectionId: "chatgpt-1",
      currency: "micro_usd",
      requestedAmount: 50,
      nowMs: now,
    });
    if (partial.grantedAmount !== 20 || !partial.partial) throw new Error("second project was allowed to over-allocate the pool");
    let exhausted = false;
    try {
      global.requestBudgetGrant({
        grantId: "grant-3",
        projectId: "proj-a",
        connectionId: "chatgpt-1",
        currency: "micro_usd",
        requestedAmount: 1,
        nowMs: now,
      });
    } catch (error) {
      exhausted = error instanceof broker.InsufficientGrantPoolError;
    }
    if (!exhausted) throw new Error("empty pool still issued a grant");
    evidence.push("chatgpt-grant-bounded");

    const slots = new broker.MachineWideSlotCoordinator(limits);
    const first = await slots.acquireExecutionSlot(slot("slot-1", "proj-a", now, false));
    const second = await slots.acquireExecutionSlot(slot("slot-2", "proj-b", now + 1, false));
    const third = slots.acquireExecutionSlot(slot("slot-3", "proj-a", now + 2, false));
    const blocked = await Promise.race([
      third.then(() => "acquired" as const),
      wait("blocked"),
    ]);
    if (blocked !== "blocked") throw new Error("pool 2 accepted a third warm slot");
    first.release();
    second.release();
    (await third).release();
    evidence.push("pool2-bounded");

    const heavyLimits = { pool2WarmSlots: 4, heavyLanePermits: 1, sessionProcessCap: 4 };
    const heavy = new broker.MachineWideSlotCoordinator(heavyLimits);
    const held = await heavy.acquireExecutionSlot(slot("heavy-1", "proj-a", now, true));
    const waiting = heavy.acquireExecutionSlot(slot("heavy-2", "proj-b", now + 1, true));
    const doubleBooked = await Promise.race([
      waiting.then(() => "acquired" as const),
      wait("blocked"),
    ]);
    if (doubleBooked !== "blocked") throw new Error("Heavy Lane double-booked");
    held.release();
    (await waiting).release();
    evidence.push("heavy-lane-serial");

    const portA = slots.leasePort(41_000, "proj-a", "live-preview", now, now + 60_000);
    const portB = slots.leasePort(41_001, "proj-b", "live-preview", now, now + 60_000);
    if (portA.port === portB.port || portA.port < 41_000 || portB.port > 48_999) {
      throw new Error("EADDRINUSE on concurrent previews");
    }
    evidence.push("distinct-preview-ports");

    const background = global.dispatchProviderTurn(now + 3);
    if (background?.requestId !== "bg-1") throw new Error("background work starved behind the interactive lane");
    evidence.push("zero-starvation");

    const missing = MULTI_PROJECT_EVIDENCE.filter((item) => !evidence.includes(item));
    if (missing.length > 0) throw new Error(`multi-project missing ${missing.join(",")}`);
    return evidence;
  } finally {
    projectA.close();
    projectB.close();
    try {
      fs.rmSync(globalRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } finally {
      ctx.releaseTemp(globalRoot);
    }
  }
}

function slot(requestId: string, projectId: string, enqueuedAtMs: number, needsHeavyLane: boolean) {
  return {
    requestId,
    projectId,
    priorityClass: "background" as const,
    enqueuedAtMs,
    executionRole: "worker" as const,
    needsHeavyLane,
  };
}

function wait(label: "blocked"): Promise<"blocked"> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(label), 40);
  });
}
