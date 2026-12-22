// covers: AREA-EXEC — concurrent builds keep their state separate
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TelemetryDb } from "@ef-harness/db/auxiliary-dbs/telemetry-db.js";
import * as portabilityBroker from "@ef-harness/portability/broker/index.js";
import { insertUsageReceipts } from "../../src/connections/usage-and-keys.js";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { NO_PROJECT_CONTEXT, ProjectContextRegistry } from "../../src/project/project-context-registry.js";
import { tempDir } from "@ef-harness/test-kit/temp.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("M2 Concurrent Builds (H11)", () => {
  it("evicts idle non-active project contexts while preserving active builds and NO_PROJECT_CONTEXT", async () => {
    let clock = 1_000;
    const closed: string[] = [];
    const activeSet = new Set<string>(["proj-active"]);
    const registry = new ProjectContextRegistry<{
      readonly id: string;
      close(): Promise<void>;
    }>(
      (projectId) => ({
        id: projectId,
        async close() {
          closed.push(projectId);
        },
      }),
      {
        now: () => clock,
        isActive: (_ctx, projectId) => activeSet.has(projectId),
      },
    );

    registry.get(NO_PROJECT_CONTEXT);
    registry.get("proj-idle");
    registry.get("proj-active");
    clock = 5_000;
    registry.get("proj-fresh");

    clock = 12_000;
    const evicted = await registry.evictIdle(10_000);
    expect(evicted).toEqual(["proj-idle"]);
    expect(closed).toEqual(["proj-idle"]);
    expect(registry.peek("proj-idle")).toBeUndefined();
    expect(registry.peek("proj-active")).toBeDefined();
    expect(registry.peek("proj-fresh")).toBeDefined();
    expect(registry.peek(NO_PROJECT_CONTEXT)).toBeDefined();
  });

  it("coordinates multi-project slot grants, foreground/interactive lane priority, and MachineWideSlotCoordinator limits", async () => {
    const multiBroker = new portabilityBroker.GlobalMultiProjectBroker(
      new portabilityBroker.InMemoryGlobalGrantStore(),
      { getCwnd: () => 2 },
      { pool2WarmSlots: 2, heavyLanePermits: 1, sessionProcessCap: 8 },
    );
    multiBroker.registerProject("proj-bg", "background");
    multiBroker.setForegroundProject("proj-fg");

    // Foreground interactive turn jumps ahead of background turn.
    multiBroker.enqueueProviderRequest({
      requestId: "req-bg",
      projectId: "proj-bg",
      connectionId: "conn-1",
      priorityClass: "background",
      enqueuedAtMs: 100,
    });
    multiBroker.enqueueProviderRequest({
      requestId: "req-fg-interactive",
      projectId: "proj-fg",
      connectionId: "conn-1",
      priorityClass: "interactive",
      enqueuedAtMs: 101,
    });
    const firstTurn = multiBroker.dispatchProviderTurn(102);
    expect(firstTurn?.requestId).toBe("req-fg-interactive");
    multiBroker.releaseProviderTurn("conn-1");
    expect(multiBroker.dispatchProviderTurn(103)?.requestId).toBe("req-bg");

    // Execution slots allow 2 concurrent projects up to pool2WarmSlots=2 and queue the 3rd until release.
    const slot1 = await multiBroker.acquireExecutionSlot({
      requestId: "att-1",
      projectId: "proj-fg",
      priorityClass: "foreground",
      enqueuedAtMs: 200,
      executionRole: "worker",
      needsHeavyLane: false,
    });
    const slot2 = await multiBroker.acquireExecutionSlot({
      requestId: "att-2",
      projectId: "proj-bg",
      priorityClass: "background",
      enqueuedAtMs: 201,
      executionRole: "worker",
      needsHeavyLane: false,
    });
    expect(multiBroker.slotCoordinator().snapshot().pool2InUse).toBe(2);

    let slot3Resolved = false;
    const slot3Promise = multiBroker
      .acquireExecutionSlot({
        requestId: "att-3",
        projectId: "proj-fg",
        priorityClass: "foreground",
        enqueuedAtMs: 202,
        executionRole: "worker",
        needsHeavyLane: false,
      })
      .then((token) => {
        slot3Resolved = true;
        return token;
      });
    await Promise.resolve();
    expect(slot3Resolved).toBe(false);

    slot1.release();
    const slot3 = await slot3Promise;
    expect(slot3Resolved).toBe(true);
    slot2.release();
    slot3.release();
    expect(multiBroker.slotCoordinator().snapshot().pool2InUse).toBe(0);
  });

  it("enforces global daily spend cap from TelemetryDb usage receipts", () => {
    const dir = tempDir("ef-m2-spend");
    dirs.push(dir);
    // The database drops entries older than its retention, so it gets the same fixed clock as the receipts.
    const telemetry = TelemetryDb.open({ filePath: path.join(dir, "telemetry.db"), now: () => Date.UTC(2026, 11, 6, 12, 0, 0) });
    try {
      const nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
      const yesterdayMs = nowMs - 24 * 60 * 60 * 1000;
      insertUsageReceipts(telemetry, [
        {
          projectId: "p1",
          taskId: "t-yest",
          attemptId: "a-yest",
          provider: "openai",
          model: "gpt-4o",
          inputTokens: 100,
          outputTokens: 50,
          cachedInputTokens: 0,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
          reasoningTokens: 0,
          costMicroUsd: 500_000,
          timestamp: yesterdayMs,
        },
        {
          projectId: "p2",
          taskId: "t-today",
          attemptId: "a-today",
          provider: "openai",
          model: "gpt-4o",
          inputTokens: 100,
          outputTokens: 50,
          cachedInputTokens: 0,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
          reasoningTokens: 0,
          costMicroUsd: 600_000,
          timestamp: nowMs,
        },
      ]);

      const underCap = new BuildCoordinator({
        projectRuntime: {} as never,
        modelGateway: {} as never,
        pipelineOrchestrator: {} as never,
        profileDir: dir,
        getBroker: () => null,
        getTelemetry: () => telemetry,
        globalDailySpendCapMicroUsd: 1_000_000,
        now: () => nowMs,
      });
      expect(underCap.checkGlobalDailySpendCap(nowMs)).toEqual({
        allowed: true,
        spentMicroUsd: 600_000,
        capMicroUsd: 1_000_000,
      });

      const overCap = new BuildCoordinator({
        projectRuntime: {} as never,
        modelGateway: {} as never,
        pipelineOrchestrator: {} as never,
        profileDir: dir,
        getBroker: () => null,
        getTelemetry: () => telemetry,
        globalDailySpendCapMicroUsd: 500_000,
        now: () => nowMs,
      });
      expect(overCap.checkGlobalDailySpendCap(nowMs)).toEqual({
        allowed: false,
        spentMicroUsd: 600_000,
        capMicroUsd: 500_000,
      });
    } finally {
      telemetry.close();
    }
  });
});
