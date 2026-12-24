// covers: N8, N9, N10 — a build start is checked first, fails out loud, and never reports held work as done
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { claimBuildFolder, preflightBuild, recordStarterCommit, starterFilesPresent, type PreflightPorts } from "../../src/execution/build-preflight.js";
import { leaveOutTask, retryTask, waitingState } from "../../src/execution/held-tasks.js";
import { BuildCoordinator, type BuildCoordinatorEvent, type BuildTaskExecutor } from "../../src/execution/build-coordinator.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager, type ActiveProjectRuntime } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";
import { SteeringHandler } from "../../src/steering/steering-handler.js";
import { seedMultiFeatureProject } from "./execution-test-helpers.js";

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

function folder(prefix: string): string {
  const dir = tempProfile(prefix);
  cleanup.push(dir);
  return dir;
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true }).trim();

describe("checks before a build starts", () => {
  const roomy: PreflightPorts = { freeDiskBytes: () => 50 * 1024 ** 3, freeMemoryBytes: () => 8 * 1024 ** 3 };
  const blockedWith = async (dir: string, ports: PreflightPorts) =>
    preflightBuild(dir, { ...roomy, lockDir: folder("ef-locks-"), ...ports }).then(
      () => "passed",
      (error: { action?: string }) => error.action ?? "threw something else",
    );

  it("names the next step for each thing that is wrong", async () => {
    const good = folder("ef-pre-");
    expect(await blockedWith(good, {})).toBe("passed");
    expect(await blockedWith(path.join(good, "moved-away"), {})).toBe("choose_folder");
    expect(await blockedWith(good, { freeDiskBytes: () => 100 })).toBe("free_space");
    expect(await blockedWith(good, { freeMemoryBytes: () => 100 })).toBe("free_memory");
    expect(await blockedWith(good, { modelCheck: async () => "No model." })).toBe("open_connections");
    expect(await blockedWith(good, { networkCheck: async () => "Allow internet?" })).toBe("allow_internet");

    const holder = folder("ef-holds-");
    fs.mkdirSync(path.join(holder, "other-app"));
    fs.writeFileSync(path.join(holder, "other-app", "a.txt"), "a");
    git(path.join(holder, "other-app"), "init");
    expect(await blockedWith(holder, {})).toBe("fix_git");
  });

  it("refuses while another live EF builds the same folder, and not after it ends", async () => {
    const dir = folder("ef-lock-");
    const lockDir = folder("ef-locks-");
    const release = claimBuildFolder(dir, lockDir);
    const file = path.join(lockDir, fs.readdirSync(lockDir)[0]!);
    fs.writeFileSync(file, JSON.stringify({ pid: process.ppid }));
    expect(await blockedWith(dir, { lockDir })).toBe("open_other");
    fs.writeFileSync(file, JSON.stringify({ pid: 2_000_000_000 }));
    expect(await blockedWith(dir, { lockDir })).toBe("passed");
    // A live process that started after the mark was written only has the same id as the one that wrote it.
    // Only Windows is asked when a process started; elsewhere the mark holds while the process lives.
    if (process.platform !== "win32") return release();
    fs.writeFileSync(file, JSON.stringify({ pid: process.ppid }));
    fs.utimesSync(file, new Date(2000, 0, 1), new Date(2000, 0, 1));
    expect(await blockedWith(dir, { lockDir })).toBe("passed");
    release();
  });
});

async function project(files: Record<string, string> = {}) {
  const profileDir = folder("ef-start-prof-");
  const workspaceDir = folder("ef-start-ws-");
  const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
  const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
  closers.push(() => {
    manager.close();
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
  });
  const runtime = await manager.createProject({ workspaceDir, title: "Start" });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(workspaceDir, name), text);
  new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
  seedMultiFeatureProject(
    runtime.stateDb,
    ["one", "two"].map((name) => ({
      featureId: `feat-${name}`,
      taskId: `task-${name}`,
      title: `Add ${name}`,
      writeScope: [`src/${name}.ts`],
      dependsOn: [],
      check: { checkId: `check-${name}`, entryPoint: `src/${name}.ts`, exportName: name, input: "x", expected: `${name}:x` },
    })),
  );
  runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
  const events: BuildCoordinatorEvent[] = [];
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
  return { manager, runtime, coordinator, events, workspaceDir, opened, profileDir };
}

const writeFeature: BuildTaskExecutor = async ({ taskId, worktreePath }) => {
  const name = taskId.replace("task-", "");
  fs.mkdirSync(path.join(worktreePath, "src"), { recursive: true });
  fs.writeFileSync(path.join(worktreePath, "src", `${name}.ts`), `export function ${name}(value: string): string {\n  return \`${name}:\${value}\`;\n}\n`);
};

const hold = (runtime: ActiveProjectRuntime, taskId: string, reason: string) =>
  runtime.stateDb.writer.prepare("INSERT OR REPLACE INTO task_holds(task, reason, source, created_at) VALUES (?, ?, 'm-1', 1)").run([taskId, reason]);

const run = { skipPhase0: true, maxRetriesPerTask: 0, taskExecutor: writeFeature };

describe("a build that pauses or fails", () => {
  it("answers Resume once the build has started, not when it has ended", async () => {
    const { manager, runtime, coordinator } = await project();
    const steering = new SteeringHandler({ projectRuntime: manager, modelGateway: createModelGateway({ projectId: runtime.projectId }), buildCoordinator: coordinator } as never);
    let started = 0;
    const reply = await steering.resumeBuild(runtime, { action: "Resume" }, async () => void (started += 1));
    expect(reply.resumedBuildStatus).toBe("running");
    expect(started).toBe(1);
  }, 180_000);

  it("does not report held work as completed, and a new start releases only pause holds", async () => {
    const { manager, runtime, coordinator, workspaceDir } = await project({ "notes.txt": "mine" });
    hold(runtime, "task-two", "requirement_change");
    const first = await coordinator.startBuild(runtime, run);
    expect(first.status, first.message).toBe("paused");
    expect(first.message).toContain("1 task");
    expect(manager.getPhase()).toBe("paused");
    // A folder with files and no git got its first commit, and kept its file.
    expect(git(workspaceDir, "show", "--name-only", "--format=", "harness/integration", "--", "notes.txt") + git(workspaceDir, "ls-files")).toContain("notes.txt");
    expect(fs.readFileSync(path.join(workspaceDir, "notes.txt"), "utf8")).toBe("mine");

    runtime.stateDb.writer.prepare("DELETE FROM task_holds").run([]);
    hold(runtime, "task-two", "user_pause");
    const second = await coordinator.startBuild(runtime, run);
    // Both tasks ran. (The final audit of this tiny project has findings of its own.)
    expect(second.acceptedTaskIds, second.message).toHaveLength(2);
    expect(second.status).not.toBe("paused");
  }, 180_000);

  it("says why when the folder is gone, and does not stay building", async () => {
    const { manager, runtime, coordinator, events, workspaceDir } = await project();
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    await expect(coordinator.startBuild(runtime, run)).rejects.toThrow("is not there any more");
    const failed = events.find((event) => event.type === "build.failed");
    expect(failed?.payload.action).toBe("choose_folder");
    expect(String(failed?.payload.message)).toContain("Nothing in your folder changed");
    expect(manager.getPhase()).toBe("stopped");
    expect(fs.existsSync(workspaceDir)).toBe(false);
  });

  it("opens a project left in building as paused, without its pause holds", async () => {
    const { manager, runtime, opened, profileDir, workspaceDir } = await project();
    manager.setPhase("building");
    hold(runtime, "task-one", "user_pause");
    hold(runtime, "task-two", "requirement_change");
    manager.close();

    const again = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    closers.push(() => again.close());
    const reopened = await again.openProject({ projectId: runtime.projectId, workspaceDir });
    expect(reopened.phase).toBe("paused");
    const held = reopened.stateDb.writer.prepare("SELECT task FROM task_holds").all([]) as { task: string }[];
    expect(held.map((row) => row.task)).toEqual(["task-two"]);
  });

  it("brings a left-out task back without asking for a model", async () => {
    const { runtime, coordinator } = await project();
    leaveOutTask(coordinator, runtime, "task-two");
    expect(retryTask(coordinator, runtime, "task-two")).not.toBeNull();
    expect(waitingState(coordinator, runtime).leftOut).toEqual([]);
  });

  it("does not call a feature that is already merged a failed merge when built again", async () => {
    const { runtime, coordinator, workspaceDir } = await project();
    const first = await coordinator.startBuild(runtime, run);
    expect(first.acceptedTaskIds, first.message).toHaveLength(2);
    // Putting the build into the folder removes the merged feature branches.
    for (const name of git(workspaceDir, "for-each-ref", "--format=%(refname:short)", "refs/heads/harness/f").split("\n").filter(Boolean)) {
      git(workspaceDir, "branch", "-D", name.trim());
    }
    const second = await coordinator.startBuild(runtime, run);
    expect(second.message).not.toContain("could not be added");
  }, 180_000);

  it("notices that the starter files are gone although the note says the setup passed", async () => {
    const { runtime, workspaceDir } = await project();
    git(workspaceDir, "init", "-b", "main");
    const commit = (message: string) => git(workspaceDir, "-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "--allow-empty", "-m", message);
    commit("baseline");
    git(workspaceDir, "branch", "harness/integration");
    expect(await starterFilesPresent(runtime.stateDb, workspaceDir, false)).toBe(false);
    commit("phase0: initialize harness/integration");
    git(workspaceDir, "branch", "-f", "harness/integration", "HEAD");
    await recordStarterCommit(runtime.stateDb, workspaceDir);
    expect(await starterFilesPresent(runtime.stateDb, workspaceDir, false)).toBe(true);
    git(workspaceDir, "branch", "-f", "harness/integration", "HEAD~1");
    expect(await starterFilesPresent(runtime.stateDb, workspaceDir, false)).toBe(false);
  });
});

describe("new work after the app is finished", () => {
  it("builds a task added to a finished project, and keeps the finished ones", async () => {
    const { manager, runtime, coordinator, events } = await project();
    const first = await coordinator.startBuild(runtime, run);
    expect(first.acceptedTaskIds, first.message).toHaveLength(2);
    manager.setPhase("complete");

    const steering = new SteeringHandler({ projectRuntime: manager, modelGateway: createModelGateway({ projectId: runtime.projectId }), buildCoordinator: coordinator } as never);
    const reply = await steering.handleChatMessage(runtime, "add a new dark mode feature", undefined, "m-new");
    const added = runtime.stateDb.writer.prepare("SELECT task FROM task_runtime WHERE state = 'READY'").all([]) as { task: string }[];
    expect(added, JSON.stringify(reply)).toHaveLength(1);

    const second = await coordinator.startBuild(runtime, { ...run, taskExecutor: async ({ taskId, worktreePath }) => {
      const dir = path.join(worktreePath, "src", taskId.replace("task-", "feat-"));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "index.ts"), "export const dark = true;\n");
    } });
    expect(second.acceptedTaskIds, second.message + JSON.stringify(events.filter((e) => /fail|reject/.test(e.type + JSON.stringify(e.payload).slice(0, 200))).slice(-4))).toContain(added[0]!.task);
  }, 180_000);
});
