// covers: launch blocker B3 — a build without packages says so; allowing them afterwards runs the type check; a failed
// install pauses the build
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { BuildCoordinator, type BuildTaskExecutor } from "../../src/execution/build-coordinator.js";
import { META_PACKAGE_INSTALL, type LockfileRunner } from "../../src/execution/project-setup.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";

const cleanup: string[] = [];
const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0).reverse()) close();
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
    'const fs = require("node:fs");\nif (fs.readFileSync("src/alpha.ts", "utf8").includes("TYPE_ERROR")) { console.log("src/alpha.ts(1,1): error TS2322: Type mismatch."); process.exit(2); }\n',
  );
  fs.mkdirSync(path.dirname(into), { recursive: true });
  expect(spawnSync("tar", ["-czf", path.basename(into), "-C", work, "package"], { cwd: path.dirname(into), windowsHide: true }).status).toBe(0);
}

async function project(lockfileRunner?: LockfileRunner) {
  const profileDir = tempProfile("ef-inst-prof-");
  const workspaceDir = tempProfile("ef-inst-ws-");
  cleanup.push(profileDir, workspaceDir);
  const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
  const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
  closers.push(() => {
    manager.close();
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
  });
  const runtime = await manager.createProject({ workspaceDir, title: "Install" });
  new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
  write(workspaceDir, "package.json", JSON.stringify({ name: "a", private: true, type: "module", devDependencies: { typescript: "file:./vendor/typescript.tgz" } }));
  write(workspaceDir, "tsconfig.json", "{}");
  packedCompiler(path.join(workspaceDir, "vendor", "typescript.tgz"));
  const git = (...args: string[]) =>
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@local", "-c", "core.autocrlf=false", ...args], { cwd: workspaceDir, encoding: "utf8", windowsHide: true });
  if (!fs.existsSync(path.join(workspaceDir, ".git"))) git("init", "-q");
  write(workspaceDir, "src/alpha.ts", "// TYPE_ERROR\nexport const alpha = 1;\n");
  git("add", "package.json", "tsconfig.json", "vendor", "src");
  git("commit", "-q", "-m", "base");
  // No task is seeded: what is left of a finished build is the setup and the final check, which is what runs again.
  runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const taskExecutor: BuildTaskExecutor = async () => {
    throw new Error("nothing is left to code");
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
    ...(lockfileRunner ? { lockfileRunner } : {}),
  });
  const build = () => coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 0, taskExecutor });
  const completed = () => events.filter((event) => event.type === "build.completed").at(-1)!.payload;
  return { runtime, events, build, completed };
}

describe("packages after a build", () => {
  it("says they are missing, then type checks the finished app once they are allowed", async () => {
    const { runtime, events, build, completed } = await project();
    const first = await build();
    expect(first.finalAudit.ran, JSON.stringify(events.slice(-8))).toBe(true);
    // No compiler is installed yet, so nothing is type checked.
    expect(JSON.stringify(first.finalAudit)).not.toContain("TS2322");
    expect(completed().needsInstall).toBe(true);

    runtime.stateDb.setMeta(META_PACKAGE_INSTALL, "allowed");
    const second = await build();
    expect(completed().needsInstall).toBe(false);
    expect(JSON.stringify(second.finalAudit), JSON.stringify(events.slice(-8))).toContain("TS2322");
    expect(second.status).toBe("failed");
    expect(events.some((event) => event.type === "build.install_failed")).toBe(false);
  });

  it("pauses with the reason when the allowed install fails, and checks nothing", async () => {
    const { runtime, events, build } = await project(async () => Promise.reject(new Error("pnpm could not resolve the packages: offline")));
    runtime.stateDb.setMeta(META_PACKAGE_INSTALL, "allowed");
    const result = await build();
    expect(result.status).toBe("paused");
    expect(result.message).toContain("offline");
    expect(result.finalAudit.ran).toBe(false);
    expect(events.some((event) => event.type === "build.task_started")).toBe(false);
  });
});
