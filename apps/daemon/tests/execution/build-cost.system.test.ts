// covers: AREA-COST — a build asks no model question twice, and runs no check again on files that did not change
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FinalAuditStore, planShards, type ShardInputs } from "@ef-harness/integrator";
import { GitWorkspace } from "@ef-harness/planner";
import { tempDir } from "@ef-harness/test-kit";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { readFeatureJourneys } from "../../src/execution/journey-check.js";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { saveWalkFixes } from "../../src/pipeline/plan-walk.js";
import { proveRedOnce } from "../../src/execution/build-coordinator-task.js";
import { wireSharedFiles } from "../../src/execution/merge-agent.js";
import { typeErrors } from "../../src/execution/project-setup.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager, type ActiveProjectRuntime } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";
import { seedMultiFeatureProject } from "./execution-test-helpers.js";
import { commit, git, initRepo, write } from "./landing-repo.js";

/** The level each worker run was given, and the edit it makes. */
const worker = vi.hoisted(() => ({ levels: [] as string[], edit: (() => undefined) as (worktree: string) => void }));
vi.mock("../../src/execution/coding-run.js", async (original) => ({
  ...(await original<typeof import("../../src/execution/coding-run.js")>()),
  codingEndpoint: async () => ({ baseConnection: { model: "m" }, connection: { model: "m" }, driver: {} }),
  runCodingWorker: async (...args: unknown[]) => {
    const input = args[4] as { level: string; worktreePath: string };
    worker.levels.push(input.level);
    worker.edit(input.worktreePath);
    return { result: null, stop: null };
  },
}));

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0).reverse()) close();
});

/** A project with two finished features, three general rules, and both features on harness/integration. */
async function project(scopes: readonly string[] = ["src/books", "src/lists"]) {
  const profileDir = tempProfile("ef-cost-prof-");
  const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
  const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
  closers.push(
    () => {
      try {
        fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // Windows can hold a worktree open for a moment.
      }
    },
    () => {
      manager.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    },
  );
  const runtime = await manager.createProject({ workspaceDir: tempDir("ef-cost-ws"), title: "Cost" });
  const root = runtime.workspaceDir;
  initRepo(root);
  commit(root, { "src/nav.ts": 'export const links = [{ href: "/" }];\n', "src/books/list.ts": "export const books = 1;\n", "src/lists/list.ts": "export const lists = 1;\n" }, "both features");
  git(root, "branch", "-f", "harness/integration", "HEAD");
  seedMultiFeatureProject(
    runtime.stateDb,
    ["books", "lists"].map((name, index) => ({
      featureId: `feat-${name}`,
      taskId: `task-${name}`,
      title: `Add ${name}`,
      state: "ACCEPTED",
      writeScope: [scopes[index]!],
      check: { checkId: `check-${name}`, entryPoint: `src/${name}/list.ts`, exportName: name, input: "x", expected: `${name}:x` },
    })),
  );
  for (const id of ["X-01", "X-04", "X-11"]) {
    runtime.stateDb.writer
      .prepare("INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev) VALUES (?, 'rule', 1, ?, ?, ?, '{}', 'active', 'cs-seed-final-audit', 1, 1)")
      .run([id, id, id, `rule text ${id}`]);
  }
  const gateway = createModelGateway({ projectId: runtime.projectId });
  const coordinator = new BuildCoordinator({
    projectRuntime: manager,
    modelGateway: gateway,
    pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
    profileDir,
    getBroker: () => opened.broker,
    openCodeBinaryPath: "no-such-opencode-binary",
  });
  const workspace = new GitWorkspace(root, path.join(profileDir, "slots"));
  return { root, runtime, coordinator, gateway, workspace };
}

async function shardsOf(made: Awaited<ReturnType<typeof project>>): Promise<ShardInputs> {
  const snapshot = await made.coordinator.readCheckoutSnapshot(made.root);
  return made.coordinator.buildShardInputs(made.runtime.stateDb, made.root, git(made.root, "rev-parse", "HEAD"), snapshot);
}

describe("the final check's model calls", () => {
  it("asks about all the general rules at once", async () => {
    const shards = planShards(await shardsOf(await project()));
    const rules = shards.filter((shard) => shard.kind === "rule");
    expect(rules).toHaveLength(1);
    expect(rules[0]!.requirements.map((item) => item.id)).toEqual(["X-01", "X-04", "X-11"]);
  });

  it("sends a feature its folder's files, not the whole project", async () => {
    const inputs = await shardsOf(await project());
    expect(inputs.features.find((slice) => slice.id === "feat-books")!.files.map((file) => file.path)).toEqual(["src/books/list.ts"]);
  });

  it("reviews a feature asked for in chat against the person's words, and forgets one taken back", async () => {
    const made = await project();
    const db = made.runtime.stateDb;
    db.writer.prepare("UPDATE nodes SET text = 'Add books I own', fields = '{\"source\":\"mid_build_steering\"}', version = version + 1 WHERE id = 'feat-books'").run([]);
    db.writer.prepare("UPDATE nodes SET status = 'retired', version = version + 1 WHERE kind IN ('requirement','spec_item')").run([]);
    const books = (await shardsOf(made)).features.find((slice) => slice.id === "feat-books")!;
    expect(books.requirements).toEqual([{ id: "feat-books", text: "Add books I own" }]);
    expect(made.coordinator.readCanonicalCatalog(db).requirementIds).toContain("feat-books");
    expect(readFeatureJourneys(db).map((journey) => journey.featureId)).toEqual(["feat-books", "feat-lists"]);
    db.setMeta("build_left_out_tasks", JSON.stringify(["task-books"]));
    expect(readFeatureJourneys(db).map((journey) => journey.featureId)).toEqual(["feat-lists"]);
  });

  it("reviews what the walk-through left to a task, and not for a task left out", async () => {
    const made = await project();
    const db = made.runtime.stateDb;
    db.writer.prepare("UPDATE nodes SET status = 'retired', version = version + 1 WHERE kind = 'rule'").run([]);
    saveWalkFixes(db, new Map([["task-books", ["Cancelling never frees the book. Free it on cancel."]], ["task-lists", ["The list is never sorted."]]]));
    const review = async () => planShards(await shardsOf(made)).find((shard) => shard.id === "feature:walk")?.requirements.map((item) => item.id);
    expect(await review()).toEqual(["walk-task-books-1", "walk-task-lists-1"]);
    expect(made.coordinator.readCanonicalCatalog(db).requirementIds).toEqual(expect.arrayContaining(["walk-task-books-1", "walk-task-lists-1"]));
    db.setMeta("build_left_out_tasks", JSON.stringify(["task-books"]));
    expect(await review()).toEqual(["walk-task-lists-1"]);
    expect(made.coordinator.readCanonicalCatalog(db).requirementIds).not.toContain("walk-task-books-1");
  });

  it("does not ask the same question about the same code twice", async () => {
    const made = await project();
    let calls = 0;
    made.gateway.adapterForRole = () =>
      ({ completeTurn: async () => ((calls += 1), { parsed: { missing: [], stubbed: [], unhandled_edge_cases: [], weak_checks: [], verdict: "complete" }, text: "{}" }) }) as unknown as ReturnType<typeof made.gateway.adapterForRole>;
    const snapshot = await made.coordinator.readCheckoutSnapshot(made.root);
    const inputs = await shardsOf(made);
    const catalog = made.coordinator.readCanonicalCatalog(made.runtime.stateDb);
    const store = FinalAuditStore.fromState(made.runtime.stateDb);
    const audit = () => made.coordinator.runLayerCAudit(made.runtime, store, store.beginRun(made.runtime.projectId), snapshot, catalog, inputs, { passed: true, findings: [], checks: [] } as never);

    await audit();
    const first = calls;
    await audit();
    store.close();

    expect(first).toBe(3); // two features and one for the rules
    expect(calls).toBe(first);
  });

  it("does not start the app again when only another part of the check failed", async () => {
    const made = await project();
    const started = vi.fn(async () => ({ summary: { ran: true, skipped: false, reason: "all routes clean" }, findings: [] }));
    made.coordinator.runLayerAAudit = async () => ({ passed: false, findings: [], checks: [] }) as never;
    made.coordinator.runLayerBAudit = started;
    made.coordinator.runLayerCAudit = async () => ({ summary: { ran: true, shardCount: 1, confirmedFindings: 0, discardedFindings: 0, llmTokens: 1 }, findings: [] });
    const check = () => made.coordinator.completionAudit(made.runtime, made.workspace, {}, "cli_tool", {} as never);

    await check();
    await check();

    expect(started).toHaveBeenCalledTimes(1);
  });

  it("is not run again on files that did not change since it passed", async () => {
    const made = await project();
    const asked = vi.fn(async () => ({ summary: { ran: true, shardCount: 1, confirmedFindings: 0, discardedFindings: 0, llmTokens: 1 }, findings: [] }));
    made.coordinator.runLayerAAudit = async () => ({ passed: true, findings: [], checks: [] }) as never;
    made.coordinator.runLayerCAudit = asked;
    const check = () => made.coordinator.completionAudit(made.runtime, made.workspace, {}, "cli_tool", {} as never);

    expect(await check()).toMatchObject({ passed: true });
    expect(await check()).toMatchObject({ passed: true });
    expect(asked).toHaveBeenCalledTimes(1);

    const next = commit(made.root, { "src/books/list.ts": "export const books = 2;\n" }, "a change");
    git(made.root, "update-ref", "refs/heads/harness/integration", next);
    await check();
    expect(asked).toHaveBeenCalledTimes(2);
  });
});

describe("checks on unchanged files", () => {
  function typedProject(): string {
    const repo = path.join(tempDir("ef-typed"), "app");
    initRepo(repo);
    write(repo, "node_modules/typescript/bin/tsc", "");
    commit(repo, { ".gitignore": "node_modules/\n", "tsconfig.json": "{}\n", "src/a.ts": "export const a = 1;\n" }, "start");
    return repo;
  }

  it("does not type check a change the compiler cannot see", async () => {
    const run = vi.fn(async () => ({ exitCode: 0, output: "" }));
    await typeErrors(typedProject(), ["styles/site.css", "README.md"], run);
    expect(run).not.toHaveBeenCalled();
  });

  it("does not type check the same files a second time once they passed", async () => {
    const repo = typedProject();
    const run = vi.fn(async () => ({ exitCode: 0, output: "" }));
    await typeErrors(repo, ["src/a.ts"], run);
    await typeErrors(repo, null, run);
    expect(run).toHaveBeenCalledTimes(1);

    write(repo, "src/a.ts", "export const a = 'not committed';\n");
    await typeErrors(repo, null, run);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not run a check again on the same base to see it fail", async () => {
    const made = await project();
    let runs = 0;
    const runner = { run: async () => ((runs += 1), { status: "fail", failure: "assertion", detail: null }) } as never;
    const checks = [{ checkId: "c1", checkVersion: 1, entryPoint: "src/books/list.ts", kind: "example", surface: "unit" }] as never;
    const base = git(made.root, "rev-parse", "harness/integration");
    const prove = (attempt: string) => proveRedOnce(made.coordinator, made.runtime, made.workspace, runner, checks, base, "task-books", attempt);

    const first = await prove("a1");
    const before = runs;
    expect(await prove("a2")).toEqual(first);
    expect(first.ok).toBe(true);
    expect(runs).toBe(before);
  });
});

describe("the agent that connects new pages", () => {
  it("is a mid-level one first, and the strongest only for a second try", async () => {
    const made = await project(["src/books/list.ts", "src/lists/list.ts"]);
    worker.levels.length = 0;
    worker.edit = () => undefined; // connects nothing, so there is a second try
    const needs = [{ featureId: "feat-books", kind: "nav" as const, path: "/books", symbol: "", files: ["src/books/list.ts"] }];
    made.runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
    const connection = await import("../../src/execution/coding-connection.js");
    vi.spyOn(connection, "resolveCodingConnection").mockResolvedValue({ kind: "app", model: "opencode:app/current" });

    await wireSharedFiles(made.coordinator, made.runtime as ActiveProjectRuntime, made.workspace, needs, ["feat-books"]);

    expect(worker.levels).toEqual(["L2", "L3"]);
    expect(execFileSync("git", ["-C", made.root, "show", "harness/integration:src/nav.ts"], { encoding: "utf8" })).not.toContain("/books");
  });
});
