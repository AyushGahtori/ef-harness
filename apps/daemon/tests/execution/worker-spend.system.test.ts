// covers: AREA-COST — what a command-line worker reports it cost is recorded, and Claude Code on a per-token key has an estimate
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { TelemetryDb } from "@ef-harness/db";
import { tempDir } from "@ef-harness/test-kit";
import { noteClaudeAuthStatus } from "../../src/connections/cli-command-catalog.js";
import { recordReportedSpend } from "../../src/execution/coding-run.js";
import { projectSpendSince } from "../../src/execution/daily-spend.js";
import { dispatchForeignRuntimeAttempt, type ForeignRuntimeDispatchInput, type ReportedSpend } from "../../src/execution/foreign-runtime-registry.js";
import type { ModelGateway } from "../../src/models/model-gateway.js";
import { buildCostForecast } from "../../src/pipeline/pipeline-orchestrator-execute.js";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";

vi.mock("../../src/connections/cli-structured-turn.js", () => ({
  cliBillsPerToken: async () => true,
  runCliTurn: async () => ({ runId: "run-1", billedCostUsd: 0.42, usage: { inputTokens: 900, outputTokens: 80, reasoningTokens: 0, cachedInputTokens: 100 } }),
}));

describe("a command-line worker's bill", () => {
  it("is handed on by the dispatch and counts in today's spending", async () => {
    let billed: ReportedSpend | undefined;
    await dispatchForeignRuntimeAttempt({
      runtime: "copilot",
      brief: "do it",
      writeScope: ["src"],
      worktreePath: tempDir("ef-spend-wt"),
      connection: { model: "claude-sonnet-5-6" },
      onBilled: (spend) => {
        billed = spend;
      },
    } as unknown as ForeignRuntimeDispatchInput);
    expect(billed).toEqual({ costUsd: 0.42, inputTokens: 900, outputTokens: 80, cachedTokens: 100 });

    const profile = tempDir("ef-spend");
    const file = path.join(profile, "projects", "p1", "telemetry.db");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const telemetryDb = TelemetryDb.open({ filePath: file });
    try {
      recordReportedSpend({ projectId: "p1", telemetryDb } as unknown as ActiveProjectRuntime, { featureId: "f", taskId: "t", tool: "copilot", model: "m", at: Date.now() }, billed!);
      expect(projectSpendSince(profile, 0)).toBe(420_000);
    } finally {
      telemetryDb.close();
    }
  });
});

describe("the estimate with Claude Code doing the work", () => {
  const gateway = {
    routingSummary: () => ({ spentMicroUsd: 0, capMicroUsd: 10_000_000, routes: { worker: { kind: "cli", id: "claude-code", model: "claude-sonnet-5-6" } } }),
  } as unknown as ModelGateway;

  it("is a real figure on a per-token key and nothing on a plan", () => {
    noteClaudeAuthStatus('{"loggedIn":true,"authMethod":"api_key"}');
    expect(buildCostForecast(gateway, 20).estimatedBuildCostUsd).toBeGreaterThan(1);
    noteClaudeAuthStatus('{"loggedIn":true,"authMethod":"claude.ai"}');
    expect(buildCostForecast(gateway, 20).estimatedBuildCostUsd).toBe(0);
  });
});
