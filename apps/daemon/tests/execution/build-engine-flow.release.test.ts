// covers: AREA-EXEC — a task sees its dependencies' code, retries are told why, one failure does not block the rest
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";
import { seedMultiFeatureProject } from "./execution-test-helpers.js";

const cleanup: string[] = [];

afterEach(() => {
  for (const dir of cleanup.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows can hold a worktree open for a moment.
    }
  }
});

function task(name: string, dependsOn: readonly string[] = []) {
  return {
    featureId: `feat-${name}`,
    taskId: `task-${name}`,
    title: `Export ${name}`,
    writeScope: [`src/${name}.ts`],
    dependsOn,
    check: { checkId: `check-${name}`, entryPoint: `src/${name}.ts`, exportName: name, input: "x", expected: `${name}:x` },
  };
}

const source = (name: string, prefix: string = name): string =>
  `export function ${name}(value: string): string {\n  return \`${prefix}:\${value}\`;\n}\n`;

type Outcome = {
  readonly result: Awaited<ReturnType<BuildCoordinator["startBuild"]>>;
  readonly landed: string;
};

/** Runs one real build (git, checks, merge) with `write` standing in for the coding agent. */
async function build(
  tasks: ReturnType<typeof task>[],
  write: (name: string, ctx: { worktreePath: string; brief: string }) => string,
  maxRetriesPerTask: number,
): Promise<Outcome> {
  const profileDir = tempProfile("ef-flow-prof-");
  const workspaceDir = tempProfile("ef-flow-ws-");
  cleanup.push(profileDir, workspaceDir);
  const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
  const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
  try {
    const runtime = await manager.createProject({ workspaceDir, title: "Flow" });
    new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
    seedMultiFeatureProject(runtime.stateDb, tasks);
    runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
    const gateway = createModelGateway({ projectId: runtime.projectId });
    const coordinator = new BuildCoordinator({
      projectRuntime: manager,
      modelGateway: gateway,
      pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
      profileDir,
      getBroker: () => opened.broker,
      openCodeBinaryPath: "no-such-opencode-binary",
    });
    const result = await coordinator.startBuild(runtime, {
      skipPhase0: true,
      maxRetriesPerTask,
      taskExecutor: async (ctx) => {
        const name = ctx.taskId.replace("task-", "");
        const text = write(name, ctx);
        fs.mkdirSync(path.join(ctx.worktreePath, "src"), { recursive: true });
        fs.writeFileSync(path.join(ctx.worktreePath, "src", `${name}.ts`), text, "utf8");
      },
    });
    const landed = spawnSync("git", ["ls-tree", "-r", "--name-only", "harness/integration"], {
      cwd: runtime.workspaceDir,
      encoding: "utf8",
      windowsHide: true,
    }).stdout;
    return { result, landed };
  } finally {
    manager.close();
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
  }
}

describe("build engine with a fake worker", () => {
  it("builds a dependent task on its dependency's code and explains a retry", async () => {
    const briefs: string[] = [];
    let betaSawAlpha = false;
    const { result, landed } = await build(
      [task("alpha"), { ...task("beta", ["task-alpha"]), writeScope: ["src/beta.ts", "src/index.ts"] }],
      (name, ctx) => {
        if (name === "beta") {
          betaSawAlpha = fs.existsSync(path.join(ctx.worktreePath, "src", "alpha.ts"));
          // Wire both modules into the entry: the final audit rightly rejects code nothing imports.
          fs.mkdirSync(path.join(ctx.worktreePath, "src"), { recursive: true });
          fs.writeFileSync(
            path.join(ctx.worktreePath, "src", "index.ts"),
            'import { alpha } from "./alpha.js";\nimport { beta } from "./beta.js";\n\nexport const app = alpha("a") + beta("b");\n',
            "utf8",
          );
          return source(name);
        }
        briefs.push(ctx.brief);
        return source(name, briefs.length === 1 ? "wrong" : name);
      },
      1,
    );

    expect(betaSawAlpha).toBe(true);
    expect(briefs).toHaveLength(2);
    expect(briefs[0]).not.toContain("Why your last attempt was rejected");
    expect(briefs[1]).toContain("Why your last attempt was rejected");
    expect(briefs[1]).toMatch(/check-alpha/);
    expect(result.status).toBe("completed");
    expect(landed).toContain("src/alpha.ts");
    expect(landed).toContain("src/beta.ts");
  });

  it("lands what succeeded when an unrelated task fails, and reports the build as failed", async () => {
    const { result, landed } = await build(
      [task("alpha"), task("gamma")],
      (name) => source(name, name === "gamma" ? "wrong" : name),
      0,
    );

    expect(result.status).toBe("failed");
    expect(result.failedTaskIds).toEqual(["task-gamma"]);
    expect(landed).toContain("src/alpha.ts");
    expect(landed).not.toContain("src/gamma.ts");
  });

  it("lands both of two unrelated features", async () => {
    const { result, landed } = await build(
      [task("alpha"), task("delta")],
      (name, ctx) => {
        // Each feature wires its own module into its own entry file.
        fs.mkdirSync(path.join(ctx.worktreePath, "src"), { recursive: true });
        return source(name);
      },
      0,
    );

    expect(landed).toContain("src/alpha.ts");
    expect(landed).toContain("src/delta.ts");
    expect(result.failedTaskIds).toEqual([]);
  });
});
