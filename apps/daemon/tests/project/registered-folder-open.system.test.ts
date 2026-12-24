// covers: AREA-RPC — reopening a folder that is already a registered project opens that project and never creates a child; a child project is registered in the same step
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeProjectPath } from "@ef-harness/db";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";

const dirs: string[] = [];
const managers: ProjectRuntimeManager[] = [];

function tempDir(label: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ef-reg-${label}-`));
  dirs.push(dir);
  return dir;
}

/** The registry rows, read with a fresh read-only handle so it sees what a restarted daemon sees. */
function registryRows(profile: string): Array<{ id: string; path: string }> {
  const db = new DatabaseSync(path.join(profile, "global.db"), { readOnly: true });
  try {
    return db.prepare("SELECT id, path FROM projects ORDER BY id").all() as Array<{ id: string; path: string }>;
  } finally {
    db.close();
  }
}

afterEach(() => {
  for (const manager of managers.splice(0).reverse()) manager.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** Windows finds a folder in any upper or lower case; elsewhere that is another folder. */
const anyCase = (folder: string): string => (process.platform === "win32" ? folder.toUpperCase() : folder);

describe("a folder that is already a registered project", () => {
  it("opens that project again for every spelling the plugin can send, and creates no child", async () => {
    const profile = tempDir("profile");
    const folder = tempDir("owner");
    const manager = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(manager);
    // The owner's Desktop: a project registered at the folder, which later gets other files in it.
    const registered = await manager.createProject({ workspaceDir: folder, title: "Desktop" });
    fs.writeFileSync(path.join(folder, "notes.txt"), "owner files\n");

    for (const spelling of [folder, anyCase(folder), `${folder}${path.sep}`]) {
      const opened = await manager.openProject({ workspaceDir: spelling });
      expect(opened.projectId).toBe(registered.projectId);
    }
    expect(fs.existsSync(path.join(folder, "ef-project"))).toBe(false);
    expect(registryRows(profile).filter((row) => row.id !== registered.projectId)).toEqual([]);
  });

  it("after a daemon restart, the registered folder still opens its own project", async () => {
    const profile = tempDir("profile");
    const folder = tempDir("restart");
    const first = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(first);
    const registered = await first.createProject({ workspaceDir: folder, title: "Desktop" });
    fs.writeFileSync(path.join(folder, "notes.txt"), "owner files\n");
    first.close();
    managers.splice(managers.indexOf(first), 1);

    const restarted = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(restarted);
    const opened = await restarted.openProject({ workspaceDir: anyCase(folder) });
    expect(opened.projectId).toBe(registered.projectId);
    expect(fs.existsSync(path.join(folder, "ef-project"))).toBe(false);
  });

  it("a child created for a crowded folder is registered in the same step, and reopening finds it", async () => {
    const profile = tempDir("profile");
    const folder = tempDir("crowded");
    fs.writeFileSync(path.join(folder, "notes.txt"), "owner files\n");
    const manager = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(manager);

    const child = await manager.openProject({ workspaceDir: folder });
    const rows = registryRows(profile);
    expect(rows.map((row) => row.id)).toContain(child.projectId);
    expect(rows.map((row) => normalizeProjectPath(row.path))).toContain(normalizeProjectPath(child.workspaceDir));

    const again = await manager.openProject({ workspaceDir: folder });
    expect(again.projectId).toBe(child.projectId);
    expect(fs.existsSync(path.join(folder, "ef-project-2"))).toBe(false);
  });

  it("a registry row stored with the path in another spelling still matches its folder", async () => {
    const profile = tempDir("profile");
    const folder = tempDir("legacy");
    const manager = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(manager);
    const registered = await manager.createProject({ workspaceDir: folder, title: "Desktop" });
    fs.writeFileSync(path.join(folder, "notes.txt"), "owner files\n");
    // The row as an older writer could have stored it: the path in its original case, not the canonical spelling.
    const db = new DatabaseSync(path.join(profile, "global.db"));
    db.prepare("UPDATE projects SET path = ? WHERE id = ?").run(folder, registered.projectId);
    db.close();

    const opened = await manager.openProject({ workspaceDir: folder });
    expect(opened.projectId).toBe(registered.projectId);
    expect(fs.existsSync(path.join(folder, "ef-project"))).toBe(false);
  });
});
