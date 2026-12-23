// covers: AREA-AUDIT — a final check that did not look at everything is never remembered as passed
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GitWorkspace } from "@ef-harness/planner";
import { tempDir } from "@ef-harness/test-kit";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";
import { seedMultiFeatureProject } from "./execution-test-helpers.js";
import { commit, git, initRepo } from "./landing-repo.js";

/** What the git-backed rule check and the journey runner do in the next run. */
const fake = vi.hoisted(() => ({ rulesFail: false, journeyCrashes: false }));
vi.mock("../../src/execution/rule-static-checks.js", async (original) => ({
  ...(await original<typeof import("../../src/execution/rule-static-checks.js")>()),
  staticRuleViolations: async () => {
    if (fake.rulesFail) throw new Error("git timed out");
    return [];
  },
}));
vi.mock("../../src/execution/journey-check.js", async (original) => ({
  ...(await original<typeof import("../../src/execution/journey-check.js")>()),
  runJourneys: async (input: { journeys: readonly { featureId: string; title: string }[] }) =>
    input.journeys.map((journey) =>
      fake.journeyCrashes
        ? { featureId: journey.featureId, title: journey.title, status: "not_tested", detail: "the test itself failed: boom", couldNotRun: true }
        : { featureId: journey.featureId, title: journey.title, status: "passed", detail: "" },
    ),
}));

const closers: (() => void)[] = [];
afterEach(() => {
  fake.rulesFail = false;
  fake.journeyCrashes = false;
  vi.unstubAllEnvs();
  for (const close of closers.splice(0).reverse()) close();
});

async function project() {
  const profileDir = tempProfile("ef-memory-prof-");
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
  const runtime = await manager.createProject({ workspaceDir: tempDir("ef-memory-ws"), title: "Memory" });
  const root = runtime.workspaceDir;
  initRepo(root);
  commit(root, { "src/books/list.ts": "export const books = 1;\n" }, "the feature");
  git(root, "branch", "-f", "harness/integration", "HEAD");
  seedMultiFeatureProject(runtime.stateDb, [
    {
      featureId: "feat-books",
      taskId: "task-books",
      title: "Feature feat-books",
      state: "ACCEPTED",
      writeScope: ["src/books"],
      check: { checkId: "check-books", entryPoint: "src/books/list.ts", exportName: "books", input: "x", expected: "books:x" },
    },
  ]);
  const gateway = createModelGateway({ projectId: runtime.projectId });
  const coordinator = new BuildCoordinator({
    projectRuntime: manager,
    modelGateway: gateway,
    pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
    profileDir,
    getBroker: () => opened.broker,
    openCodeBinaryPath: "no-such-opencode-binary",
  });
  coordinator.runLayerAAudit = async () => ({ passed: true, findings: [], checks: [] }) as never;
  const workspace = new GitWorkspace(root, path.join(profileDir, "slots"));
  const check = () => coordinator.completionAudit(runtime, workspace, {}, "cli_tool", {} as never);
  return { coordinator, gateway, runtime, check };
}

/** A reviewer that gives the listed replies first, then clean ones. */
function reviewer(made: Awaited<ReturnType<typeof project>>, replies: unknown[]): () => number {
  let calls = 0;
  made.gateway.adapterForRole = () =>
    ({
      completeTurn: async () => {
        calls += 1;
        return { parsed: replies.length > 0 ? replies.shift() : { missing: [], stubbed: [], unhandled_edge_cases: [], weak_checks: [], verdict: "complete" }, text: "{}" };
      },
    }) as unknown as ReturnType<typeof made.gateway.adapterForRole>;
  return () => calls;
}

const cutOff = { nonsense: true };

describe("remembering a passed final check", () => {
  it("asks a cut-off part of the review once more and then remembers the pass", async () => {
    const made = await project();
    const calls = reviewer(made, [cutOff]);
    const first = await made.check();
    expect(first.notChecked).toBeUndefined();
    expect(first.layerC?.incompleteShards).toBeUndefined();
    expect(calls()).toBe(2);
    await made.check();
    expect(calls()).toBe(2);
  });

  it("names a part that stayed unread, keeps no pass, and asks again next time", async () => {
    const made = await project();
    const calls = reviewer(made, [cutOff, cutOff]);
    const first = await made.check();
    expect(first.notChecked).toEqual(['the code review of "Feature feat-books"']);
    const second = await made.check();
    expect(calls()).toBe(3); // the bad reply was not kept
    expect(second.notChecked).toBeUndefined();
  });

  it("keeps no pass when the general rules could not be checked", async () => {
    const made = await project();
    reviewer(made, []);
    fake.rulesFail = true;
    expect((await made.check()).notChecked).toEqual(["the general code rules"]);
    fake.rulesFail = false;
    expect((await made.check()).notChecked).toBeUndefined();
  });

  it("keeps no pass when a journey's test crashed", async () => {
    const made = await project();
    reviewer(made, []);
    fake.journeyCrashes = true;
    const first = await made.check();
    expect(first.notChecked).toEqual(['using "Feature feat-books"']);
    fake.journeyCrashes = false;
    const second = await made.check();
    expect(second.notChecked).toBeUndefined();
    expect(second.behaviour?.tested).toHaveLength(1);
  });

  it("checks again under a newer EF or another reviewer model", async () => {
    const made = await project();
    reviewer(made, []);
    const layerA = vi.fn(async () => ({ passed: true, findings: [], checks: [] }));
    made.coordinator.runLayerAAudit = layerA as never;
    vi.stubEnv("EF_HARNESS_BUILD_STAMP", "one");
    await made.check();
    await made.check();
    expect(layerA).toHaveBeenCalledTimes(1);

    vi.stubEnv("EF_HARNESS_BUILD_STAMP", "two");
    await made.check();
    expect(layerA).toHaveBeenCalledTimes(2);

    const routing = made.gateway.routingSummary.bind(made.gateway);
    made.gateway.routingSummary = () => ({ ...routing(), roles: { ...routing().roles, discoveryStrongerReviewer: "another-model" } });
    await made.check();
    expect(layerA).toHaveBeenCalledTimes(3);
  });
});
