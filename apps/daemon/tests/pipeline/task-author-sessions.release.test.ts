// covers: AREA-PLAN — task author sessions write tasks per feature
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  authorTasks,
  buildTaskContextPacket,
  deterministicTaskDetail,
  planAuthorWorld,
  renderGoldPlanPack,
  type StoredTaskDetail,
  type TaskAuthorPort,
} from "@ef-harness/planner";
import { ModelSessions } from "../../src/models/model-session.js";
import { layoutToTurn } from "../../src/models/prompt-layout.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { parseTaskMarkdown, readTaskFiles, scorePlan } from "../../../../packages/planner/src/plan-quality/index.js";
import { swipeFixture } from "../../../../packages/planner/tests/task-author/fixture.js";
import { tempDir } from "@ef-harness/test-kit";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("task-author-sessions");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

interface Call {
  taskKind: string | undefined;
  role: string;
  messages: Array<{ role: string; text: string }>;
}

const USAGE = { inputTokens: 10, outputTokens: 1, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, reasoningTokens: 0, totalTokens: 11, costMicroUsd: 0 };

/** A gateway that replays model answers by task id. `broken` tasks first answer with a bad citation. */
function harness(options: { broken?: ReadonlySet<string>; neverFixed?: ReadonlySet<string> } = {}) {
  const input = swipeFixture();
  const world = planAuthorWorld(input);
  const { stateDb } = stateDbPool.open();
  const calls: Call[] = [];
  const good = (taskId: string): Record<string, unknown> => ({
    ...deterministicTaskDetail(buildTaskContextPacket(world, taskId)),
    basis: "model",
  });
  const gateway = {
    sessions: (store: ConstructorParameters<typeof ModelSessions>[1]) =>
      new ModelSessions(
        {
          async completeRoleTurn(role, request) {
            const turn = layoutToTurn(request.layout!);
            calls.push({ taskKind: request.taskProfile?.kind, role, messages: turn.messages.map((m) => ({ role: m.role, text: m.text })) });
            const taskId = String(request.taskId);
            let parsed: Record<string, unknown>;
            if (request.taskProfile?.kind === "patch_repair") {
              parsed = options.neverFixed?.has(taskId)
                ? { patch: [{ op: "replace", path: "/acceptance", value: "Reject invalid input before any write." }] }
                : { patch: [{ op: "replace", path: "/invariants/0/source_id", value: "arch:conventions" }] };
            } else {
              parsed = good(taskId);
              if (options.broken?.has(taskId) || options.neverFixed?.has(taskId)) {
                const invariants = (parsed.invariants as Array<Record<string, unknown>>).map((item, index) => (index === 0 ? { ...item, source_id: "NOPE-1" } : item));
                parsed = { ...parsed, invariants };
              }
            }
            return { role, provider: "deepseek", model: "fake", text: JSON.stringify(parsed), parsed, usage: USAGE, costMicroUsd: 0 } as never;
          },
        },
        store,
      ),
  };
  const stage = Object.create(PlanningStage.prototype) as Record<string, unknown>;
  stage.modelGateway = gateway;
  stage.stateDb = stateDb;
  stage.now = () => 1_000_000;
  const port = (stage as unknown as { taskAuthorPort(): TaskAuthorPort | undefined }).taskAuthorPort();
  if (port === undefined) throw new Error("the stage could not build a task author port");
  return { world, input, port, calls };
}

/** The task a call is about: the first one in its last message. Later ones are only mentioned, as neighbours. */
function writtenTask(call: Call): string | undefined {
  return /"task":\{"id":"([^"]+)"/.exec(call.messages.at(-1)!.text)?.[1];
}

/** The tasks a model writes: all but the starter files, which come from EF's own recipe. */
function modelTasks(world: ReturnType<typeof planAuthorWorld>) {
  return world.tasks.filter((task) => task.type !== "phase0");
}

describe("Q06: task author on the model, with cached forks and patch repair", () => {
  it("replays recorded answers with zero live calls and hits the rubric targets", async () => {
    const { world, input, port, calls } = harness();
    const result = await authorTasks({ world, port, parallelism: 3 });
    expect(result.size).toBe(world.tasks.length);
    // The starter-file tasks are EF's own recipe: they never cost a call. Every other task costs exactly one.
    const written = modelTasks(world);
    expect(written.length).toBeGreaterThan(5);
    for (const task of world.tasks) {
      const wanted = task.type === "phase0" ? ["derived", 0] : ["model", 1];
      expect([result.get(task.id)!.basis, result.get(task.id)!.modelCalls], task.id).toEqual(wanted);
    }
    expect(calls).toHaveLength(written.length);

    const dir = tempDir("ef-task-author-md");
    dirs.push(dir);
    const nodes = [
      ...input.nodes,
      ...world.tasks.map((task) => ({ id: task.id, kind: "task", title: task.title, text: "", status: "active", fields: { detail: result.get(task.id)!.detail } })),
    ];
    renderGoldPlanPack(dir, { ...input, nodes });
    const md = readTaskFiles(dir);
    expect(parseTaskMarkdown(md).length).toBeGreaterThan(10);
    const score = scorePlan(md, {
      contracts: world.contracts.map((contract) => ({ id: contract.id })),
      entities: world.entities.map((entity) => entity.table),
      ruleIds: [...world.rules.map((rule) => rule.id), "arch:conventions", "arch:topology"],
    });
    // A setup task is EF's own short text: nothing is made up there to satisfy the score.
    const setup = new Set(world.tasks.filter((task) => task.type === "phase0").map((task) => task.title));
    const scored = score.tasks.filter((task) => !setup.has(task.title));
    expect(scored.reduce((sum, task) => sum + task.score, 0) / scored.length).toBeGreaterThanOrEqual(8);
    expect(score.min).toBeGreaterThanOrEqual(6);
  });

  it("forks of one feature share their leading messages and never see each other", async () => {
    const { world, port, calls } = harness();
    await authorTasks({ world, port, parallelism: 1 });
    const written = modelTasks(world);
    const featureId = written[0]!.featureId;
    const siblings = written.filter((task) => task.featureId === featureId);
    expect(siblings.length).toBeGreaterThan(1);
    const mine = calls.filter((call) => siblings.some((task) => writtenTask(call) === task.id));
    expect(mine.length).toBe(siblings.length);
    const lead = mine[0]!.messages.slice(0, -1);
    expect(lead.length).toBeGreaterThanOrEqual(3);
    for (const call of mine) expect(call.messages.slice(0, lead.length)).toEqual(lead);
    expect(lead.some((message) => message.text.includes("Feature context"))).toBe(true);
    // Two tasks of the same feature never see each other's task part.
    for (const call of mine) {
      const seen = call.messages.filter((message) => message.text.startsWith("Write task-detail@1"));
      expect(seen).toHaveLength(1);
    }
    // The plan-wide part is the same snapshot message for every task of every feature.
    expect(new Set(calls.map((call) => call.messages[0]!.text)).size).toBe(1);
  });

  it("makes zero model calls when the packets are unchanged", async () => {
    const { world, port, calls } = harness();
    const first = await authorTasks({ world, port });
    const callsAfterFirst = calls.length;
    const stored = new Map<string, StoredTaskDetail>(
      [...first.values()].map((item) => [item.taskId, { detail: item.detail, hash: item.hash, basis: item.basis }]),
    );
    const second = await authorTasks({ world, port, stored });
    expect(calls.length).toBe(callsAfterFirst);
    expect([...second.values()].every((item) => item.modelCalls === 0)).toBe(true);
    expect(modelTasks(world).every((task) => second.get(task.id)!.cached)).toBe(true);
  });

  it("repairs a bad citation by patch on the same conversation", async () => {
    const { world, port, calls } = harness({ broken: new Set(["F-Auth-leaf-0"]) });
    const result = await authorTasks({ world, port });
    const item = result.get("F-Auth-leaf-0")!;
    expect(item.basis).toBe("model");
    expect(item.repairs).toBe(1);
    expect(calls.filter((call) => call.taskKind === "patch_repair")).toHaveLength(1);
  });

  it("falls back to the deterministic author after two failed repairs and marks it derived", async () => {
    const { world, port, calls } = harness({ neverFixed: new Set(["F-Deck-leaf-1"]) });
    const reasons: string[] = [];
    const result = await authorTasks({ world, port, onFallback: (id, reason) => reasons.push(`${id}: ${reason}`) });
    const item = result.get("F-Deck-leaf-1")!;
    expect(item.basis).toBe("derived");
    expect(item.repairs).toBe(2);
    expect(calls.filter((call) => call.taskKind === "patch_repair")).toHaveLength(2);
    expect(reasons).toHaveLength(1);
    expect(result.get("F-Deck-leaf-0")!.basis).toBe("model");
  });
});
