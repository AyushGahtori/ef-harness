// covers: AREA-EXEC — the project file, the lockfile the harness writes (with permission) and the type check
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { BuildCoordinator, type BuildTaskExecutor } from "../../src/execution/build-coordinator.js";
import { META_PACKAGE_INSTALL, describeProject, typeErrors } from "../../src/execution/project-setup.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";
import { seedMultiFeatureProject } from "./execution-test-helpers.js";

const repoModules = path.resolve(__dirname, "../../../../node_modules/typescript");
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

/** A stand-in compiler, packed like a real package: a file that says TYPE_ERROR fails, as tsc would. */
function packedCompiler(into: string): void {
  const work = tempProfile("ef-tsc-pack-");
  cleanup.push(work);
  write(work, "package/package.json", JSON.stringify({ name: "typescript", version: "0.0.1", bin: { tsc: "bin/tsc" } }));
  write(
    work,
    "package/bin/tsc",
    'const fs = require("node:fs");\nlet bad = 0;\nfor (const f of fs.readdirSync("src")) if (fs.readFileSync("src/" + f, "utf8").includes("TYPE_ERROR")) { console.log("src/" + f + "(1,1): error TS2322: Type mismatch."); bad = 2; }\nprocess.exit(bad);\n',
  );
  fs.mkdirSync(path.dirname(into), { recursive: true });
  const packed = spawnSync("tar", ["-czf", path.basename(into), "-C", work, "package"], { cwd: path.dirname(into), windowsHide: true });
  expect(packed.status).toBe(0);
}

describe("project setup", () => {
  it("describes the project from its package.json", () => {
    expect(describeProject({ dependencies: { next: "15" }, devDependencies: { typescript: "5", vitest: "4" } }, "pnpm")).toBe(
      "framework: nextjs\npackageManager: pnpm\ninstall: pnpm install\ndev: pnpm exec next dev\nstart: pnpm exec next start\nport: 3000\ntest: pnpm exec vitest run\ntypecheck: pnpm exec tsc --noEmit\n",
    );
  });

  it("reports the real compiler's errors, only for the files asked about", async () => {
    const tree = tempProfile("ef-tsc-");
    cleanup.push(tree);
    fs.mkdirSync(path.join(tree, "node_modules"));
    fs.symlinkSync(fs.realpathSync(repoModules), path.join(tree, "node_modules", "typescript"), "junction");
    write(tree, "tsconfig.json", JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }));
    write(tree, "src/good.ts", "export const a: number = 1;\n");
    write(tree, "src/bad.ts", 'export const b: number = "two";\n');
    const run = async (command: readonly string[]) => {
      const out = spawnSync(command[0]!, command.slice(1), { cwd: tree, encoding: "utf8", windowsHide: true });
      return { exitCode: out.status ?? 1, output: out.stdout };
    };
    expect(await typeErrors(tree, ["src/bad.ts"], run)).toContain("TS2322");
    expect(await typeErrors(tree, ["src/good.ts"], run)).toBe("");
    expect(await typeErrors(tree, null, run)).toContain("src/bad.ts");
  });

  it("asks before installing, then writes the lockfile and fails a task on its type error", async () => {
    const profileDir = tempProfile("ef-setup-prof-");
    const workspaceDir = tempProfile("ef-setup-ws-");
    cleanup.push(profileDir, workspaceDir);
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
    const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    try {
      const runtime = await manager.createProject({ workspaceDir, title: "Setup" });
      new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
      write(
        runtime.workspaceDir,
        "package.json",
        JSON.stringify({ name: "setup-app", private: true, type: "module", devDependencies: { typescript: "file:./vendor/typescript.tgz" } }),
      );
      write(runtime.workspaceDir, "tsconfig.json", "{}");
      write(runtime.workspaceDir, "src/index.ts", 'import { alpha } from "./alpha.js";\nexport const app = alpha("a");\n');
      packedCompiler(path.join(runtime.workspaceDir, "vendor", "typescript.tgz"));
      const git = (...args: string[]) =>
        spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@local", "-c", "core.autocrlf=false", ...args], {
          cwd: runtime.workspaceDir,
          encoding: "utf8",
          windowsHide: true,
        });
      if (!fs.existsSync(path.join(runtime.workspaceDir, ".git"))) git("init", "-q");
      git("add", "package.json", "tsconfig.json", "src", "vendor");
      git("commit", "-q", "-m", "base");
      seedMultiFeatureProject(runtime.stateDb, [
        {
          featureId: "feat-alpha",
          taskId: "task-alpha",
          title: "Add alpha",
          writeScope: ["src/alpha.ts"],
          check: { checkId: "check-alpha", entryPoint: "src/alpha.ts", exportName: "alpha", input: "x", expected: "alpha:x" },
        },
      ]);
      runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");

      const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
      const briefs: string[] = [];
      let attempts = 0;
      const taskExecutor: BuildTaskExecutor = async ({ worktreePath, brief }) => {
        briefs.push(brief);
        attempts += 1;
        const marker = attempts === 1 ? "// TYPE_ERROR\n" : "";
        write(worktreePath, "src/alpha.ts", `${marker}export function alpha(value: string): string {\n  return \`alpha:\${value}\`;\n}\n`);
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
      const questions = () =>
        runtime.stateDb.writer.prepare("SELECT subject FROM inbox_items WHERE kind = 'approval' AND status = 'open'").all([]);

      // Not allowed yet: nothing is downloaded and no lockfile appears, and the developer is asked once.
      await coordinator.prepareProjectNow(runtime);
      await coordinator.prepareProjectNow(runtime);
      expect(events.filter((event) => event.type === "build.install_needs_permission")).toHaveLength(1);
      expect(questions()).toHaveLength(1);
      expect(git("show", "harness/integration:pnpm-lock.yaml").status).not.toBe(0);
      expect(git("show", "harness/integration:.ef/project.yaml").stdout).toContain("typecheck: pnpm exec tsc --noEmit");

      runtime.stateDb.setMeta(META_PACKAGE_INSTALL, "allowed");
      const result = await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 1, taskExecutor });

      expect(git("show", "harness/integration:pnpm-lock.yaml").stdout).toContain("typescript");
      expect(result, JSON.stringify(events.slice(-10))).toMatchObject({ status: "completed" });
      expect(events.filter((event) => event.type === "build.typecheck_failed")).toHaveLength(1);
      expect(briefs[1]).toContain("TS2322");
    } finally {
      manager.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  });
});
