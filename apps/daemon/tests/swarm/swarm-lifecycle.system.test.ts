// covers: AREA-SWARM — swarm lifecycle: agents start, run and finish
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bindSwarmEvents, openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { observeKnowledgeCall } from "../../src/execution/knowledge-call-observer.js";
import { SwarmHub, artifactBytesOf, type SwarmProjectRef } from "../../src/swarm/index.js";
import { fakeClock, tempRoot, type TempRoot } from "./support.js";

/**
 * The Reef log for one project, end to end: the production hub maps bus items, tool calls and knowledge calls,
 * the emitter validates, redacts and appends them to a real SQLite file, and the published envelopes are the
 * same events that were stored.
 */
const PROJECT = "SwarmLifecycle";
const WORKER = "build:t1";

let root: TempRoot;
let db: ProjectStateDb | null = null;

beforeEach(() => {
  root = tempRoot("swarm-life-");
});

afterEach(() => {
  if (db && !db.isClosed()) db.close();
  db = null;
  root.cleanup();
});

interface Published {
  readonly type: string;
  readonly payload: { readonly projectId: string; readonly seq: number; readonly event: SwarmEvent };
}

interface Logged {
  readonly level: string;
  readonly message: string;
  readonly fields?: Record<string, unknown>;
}

function setup(options: { readonly readOnly?: boolean; readonly purpose?: string | null; readonly rootDir?: string } = {}) {
  db = openProjectStateDb({ projectId: PROJECT, rootDir: options.rootDir ?? root.rootDir });
  const clock = fakeClock(1_000_000);
  const published: Published[] = [];
  const logs: Logged[] = [];
  const ref: SwarmProjectRef = {
    projectId: PROJECT,
    stateDb: db,
    readOnly: options.readOnly ?? false,
    projectName: "Reading List",
    purpose: () => (options.purpose === undefined ? "Track the books I mean to read" : options.purpose),
    measureArtifact: artifactBytesOf,
  };
  const hub = new SwarmHub({
    resolveProject: () => ref,
    publish: (type, payload) => published.push({ type, payload: payload as Published["payload"] }),
    now: clock.now,
    timers: clock.timers,
    actionIntervalMs: 250,
    log: (level, message, fields) => logs.push({ level, message, ...(fields ? { fields } : {}) }),
  });
  return { hub, ref, clock, published, logs, repo: bindSwarmEvents(db) };
}

function stored(repo: ReturnType<typeof bindSwarmEvents>): SwarmEvent[] {
  return repo.since(PROJECT, 0, 100_000).map((row) => JSON.parse(row.payloadJson) as SwarmEvent);
}

function brief(taskId: string, attemptNumber = 1) {
  return {
    type: "build.task_brief",
    payload: { taskId, title: `Task ${taskId}`, attemptId: `att-${taskId}-${attemptNumber}`, attemptNumber, model: "deepseek-coder", itemIds: [taskId, "req-1"] },
  };
}

/** One short line per event of a worker, so the expected sequence reads as the lifecycle it is. */
function trace(events: readonly SwarmEvent[], workerId: string): string[] {
  const out: string[] = [];
  for (const event of events) {
    if (event.t === "worker.spawned" && event.worker.id === workerId) out.push("spawned");
    else if (!("id" in event) || event.id !== workerId) continue;
    else if (event.t === "worker.status") out.push(`status:${event.status}`);
    else if (event.t === "context.request") out.push(`request:${event.requestId}`);
    else if (event.t === "context.deliver") out.push(`deliver:${event.requestId}:${event.itemIds.length}`);
    else if (event.t === "worker.action") out.push(`action:${event.verb}:${event.object}`);
    else if (event.t === "task.completed") out.push(`completed:${event.taskId}`);
    else if (event.t === "task.failed") out.push(`failed:${event.error}`);
    else if (event.t === "waiting.on") out.push(`waiting:${event.on}`);
    else if (event.t === "worker.removed") out.push("removed");
  }
  return out;
}

describe("swarm lifecycle through the production hub, emitter and a real SQLite file", () => {
  it("walks one builder through arriving, idle, working, done, sleeping and removed, in persisted order", () => {
    const { hub, clock, repo } = setup();
    hub.observeBus([brief("t1")]);
    hub.observeKnowledgeRequest({ requestId: "kb:t1:a", taskId: "t1", topic: "kb.search: reading" });
    hub.observeKnowledgeDeliver({ requestId: "kb:t1:a", taskId: "t1", itemIds: ["n1", "n2"], kind: "spec" });
    hub.observeToolCall({ taskId: "t1", model: "deepseek-coder", name: "read_file", args: { path: "src/a.ts" } });
    clock.advance(300);
    hub.observeBus([{ type: "build.task_accepted", payload: { taskId: "t1", featureSha: "abcdef1234567890" } }]);
    clock.advance(3_000);
    hub.observeBus([{ type: "build.completed", payload: {} }]);
    hub.flushPending();

    expect(trace(stored(repo), WORKER)).toEqual([
      "spawned",
      "status:arriving",
      "request:brief:t1:1",
      "deliver:brief:t1:1:2",
      "status:idle",
      "request:kb:t1:a",
      "deliver:kb:t1:a:2",
      "status:working",
      "action:Read:src/a.ts",
      "status:done",
      "completed:t1",
      "status:sleeping",
      "removed",
    ]);
  });

  it("gives a builder its brief context before its first worker.action, in the stored order", () => {
    const { hub, repo } = setup();
    hub.observeBus([brief("t2")]);
    hub.observeToolCall({ taskId: "t2", model: "deepseek-coder", name: "grep", args: { pattern: "x" } });
    hub.flushPending();
    const events = stored(repo);
    const firstAction = events.findIndex((event) => event.t === "worker.action");
    const briefDeliver = events.findIndex(
      (event) => event.t === "context.deliver" && event.id === "build:t2" && event.requestId === "brief:t2:1",
    );
    expect(firstAction).toBeGreaterThan(-1);
    expect(briefDeliver).toBeGreaterThan(-1);
    expect(briefDeliver).toBeLessThan(firstAction);
  });

  it("cancels the sleep when the worker gets new work", () => {
    const { hub, clock, repo } = setup();
    hub.observeBus([brief("t3")]);
    hub.observeBus([{ type: "build.task_accepted", payload: { taskId: "t3", featureSha: "abcdef1234567890" } }]);
    clock.advance(1_000);
    hub.observeToolCall({ taskId: "t3", model: "deepseek-coder", name: "read_file", args: { path: "a.ts" } });
    clock.advance(10_000);
    hub.flushPending();
    const statuses = trace(stored(repo), "build:t3").filter((line) => line.startsWith("status:"));
    expect(statuses).not.toContain("status:sleeping");
    expect(statuses.slice(-1)).toEqual(["status:working"]);
  });

  it("delivers a failed knowledge call with no items, so the request closes and the Reef does not wait", () => {
    const { hub, repo } = setup();
    hub.observeBus([brief("t4")]);
    const observer = { onRequest: (n: Parameters<typeof hub.observeKnowledgeRequest>[0]) => hub.observeKnowledgeRequest(n), onDeliver: (n: Parameters<typeof hub.observeKnowledgeDeliver>[0]) => hub.observeKnowledgeDeliver(n) };
    return expect(
      observeKnowledgeCall(observer, { taskId: "t4", topic: "kb.get: n9" }, async () => {
        throw new Error("sqlite busy");
      }),
    ).rejects.toThrow("sqlite busy").then(() => {
      hub.flushPending();
      const events = stored(repo);
      const request = events.find((event) => event.t === "context.request" && event.id === "build:t4" && event.topic === "kb.get: n9");
      expect(request).toBeDefined();
      const requestId = (request as { requestId: string }).requestId;
      expect(events).toContainEqual(expect.objectContaining({ t: "context.deliver", id: "build:t4", requestId, itemIds: [] }));
      expect(hub.emitterFor({ projectId: PROJECT, stateDb: db as ProjectStateDb, readOnly: false, projectName: "x" }).state.openRequests.size).toBe(0);
    });
  });

  it("keeps two concurrent knowledge calls from one builder apart by requestId, and delivers each", async () => {
    const { hub, repo } = setup();
    hub.observeBus([brief("t5")]);
    const observer = {
      onRequest: (n: Parameters<typeof hub.observeKnowledgeRequest>[0]) => hub.observeKnowledgeRequest(n),
      onDeliver: (n: Parameters<typeof hub.observeKnowledgeDeliver>[0]) => hub.observeKnowledgeDeliver(n),
    };
    const [ok, failed] = await Promise.allSettled([
      observeKnowledgeCall(observer, { taskId: "t5", topic: "kb.search: a" }, async () => ({
        value: "rows",
        output: JSON.stringify({ query: "a", rows: [{ id: "decision-1", kind: "decision" }] }),
      })),
      observeKnowledgeCall(observer, { taskId: "t5", topic: "kb.search: b" }, async () => {
        throw new Error("timeout");
      }),
    ]);
    expect(ok.status).toBe("fulfilled");
    expect(failed.status).toBe("rejected");
    hub.flushPending();
    const requests = stored(repo).filter((event) => event.t === "context.request" && event.id === "build:t5" && event.requestId.startsWith("kb:"));
    const delivers = stored(repo).filter((event) => event.t === "context.deliver" && event.id === "build:t5" && event.requestId.startsWith("kb:"));
    expect(requests).toHaveLength(2);
    const requestIds = requests.map((event) => (event as { requestId: string }).requestId);
    expect(new Set(requestIds).size).toBe(2);
    expect(delivers).toHaveLength(2);
    expect(delivers).toContainEqual(expect.objectContaining({ requestId: requestIds[0], itemIds: ["decision-1"], kind: "decision" }));
    expect(delivers).toContainEqual(expect.objectContaining({ requestId: requestIds[1], itemIds: [], kind: "spec" }));
  });

  it("closes an open request before removing a waiting worker, then respawns it when the build resumes", () => {
    const { hub, repo } = setup();
    hub.observeBus([brief("t6")]);
    hub.observeKnowledgeRequest({ requestId: "kb:t6:open", taskId: "t6", topic: "kb.search: pending" });
    hub.observeBus([{ type: "build.task_held", payload: { taskId: "t6", reason: "hold" } }]);
    hub.observeBus([{ type: "build.stopped", payload: {} }]);
    hub.observeBus([brief("t6", 2)]);
    hub.flushPending();
    const events = stored(repo);
    const closeAt = events.findIndex((event) => event.t === "context.deliver" && event.requestId === "kb:t6:open");
    const removedAt = events.findIndex((event) => event.t === "worker.removed" && event.id === "build:t6");
    const respawnAt = events.findIndex((event) => event.t === "worker.spawned" && event.worker.id === "build:t6" && removedAt >= 0 && events.indexOf(event) > removedAt);
    expect(closeAt).toBeGreaterThan(-1);
    expect(closeAt).toBeLessThan(removedAt);
    expect(respawnAt).toBeGreaterThan(removedAt);
    expect(trace(events, "build:t6")).toContain("waiting:user");
    const state = hub.emitterFor({ projectId: PROJECT, stateDb: db as ProjectStateDb, readOnly: false, projectName: "x" }).state;
    expect(state.workers.get("build:t6")?.waitingOn).toBeNull();
    expect(state.openRequests.size).toBe(0);
  });

  it("redacts an API-key-shaped string in an error, in the stored row and in the published event", () => {
    const { hub, repo, published } = setup();
    const key = ["sk", "ant", "api03", "Q1w2E3r4T5y6U7i8O9p0AsDfGhJk"].join("-");
    hub.observeBus([brief("t7")]);
    hub.observeBus([{ type: "build.task_failed", payload: { taskId: "t7", reason: `auth failed with ${key}` } }]);
    hub.flushPending();
    const row = repo.since(PROJECT, 0, 100_000).find((r) => r.t === "task.failed");
    expect(row).toBeDefined();
    expect(row?.payloadJson).not.toContain(key);
    expect(row?.payloadJson).toContain("[REDACTED:");
    const live = published.find((entry) => entry.payload.event.t === "task.failed");
    expect(live).toBeDefined();
    expect(JSON.stringify(live?.payload.event)).not.toContain(key);
    expect(live?.payload.event).toEqual(JSON.parse(row?.payloadJson ?? "{}"));
  });

  it("writes and publishes nothing for a read-only project, and logs the skip once", () => {
    const { hub, repo, published, logs } = setup({ readOnly: true });
    hub.observeBus([brief("t8")]);
    hub.observeBus([{ type: "build.task_failed", payload: { taskId: "t8", reason: "boom" } }]);
    hub.observeBus([{ type: "pipeline.stage", payload: { workItemId: "wi", stage: "discovery", status: "started" } }]);
    hub.flushPending();
    expect(repo.since(PROJECT, 0, 100_000)).toHaveLength(0);
    expect(published).toHaveLength(0);
    expect(logs.filter((entry) => entry.message === "swarm.readonly_skipped")).toHaveLength(1);
  });

  it("names the run with the settled purpose, and falls back to the project name when there is none", () => {
    const withPurpose = setup({ purpose: "Track the books I mean to read" });
    withPurpose.hub.observeBus([{ type: "pipeline.stage", payload: { workItemId: "wi-1", stage: "discovery", status: "started" } }]);
    expect(stored(withPurpose.repo)[0]).toMatchObject({ t: "swarm.started", goal: { title: "Track the books I mean to read" } });
    const fallbackRoot = tempRoot("swarm-life-fallback-");
    try {
    db?.close();
    db = null;
    const fallback = setup({ purpose: null, rootDir: fallbackRoot.rootDir });
    fallback.hub.observeBus([{ type: "pipeline.stage", payload: { workItemId: "wi-2", stage: "discovery", status: "started" } }]);
    const started = stored(fallback.repo)[0];
    expect(started).toMatchObject({ t: "swarm.started", goal: { title: "Reading List", summary: "" } });
    expect(JSON.stringify(started)).not.toContain("wi-2");
    } finally {
      if (db && !db.isClosed()) db.close();
      db = null;
      fallbackRoot.cleanup();
    }
  });

  it("measures an artifact's tokens from its real file size (bytes / 4) and reports the fill from real counts", () => {
    const { hub, repo } = setup();
    const file = path.join(root.rootDir, "spec.md");
    fs.writeFileSync(file, "x".repeat(1_000));
    hub.observeBus([{ type: "artifact.file_created", payload: { kind: "spec", relativePath: "spec.md", filePath: file, label: "Spec", createdAt: 5 } }]);
    const update = stored(repo).find((event) => event.t === "context.updated");
    expect(update).toMatchObject({ t: "context.updated", items: [{ id: "spec.md", kind: "spec", tokens: 250 }], fill: 0.5 });
  });

  it("stores the decision readiness as settled of active and normalises the fill", () => {
    const { hub, repo } = setup();
    hub.observeBus([{ type: "discovery.readiness", payload: { workItemId: "wi", readiness: { known: { settledTotal: 8, activeDenominator: 20 } } } }]);
    const update = stored(repo).find((event) => event.t === "context.updated");
    expect(update).toMatchObject({ t: "context.updated", readiness: { settled: 8, total: 20 } });
    expect((update as { fill: number }).fill).toBeCloseTo(8 / 22, 10);
  });
});
