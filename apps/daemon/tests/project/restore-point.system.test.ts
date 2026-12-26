// covers: AREA-DURABLE — D2: an earlier version is listed in plain words and put back without deleting anything
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { runBackupBefore, codeFileOf } from "@ef-harness/db";
import { backupWithCode } from "../../src/durable/code-record.js";
import { listRestorePoints, restorePoint } from "../../src/durable/restore-point.js";

function write(dbPath: string, note: string, tasks: number): void {
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)");
  db.prepare("INSERT OR REPLACE INTO meta VALUES ('note', ?)").run(note);
  db.prepare("INSERT OR REPLACE INTO meta VALUES ('pipeline_plan_snapshot', ?)").run(JSON.stringify({ status: "ready", tasks: Array(tasks).fill({}) }));
  db.close();
}

describe("restore an earlier version", () => {
  it("puts back the records and plan files, keeps other files, and saves the state it replaced", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-restore-"));
    try {
      const dbPath = path.join(root, "state.db");
      const backupsDir = path.join(root, "backups");
      const planDir = path.join(root, "work", ".ef-harness", "plans");
      fs.mkdirSync(planDir, { recursive: true });
      fs.writeFileSync(path.join(planDir, "plan.md"), "old plan");
      write(dbPath, "old", 39);
      runBackupBefore({ dbPath, backupsDir, step: "build", planDir });
      write(dbPath, "new", 2);
      fs.writeFileSync(path.join(planDir, "plan.md"), "new plan");
      fs.writeFileSync(path.join(root, "work", "app.js"), "code");

      const [point] = listRestorePoints(backupsDir);
      expect(point!.description).toMatch(/^Before the build, .+, plan ready, 39 tasks$/);
      let closed = false;
      await restorePoint({ dbPath, workspaceDir: path.join(root, "work"), id: point!.id, close: () => void (closed = true) });

      expect(closed).toBe(true);
      const db = new DatabaseSync(dbPath, { readOnly: true });
      expect(db.prepare("SELECT value FROM meta WHERE key = 'note'").get()).toEqual({ value: "old" });
      db.close();
      expect(fs.readFileSync(path.join(planDir, "plan.md"), "utf8")).toBe("old plan");
      expect(fs.readFileSync(path.join(root, "work", "app.js"), "utf8")).toBe("code");
      expect(listRestorePoints(backupsDir).map((item) => item.description.split(",")[0])).toContain("Before an earlier version was restored");
      await expect(restorePoint({ dbPath, workspaceDir: root, id: "../state.db", close: () => undefined })).rejects.toThrow(/does not exist/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("going back after a change", () => {
  it("leaves no file of a part the earlier plan did not have, and the saved planning steps are the earlier ones", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-restore-change-"));
    try {
      const dbPath = path.join(root, "state.db");
      const planDir = path.join(root, "work", ".ef-harness", "plans");
      const steps = path.join(root, "dev-checkpoints");
      const put = (file: string, text: string): void => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      };
      put(path.join(planDir, "features", "F-Orders.md"), "orders");
      put(path.join(steps, "WI.json"), "before");
      write(dbPath, "old", 3);
      backupWithCode({ dbPath, backupsDir: path.join(root, "backups"), step: "plan-change", planDir });
      // The change adds a part, and the person keeps notes of their own beside the plan.
      put(path.join(planDir, "features", "F-Hours.md"), "hours");
      put(path.join(planDir, "my notes.md"), "mine");
      put(path.join(steps, "WI.json"), "after");
      put(path.join(steps, "WI", "planning", "F-Hours.json"), "hours");

      const [point] = listRestorePoints(path.join(root, "backups"));
      await restorePoint({ dbPath, workspaceDir: path.join(root, "work"), id: point!.id, close: () => undefined });

      expect(fs.readdirSync(path.join(planDir, "features"))).toEqual(["F-Orders.md"]);
      expect(fs.readFileSync(path.join(planDir, "my notes.md"), "utf8")).toBe("mine");
      expect(fs.existsSync(path.join(planDir, ".checkpoints"))).toBe(false);
      expect(fs.readFileSync(path.join(steps, "WI.json"), "utf8")).toBe("before");
      expect(fs.existsSync(path.join(steps, "WI", "planning", "F-Hours.json"))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("a restore that fails", () => {
  it("keeps the chosen copy, although saving the current state pushed it out of the list", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-restore-fail-"));
    try {
      const dbPath = path.join(root, "state.db");
      const backupsDir = path.join(root, "backups");
      const start = Date.parse("2026-01-01T00:00:00Z");
      for (let index = 1; index <= 5; index += 1) {
        write(dbPath, `copy ${String(index)}`, index);
        runBackupBefore({ dbPath, backupsDir, step: "restore", now: start + index * 60_000 });
      }
      const oldest = listRestorePoints(backupsDir).at(-1)!.id;
      const close = (): never => {
        throw new Error("the database is busy");
      };
      await expect(restorePoint({ dbPath, workspaceDir: root, id: oldest, close })).rejects.toThrow("busy");

      expect(listRestorePoints(backupsDir).map((point) => point.id)).toContain(oldest);
      await restorePoint({ dbPath, workspaceDir: root, id: oldest, close: () => undefined });
      const db = new DatabaseSync(dbPath, { readOnly: true });
      expect(db.prepare("SELECT value FROM meta WHERE key = 'note'").get()).toEqual({ value: "copy 1" });
      db.close();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

/** A branch one commit ahead of where HEAD is, made without checking it out. */
function branch(cwd: string, name: string): string {
  const sha = git(cwd, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", name);
  git(cwd, "branch", name, sha);
  return sha;
}

describe("restore and the build's feature branches", () => {
  async function project(run: (input: { root: string; work: string; dbPath: string; restore: () => ReturnType<typeof restorePoint> }) => Promise<void>): Promise<void> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-restore-git-"));
    try {
      const work = path.join(root, "work");
      const dbPath = path.join(root, "state.db");
      fs.mkdirSync(work);
      write(dbPath, "old", 3);
      const db = new DatabaseSync(dbPath);
      db.exec("CREATE TABLE task_runtime(task TEXT PRIMARY KEY, feature TEXT, state TEXT)");
      db.exec("INSERT INTO task_runtime VALUES ('a', 'kept-by-records', 'ACCEPTED'), ('b', 'only-ready', 'READY'), ('c', 'merged', 'MERGED_TO_FEATURE')");
      db.close();
      runBackupBefore({ dbPath, backupsDir: path.join(root, "backups"), step: "build" });
      const id = listRestorePoints(path.join(root, "backups"))[0]!.id;
      await run({ root, work, dbPath, restore: () => restorePoint({ dbPath, workspaceDir: work, id, close: () => undefined }) });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  it("sets aside the branches of work the restored records do not know, and deletes nothing", async () => {
    await project(async ({ root, work, restore }) => {
      git(work, "init", "-b", "main");
      git(work, "commit", "--allow-empty", "-m", "start");
      git(work, "branch", "harness/integration");
      git(work, "branch", "harness/f/landed");
      const abandoned = branch(work, "harness/f/abandoned");
      const ready = branch(work, "harness/f/only-ready");
      const accepted = branch(work, "harness/f/kept-by-records");
      const merged = branch(work, "harness/f/merged");
      const held = path.join(root, "held");
      git(work, "worktree", "add", held, "harness/f/abandoned");

      const done = await restore();

      const refs = git(work, "for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads/harness/").split("\n");
      const names = refs.map((line) => line.split(" ")[0]);
      expect(names).not.toContain("harness/f/abandoned");
      expect(names).not.toContain("harness/f/only-ready");
      expect(names).toContain("harness/f/landed");
      expect(refs).toContain(`harness/f/kept-by-records ${accepted}`);
      expect(refs).toContain(`harness/f/merged ${merged}`);
      expect(done.keptBranches.map((item) => item.from)).toEqual(["harness/f/abandoned", "harness/f/only-ready"]);
      for (const [index, sha] of [abandoned, ready].entries()) {
        expect(done.keptBranches[index]!.to).toMatch(/^harness\/kept\/\d{4}-[0-9TZ-]+\//);
        expect(git(work, "rev-parse", done.keptBranches[index]!.to)).toBe(sha);
      }
      expect(done.notKept).toEqual([]);
      // The folder that had it open now holds the kept name, so the next build can make the branch again.
      expect(git(held, "symbolic-ref", "--short", "HEAD")).toBe(done.keptBranches[0]!.to);
      git(work, "branch", "harness/f/abandoned", "harness/integration");
    });
  });

  it("names a branch it could not set aside", async () => {
    await project(async ({ work, restore }) => {
      git(work, "init", "-b", "main");
      git(work, "commit", "--allow-empty", "-m", "start");
      branch(work, "harness/f/stuck");
      branch(work, "harness/f/free");
      fs.writeFileSync(path.join(work, ".git", "refs", "heads", "harness", "f", "stuck.lock"), "");

      const done = await restore();

      expect(done.keptBranches.map((item) => item.from)).toEqual(["harness/f/free"]);
      expect(done.notKept.map((item) => item.branch)).toEqual(["harness/f/stuck"]);
      expect(done.note).toContain("harness/f/stuck");
    });
  });

  it("still restores when there is no git repository or no folder", async () => {
    await project(async ({ work, restore }) => {
      expect((await restore()).keptBranches).toEqual([]);
      fs.rmSync(work, { recursive: true, force: true });
      const done = await restore();
      expect(done.keptBranches).toEqual([]);
      expect(done.notKept).toEqual([]);
    });
  });
});

describe("restore and the merged code", () => {
  const SENTENCE = "The code was not turned back";

  /** A folder with git and records: `save` takes a copy, `merge` puts one feature into harness/integration and the records. */
  async function built(run: (p: Built) => Promise<void>): Promise<void> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-restore-code-"));
    try {
      const work = path.join(root, "work");
      const dbPath = path.join(root, "state.db");
      const backupsDir = path.join(root, "backups");
      fs.mkdirSync(work);
      git(work, "init", "-b", "main");
      fs.writeFileSync(path.join(work, "app.js"), "start");
      git(work, "add", "app.js");
      git(work, "commit", "-m", "start");
      write(dbPath, "old", 3);
      const db = new DatabaseSync(dbPath);
      db.exec("CREATE TABLE task_runtime(task TEXT PRIMARY KEY, feature TEXT, state TEXT)");
      db.close();
      const save = (old = false): string => {
        const options = { dbPath, backupsDir, step: "build", now: Date.now() - 1000 * (10 - listRestorePoints(backupsDir).length) };
        return path.basename(old ? runBackupBefore(options) : backupWithCode({ ...options, workspaceDir: work }));
      };
      const merge = (feature: string, state = "MERGED_TO_FEATURE"): string => {
        const sha = branch(work, `harness/f/${feature}`);
        if (state === "MERGED_TO_FEATURE") git(work, "update-ref", "refs/heads/harness/integration", sha);
        const records = new DatabaseSync(dbPath);
        records.prepare("INSERT INTO task_runtime VALUES (?, ?, ?)").run(feature, feature, state);
        records.close();
        return sha;
      };
      await run({ root, work, save, merge, restore: (id) => restorePoint({ dbPath, workspaceDir: work, id, close: () => undefined }) });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  interface Built {
    readonly root: string;
    readonly work: string;
    readonly save: (old?: boolean) => string;
    readonly merge: (feature: string, state?: string) => string;
    readonly restore: (id: string) => ReturnType<typeof restorePoint>;
  }
  const tip = (work: string, name: string): string => git(work, "for-each-ref", "--format=%(objectname)", `refs/heads/${name}`);
  const kept = (work: string): string[] => git(work, "for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads/harness/kept/").split("\n").filter(Boolean);

  it("turns the code back to what the copy knew, keeps the newer code, and can go forward again", async () => {
    await built(async ({ work, save, merge, restore }) => {
      git(work, "branch", "harness/integration");
      const before = tip(work, "harness/integration");
      const early = save();
      const merged = merge("menu");
      const waiting = merge("cart", "ACCEPTED");

      const done = await restore(early);

      expect(tip(work, "harness/integration")).toBe(before);
      expect(kept(work).some((line) => /^harness\/kept\/[^/]+\/integration /.test(line) && line.endsWith(merged))).toBe(true);
      expect(done.note).toContain("kept as harness/kept/");
      expect(tip(work, "harness/f/menu")).toBe("");
      expect(git(work, "rev-parse", "main")).toBe(before);
      expect(fs.readFileSync(path.join(work, "app.js"), "utf8")).toBe("start");

      const newer = listRestorePoints(path.join(work, "..", "backups")).find((point) => point.description.startsWith("Before an earlier version"))!;
      await restore(newer.id);
      expect(tip(work, "harness/integration")).toBe(merged);
      expect(tip(work, "harness/f/menu")).toBe(merged);
      expect(tip(work, "harness/f/cart")).toBe(waiting);
    });
  });

  it("goes back to no build at all for a copy made before the first one", async () => {
    await built(async ({ work, save, merge, restore }) => {
      const early = save();
      git(work, "branch", "harness/integration");
      const merged = merge("menu");

      await restore(early);

      expect(tip(work, "harness/integration")).toBe("");
      expect(kept(work).some((line) => line.endsWith(merged))).toBe(true);
    });
  });

  it.each([
    ["a changed file", (work: string) => fs.writeFileSync(path.join(work, "app.js"), "mine")],
    ["a new file", (work: string) => fs.writeFileSync(path.join(work, "notes.txt"), "mine")],
    ["the folder on harness/integration", (work: string) => void git(work, "checkout", "harness/integration")],
  ])("moves nothing and says so with %s", async (_what, mine) => {
    await built(async ({ work, save, merge, restore }) => {
      git(work, "branch", "harness/integration");
      const early = save();
      const merged = merge("menu");
      mine(work);

      const done = await restore(early);

      expect(tip(work, "harness/integration")).toBe(merged);
      expect(kept(work).filter((line) => line.includes("/integration "))).toEqual([]);
      expect(done.note).toContain(SENTENCE);
    });
  });

  it.each([
    ["merged, with no build at the copy", false, "ff"],
    ["squashed, with no build at the copy", false, "squash"],
    ["merged, with a build at the copy", true, "ff"],
    ["squashed, with a build at the copy", true, "squash"],
  ] as const)("says the work is still in the folder when it was %s", async (_what, started, how) => {
    await built(async ({ work, save, merge, restore }) => {
      if (started) git(work, "branch", "harness/integration");
      const early = save();
      git(work, "checkout", "-q", "-b", "tmp");
      fs.writeFileSync(path.join(work, "app.js"), "built");
      git(work, "commit", "-qam", "built");
      git(work, "branch", "-f", "harness/integration", "HEAD");
      git(work, "checkout", "-q", "main");
      if (how === "ff") git(work, "merge", "-q", "--ff-only", "harness/integration");
      else {
        git(work, "merge", "-q", "--squash", "harness/integration");
        git(work, "commit", "-qm", "landed");
      }
      void merge;

      const done = await restore(early);

      expect(fs.readFileSync(path.join(work, "app.js"), "utf8")).toBe("built");
      expect(done.note).toContain("still there");
      expect(done.note).not.toContain("The code is back to what it was then");
    });
  });

  it("says it too when the copy and the build's branch are the same and only the folder moved", async () => {
    await built(async ({ work, save, restore }) => {
      git(work, "checkout", "-q", "-b", "harness/integration");
      fs.writeFileSync(path.join(work, "app.js"), "built");
      git(work, "commit", "-qam", "built");
      git(work, "checkout", "-q", "main");
      const early = save();
      git(work, "merge", "-q", "--ff-only", "harness/integration");

      expect((await restore(early)).note).toContain("still there");
    });
  });

  it("says nothing of the folder when only the person's own work moved it", async () => {
    await built(async ({ work, save, merge, restore }) => {
      git(work, "branch", "harness/integration");
      const early = save();
      merge("menu");
      fs.writeFileSync(path.join(work, "mine.txt"), "mine");
      git(work, "add", "mine.txt");
      git(work, "commit", "-qm", "mine");

      const done = await restore(early);

      expect(done.note).toContain("The code is back to what it was then");
      expect(done.note).not.toContain("still there");
    });
  });

  it("says it does not know about the folder when the copy did not note where it was", async () => {
    await built(async ({ root, work, save, merge, restore }) => {
      git(work, "branch", "harness/integration");
      const early = save();
      const file = codeFileOf(path.join(root, "backups", early));
      const record = JSON.parse(fs.readFileSync(file, "utf8")) as { head?: string };
      delete record.head;
      fs.writeFileSync(file, JSON.stringify(record));
      merge("menu");

      const done = await restore(early);

      expect(done.note).toContain("cannot tell");
      expect(done.note).not.toContain("still there");
    });
  });

  it("says in one sentence that a copy from before this cannot turn the code back", async () => {
    await built(async ({ work, save, merge, restore }) => {
      git(work, "branch", "harness/integration");
      const early = save(true);
      const merged = merge("menu");

      const done = await restore(early);

      expect(tip(work, "harness/integration")).toBe(merged);
      expect(done.note).toContain(SENTENCE);
    });
  });
});
