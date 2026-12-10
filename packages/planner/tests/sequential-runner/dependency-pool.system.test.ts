// covers: AREA-WORKTREE — a miss populates the worktree, a refill fills the pool to the slot cap, and the next checkout is a hit
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runGit } from "@ef-harness/test-kit";
import { afterEach, describe, expect, it } from "vitest";
import {
  DependencyPool,
  type InstallRunner,
  populateWorktree,
  removeWarmPool,
} from "../../src/sequential-runner/dependency-pool.js";
import { lockfileKey } from "../../src/sequential-runner/dependency-population.js";
import { GitWorkspace } from "../../src/sequential-runner/git-workspace.js";

/*
 * The warm pool, with an injected install so no package manager or registry runs. The real pnpm and npm installs are
 * measured in the scratch clone (see the handback). The Windows live suite covers the seal and the guard.
 */

const roots: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** A project with a pnpm lockfile. The lockfile text sets the lockfile key. */
function project(dir: string, lock: string): string {
  write(path.join(dir, "package.json"), '{"name":"fixture","version":"1.0.0","private":true}\n');
  write(path.join(dir, "pnpm-lock.yaml"), lock);
  write(path.join(dir, "src", "index.ts"), "export {};\n");
  return dir;
}

/** Stand-in for an install: writes one dependency folder into the stage. */
const fakeInstall: InstallRunner = async (_manager, stage) => {
  write(path.join(stage, "node_modules", "dep", "index.js"), "module.exports = 'dep';\n");
};

async function settle(pool: DependencyPool, expectedReady: number): Promise<void> {
  await pool.idle();
  expect(pool.status().ready).toBe(expectedReady);
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // A background delete from removeWarmPool can still be running: the temp cleaner owns what is left.
    }
  }
});

describe("dependency pool", () => {
  it("a miss populates the worktree, a refill fills the pool to the slot cap, and the next checkout is a hit", async () => {
    const root = tempDir("efh-pool-hit-");
    const pool = new DependencyPool({ storeRoot: path.join(root, "store"), capacity: () => 2, install: fakeInstall });

    const first = await populateWorktree(project(path.join(root, "wt1"), "lock-1\n"), pool);
    expect(first).toMatchObject({ manager: "pnpm", method: "pool-miss", detail: null });
    expect(fs.existsSync(path.join(root, "wt1", "node_modules", "dep", "index.js"))).toBe(true);
    await settle(pool, 2);

    const second = await populateWorktree(project(path.join(root, "wt2"), "lock-1\n"), pool);
    expect(second).toMatchObject({ method: "pool-hit", detail: null });
    expect(fs.existsSync(path.join(root, "wt2", "node_modules", "dep", "index.js"))).toBe(true);
    await settle(pool, 2);
  });

  it("a hit retargets the absolute links the install wrote against the entry's own path, so they resolve in the worktree", async () => {
    const root = tempDir("efh-pool-links-");
    const linkingInstall: InstallRunner = async (_manager, stage) => {
      const dep = path.join(stage, "node_modules", "dep");
      write(path.join(dep, "index.js"), "module.exports = 'dep';\n");
      // An absolute link into the stage, as pnpm writes for a workspace package.
      fs.symlinkSync(dep, path.join(stage, "node_modules", "linked"), process.platform === "win32" ? "junction" : "dir");
    };
    const pool = new DependencyPool({ storeRoot: path.join(root, "store"), capacity: () => 2, install: linkingInstall });
    await populateWorktree(project(path.join(root, "wt1"), "lock-1\n"), pool);
    await settle(pool, 2);

    const second = await populateWorktree(project(path.join(root, "wt2"), "lock-1\n"), pool);
    expect(second.method).toBe("pool-hit");
    expect(fs.readFileSync(path.join(root, "wt2", "node_modules", "linked", "index.js"), "utf8")).toBe("module.exports = 'dep';\n");
    await settle(pool, 2);
  });

  it("never holds more ready trees than the cap, and trims the surplus when the cap is lowered", async () => {
    const root = tempDir("efh-pool-cap-");
    let cap = 1;
    const pool = new DependencyPool({ storeRoot: path.join(root, "store"), capacity: () => cap, install: fakeInstall });
    await populateWorktree(project(path.join(root, "wt1"), "lock-1\n"), pool);
    await settle(pool, 1);

    cap = 3;
    pool.refill();
    await settle(pool, 3);

    cap = 1;
    pool.refill();
    await settle(pool, 1);
  });

  it("a changed lockfile invalidates the warm trees: the old key is deleted and the next checkout is a miss", async () => {
    const root = tempDir("efh-pool-key-");
    const pool = new DependencyPool({ storeRoot: path.join(root, "store"), capacity: () => 2, install: fakeInstall });
    const wt1 = project(path.join(root, "wt1"), "lock-1\n");
    await populateWorktree(wt1, pool);
    await settle(pool, 2);
    const oldKey = lockfileKey(wt1, "pnpm");
    expect(fs.existsSync(path.join(pool.root, oldKey))).toBe(true);

    const wt2 = project(path.join(root, "wt2"), "lock-2\n");
    const second = await populateWorktree(wt2, pool);
    expect(second.method).toBe("pool-miss");
    expect(fs.existsSync(path.join(pool.root, oldKey))).toBe(false);
    await settle(pool, 2);
    expect(fs.readdirSync(pool.root)).toEqual([lockfileKey(wt2, "pnpm")]);
  });

  it("a failed install reports no dependencies with the reason, and leaves nothing ready", async () => {
    const root = tempDir("efh-pool-fail-");
    const pool = new DependencyPool({
      storeRoot: path.join(root, "store"),
      capacity: () => 2,
      install: async () => {
        throw new Error("registry unreachable");
      },
    });
    const result = await populateWorktree(project(path.join(root, "wt1"), "lock-1\n"), pool);
    expect(result.method).toBe("none");
    expect(result.detail).toContain("registry unreachable");
    expect(pool.status().ready).toBe(0);
  });

  it("does not support yarn, says so, and leaves the worktree without node_modules", async () => {
    const root = tempDir("efh-pool-yarn-");
    const dir = path.join(root, "wt-yarn");
    write(path.join(dir, "package.json"), "{}\n");
    write(path.join(dir, "yarn.lock"), "# yarn\n");
    const pool = new DependencyPool({ storeRoot: path.join(root, "store"), capacity: () => 2, install: fakeInstall });
    const result = await populateWorktree(dir, pool);
    expect(result).toMatchObject({ manager: "yarn", method: "none" });
    expect(result.detail).toMatch(/yarn is not supported/);
    expect(fs.existsSync(path.join(dir, "node_modules"))).toBe(false);
  });

  it("a take with no warm tree is a miss", () => {
    const root = tempDir("efh-pool-empty-");
    const pool = new DependencyPool({ storeRoot: path.join(root, "store"), capacity: () => 2, install: fakeInstall });
    expect(pool.take("0123456789abcdef01234567")).toBeNull();
  });

  it("dispose removes the warm trees, keeps the package-manager cache, and blocks later takes", async () => {
    const root = tempDir("efh-pool-dispose-");
    const storeRoot = path.join(root, "store");
    write(path.join(storeRoot, "pnpm-store", "keep.txt"), "cache\n");
    const pool = new DependencyPool({ storeRoot, capacity: () => 1, install: fakeInstall });
    const wt1 = project(path.join(root, "wt1"), "lock-1\n");
    await populateWorktree(wt1, pool);
    await settle(pool, 1);
    const key = lockfileKey(wt1, "pnpm");

    pool.dispose();
    expect(fs.existsSync(pool.root)).toBe(false);
    expect(fs.existsSync(path.join(storeRoot, "pnpm-store", "keep.txt"))).toBe(true);
    expect(pool.take(key)).toBeNull();
    expect(pool.status().ready).toBe(0);
  });

  it("a checkout holds the refills: no install starts while held, and the refill resumes on release", async () => {
    const root = tempDir("efh-pool-hold-");
    let installs = 0;
    const counting: InstallRunner = async (manager, stage, storeRoot, lowPriority, signal) => {
      installs += 1;
      await fakeInstall(manager, stage, storeRoot, lowPriority, signal);
    };
    const pool = new DependencyPool({ storeRoot: path.join(root, "store"), capacity: () => 2, install: counting });
    pool.hold();
    const first = await populateWorktree(project(path.join(root, "wt1"), "lock-1\n"), pool);
    expect(first.method).toBe("pool-miss");
    await pool.idle();
    expect(installs).toBe(1);
    expect(pool.status().ready).toBe(0);
    pool.release();
    await settle(pool, 2);
    expect(installs).toBe(3);
  });

  it("a hold stops a refill install in flight: its partial tree is discarded, and the refill resumes on release", async () => {
    const root = tempDir("efh-pool-abort-");
    let blocking = false;
    let aborted = 0;
    const install: InstallRunner = async (manager, stage, storeRoot, lowPriority, signal) => {
      if (blocking) {
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              aborted += 1;
              reject(new Error("stopped by the test"));
            },
            { once: true },
          );
        });
      }
      await fakeInstall(manager, stage, storeRoot, lowPriority, signal);
    };
    const pool = new DependencyPool({ storeRoot: path.join(root, "store"), capacity: () => 2, install });
    const worktree = project(path.join(root, "wt1"), "lock-1\n");
    await populateWorktree(worktree, pool);
    await settle(pool, 2);

    blocking = true;
    const hit = await populateWorktree(project(path.join(root, "wt2"), "lock-1\n"), pool);
    expect(hit.method).toBe("pool-hit");
    expect(pool.status().ready).toBe(1);

    pool.hold();
    await pool.idle();
    expect(aborted).toBe(1);
    expect(pool.status().ready).toBe(1);
    const keyDir = path.join(pool.root, lockfileKey(worktree, "pnpm"));
    expect(fs.readdirSync(keyDir).filter((name) => name.startsWith("entry-"))).toHaveLength(1);

    blocking = false;
    pool.release();
    await settle(pool, 2);
  });

  it("a refill whose links cannot be carried is refused: no tree becomes ready, and the refusal is logged", async () => {
    const root = tempDir("efh-pool-refuse-refill-");
    const elsewhere = path.join(root, "elsewhere");
    write(path.join(elsewhere, "index.js"), "x\n");
    const logs: string[] = [];
    let calls = 0;
    const install: InstallRunner = async (manager, stage, storeRoot, lowPriority, signal) => {
      calls += 1;
      await fakeInstall(manager, stage, storeRoot, lowPriority, signal);
      if (calls > 1) {
        // Every refill after the first install writes a link to a directory outside the built tree.
        fs.symlinkSync(elsewhere, path.join(stage, "node_modules", "shared"), process.platform === "win32" ? "junction" : "dir");
      }
    };
    const pool = new DependencyPool({
      storeRoot: path.join(root, "store"),
      capacity: () => 2,
      install,
      log: (message) => logs.push(message),
    });
    const first = await populateWorktree(project(path.join(root, "wt1"), "lock-1\n"), pool);
    expect(first.method).toBe("pool-miss");
    await pool.idle();
    expect(pool.status().ready).toBe(0);
    expect(logs.join("\n")).toMatch(/refill refused.*lies outside the built tree/);
  });

  it("carries a workspace link into a worktree that holds the package, and a later hit reads through it", async () => {
    const root = tempDir("efh-pool-workspace-");
    const workspaceInstall: InstallRunner = async (_manager, stage) => {
      write(path.join(stage, "packages", "shared", "package.json"), "{}\n");
      write(path.join(stage, "node_modules", "dep", "index.js"), "dep\n");
      fs.symlinkSync(
        path.join(stage, "packages", "shared"),
        path.join(stage, "node_modules", "shared"),
        process.platform === "win32" ? "junction" : "dir",
      );
    };
    const pool = new DependencyPool({ storeRoot: path.join(root, "store"), capacity: () => 2, install: workspaceInstall });
    const wt1 = project(path.join(root, "wt1"), "lock-1\n");
    write(path.join(wt1, "packages", "shared", "index.js"), "shared-1\n");
    expect((await populateWorktree(wt1, pool)).method).toBe("pool-miss");
    expect(fs.readFileSync(path.join(wt1, "node_modules", "shared", "index.js"), "utf8")).toBe("shared-1\n");
    await settle(pool, 2);

    const wt2 = project(path.join(root, "wt2"), "lock-1\n");
    write(path.join(wt2, "packages", "shared", "index.js"), "shared-2\n");
    expect((await populateWorktree(wt2, pool)).method).toBe("pool-hit");
    expect(fs.readFileSync(path.join(wt2, "node_modules", "shared", "index.js"), "utf8")).toBe("shared-2\n");
    await settle(pool, 2);
  });

  it("refuses to attach a link that leaves the built tree, and attaches nothing", async () => {
    const root = tempDir("efh-pool-outside-");
    const elsewhere = path.join(root, "elsewhere");
    write(path.join(elsewhere, "index.js"), "x\n");
    const install: InstallRunner = async (_manager, stage) => {
      write(path.join(stage, "node_modules", "dep", "index.js"), "y\n");
      fs.symlinkSync(elsewhere, path.join(stage, "node_modules", "shared"), process.platform === "win32" ? "junction" : "dir");
    };
    const pool = new DependencyPool({ storeRoot: path.join(root, "store"), capacity: () => 2, install });
    const worktree = project(path.join(root, "wt1"), "lock-1\n");
    const result = await populateWorktree(worktree, pool);
    expect(result.method).toBe("none");
    expect(result.detail).toMatch(/lies outside the built tree/);
    expect(fs.existsSync(path.join(worktree, "node_modules"))).toBe(false);
  });

  it("remembers a refused lockfile, so a later checkout is refused at once without another install", async () => {
    const root = tempDir("efh-pool-remember-");
    const elsewhere = path.join(root, "elsewhere");
    write(path.join(elsewhere, "index.js"), "x\n");
    let installs = 0;
    const install: InstallRunner = async (_manager, stage) => {
      installs += 1;
      write(path.join(stage, "node_modules", "dep", "index.js"), "y\n");
      fs.symlinkSync(elsewhere, path.join(stage, "node_modules", "shared"), process.platform === "win32" ? "junction" : "dir");
    };
    const pool = new DependencyPool({ storeRoot: path.join(root, "store"), capacity: () => 2, install });
    const first = await populateWorktree(project(path.join(root, "wt1"), "lock-1\n"), pool);
    expect(first.method).toBe("none");
    const second = await populateWorktree(project(path.join(root, "wt2"), "lock-1\n"), pool);
    expect(second.method).toBe("none");
    expect(second.detail).toMatch(/links refused/);
    expect(installs).toBe(1);
  });

  it("refuses to attach a link whose target is missing from the tree", async () => {
    const root = tempDir("efh-pool-missing-");
    const install: InstallRunner = async (_manager, stage) => {
      const gone = path.join(stage, "node_modules", "gone");
      write(path.join(gone, "index.js"), "x\n");
      fs.symlinkSync(gone, path.join(stage, "node_modules", "dangling"), process.platform === "win32" ? "junction" : "dir");
      fs.rmSync(gone, { recursive: true, force: true });
    };
    const pool = new DependencyPool({ storeRoot: path.join(root, "store"), capacity: () => 2, install });
    const worktree = project(path.join(root, "wt1"), "lock-1\n");
    const result = await populateWorktree(worktree, pool);
    expect(result.method).toBe("none");
    expect(result.detail).toMatch(/is missing under/);
    expect(fs.existsSync(path.join(worktree, "node_modules"))).toBe(false);
  });

  it("a warm tree without the Medium mark is never attached: the take moves it aside and the next checkout is a miss", async () => {
    const root = tempDir("efh-pool-unmarked-");
    const pool = new DependencyPool({
      storeRoot: path.join(root, "store"),
      capacity: () => 1,
      install: fakeInstall,
      protect: async () => undefined,
    });
    const key = lockfileKey(project(path.join(root, "wt1"), "lock-1\n"), "pnpm");
    await populateWorktree(path.join(root, "wt1"), pool);
    await settle(pool, 1);
    const keyDir = path.join(pool.root, key);
    const entry = fs.readdirSync(keyDir).find((name) => name.startsWith("entry-")) ?? "";
    // Rewrites the marker as an unprotected tree, as an older build or a refill cut short would have left it.
    const markerPath = path.join(keyDir, entry, ".ready");
    const marker = JSON.parse(fs.readFileSync(markerPath, "utf8")) as Record<string, unknown>;
    delete marker.protected;
    fs.writeFileSync(markerPath, JSON.stringify(marker));

    const next = await populateWorktree(project(path.join(root, "wt2"), "lock-1\n"), pool);
    expect(next).toMatchObject({ method: "pool-miss" });
    expect(fs.existsSync(path.join(keyDir, entry))).toBe(false);
    await pool.idle();
    expect(pool.status().ready).toBe(1);
  });

  it("a refill whose label write fails never becomes ready, and the failure is logged", async () => {
    const root = tempDir("efh-pool-label-fail-");
    const logs: string[] = [];
    const worktree = project(path.join(root, "wt1"), "lock-1\n");
    const pool = new DependencyPool({
      storeRoot: path.join(root, "store"),
      capacity: () => 1,
      install: fakeInstall,
      log: (message) => logs.push(message),
      protect: async () => {
        throw new Error("label denied");
      },
    });
    pool.adopt(lockfileKey(worktree, "pnpm"), "pnpm", worktree);
    pool.refill();
    await pool.idle();
    expect(pool.status().ready).toBe(0);
    expect(logs.join("\n")).toMatch(/refill stopped: label denied/);
  });

  it("a miss labels its staged tree before the attach: the worktree never holds an unlabelled tree", async () => {
    const root = tempDir("efh-pool-order-");
    const worktree = project(path.join(root, "wt1"), "lock-1\n");
    const labelled: Array<{ dir: string; worktreeHadModules: boolean }> = [];
    const pool = new DependencyPool({
      storeRoot: path.join(root, "store"),
      capacity: () => 1,
      install: fakeInstall,
      protect: async (dir) => {
        labelled.push({ dir, worktreeHadModules: fs.existsSync(path.join(worktree, "node_modules")) });
      },
    });
    const result = await populateWorktree(worktree, pool);
    expect(result).toMatchObject({ method: "pool-miss" });
    // The first label write is the miss's own stage tree, made before the attach, inside the store.
    expect(labelled[0]?.dir.startsWith(path.join(root, "store"))).toBe(true);
    expect(labelled[0]?.worktreeHadModules).toBe(false);
    expect(fs.existsSync(path.join(worktree, "node_modules", "dep", "index.js"))).toBe(true);
    await pool.idle();
  });

  it("removeWarmPool clears the pool and staging but keeps the caches, and is safe on a missing store", () => {
    const root = tempDir("efh-pool-remove-");
    const storeRoot = path.join(root, "store");
    write(path.join(storeRoot, "pool", "key", "entry-1", ".ready"), "{}");
    write(path.join(storeRoot, "staging", "abc", "x"), "x");
    write(path.join(storeRoot, "npm-cache", "keep.txt"), "cache\n");
    removeWarmPool(storeRoot);
    expect(fs.existsSync(path.join(storeRoot, "pool"))).toBe(false);
    expect(fs.existsSync(path.join(storeRoot, "staging"))).toBe(false);
    expect(fs.existsSync(path.join(storeRoot, "npm-cache", "keep.txt"))).toBe(true);
    expect(() => removeWarmPool(path.join(root, "never-created"))).not.toThrow();
  });
});

describe("attempt branch sweep (real git)", () => {
  it("deletes harness/t refs except the kept ones, and reports how many it removed", () => {
    const root = tempDir("efh-sweep-");
    const repo = path.join(root, "repo");
    const git = new GitWorkspace(repo, path.join(root, "slots"));
    git.init();
    git.branch("harness/t/task-a/att-a-1", "harness/integration");
    git.branch("harness/t/task-b/att-b-1", "harness/integration");
    git.branch("harness/other/keep-me", "harness/integration");

    expect(git.sweepAttemptBranches(new Set(["harness/t/task-b/att-b-1"]))).toBe(1);

    const listed = runGit(repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
    expect(listed.split(/\r?\n/).filter((line) => line.length > 0).sort()).toEqual(
      ["harness/integration", "harness/other/keep-me", "harness/t/task-b/att-b-1"].sort(),
    );
  });
});
