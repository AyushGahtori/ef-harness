import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EfPluginConfig } from "../src/server/config.js";
import { HarnessdClient, isProjectScoped, withProject, type HarnessdEvent } from "../src/server/harnessd/client.js";
import { needsYouFor, NeedsYouWatcher } from "../src/server/needs-you.js";
import { ProjectMap } from "../src/server/project-map.js";
import { createRpcHandlers } from "../src/server/rpc-handlers.js";
import { builtDaemonPresent, startRealDaemon, until, type RealDaemon } from "./support/live.js";

/**
 * Fusion Phase 2 / milestone M1 on the plugin side. Two plugin instances (two OpenCode project folders) share one
 * real harnessd. Each names its own project on every call, so neither follows harnessd's foreground project. All
 * assertions read harnessd's answers.
 */
const quiet = (): void => undefined;

function configFor(daemon: RealDaemon): EfPluginConfig {
  return {
    pipePath: daemon.pipePath,
    profileDir: daemon.profileDir,
    tokenPath: daemon.tokenPath,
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
    // An in-memory event source in place of the harnessd connection: the watcher only listens to `event`.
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
    await until("the notice", () => notices.length > 0, 2_000);
    watcher.stop();
    expect(posted).toEqual(["ses-1:[EF] EF needs you: 1 question is waiting.:false"]);
    expect(notices).toEqual(["proj-a:question:ses-1"]);
  });
});

describe.skipIf(!builtDaemonPresent())("two project folders against one real harnessd (M1)", () => {
  let daemon: RealDaemon;
  const clients: HarnessdClient[] = [];
  const folders: string[] = [];

  beforeAll(async () => {
    daemon = await startRealDaemon();
    for (const name of ["alpha", "beta"]) {
      const folder = path.join(daemon.profileDir, "folders", name);
      fs.mkdirSync(folder, { recursive: true });
      folders.push(folder);
    }
  }, 60_000);
  afterAll(async () => {
    for (const client of clients) await client.close().catch(() => undefined);
    await daemon?.stop();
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
    // Beta was opened last, so it is harnessd's foreground. Alpha's calls still answer for Alpha.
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
