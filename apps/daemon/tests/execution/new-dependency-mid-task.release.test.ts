// covers: AREA-EXEC — a task that adds a package is type-checked and tested with that package installed
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { BuildCoordinator, type BuildTaskExecutor } from "../../src/execution/build-coordinator.js";
import { META_PACKAGE_INSTALL } from "../../src/execution/project-setup.js";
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

const write = (root: string, file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), content, "utf8");
};

/** A local package, packed like a registry one, so installing it needs no network. */
function pack(into: string, files: Readonly<Record<string, string>>): void {
  const work = tempProfile("ef-pack-");
  cleanup.push(work);
  for (const [file, text] of Object.entries(files)) write(work, `package/${file}`, text);
  fs.mkdirSync(path.dirname(into), { recursive: true });
  const packed = spawnSync("tar", ["-czf", path.basename(into), "-C", work, "package"], { cwd: path.dirname(into), windowsHide: true });
  expect(packed.status).toBe(0);
}

/** A stand-in compiler that reports TS2307 for an import whose package is not installed, as tsc does. */
const COMPILER = `const fs = require("node:fs");
let bad = 0;
for (const f of fs.readdirSync("src")) {
  for (const m of fs.readFileSync("src/" + f, "utf8").matchAll(/from "([^./][^"]*)"/g)) {
    if (!fs.existsSync("node_modules/" + m[1])) { console.log("src/" + f + "(1,1): error TS2307: Cannot find module '" + m[1] + "'."); bad = 2; }
  }
}
process.exit(bad);
`;

describe("a package added mid-task", () => {
  it.each([
    ["a project that has a package.json", true],
    ["a new project, where this task writes the first one and no .gitignore", false],
  ])("is installed for the task's checks and for the merge: %s", async (_name, hasManifest) => {
    const profileDir = tempProfile("ef-dep-prof-");
    const workspaceDir = tempProfile("ef-dep-ws-");
    cleanup.push(profileDir, workspaceDir);
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
    const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    try {
      const runtime = await manager.createProject({ workspaceDir, title: "Deps" });
      new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
      const root = runtime.workspaceDir;
      const manifest = (dependencies: Record<string, string>) =>
        JSON.stringify({ name: "dep-app", private: true, type: "module", dependencies, devDependencies: { typescript: "file:./vendor/typescript.tgz" } });
      if (hasManifest) write(root, "package.json", manifest({}));
      write(root, "tsconfig.json", "{}");
      write(root, "src/index.ts", "export const app = 1;\n");
      pack(path.join(root, "vendor", "typescript.tgz"), {
        "package.json": JSON.stringify({ name: "typescript", version: "0.0.1", bin: { tsc: "bin/tsc" } }),
        "bin/tsc": COMPILER,
      });
      pack(path.join(root, "vendor", "greet.tgz"), {
        "package.json": JSON.stringify({ name: "greet", version: "1.0.0", type: "module", exports: "./index.js" }),
        "index.js": "export const greet = (name) => `alpha:${name}`;\n",
      });
      const git = (...args: string[]) =>
        spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@local", "-c", "core.autocrlf=false", ...args], { cwd: root, encoding: "utf8", windowsHide: true });
      if (!fs.existsSync(path.join(root, ".git"))) git("init", "-q");
      git("add", "tsconfig.json", "src", "vendor", ...(hasManifest ? ["package.json"] : []));
      git("commit", "-q", "-m", "base");
      seedMultiFeatureProject(runtime.stateDb, [
        {
          featureId: "feat-alpha",
          taskId: "task-alpha",
          title: "Add alpha",
          writeScope: ["src/alpha.ts", "src/index.ts", "package.json"],
          check: { checkId: "check-alpha", entryPoint: "src/alpha.ts", exportName: "alpha", input: "x", expected: "alpha:x" },
        },
      ]);
      runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
      runtime.stateDb.setMeta(META_PACKAGE_INSTALL, "allowed");

      const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
      // The task asks for a package the project does not have yet, and imports it.
      const taskExecutor: BuildTaskExecutor = async ({ worktreePath }) => {
        write(worktreePath, "package.json", manifest({ greet: "file:./vendor/greet.tgz" }));
        write(worktreePath, "src/index.ts", 'import { alpha } from "./alpha.js";\nexport const app = alpha("x");\n');
        write(worktreePath, "src/alpha.ts", 'import { greet } from "greet";\nexport function alpha(value: string): string {\n  return greet(value);\n}\n');
      };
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

      expect(events.filter((event) => event.type === "build.typecheck_failed")).toEqual([]);
      expect(result, JSON.stringify(events.slice(-10))).toMatchObject({ status: "completed" });
      expect(git("show", "harness/integration:pnpm-lock.yaml").stdout).toContain("greet");
      // Installed packages are never committed.
      expect(git("ls-tree", "-r", "--name-only", "harness/integration").stdout).not.toContain("node_modules");
    } finally {
      manager.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  });
});
