// covers: AREA-RPC — one folder is one project, projects do not share state, and a missing folder is offline
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { GlobalBrokerDb } from "@ef-harness/db";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { runInProject } from "../../src/project/project-scope.js";
import { refuseSubfolderIn } from "../../src/project/workspace-choice.js";

const dirs: string[] = [];
const managers: ProjectRuntimeManager[] = [];

function tempDir(label: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ef-iso-${label}-`));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const manager of managers.splice(0).reverse()) manager.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function shortPath(folder: string): string {
  const output = execFileSync("cmd.exe", ["/c", `for %I in (${folder}) do @echo %~sI`], {
    encoding: "utf8",
    windowsHide: true,
  });
  const line = output.trim().split(/\r?\n/u).pop()?.trim() ?? "";
  return line.length > 0 && fs.existsSync(line) ? line : folder;
}

describe("project isolation", () => {
  it("opens one project for every spelling of a folder, including a short path and a junction", async () => {
    const profile = tempDir("profile");
    const parent = tempDir("parent");
    const folder = path.join(parent, "App");
    fs.mkdirSync(folder);
    const manager = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(manager);
    const created = await manager.createProject({ workspaceDir: folder, title: "App" });

    const spellings = [
      folder,
      folder.toUpperCase(),
      `${folder}${path.sep}`,
      path.relative(process.cwd(), folder),
      folder.replaceAll("\\", "/"),
    ];
    if (process.platform === "win32") spellings.push(shortPath(folder));
    const link = path.join(parent, "link-to-app");
    fs.symlinkSync(folder, link, "junction");
    spellings.push(link);

    for (const spelling of spellings) {
      const opened = await manager.openProject({ workspaceDir: spelling });
      expect(opened.projectId).toBe(created.projectId);
    }
    manager.close();
    managers.splice(managers.indexOf(manager), 1);
    const broker = GlobalBrokerDb.open({ root: profile });
    const rows = broker.listProjects().filter((row) => row.status !== "removed");
    broker.close();
    expect(rows).toHaveLength(1);
  });

  it("keeps turns, phase, and plan files inside the project they belong to", async () => {
    const profile = tempDir("profile");
    const folderA = tempDir("a");
    const folderB = tempDir("b");
    const manager = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(manager);
    const projectA = await manager.createProject({ workspaceDir: folderA, title: "A" });
    const projectB = await manager.createProject({ workspaceDir: folderB, title: "B" });

    runInProject(projectA.projectId, () => {
      manager.appendTurn({ role: "user", text: "answer A" });
      manager.setPhase("stopped");
      projectA.stateDb.setMeta("pipeline_plan_snapshot", JSON.stringify({ status: "rejected", owner: "A" }));
    });
    runInProject(projectB.projectId, () => {
      manager.appendTurn({ role: "user", text: "answer B" });
      manager.setPhase("planning");
      projectB.stateDb.setMeta("pipeline_plan_snapshot", JSON.stringify({ status: "ready", owner: "B" }));
    });
    const plansA = path.join(folderA, ".ef-harness", "plans");
    fs.mkdirSync(plansA, { recursive: true });
    fs.writeFileSync(path.join(plansA, "plan.json"), "{\"owner\":\"A\"}\n");

    const turnsA = runInProject(projectA.projectId, () => manager.listTurns().map((turn) => turn.text));
    const turnsB = runInProject(projectB.projectId, () => manager.listTurns().map((turn) => turn.text));
    expect(turnsA).toEqual(["answer A"]);
    expect(turnsB).toEqual(["answer B"]);
    expect(runInProject(projectA.projectId, () => manager.getPhase())).toBe("stopped");
    expect(runInProject(projectB.projectId, () => manager.getPhase())).toBe("planning");
    expect(projectA.stateDb.getMeta("pipeline_plan_snapshot")).toContain("\"owner\":\"A\"");
    expect(projectB.stateDb.getMeta("pipeline_plan_snapshot")).toContain("\"owner\":\"B\"");
    expect(fs.existsSync(path.join(folderB, ".ef-harness", "plans", "plan.json"))).toBe(false);
  });

  it("gives each chat thread its own discovery transcript and one shared plan", async () => {
    const profile = tempDir("profile");
    const folder = tempDir("shared");
    const manager = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(manager);
    const project = await manager.createProject({ workspaceDir: folder, title: "Shared" });
    const insert = project.stateDb.writer.prepare(
      "INSERT INTO turns(id, author, target, text, created_at, thread_id) VALUES (?, 'developer', NULL, ?, ?, ?)",
    );
    insert.run(["t-a", "thread A saw this", 1, "thread-a"]);
    insert.run(["t-b", "thread B saw this", 2, "thread-b"]);
    project.stateDb.setMeta("pipeline_phase", "stopped");
    project.stateDb.setMeta("pipeline_plan_snapshot", JSON.stringify({ status: "rejected" }));

    const threadA = project.stateDb.writer
      .prepare("SELECT text FROM turns WHERE thread_id = ?")
      .all(["thread-a"]) as Array<{ text: string }>;
    const threadB = project.stateDb.writer
      .prepare("SELECT text FROM turns WHERE thread_id = ?")
      .all(["thread-b"]) as Array<{ text: string }>;
    expect(threadA.map((row) => row.text)).toEqual(["thread A saw this"]);
    expect(threadB.map((row) => row.text)).toEqual(["thread B saw this"]);
    expect(project.stateDb.getMeta("pipeline_plan_snapshot")).toContain("rejected");

    manager.close();
    managers.splice(managers.indexOf(manager), 1);
    const restarted = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(restarted);
    const opened = await restarted.openProject({ workspaceDir: folder });
    expect(opened.projectId).toBe(project.projectId);
    expect(opened.phase).toBe("stopped");
    expect(opened.stateDb.getMeta("pipeline_plan_snapshot")).toContain("rejected");
    const again = opened.stateDb.writer
      .prepare("SELECT text FROM turns WHERE thread_id = ?")
      .all(["thread-a"]) as Array<{ text: string }>;
    expect(again.map((row) => row.text)).toEqual(["thread A saw this"]);
  });

  it("reopens a crowded folder as the same project", async () => {
    const profile = tempDir("profile");
    const folder = tempDir("crowded");
    fs.writeFileSync(path.join(folder, "notes.txt"), "owner files\n");
    const manager = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(manager);
    const first = await manager.openProject({ workspaceDir: folder });
    for (let time = 0; time < 5; time += 1) {
      const again = await manager.openProject({ workspaceDir: folder });
      expect(again.projectId).toBe(first.projectId);
    }
  });

  it("marks a deleted workspace offline and does not recreate a missing state database", async () => {
    const profile = tempDir("profile");
    const folder = tempDir("gone");
    const manager = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(manager);
    const created = await manager.createProject({ workspaceDir: folder, title: "Gone" });
    const statePath = created.stateDbPath;
    manager.close();
    managers.splice(managers.indexOf(manager), 1);
    fs.rmSync(statePath, { force: true });
    fs.rmSync(`${statePath}-wal`, { force: true });
    fs.rmSync(`${statePath}-shm`, { force: true });
    const broker = GlobalBrokerDb.open({ root: profile });
    const report = broker.reconcileProjects();
    expect(report.needsRepair).toContain(created.projectId);
    expect(broker.getProject(created.projectId)?.status).toBe("needs_repair");
    broker.close();
    const reopened = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(reopened);
    await expect(reopened.openProject({ workspaceDir: folder })).rejects.toThrow(/needs repair/);
    expect(fs.existsSync(statePath)).toBe(false);
    reopened.close();
    managers.splice(managers.indexOf(reopened), 1);

    const folderB = tempDir("offline");
    const maker = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(maker);
    const live = await maker.createProject({ workspaceDir: folderB, title: "Offline" });
    const kept = live.stateDbPath;
    maker.close();
    managers.splice(managers.indexOf(maker), 1);
    fs.rmSync(folderB, { recursive: true, force: true });
    const again = GlobalBrokerDb.open({ root: profile });
    const offline = again.reconcileProjects();
    expect(offline.offline).toContain(live.projectId);
    expect(again.getProject(live.projectId)?.status).toBe("offline");
    expect(fs.existsSync(kept)).toBe(true);
    again.close();
  });

  it("does not create a project for a status-style call, and refuses home, drive roots, and system folders", async () => {
    const profile = tempDir("profile");
    const manager = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(manager);
    await expect(manager.ensureActiveProject({ defaultRootDir: profile })).rejects.toThrow(/No project is open/);
    expect(fs.existsSync(path.join(profile, "default"))).toBe(false);
    expect(() => refuseSubfolderIn(os.homedir())).toThrow(/home folder/);
    if (process.platform === "win32") {
      expect(() => refuseSubfolderIn("C:\\")).toThrow(/drive root/);
      expect(() => refuseSubfolderIn("C:\\Windows")).toThrow(/system folder/);
      expect(() => refuseSubfolderIn("C:\\Program Files\\Example")).toThrow(/system folder/);
    }
    const worker = fs.readFileSync(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/bootstrap/l0-scan-worker.ts"),
      "utf8",
    );
    expect(worker).not.toContain("node:sqlite");
    expect(worker).not.toContain("GlobalBrokerDb");
  });
});
