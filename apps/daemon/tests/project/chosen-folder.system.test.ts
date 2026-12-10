// E7: when a crowded folder gets its own project subfolder, the owner's chosen parent is recorded as project meta, so the
// existing-code question reads that folder and not the new subfolder. An empty folder records nothing.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";

const dirs: string[] = [];
const managers: ProjectRuntimeManager[] = [];

function tempDir(label: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ef-chosen-${label}-`));
  dirs.push(dir);
  return dir;
}

function crowdedFolder(): string {
  const folder = tempDir("crowded");
  fs.writeFileSync(path.join(folder, "notes.txt"), "hello\n");
  return folder;
}

function newManager(): ProjectRuntimeManager {
  const manager = new ProjectRuntimeManager({ profileDir: tempDir("profile") });
  managers.push(manager);
  return manager;
}

afterEach(() => {
  for (const manager of managers.splice(0).reverse()) manager.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("the chosen parent folder meta (E7)", () => {
  it("opening a crowded folder records the folder the owner chose", async () => {
    const folder = crowdedFolder();
    const runtime = await newManager().openProject({ workspaceDir: folder });
    expect(runtime.workspaceDir).toBe(path.join(folder, "ef-project"));
    expect(path.resolve(runtime.stateDb.getMeta("discovery_chosen_folder") ?? "")).toBe(path.resolve(folder));
  });

  it("reopening the folder keeps the same recorded parent", async () => {
    const folder = crowdedFolder();
    const manager = newManager();
    await manager.openProject({ workspaceDir: folder });
    const again = await manager.openProject({ workspaceDir: folder });
    expect(path.resolve(again.stateDb.getMeta("discovery_chosen_folder") ?? "")).toBe(path.resolve(folder));
  });

  it("creating a project in a crowded folder records that folder as the parent", async () => {
    const folder = crowdedFolder();
    const runtime = await newManager().createProject({ workspaceDir: folder, title: "Shop App" });
    expect(runtime.workspaceDir).toBe(path.join(folder, "shop-app"));
    expect(path.resolve(runtime.stateDb.getMeta("discovery_chosen_folder") ?? "")).toBe(path.resolve(folder));
  });

  it("an empty folder is used directly and records no parent", async () => {
    const empty = tempDir("empty");
    const runtime = await newManager().createProject({ workspaceDir: empty, title: "Empty" });
    expect(path.resolve(runtime.workspaceDir)).toBe(path.resolve(empty));
    expect(runtime.stateDb.getMeta("discovery_chosen_folder")).toBeNull();
  });
});
