// covers: AREA-RPC — opening a crowded folder reads only its top level and makes the project its own subfolder; an empty folder is used directly; reopening is idempotent
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { allocateSubfolder, classifyWorkspace, refuseSubfolderIn, slugForTitle } from "../../src/project/workspace-choice.js";

const dirs: string[] = [];
const managers: ProjectRuntimeManager[] = [];

function tempDir(label: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ef-wc-${label}-`));
  dirs.push(dir);
  return dir;
}

/** A crowded folder: loose files at the top and a deep tree underneath, the shape of a user's Desktop. */
function crowdedFolder(): string {
  const folder = tempDir("crowded");
  fs.writeFileSync(path.join(folder, "notes.txt"), "hello\n");
  fs.writeFileSync(path.join(folder, "report.pdf"), "x\n");
  for (let i = 0; i < 40; i += 1) {
    const deep = path.join(folder, "work", `a${String(i % 4)}`, `b${String(i % 5)}`, `c${String(i)}`);
    fs.mkdirSync(deep, { recursive: true });
    fs.writeFileSync(path.join(deep, "file.ts"), "export const x = 1;\n");
  }
  return folder;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const manager of managers.splice(0).reverse()) manager.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("opening a crowded folder", () => {
  it("reads only the folder's top level, never below it, and makes the project its own subfolder", async () => {
    const folder = crowdedFolder();
    const profile = tempDir("profile");
    const manager = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(manager);
    const subfolder = path.join(folder, "ef-project");
    const beforeTop = fs.readdirSync(folder).sort();

    const readDirs: string[] = [];
    const realReaddir = fs.readdirSync;
    vi.spyOn(fs, "readdirSync").mockImplementation(((target: fs.PathLike, ...rest: unknown[]) => {
      readDirs.push(path.resolve(String(target)));
      return (realReaddir as (...args: unknown[]) => unknown)(target, ...rest);
    }) as typeof fs.readdirSync);

    const runtime = await manager.openProject({ workspaceDir: folder });
    vi.restoreAllMocks();

    expect(runtime.workspaceDir).toBe(subfolder);
    expect(fs.existsSync(path.join(subfolder, ".git"))).toBe(true);
    const below = readDirs.filter((dir) => dir.startsWith(path.resolve(folder) + path.sep) && dir !== path.resolve(subfolder) && !dir.startsWith(path.resolve(subfolder) + path.sep));
    expect(below).toEqual([]);
    expect(fs.readdirSync(folder).sort()).toEqual(expect.arrayContaining(beforeTop));
  });

  it("reopening the folder returns the same subfolder project, and creates no second subfolder", async () => {
    const folder = crowdedFolder();
    const manager = new ProjectRuntimeManager({ profileDir: tempDir("profile") });
    managers.push(manager);
    const first = await manager.openProject({ workspaceDir: folder });
    const again = await manager.openProject({ workspaceDir: folder });
    expect(again.workspaceDir).toBe(first.workspaceDir);
    expect(fs.existsSync(path.join(folder, "ef-project-2"))).toBe(false);
  });

  it("a folder whose ef-project name is taken gets ef-project-2", async () => {
    const folder = crowdedFolder();
    fs.mkdirSync(path.join(folder, "ef-project"));
    const manager = new ProjectRuntimeManager({ profileDir: tempDir("profile") });
    managers.push(manager);
    const runtime = await manager.openProject({ workspaceDir: folder });
    expect(runtime.workspaceDir).toBe(path.join(folder, "ef-project-2"));
  });

  it("creating a project in a crowded folder takes its slug from the title", async () => {
    const folder = crowdedFolder();
    const manager = new ProjectRuntimeManager({ profileDir: tempDir("profile") });
    managers.push(manager);
    const runtime = await manager.createProject({ workspaceDir: folder, title: "Shop App!" });
    expect(runtime.workspaceDir).toBe(path.join(folder, "shop-app"));
  });
});

describe("an empty folder is used directly", () => {
  it("creating a project in an empty folder lives in that folder, with no subfolder", async () => {
    const folder = tempDir("empty");
    const manager = new ProjectRuntimeManager({ profileDir: tempDir("profile") });
    managers.push(manager);
    const runtime = await manager.createProject({ workspaceDir: folder, title: "Fresh" });
    expect(runtime.workspaceDir).toBe(folder);
    expect(fs.readdirSync(folder).filter((name) => name !== ".git" && name !== ".ef-harness")).toEqual([]);
  });
});

describe("a new idea in a folder that already has a project", () => {
  const open = (profile: string): ProjectRuntimeManager => {
    const manager = new ProjectRuntimeManager({ profileDir: profile });
    managers.push(manager);
    return manager;
  };

  it("gets its own subfolder, git repo and project, and the first project stays as it was", async () => {
    const folder = tempDir("empty");
    const manager = open(tempDir("profile"));
    const first = await manager.createProject({ workspaceDir: folder, title: "Shop" });
    const second = await manager.createProject({ workspaceDir: folder, title: "Notes tool", separate: true });
    const third = await manager.createProject({ workspaceDir: folder, title: "Notes tool", separate: true });

    expect(second.workspaceDir).toBe(path.join(folder, "notes-tool"));
    expect(third.workspaceDir).toBe(path.join(folder, "notes-tool-2"));
    expect(new Set([first.projectId, second.projectId, third.projectId]).size).toBe(3);
    expect(fs.existsSync(path.join(second.workspaceDir, ".git"))).toBe(true);
    // The parent is the other project, not "your existing code": discovery must not read it.
    expect(second.stateDb.getMeta("discovery_chosen_folder")).toBeNull();
    expect((await manager.openProject({ workspaceDir: folder })).projectId).toBe(first.projectId);
  });

  it("still works when the folder's first project has lost its database", async () => {
    const folder = tempDir("empty");
    const profile = tempDir("profile");
    const before = open(profile);
    const first = await before.createProject({ workspaceDir: folder, title: "Shop" });
    before.close();
    fs.rmSync(path.join(profile, "projects", first.projectId), { recursive: true, force: true });

    const second = await open(profile).createProject({ workspaceDir: folder, title: "Notes tool", separate: true });
    expect(second.workspaceDir).toBe(path.join(folder, "notes-tool"));
  });
});

describe("workspace helpers", () => {
  it("classifies a folder by its top level, ignoring its own .git and .ef-harness", () => {
    const folder = tempDir("classify");
    expect(classifyWorkspace(path.join(folder, "missing"))).toBe("empty");
    fs.mkdirSync(path.join(folder, ".git"));
    fs.mkdirSync(path.join(folder, ".ef-harness"));
    expect(classifyWorkspace(folder)).toBe("empty");
    fs.writeFileSync(path.join(folder, "readme.md"), "x");
    expect(classifyWorkspace(folder)).toBe("crowded");
  });

  it("slugs a title for a folder name, with a default when nothing usable is left", () => {
    expect(slugForTitle("Shop App!")).toBe("shop-app");
    expect(slugForTitle("   ---   ")).toBe("ef-project");
    expect(slugForTitle(undefined)).toBe("ef-project");
    expect(slugForTitle("x".repeat(200)).length).toBeLessThanOrEqual(48);
  });

  it("allocates the first free name: slug, then -2, -3", () => {
    const folder = path.join(os.tmpdir(), "wc-alloc");
    const taken = new Set([path.join(folder, "ef-project"), path.join(folder, "ef-project-2")]);
    expect(allocateSubfolder(folder, "ef-project", (candidate) => taken.has(candidate))).toBe(path.join(folder, "ef-project-3"));
  });

  it("refuses a subfolder in the home folder or a drive root, and allows an ordinary folder", () => {
    // The home folder is injected, so this never looks at the real one.
    const home = path.join(os.tmpdir(), "wc-home");
    expect(() => refuseSubfolderIn(home, home)).toThrow("Pick a project folder, not your home folder.");
    expect(() => refuseSubfolderIn(path.parse(home).root, home)).toThrow("Pick a project folder, not a drive root.");
    expect(() => refuseSubfolderIn(path.join(home, "Desktop"), home)).not.toThrow();
  });
});

describe("a folder path too long for Windows", () => {
  it.runIf(process.platform === "win32")("is refused in words, and nothing is made", async () => {
    const folder = path.join(tempDir("long"), ...Array<string>(4).fill("d".repeat(60)));
    const manager = new ProjectRuntimeManager({ profileDir: tempDir("profile") });
    managers.push(manager);
    await expect(manager.createProject({ workspaceDir: folder, title: "Deep" })).rejects.toThrow(/too long for Windows/);
    await expect(manager.openProject({ workspaceDir: folder })).rejects.toThrow(/too long for Windows/);
    expect(fs.existsSync(folder)).toBe(false);
  });
});
