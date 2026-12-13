// covers: AREA-EXEC — a merge git cannot do goes to a coding agent, and code decides whether its result is kept
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { BuildCoordinator, type BuildTaskExecutor } from "../../src/execution/build-coordinator.js";
import { exportNames, requiredExports } from "../../src/execution/merge-agent.js";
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

const fn = (name: string) => `export function ${name}(value: string): string {\n  return \`${name}:\${value}\`;\n}\n`;
/** The file both features register themselves in, like a menu or a route list. */
const menu = (...names: string[]) => `export const VERSION = 1;\n${names.map((name) => `export const ${name}Item = "${name}";\n`).join("")}`;
const write = (root: string, file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), content, "utf8");
};
const check = (name: string, entryPoint: string) => ({
  checkId: `check-${name}`,
  entryPoint,
  exportName: name,
  input: "x",
  expected: `${name}:x`,
});

/** Two features each add a file and a line to the same menu; `resolve` plays the merge agent. */
async function build(resolve: (worktree: string) => void, extra: "with-dependent" | "pair") {
  const profileDir = tempProfile("ef-merge-prof-");
  const workspaceDir = tempProfile("ef-merge-ws-");
  cleanup.push(profileDir, workspaceDir);
  const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
  const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
  try {
    const runtime = await manager.createProject({ workspaceDir, title: "Merge" });
    new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
    const names = extra === "with-dependent" ? ["alpha", "beta", "gamma"] : ["alpha", "beta"];
    write(runtime.workspaceDir, "src/menu.ts", menu());
    write(
      runtime.workspaceDir,
      "src/index.ts",
      `import { VERSION, alphaItem, betaItem } from "./menu.js";\n${names.map((n) => `import { ${n} } from "./${n}.js";\n`).join("")}export const app = [VERSION, alphaItem, betaItem, ${names.map((n) => `${n}("a")`).join(", ")}];\n`,
    );
    const git = (...args: string[]) =>
      spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@local", "-c", "core.autocrlf=false", ...args], {
        cwd: runtime.workspaceDir,
        encoding: "utf8",
        windowsHide: true,
      });
    if (!fs.existsSync(path.join(runtime.workspaceDir, ".git"))) git("init", "-q");
    git("add", "src");
    git("commit", "-q", "-m", "base");

    seedMultiFeatureProject(runtime.stateDb, [
      { featureId: "feat-alpha", taskId: "task-alpha", title: "Add alpha", writeScope: ["src/alpha.ts", "src/menu.ts"], check: check("alpha", "src/alpha.ts") },
      { featureId: "feat-beta", taskId: "task-beta", title: "Add beta", writeScope: ["src/beta.ts", "src/menu.ts"], check: check("beta", "src/beta.ts") },
      ...(extra === "with-dependent"
        ? [
            {
              featureId: "feat-gamma",
              taskId: "task-gamma",
              title: "Add gamma",
              writeScope: ["src/gamma.ts"],
              dependsOn: ["task-alpha", "task-beta"],
              check: check("gamma", "src/gamma.ts"),
            },
          ]
        : []),
    ]);
    runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");

    const merges: string[] = [];
    const taskExecutor: BuildTaskExecutor = async ({ taskId, worktreePath, writeScope, brief }) => {
      if (taskId.startsWith("merge:")) {
        merges.push(taskId);
        expect(brief).toContain("src/menu.ts");
        expect(writeScope).toEqual(["src/menu.ts"]);
        expect(fs.readFileSync(path.join(worktreePath, "src/menu.ts"), "utf8")).toContain("<<<<<<<");
        resolve(worktreePath);
        return;
      }
      const name = taskId.replace("task-", "");
      if (name === "gamma") {
        // It starts from a base that holds both features it depends on.
        const base = fs.readFileSync(path.join(worktreePath, "src/menu.ts"), "utf8");
        expect(base).toContain("alphaItem");
        expect(base).toContain("betaItem");
      } else {
        write(worktreePath, "src/menu.ts", menu(name));
      }
      write(worktreePath, `src/${name}.ts`, fn(name));
    };
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const gateway = createModelGateway({ projectId: runtime.projectId });
    const coordinator = new BuildCoordinator({
      projectRuntime: manager,
      modelGateway: gateway,
      pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
      profileDir,
      getBroker: () => opened.broker,
      openCodeBinaryPath: "no-such-opencode-binary",
      onEvents: (batch) => events.push(...batch),
    });
    const result = await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 0, taskExecutor });
    const landed = git("show", "harness/integration:src/menu.ts").stdout;
    const questions = runtime.stateDb.writer
      .prepare("SELECT subject, payload FROM inbox_items WHERE kind = 'question' AND status = 'open'")
      .all([]) as Array<{ subject: string; payload: string }>;
    return { result, events, merges, landed, questions };
  } finally {
    manager.close();
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
  }
}

describe("merge agent", () => {
  it("counts exports, ignoring one that a side removed on purpose", () => {
    expect([...exportNames("export default function a() {}\nexport const b = 1;\nexport { c, d as e };\n")].sort()).toEqual(["b", "c", "default", "e"]);
    expect(requiredExports("export const gone = 1;", "export const added = 1;", "export const gone = 1;\nexport const other = 1;").sort()).toEqual([
      "added",
      "other",
    ]);
  });

  it("joins two features that changed the same file, for a dependent task and for landing", async () => {
    const run = await build((worktree) => write(worktree, "src/menu.ts", menu("alpha", "beta")), "with-dependent");

    expect(run.result, JSON.stringify(run.events.slice(-10))).toMatchObject({ status: "completed" });
    expect(run.merges.length).toBeGreaterThanOrEqual(1);
    expect(run.landed).toContain("alphaItem");
    expect(run.landed).toContain("betaItem");
    expect(run.landed).not.toContain("<<<<<<<");
    expect(run.events.map((event) => event.type)).toContain("build.merge_resolved");
    expect(run.questions).toEqual([]);
  });

  it("refuses a resolution that drops one side, twice, then asks the developer", async () => {
    const run = await build((worktree) => write(worktree, "src/menu.ts", menu("alpha")), "pair");

    expect(run.result.status).toBe("failed");
    expect(run.merges).toHaveLength(2);
    expect(run.landed).toContain("alphaItem");
    expect(run.landed).not.toContain("betaItem");
    const rejected = run.events.filter((event) => event.type === "build.merge_rejected");
    expect(rejected.map((event) => event.payload.problem)).toEqual(["src/menu.ts lost the export betaItem", "src/menu.ts lost the export betaItem"]);
    expect(run.questions).toHaveLength(1);
    expect(run.questions[0]!.subject).toContain("feat-beta");
  });

  it("refuses a resolution that edits a file outside the conflict", async () => {
    const run = await build((worktree) => {
      write(worktree, "src/menu.ts", menu("alpha", "beta"));
      write(worktree, "src/index.ts", "export const app = [];\n");
    }, "pair");

    expect(run.result.status).toBe("failed");
    expect(String(run.events.find((event) => event.type === "build.merge_rejected")?.payload.problem)).toContain("src/index.ts");
  });
});
