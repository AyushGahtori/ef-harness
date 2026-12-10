// covers: AREA-PLUGIN — two project folders share one daemon: each folder's calls reach its own project, and the RPC handlers answer per folder
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inProcessDaemon, tempDir, type TestDaemon } from "@ef-harness/test-kit";
import type { EfPluginConfig } from "../src/server/config.js";
import { HarnessdClient, isProjectScoped, withProject, type HarnessdEvent } from "../src/server/harnessd/client.js";
import { needsYouFor, NeedsYouWatcher } from "../src/server/needs-you.js";
import { ProjectMap } from "../src/server/project-map.js";
import { createRpcHandlers } from "../src/server/rpc-handlers.js";

/**
 * Fusion Phase 2 / milestone M1 on the plugin side. Two plugin instances (two OpenCode project folders) share one
 * daemon. Each names its own project on every call, so neither follows the daemon's foreground project. All
 * assertions read the daemon's answers. The daemon runs in this process (inProcessDaemon), so nothing is spawned.
 */
const quiet = (): void => undefined;

/** Lets pending promise callbacks run: the watcher's emit is async, and a fast test has no real timers to wait on. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

function configFor(daemon: TestDaemon): EfPluginConfig {
  return {
    pipePath: daemon.pipePath,
    profileDir: daemon.profileDir,
    tokenPath: path.join(daemon.profileDir, "session.token"),
    autoLaunch: false,
    nodePath: process.execPath,
    daemonEntry: undefined,
    daemonVersion: undefined,
    launchTimeoutMs: 30_000,
    turnTimeoutMs: 60_000,
    logFile: undefined,
  };
}

describe("project-scoped calls (unit)", () => {
  it("adds the folder's projectId only to project-scoped calls, and never overrides a named one", () => {
    expect(isProjectScoped("chat.send")).toBe(true);
    expect(isProjectScoped("snapshot.get")).toBe(true);
    expect(isProjectScoped("projects.summary")).toBe(false);
    expect(isProjectScoped("connections.saveKey")).toBe(false);
    expect(withProject("chat.send", { text: "hi" }, "proj-a")).toEqual({ text: "hi", projectId: "proj-a" });
    expect(withProject("chat.send", { text: "hi", projectId: "proj-b" }, "proj-a")).toEqual({ text: "hi", projectId: "proj-b" });
    expect(withProject("projects.summary", {}, "proj-a")).toEqual({});
    expect(withProject("chat.send", { text: "hi" }, null)).toEqual({ text: "hi" });
  });

  it("maps harnessd events to needs-you notices", () => {
    expect(needsYouFor({ seq: 1, type: "discovery.card", payload: { card: { batchId: "b1", optionsVersion: 2, questions: [{}, {}] } } })).toEqual({
      key: "card:b1:2",
      reason: "question",
      text: "EF needs you: 2 questions are waiting.",
    });
    expect(needsYouFor({ seq: 2, type: "discovery.card", payload: { card: { questions: [] } } })).toBeNull();
    expect(needsYouFor({ seq: 3, type: "pipeline.plan_preview", payload: { planId: "P1" } })?.reason).toBe("plan_ready");
    expect(needsYouFor({ seq: 4, type: "recovery.build_waiting", payload: {} })?.reason).toBe("build_waiting");
    expect(needsYouFor({ seq: 5, type: "build.task_accepted", payload: {} })).toBeNull();
  });

  it("announces only its own project's needs, once, and not a card its own turn is answering", async () => {
    // An in-memory event source in place of the daemon connection: the watcher only listens to `event`.
    const source = new EventEmitter();
    const posted: string[] = [];
    const notices: string[] = [];
    let busy = false;
    const watcher = new NeedsYouWatcher(
      source as unknown as HarnessdClient,
      {
        projectId: () => "proj-a",
        projectTitle: () => "Alpha",
        sessions: () => ["ses-1"],
        busy: () => busy,
        lastTurnEndedAt: () => 0,
        postSynthetic: async (input) => {
          posted.push(`${input.sessionID}:${input.text}:${String(input.resume)}`);
        },
        emit: async (notice) => {
          notices.push(`${notice.projectId}:${notice.reason}:${String(notice.sessionID)}`);
        },
      },
      quiet,
    );
    watcher.start();
    const card = (seq: number, projectId: string, batchId: string): HarnessdEvent => ({
      seq,
      type: "discovery.card",
      projectId,
      payload: { card: { batchId, optionsVersion: 1, questions: [{}] } },
    });
    source.emit("event", card(1, "proj-b", "other"));
    busy = true;
    source.emit("event", card(2, "proj-a", "during-turn"));
    busy = false;
    source.emit("event", card(3, "proj-a", "background"));
    source.emit("event", card(4, "proj-a", "background"));
    await flush();
    watcher.stop();
    expect(posted).toEqual(["ses-1:[EF] EF needs you: 1 question is waiting.:false"]);
    expect(notices).toEqual(["proj-a:question:ses-1"]);
  });
});

describe("two project folders against one daemon (M1)", () => {
  let daemon: TestDaemon;
  const clients: HarnessdClient[] = [];
  const folders: string[] = [];

  // One daemon per test: the kit removes a test's temp folders (the daemon profile among them) right after the test,
  // so the daemon must be closed first. The closing happens in afterEach, which runs before the kit's cleanup.
  beforeEach(async () => {
    daemon = await inProcessDaemon();
    folders.length = 0;
    for (const name of ["alpha", "beta"]) {
      const folder = tempDir(`folder-${name}`);
      // project.create runs `git init` when the folder has no .git. A fast test may not spawn, so the folder carries a marker.
      fs.mkdirSync(path.join(folder, ".git"), { recursive: true });
      folders.push(folder);
    }
  });
  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close().catch(() => undefined);
    await daemon?.close();
  });

  function instance(folder: string): { client: HarnessdClient; projects: ProjectMap } {
    const client = new HarnessdClient(configFor(daemon), quiet);
    clients.push(client);
    const projects = new ProjectMap(client, folder, quiet);
    client.projectScope = () => projects.projectId;
    return { client, projects };
  }

  it("each folder's calls reach its own project, whichever project is in front", async () => {
    const alpha = instance(folders[0] as string);
    const beta = instance(folders[1] as string);
    await alpha.client.connect();
    await beta.client.connect();

    const a = await alpha.projects.ensureOpen("ses-alpha");
    const b = await beta.projects.ensureOpen("ses-beta");
    expect(a.projectId).not.toBe(b.projectId);
    // Beta was opened last, so it is the daemon's foreground. Alpha's calls still answer for Alpha.
    const summary = (await alpha.client.call("projects.summary", {})) as { foregroundProjectId: string };
    expect(summary.foregroundProjectId).toBe(b.projectId);
    const alphaSnapshot = (await alpha.client.call("snapshot.get", {})) as { sections: { project: { projectId: string } } };
    const betaSnapshot = (await beta.client.call("snapshot.get", {})) as { sections: { project: { projectId: string } } };
    expect(alphaSnapshot.sections.project.projectId).toBe(a.projectId);
    expect(betaSnapshot.sections.project.projectId).toBe(b.projectId);

    // A second ensureOpen finds the folder in the registry instead of creating another project.
    alpha.projects.invalidate();
    const again = await alpha.projects.ensureOpen("ses-alpha-2");
    expect(again.projectId).toBe(a.projectId);
    const rows = ((await alpha.client.call("projects.summary", {})) as { projects: { projectId: string }[] }).projects;
    expect(rows.map((row) => row.projectId).sort()).toEqual([a.projectId, b.projectId].sort());
    // Typing in Alpha (ensureOpen) made it the foreground again.
    const after = (await beta.client.call("projects.summary", {})) as { foregroundProjectId: string };
    expect(after.foregroundProjectId).toBe(a.projectId);
  });

  it("the GUI contract's handlers answer from harnessd for the folder's project", async () => {
    const alpha = instance(folders[0] as string);
    await alpha.client.connect();
    const panels: string[] = [];
    const handlers = createRpcHandlers({
      client: alpha.client,
      projects: alpha.projects,
      log: quiet,
      directory: folders[0] as string,
      ensureProject: () => alpha.projects.ensureKnown(),
      emitOpenPanel: async (panel) => {
        panels.push(panel);
      },
      discovery: { controls: async () => null } as never,
      // This test does not exercise the launch supervisor, so its state is a fixed "ready".
      backend: () => ({ state: "ready", attempt: 1, maxAutoAttempts: 4, reason: null, code: null, nextRetryAt: null, autoRetry: true }),
      retryBackend: async () => ({ state: "ready", attempt: 1, maxAutoAttempts: 4, reason: null, code: null, nextRetryAt: null, autoRetry: true }),
    });
    const before = await handlers.status();
    expect(before.connected).toBe(true);
    expect(before.projectId).toBeNull();
    const snapshot = (await handlers.snapshot()) as { sections: { project: { projectId: string; workspaceDir: string } } };
    expect(path.resolve(snapshot.sections.project.workspaceDir)).toBe(path.resolve(folders[0] as string));
    const status = await handlers.status();
    expect(status.projectId).toBe(snapshot.sections.project.projectId);
    expect(status.phase).toBe("discovering");
    expect(status.building).toBe(false);

    const saved = (await handlers.setRoleModels({ roles: { planner: "deepseek-v4-pro" } })) as { roles: Record<string, string> };
    expect(saved.roles).toEqual({ planner: "deepseek-v4-pro" });
    const read = (await handlers.roleModels()) as { roles: Record<string, string> };
    expect(read.roles.planner).toBe("deepseek-v4-pro");

    await handlers.openPanel({ panel: "office" });
    await expect(handlers.openPanel({ panel: "nope" })).rejects.toThrow(/unknown panel/);
    expect(panels).toEqual(["office"]);
    await expect(handlers.buildControl({ action: "explode" })).rejects.toThrow(/unknown build action/);
  });
});
