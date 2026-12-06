import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openProjectStateDb } from "@ef-harness/db";
import { ModelSessions } from "../../src/models/model-session.js";
import { layoutToTurn } from "../../src/models/prompt-layout.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

interface Call {
  role: string;
  taskKind: string | undefined;
  system: string;
  /** The project tier (system block 2). */
  project: string;
  messages: Array<{ role: string; text: string }>;
}

function harness() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-feature-sessions-"));
  dirs.push(rootDir);
  const stateDb = openProjectStateDb({ projectId: "proj", rootDir });
  closers.push(() => {
    if (!stateDb.isClosed()) stateDb.close();
  });
  const calls: Call[] = [];
  const respond = (role: string, kind: string | undefined): Record<string, unknown> => {
    if (kind === "patch_repair") return { patch: [{ op: "add", path: "/note", value: "still wrong" }] };
    return role === "executing" ? {} : { schema: "feature-planner@1", tasks: [], marker: "PLANNER_OUTPUT_MARKER" };
  };
  const gateway = {
    adapterForRole: () => ({ completeTurn: () => Promise.reject(new Error("sessions must be used")) }),
    sessions: (store: ConstructorParameters<typeof ModelSessions>[1]) =>
      new ModelSessions(
        {
          async completeRoleTurn(role, input) {
            const turn = layoutToTurn(input.layout!);
            const isOracle = turn.messages[0]!.text.includes("oracle-author@1");
            calls.push({
              role: isOracle ? "oracle" : "planner",
              taskKind: input.taskProfile?.kind,
              system: turn.systemPrompt,
              project: turn.zone2,
              messages: turn.messages.map((m) => ({ role: m.role, text: m.text })),
            });
            const parsed = isOracle
              ? { schema: "oracle-author@1", held_back: [], rubrics: [] }
              : respond("planner", input.taskProfile?.kind);
            return {
              role,
              provider: "deepseek",
              model: "fake",
              text: JSON.stringify(parsed),
              parsed,
              usage: {
                inputTokens: 10,
                outputTokens: 1,
                cacheCreationInputTokens: 0,
                cacheReadInputTokens: 0,
                reasoningTokens: 0,
                totalTokens: 11,
                costMicroUsd: 0,
              },
              costMicroUsd: 0,
            } as never;
          },
        },
        store,
      ),
  };
  const stage = Object.create(PlanningStage.prototype) as Record<string, unknown>;
  stage.modelGateway = gateway;
  stage.stateDb = stateDb;
  stage.now = () => 1_000_000;
  stage.deterministicFallbackCount = 0;
  const snapshot = { features: [{ id: "F-A", title: "A" }, { id: "F-B", title: "B" }], contracts: [], entities: [], limits: {} };
  const model = (
    stage as unknown as {
      guardFeatureModel(inner: null, snapshot: unknown): { complete(request: unknown): Promise<unknown> };
    }
  ).guardFeatureModel(null, snapshot);
  return { model, calls, stateDb };
}

const plannerRequest = (featureId: string) => ({
  role: "feature-planner@1",
  input: { featureId, featureTitle: featureId, requirements: [], contracts: [], entities: [] },
  repair: null,
});
const oracleRequest = (featureId: string) => ({
  role: "oracle-author@1",
  input: { featureId, requirements: [{ id: "REQ-1", title: "t" }], visibleExamples: [] },
  repair: null,
});

describe("feature planner and oracle sessions", () => {
  it("repairs by patch on the same conversation: the first output is an assistant turn", async () => {
    const { model, calls } = harness();
    await model.complete(plannerRequest("F-A")).catch(() => undefined);

    expect(calls.map((c) => c.taskKind)).toEqual(["planning", "patch_repair", "patch_repair"]);
    const [first, repair1, repair2] = calls;
    const prefix = first!.messages; // snapshot + feature input
    expect(repair1!.messages.slice(0, prefix.length)).toEqual(prefix);
    expect(repair1!.messages[prefix.length]).toMatchObject({ role: "assistant" });
    expect(repair1!.messages[prefix.length]!.text).toContain("PLANNER_OUTPUT_MARKER");
    expect(repair1!.messages.at(-1)!.text).toContain("RFC 6902");
    // The input is not resent: it appears exactly once across the repair request.
    expect(repair1!.messages.filter((m) => m.text.includes('"featureTitle"'))).toHaveLength(1);
    // The second repair continues the same conversation.
    expect(repair2!.messages.slice(0, repair1!.messages.length)).toEqual(repair1!.messages);
  });

  it("two feature forks share identical leading messages and never see each other", async () => {
    const { model, calls } = harness();
    await Promise.all([model.complete(plannerRequest("F-A")).catch(() => undefined), model.complete(plannerRequest("F-B")).catch(() => undefined)]);
    const firsts = calls.filter((c) => c.taskKind === "planning");
    expect(firsts).toHaveLength(2);
    expect(firsts[0]!.system).toBe(firsts[1]!.system);
    // The project tier is the same bytes for both forks, and so is the role message that opens the conversation.
    expect(firsts[0]!.project).toBe(firsts[1]!.project);
    expect(firsts[0]!.project).toContain("<project_snapshot");
    expect(firsts[0]!.messages[0]).toEqual(firsts[1]!.messages[0]);
    expect(firsts[0]!.messages[0]!.text).toContain("<role_and_stage_instructions>");
    expect(firsts[0]!.messages[1]).not.toEqual(firsts[1]!.messages[1]);
    const fa = calls.filter((c) => c.messages.some((m) => m.text.includes('"featureId":"F-A"')));
    expect(fa.every((c) => c.messages.every((m) => !m.text.includes('"featureId":"F-B"')))).toBe(true);
  });

  it("keeps the oracle in its own session with no planner output and no project snapshot", async () => {
    const { model, calls, stateDb } = harness();
    await model.complete(plannerRequest("F-A")).catch(() => undefined);
    await model.complete(oracleRequest("F-A")).catch(() => undefined);
    const oracle = calls.filter((c) => c.role === "oracle");
    expect(oracle.length).toBeGreaterThanOrEqual(1);
    for (const call of oracle) {
      const text = call.messages.map((m) => m.text).join("\n");
      expect(text).not.toContain("PLANNER_OUTPUT_MARKER");
      expect(text).not.toContain("<project_snapshot");
      expect(call.project).not.toContain("<project_snapshot");
      expect(call.messages[0]!.text).not.toContain("feature-planner@1");
    }
    const rows = stateDb.writer.all("SELECT stage, key, parent_id FROM model_sessions ORDER BY stage, key") as Array<{
      stage: string;
      key: string;
      parent_id: string | null;
    }>;
    const oracleRow = rows.find((row) => row.stage === "oracle");
    expect(oracleRow).toMatchObject({ key: "F-A", parent_id: null });
    expect(rows.find((row) => row.stage === "planning" && row.key === "F-A")?.parent_id).not.toBeNull();
  });
});
