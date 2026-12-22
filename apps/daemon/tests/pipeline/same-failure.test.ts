// covers: AREA-PIPELINE — P3: the same mistake twice does not go to the same model a third and fourth time
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeOpenProjectStateDbs, openProjectStateDb } from "@ef-harness/db";
import { tempDir } from "@ef-harness/test-kit";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { SpecExpansionStage } from "../../src/pipeline/spec-expansion-stage.js";
import { CanvasDaemonSession } from "../../src/canvas/session.js";
import { failureSignature } from "../../src/pipeline/failure-kind.js";

afterEach(() => vi.restoreAllMocks());

async function runFailing(gateway: Record<string, unknown>) {
  const rootDir = tempDir("same-failure");
  const stateDb = openProjectStateDb({ rootDir, projectId: "p" });
  const turns: string[] = [];
  let calls = 0;
  vi.spyOn(SpecExpansionStage.prototype, "run").mockImplementation(async () => {
    calls += 1;
    throw new Error(`Duplicate node id rule:M0${String(calls)}`);
  });
  const active = {
    projectId: "p",
    workItemId: "WI-PROJECT",
    stateDbPath: path.join(rootDir, "projects", "p", "state.db"),
    stateDb,
    phase: "planning",
    workspaceDir: tempDir("same-failure-ws"),
    title: "t",
    discovery: { repo: {} },
  };
  const orchestrator = new PipelineOrchestrator({
    projectRuntime: {
      activeProject: () => active,
      setPhase: () => undefined,
      saveActiveCard: () => undefined,
      listTurns: () => [],
      appendTurn: (turn: { text: string }) => turns.push(turn.text),
    } as never,
    modelGateway: gateway as never,
    canvasSessionFor: () => new CanvasDaemonSession({ stateDb }),
    maxAutoRetries: 3,
    disableZ3Wasm: true,
  });
  try {
    await orchestrator.run({ discoveryReadiness: { canStart: { ready: true, headline: "Ready", blockers: [] }, quality: { score: 1, tier: "solid", summary: "ok" } } as never });
    return { calls, turns };
  } finally {
    stateDb.close();
    closeOpenProjectStateDbs();
  }
}

const other = { kind: "api", id: "openai", model: "default", effort: "high" };

describe("the same failure twice", () => {
  it("is recognised whatever ids it quotes", () => {
    expect(failureSignature("planning", "Duplicate node id rule:M01")).toBe(failureSignature("planning", "Duplicate node id rule:M17"));
  });

  it("stops after the second time and says there is no other model", async () => {
    const { calls, turns } = await runFailing({});
    expect(calls).toBe(2);
    expect(turns.join(" ")).toContain("No other model is set up");
  });

  it("names the other model and does not switch without permission", async () => {
    const { calls, turns } = await runFailing({ otherConfiguredRoute: () => other, switchOnRepeatAllowed: () => false, useRunRoute: () => undefined });
    expect(calls).toBe(2);
    expect(turns.join(" ")).toContain("openai is also set up");
  });

  it("switches once when the user allowed it", async () => {
    const used: unknown[] = [];
    const { calls, turns } = await runFailing({ otherConfiguredRoute: () => other, switchOnRepeatAllowed: () => true, useRunRoute: (route: unknown) => used.push(route) });
    expect(calls).toBe(3);
    expect(used).toEqual([other, null]);
    expect(turns.join(" ")).toContain("switching to openai");
  });
});
