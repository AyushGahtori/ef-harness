import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalSqliteKnowledgeGraph } from "@ef-harness/discovery";
import { execGit, inspectWorkspaceFolder } from "@ef-harness/git-engine";
import {
  PROJECT_PIPELINE_PHASES,
  ProjectRuntimeManager,
  type ActiveQuestionCard,
  type ProjectPipelinePhase,
} from "../../src/project/project-runtime.js";

function makeTempDir(label: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ef-proj-${label}-`));
}

describe("ProjectRuntimeManager", { timeout: 30_000 }, () => {
  const dirsToCleanup: string[] = [];
  const managersToClose: ProjectRuntimeManager[] = [];

  function trackDir(dir: string): string {
    dirsToCleanup.push(dir);
    return dir;
  }

  function trackManager(manager: ProjectRuntimeManager): ProjectRuntimeManager {
    managersToClose.push(manager);
    return manager;
  }

  afterEach(() => {
    for (const manager of managersToClose.splice(0).reverse()) {
      manager.close();
    }
    for (const dir of dirsToCleanup.splice(0).reverse()) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("creates a project with a real Git repository, state.db, and started discovery session", async () => {
    const profileDir = trackDir(makeTempDir("create-profile"));
    const workspaceDir = trackDir(path.join(makeTempDir("create-ws"), "horse-tinder"));

    const manager = trackManager(new ProjectRuntimeManager({ profileDir }));
    expect(manager.activeProjectSummary()).toBeNull();

    const runtime = await manager.createProject({
      workspaceDir,
      title: "Horse Tinder",
    });

    expect(runtime.projectId).toMatch(/^proj-[0-9a-f]{16}$/);
    expect(runtime.workItemId).toBe("WI-PROJECT");
    expect(runtime.title).toBe("Horse Tinder");
    expect(runtime.workspaceDir).toBe(path.resolve(workspaceDir));
    expect(runtime.phase).toBe("discovering");
    expect(fs.existsSync(path.join(workspaceDir, ".git"))).toBe(true);
    expect(fs.existsSync(runtime.stateDbPath)).toBe(true);

    const folderState = await inspectWorkspaceFolder(workspaceDir);
    expect(folderState.primary).toBe("git_unborn");
    expect(folderState.branch).toBe("main");

    const branchCheck = await execGit({
      args: ["symbolic-ref", "--short", "HEAD"],
      cwd: workspaceDir,
    });
    expect(branchCheck.exitCode).toBe(0);
    expect(branchCheck.stdout.trim()).toBe("main");

    const workItems = runtime.discovery.repo.listWorkItems();
    expect(workItems.map((item) => ({ id: item.id, kind: item.kind, title: item.title }))).toEqual([
      { id: "WI-PROJECT", kind: "project", title: "Horse Tinder" },
    ]);

    const again = await manager.createProject({
      workspaceDir,
      title: "Horse Tinder",
    });
    expect(again.projectId).toBe(runtime.projectId);
    expect(again.workItemId).toBe(runtime.workItemId);
  });

  it("persists >40 chat turns, discovery state, question cards, and phase across full close + reopen", async () => {
    const profileDir = trackDir(makeTempDir("restart-profile"));
    const workspaceDir = trackDir(path.join(makeTempDir("restart-ws"), "app-repo"));
    let clock = 1_700_000_000_000;
    const now = () => {
      clock += 1;
      return clock;
    };

    const manager1 = trackManager(new ProjectRuntimeManager({ profileDir, now }));
    const created = await manager1.createProject({
      workspaceDir,
      title: "Horse Tinder",
      workItemId: "WI-HORSE",
    });

    const card: ActiveQuestionCard = {
      batchId: "batch-1",
      cursor: 0,
      status: "open",
      questions: [
        {
          decisionId: "D-product-audience",
          questionId: "Q1",
          criterionId: "product.audience",
          status: "open",
          options: ["Horse owners", "Stable managers"],
          optionsVersion: 1,
        },
      ],
    };
    manager1.saveActiveCard(card);

    for (let i = 1; i <= 45; i += 1) {
      manager1.appendTurn({
        role: i % 2 === 1 ? "user" : "assistant",
        text: `Turn message ${String(i)}`,
        target: i === 1 ? "opening.1" : null,
        ...(i === 2 ? { card } : {}),
        meta: { index: i },
      });
    }

    const sendResult = created.discovery.send({
      workItemId: created.workItemId,
      target: null,
      opId: "op-horse-1",
      text: "We are building Horse Tinder for horse owners to browse Buttercup and Duke.",
    });
    expect(sendResult.sequence).toBe(1);

    created.discovery.saveDraft({
      workItemId: created.workItemId,
      target: "opening.2",
      text: "Unsent draft note",
    });

    for (const phase of ["spec_expansion", "planning", "paused", "building"] as const) {
      expect(manager1.setPhase(phase)).toBe(phase);
    }

    const summaryBefore = manager1.activeProjectSummary();
    expect(summaryBefore).toMatchObject({
      projectId: created.projectId,
      workItemId: "WI-HORSE",
      title: "Horse Tinder",
      workspaceDir: path.resolve(workspaceDir),
      phase: "building",
      turnCount: 45,
      hasActiveCard: true,
    });

    const stateDbPath = created.stateDbPath;
    manager1.close();

    // Simulate daemon restart with a fresh ProjectRuntimeManager instance.
    const manager2 = trackManager(new ProjectRuntimeManager({ profileDir, now }));
    const reopened = await manager2.openProject({ workspaceDir });

    expect(reopened.projectId).toBe(created.projectId);
    expect(reopened.workItemId).toBe("WI-HORSE");
    expect(reopened.title).toBe("Horse Tinder");
    expect(reopened.workspaceDir).toBe(path.resolve(workspaceDir));
    expect(reopened.stateDbPath).toBe(stateDbPath);
    expect(reopened.phase).toBe("building");
    expect(reopened.activeCard).toEqual(card);

    const restoredTurns = manager2.listTurns();
    expect(restoredTurns).toHaveLength(45);
    expect(restoredTurns[0]?.text).toBe("Turn message 1");
    expect(restoredTurns[0]?.target).toBe("opening.1");
    expect(restoredTurns[1]?.card).toEqual(card);
    expect(restoredTurns[44]?.text).toBe("Turn message 45");
    expect(restoredTurns[44]?.meta).toEqual({ index: 45 });

    // DiscoverySessionManager state and FileDraftStore survive restart.
    const replayed = reopened.discovery.send({
      workItemId: reopened.workItemId,
      target: null,
      opId: "op-horse-1",
      text: "We are building Horse Tinder for horse owners to browse Buttercup and Duke.",
    });
    expect(replayed.turnId).toBe(sendResult.turnId);
    expect(reopened.discovery.repo.countTurns()).toBe(1);
    expect(reopened.discovery.loadDraft(reopened.workItemId)?.text).toBe("Unsent draft note");

    // Clearing active card and setting all phases persist properly.
    manager2.saveActiveCard(null);
    expect(manager2.getActiveCard()).toBeNull();

    for (const phase of PROJECT_PIPELINE_PHASES) {
      manager2.setPhase(phase);
      expect(manager2.getPhase()).toBe(phase);
    }
    const finalPhase: ProjectPipelinePhase = "verifying";
    manager2.setPhase(finalPhase);
    manager2.close();

    // Verify state.db is also directly readable by LocalSqliteKnowledgeGraph.
    const directGraph = new LocalSqliteKnowledgeGraph(stateDbPath);
    try {
      expect(directGraph.countTurns()).toBe(1);
      expect(directGraph.listWorkItems().map((item) => item.id)).toEqual(["WI-HORSE"]);
    } finally {
      directGraph.close();
    }

    const manager3 = trackManager(new ProjectRuntimeManager({ profileDir }));
    const reopenedAgain = await manager3.openProject({ workspaceDir });
    expect(reopenedAgain.phase).toBe("verifying");
    expect(reopenedAgain.activeCard).toBeNull();
  });

  it("ensureActiveProject creates a deterministic default project and reloads it across restarts", async () => {
    const profileDir = trackDir(makeTempDir("ensure-profile"));
    const defaultRootDir = path.join(profileDir, "projects");

    const manager1 = trackManager(new ProjectRuntimeManager({ profileDir }));
    const first = await manager1.ensureActiveProject({ defaultRootDir });

    expect(first.workspaceDir).toBe(path.join(path.resolve(defaultRootDir), "default"));
    expect(first.title).toBe("Default Project");
    expect(fs.existsSync(path.join(first.workspaceDir, ".git"))).toBe(true);
    expect(fs.existsSync(first.stateDbPath)).toBe(true);

    manager1.appendTurn({ role: "user", text: "Hello default project" });
    manager1.setPhase("planning");

    // Second call on same manager returns the same active project.
    const secondSame = await manager1.ensureActiveProject({ defaultRootDir });
    expect(secondSame.projectId).toBe(first.projectId);
    expect(secondSame.workItemId).toBe(first.workItemId);
    expect(secondSame.turns).toHaveLength(1);
    manager1.close();

    // Fresh manager reloads the persisted active project.
    const manager2 = trackManager(new ProjectRuntimeManager({ profileDir }));
    const reloaded = await manager2.ensureActiveProject({ defaultRootDir });
    expect(reloaded.projectId).toBe(first.projectId);
    expect(reloaded.workItemId).toBe(first.workItemId);
    expect(reloaded.workspaceDir).toBe(first.workspaceDir);
    expect(reloaded.phase).toBe("planning");
    expect(reloaded.turns.map((turn) => turn.text)).toEqual(["Hello default project"]);
  });

  it("ensureActiveProject restores the last explicitly opened project instead of creating a new default", async () => {
    const profileDir = trackDir(makeTempDir("last-active-profile"));
    const customWorkspace = trackDir(path.join(makeTempDir("last-active-ws"), "my-project"));
    const defaultRootDir = path.join(profileDir, "projects");

    const manager1 = trackManager(new ProjectRuntimeManager({ profileDir }));
    const created = await manager1.createProject({
      workspaceDir: customWorkspace,
      title: "Custom App",
    });
    manager1.appendTurn({ role: "user", text: "Remember this workspace" });
    manager1.close();

    const manager2 = trackManager(new ProjectRuntimeManager({ profileDir }));
    const restored = await manager2.ensureActiveProject({ defaultRootDir });

    expect(restored.projectId).toBe(created.projectId);
    expect(restored.workspaceDir).toBe(path.resolve(customWorkspace));
    expect(restored.title).toBe("Custom App");
    expect(restored.turns.map((turn) => turn.text)).toEqual(["Remember this workspace"]);
  });

  it("resetActiveSession clears turns, state, and telemetry while preserving workspaceDir and title", async () => {
    const profileDir = trackDir(makeTempDir("reset-session-profile"));
    const customWorkspace = trackDir(path.join(makeTempDir("reset-session-ws"), "demo-ws"));
    const manager = trackManager(new ProjectRuntimeManager({ profileDir }));

    const created = await manager.createProject({
      workspaceDir: customWorkspace,
      title: "Demo App",
    });
    manager.appendTurn({ role: "user", text: "Build horse tinder" });
    manager.saveActiveCard({
      workItemId: created.workItemId,
      questions: [],
    });
    manager.setPhase("planning");
    created.stateDb.setMeta("custom_key", "stale_value");

    const reset = manager.resetActiveSession();

    expect(reset.projectId).toBe(created.projectId);
    expect(reset.workspaceDir).toBe(created.workspaceDir);
    expect(reset.title).toBe("Demo App");
    expect(reset.phase).toBe("discovering");
    expect(reset.turns).toEqual([]);
    expect(reset.activeCard).toBeNull();
    expect(reset.stateDb.getMeta("custom_key")).toBeNull();
  });
});
