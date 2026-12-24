// covers: AREA-SWARM — swipematch replay reproduces the recorded run
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bindKnowledgeGraph, openProjectStateDb } from "@ef-harness/db";
import {
  authorTasks,
  buildTaskContextPacket,
  deterministicTaskDetail,
  planAuthorWorld,
  renderGoldPlanPack,
  type TaskAuthorPort,
} from "@ef-harness/planner";
import { ModelSessionStore, hasSessionTables, sessionDbFromWriter } from "../../src/models/model-session-store.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { parseTaskMarkdown, readTaskFiles, scorePlan } from "../../../../packages/planner/src/plan-quality/index.js";
import { swipeFixture } from "../../../../packages/planner/tests/task-author/fixture.js";
import { CassetteGateway, type CassetteEntry } from "./cassette-gateway.js";
import { cacheRegressions, readCacheBaseline, writeCacheBaseline } from "./cache-baseline.js";
import { PrefixCacheSimulator, tokenize } from "./prefix-cache-simulator.js";
import { tempDir } from "@ef-harness/test-kit";

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("PrefixCacheSimulator", () => {
  it("counts the longest stored unit the request fully starts with as hit", () => {
    const sim = new PrefixCacheSimulator(1);
    const a = tokenize("system guide snapshot first question");
    const first = sim.request(a, tokenize("first answer"));
    expect(first).toMatchObject({ inputTokens: 5, hitTokens: 0, missTokens: 5, outputTokens: 2 });
    // Same prefix, new tail: the stored input unit (5 words) is the hit.
    const second = sim.request(tokenize("system guide snapshot first question second ask"), tokenize("second answer"));
    expect(second).toMatchObject({ hitTokens: 5, missTokens: 2 });
    // A repair that continues after the first answer hits through the output boundary too (7 words).
    const repair = sim.request(tokenize("system guide snapshot first question first answer patch please"), []);
    expect(repair).toMatchObject({ hitTokens: 7, missTokens: 2 });
    // A request that diverges early hits only the shared start.
    expect(sim.request(tokenize("system guide other"), [])).toMatchObject({ hitTokens: 2, missTokens: 1 });
    // Whole cache blocks only: with 4-word blocks a 5-word match counts 4.
    const blocky = new PrefixCacheSimulator(4);
    blocky.request(tokenize("a b c d e f"), []);
    expect(blocky.request(tokenize("a b c d e x y"), [])).toMatchObject({ hitTokens: 4, missTokens: 3 });
  });
});

/** A planning run's task-author and narrative stages through the cassette gateway, offline. */
async function replay(entries: readonly CassetteEntry[], recording: boolean) {
  const input = swipeFixture();
  const world = planAuthorWorld(input);
  const rootDir = tempDir("ef-replay");
  dirs.push(rootDir);
  const stateDb = openProjectStateDb({ projectId: `swipematch-replay-${recording ? "record" : "replay"}`, rootDir });
  closers.push(() => {
    if (!stateDb.isClosed()) stateDb.close();
  });
  const taskAnswer = (volatile: string): Record<string, unknown> | undefined => {
    const id = /"task":\{"id":"([^"]+)"/.exec(volatile)?.[1];
    return id === undefined ? undefined : { ...deterministicTaskDetail(buildTaskContextPacket(world, id)), basis: "model" };
  };
  const narrativeAnswer = (volatile: string): Record<string, unknown> | undefined => {
    const slug = /"section":"([^"]+)"/.exec(volatile)?.[1];
    if (slug === undefined) return undefined;
    // Cite the first plan id the section context shows, so the answer always cites something real. The overview shows
    // none before features are planned, so it cites the seeded decision: an id that is not in the plan is rejected.
    const cited = /"id":"([^"]+)"/.exec(volatile)?.[1] ?? "D-0001";
    return { paragraphs: [{ text: `Recorded text for ${slug}.`, cites: [cited] }] };
  };
  const gateway = new CassetteGateway(
    entries,
    (role, volatile) => (role === "taskAuthor" ? taskAnswer(volatile) : role === "narrativeWriter" ? narrativeAnswer(volatile) : undefined),
    recording,
  );
  const sessionDb = sessionDbFromWriter(stateDb.writer);
  if (!hasSessionTables(sessionDb)) throw new Error("session tables missing");
  const store = new ModelSessionStore(sessionDb, () => 1_000_000);

  const planning = Object.create(PlanningStage.prototype) as Record<string, unknown>;
  planning.modelGateway = { sessions: (s: ModelSessionStore) => gateway.sessions(s) };
  planning.stateDb = stateDb;
  planning.now = () => 1_000_000;
  const taskPort = (planning as unknown as { taskAuthorPort(): TaskAuthorPort | undefined }).taskAuthorPort();
  if (taskPort === undefined) throw new Error("no task author port");
  const tasks = await authorTasks({ world, port: taskPort, parallelism: 1 });

  const arch = Object.create(ArchitectureStage.prototype) as Record<string, unknown>;
  arch.modelGateway = { sessions: (s: ModelSessionStore) => gateway.sessions(s) };
  arch.stateDb = stateDb;
  arch.now = () => 1_000_000;
  void store;
  bindKnowledgeGraph(stateDb).commitChangeSet({
    origin: "planner",
    author: "replay-seed",
    summary: "seed the plan nodes the narrative reads",
    nodes: [...new Map(input.nodes.map((node) => [node.id, node] as const)).values()]
      .filter((node) => ["feature", "decision", "arch_node", "contract"].includes(node.kind))
      .filter((node) => (stateDb.writer.all("SELECT id FROM nodes WHERE id = ?", [node.id]) as unknown[]).length === 0)
      .map((node) => ({ op: "create" as const, id: node.id, kind: node.kind, title: node.title, text: node.text, status: "active", fields: node.fields })),
    edges: [],
  });
  await (arch as unknown as { writeNarrativeDocs(revisionId: string, draft: string | undefined): Promise<void> }).writeNarrativeDocs("replay-1", undefined);

  const dir = tempDir("ef-replay-md");
  dirs.push(dir);
  const nodes = [
    ...input.nodes,
    ...world.tasks.map((task) => ({ id: task.id, kind: "task", title: task.title, text: "", status: "active", fields: { detail: tasks.get(task.id)!.detail } })),
  ];
  renderGoldPlanPack(dir, { ...input, nodes });
  const md = readTaskFiles(dir);
  const score = scorePlan(md, {
    contracts: world.contracts.map((contract) => ({ id: contract.id })),
    entities: world.entities.map((entity) => entity.table),
    ruleIds: [...world.rules.map((rule) => rule.id), "arch:conventions", "arch:topology"],
  });
  return { gateway, tasks, starterTasks: world.tasks.filter((task) => task.type === "phase0").length, score, tasksParsed: parseTaskMarkdown(md).length };
}

function ratioOf(row: { hit: number; miss: number } | undefined): number {
  return row === undefined || row.hit + row.miss === 0 ? 0 : row.hit / (row.hit + row.miss);
}

describe("cache baseline gate", () => {
  const baseline = { schema: "cache-replay-baseline@1" as const, fixture: "f", tolerancePoints: 5, hitRatio: { taskAuthor: 0.8, narrativeWriter: 0.6 } };

  it("passes at the baseline, inside the tolerance, and on any improvement", () => {
    expect(cacheRegressions(baseline, { taskAuthor: 0.8, narrativeWriter: 0.6 })).toEqual([]);
    expect(cacheRegressions(baseline, { taskAuthor: 0.76, narrativeWriter: 0.55 })).toEqual([]);
    expect(cacheRegressions(baseline, { taskAuthor: 0.95, narrativeWriter: 0.9, extraRole: 0.1 })).toEqual([]);
  });

  it("fails when a role drops more than 5 points or disappears", () => {
    const problems = cacheRegressions(baseline, { taskAuthor: 0.74 });
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^taskAuthor: simulated cache hit ratio fell to 74\.0% from the 80\.0% baseline/);
    expect(problems[1]).toMatch(/^narrativeWriter: no longer appears/);
  });

  it("has a committed baseline for every replayed role", () => {
    const committed = readCacheBaseline();
    expect(committed.schema).toBe("cache-replay-baseline@1");
    expect(Object.keys(committed.hitRatio).sort()).toEqual(["narrativeWriter", "taskAuthor"]);
  });
});

describe("swipematch replay (offline)", () => {
  it("records once, then replays with zero misses, simulated cache hits and a report", async () => {
    const recorded = await replay([], true);
    const entries = recorded.gateway.cassette;
    expect(entries.length).toBeGreaterThan(10);

    const replayed = await replay(entries, false);
    const report = replayed.gateway.report();
    expect(report.missing).toEqual([]);
    // The starter-file task is written from its recipe, without a model call; every other task is asked for once.
    const asked = [...replayed.tasks.values()].filter((item) => item.basis === "model");
    expect(asked).toHaveLength(replayed.tasks.size - replayed.starterTasks);
    expect(report.stages.taskAuthor?.calls).toBe(asked.length);
    expect(report.stages.narrativeWriter?.calls).toBeGreaterThan(0);

    const row = report.stages.taskAuthor!;
    const hitRatio = row.hit / (row.hit + row.miss);
    expect(row.hit + row.miss).toBe(row.input);
    // The fan-out target is 80% on a real plan. This 14-task fixture has tiny per-feature context, so the
    // first call of each feature (a cache write) weighs more; it must still stay above 75%.
    expect(hitRatio).toBeGreaterThanOrEqual(0.75);
    expect(replayed.score.mean).toBeGreaterThanOrEqual(8);

    // CI gate: no role may lose more than 5 points of simulated cache hits against the committed baseline.
    const measured = Object.fromEntries(Object.entries(report.stages).map(([role, stage]) => [role, ratioOf(stage)]));
    if (process.env.EF_UPDATE_CACHE_BASELINE === "1") writeCacheBaseline(measured, { fixture: "swipematch" });
    expect(cacheRegressions(readCacheBaseline(), measured)).toEqual([]);

    const out = process.env.EF_REPLAY_REPORT;
    if (out !== undefined && out.length > 0) {
      const totals = Object.values(report.stages).reduce((sum, stage) => ({ input: sum.input + stage.input, output: sum.output + stage.output }), { input: 0, output: 0 });
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(
        out,
        JSON.stringify(
          {
            stages: report.stages,
            missing: report.missing,
            totalTokens: totals.input + totals.output,
            cacheHitRatio: { taskAuthor: hitRatio, narrativeWriter: ratioOf(report.stages.narrativeWriter) },
            targets: { fanOutHitRatio: 0.8, fixtureFloor: 0.75, rubricMean: 8 },
            rubric: { mean: replayed.score.mean, min: replayed.score.min },
            gates: { tasksParsed: replayed.tasksParsed, zeroMisses: report.missing.length === 0 },
          },
          null,
          2,
        ),
        "utf8",
      );
    }
  });

  it("lists a request with no recording as missing instead of calling a model", async () => {
    const gateway = new CassetteGateway([], () => undefined);
    const store = (() => {
      const rootDir = tempDir("ef-replay-miss");
      dirs.push(rootDir);
      const db = openProjectStateDb({ projectId: "miss", rootDir });
      closers.push(() => {
        if (!db.isClosed()) db.close();
      });
      return new ModelSessionStore(sessionDbFromWriter(db.writer), () => 1);
    })();
    const session = gateway.sessions(store).open({ projectId: "miss", stage: "t", key: "k", revision: "r", role: "taskAuthor", rolePrompt: "role", stageGuide: "guide" });
    await expect(session.ask({ instruction: "hello", taskProfile: { kind: "planning" } })).rejects.toThrow(/cassette miss/);
    expect(gateway.report().missing).toHaveLength(1);
  });
});
