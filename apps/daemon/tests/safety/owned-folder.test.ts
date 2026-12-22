// covers: N11 — EF can never delete the owner's project folder
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assertOwnedFolder, deleteOwnedFolder, protectFolder, RefusedDeleteError } from "@ef-harness/db";

const made: string[] = [];
afterEach(() => {
  // Only the temporary folders this file made.
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-owned-"));
  made.push(dir);
  return dir;
}

describe("deleting EF's own folders", () => {
  it("removes a folder EF made, a linked worktree included", () => {
    const owned = folder();
    const slot = path.join(owned, "slot-1");
    fs.mkdirSync(slot);
    fs.writeFileSync(path.join(slot, ".git"), "gitdir: elsewhere\n");
    deleteOwnedFolder(slot, owned);
    expect(fs.existsSync(slot)).toBe(false);
  });

  it("refuses a repository, a protected project and a folder outside EF's own, all of them temporary", () => {
    const owned = folder();
    const repo = path.join(owned, "app");
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    const plain = path.join(owned, "work", "no-git-project");
    fs.mkdirSync(plain, { recursive: true });
    fs.writeFileSync(path.join(plain, "mine.txt"), "mine");
    protectFolder(plain);

    for (const target of [repo, plain, path.dirname(plain), folder(), owned]) {
      expect(() => deleteOwnedFolder(target, owned), target).toThrow(RefusedDeleteError);
    }
    expect(fs.readFileSync(path.join(plain, "mine.txt"), "utf8")).toBe("mine");
    expect(fs.existsSync(repo)).toBe(true);
  });

  // The check alone, which deletes nothing: real folders are never handed to a function that removes.
  it("says no to a drive root, the home folder, Desktop and Documents", () => {
    const home = os.homedir();
    for (const target of [path.parse(home).root, home, path.join(home, "Desktop"), path.join(home, "Documents"), ""]) {
      expect(() => assertOwnedFolder(target, path.parse(home).root), target).toThrow(RefusedDeleteError);
    }
  });
});
