import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deleteOwnedFolder, deleteOwnedFolderAsync } from "@ef-harness/db";
import { type DependencyOptions, DependencyPool, populateWorktree } from "./dependency-pool.js";
import { attachStage, detectPackageManager, moduleDirsIn, type PopulationResult } from "./dependency-population.js";
import { revFromFiles } from "./ref-files.js";
import type { WorkspacePort } from "./workspace-port.js";
import {
  ATTEMPT_LOCK_SUFFIX,
  ATTEMPT_MARKER_SUFFIX,
  ATTEMPT_ROOT_SENTINEL,
  ATTEMPT_TEMP_SUFFIX,
  attemptLayout,
  checkoutAttemptFolder,
  detachedRemovalAvailable,
  disposeAttemptFolder,
  releaseAttemptFolderMarks,
  removeTreeWithRetry,
  scheduleAttemptTreeRemoval,
  startAttemptTreeRemover,
  type AttemptTreeRemover,
  type DetachedRemoval,
} from "@ef-harness/sandbox";

interface GitResult {
  status: number;
  stdout: string;
  stderr: string;
}

const ATTEMPT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ATTEMPT_SIBLING_SUFFIXES = [ATTEMPT_TEMP_SUFFIX, ATTEMPT_MARKER_SUFFIX, ATTEMPT_LOCK_SUFFIX] as const;

/**
 * A folder as it is on disk. Git lists worktrees by their real paths, so a short Windows name (RUNNER~1) or a junction
 * in our own spelling would otherwise never match. A part that no longer exists is kept as written.
 */
export function onDisk(folder: string): string {
  const full = path.resolve(folder);
  try {
    return fs.realpathSync.native(full);
  } catch {
    const parent = path.dirname(full);
    return parent === full ? full : path.join(onDisk(parent), path.basename(full));
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** True when `candidate` is nested inside `root`. A sibling that only shares the path prefix is outside. */
function isInsideDirectory(root: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedChild = path.resolve(candidate);
  const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`;
  if (process.platform === "win32") return resolvedChild.toLowerCase().startsWith(prefix.toLowerCase());
  return resolvedChild.startsWith(prefix);
}


/** The attempt id an entry under attempts/ belongs to: the worktree, or its sibling temp, marker or lock. */
function attemptIdOfEntry(entry: string): string | null {
  if (entry === ATTEMPT_ROOT_SENTINEL) return null;
  for (const suffix of ATTEMPT_SIBLING_SUFFIXES) {
    if (entry.endsWith(suffix)) {
      const id = entry.slice(0, -suffix.length);
      return ATTEMPT_ID.test(id) ? id : null;
    }
  }
  return ATTEMPT_ID.test(entry) ? entry : null;
}

/**
 * Attempt ids allow letters, digits, `_` and `-`. Slot names carry task ids, which contain dots, so the id is a readable
 * prefix plus a digest of the full name. Deterministic: the same slot name always maps to the same attempt folder.
 */
export function attemptIdForSlot(slotName: string): string {
  const readable = slotName.replace(/[^A-Za-z0-9_-]/g, "-").replace(/^[-_]+/, "").slice(0, 40) || "slot";
  const digest = createHash("sha256").update(slotName).digest("hex").slice(0, 12);
  return `${readable}-${digest}`;
}

/**
 * Waits, bounded by `deadline`, for the detached removals in `removals` to delete their trees. A tree is no longer waited
 * on once its child has exited: when the tree is still there, the leftover is logged and kept. Blocking waits use Atomics.wait,
 * which does not run the event loop, so the child is checked with the process table, not with its exit event.
 */
export function waitForDetachedRemovals(
  removals: ReadonlyMap<string, DetachedRemoval>,
  deadline: number,
  pause: (ms: number) => void = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
  log: (message: string) => void = (message) => console.error(message),
): void {
  for (const [trash, removal] of removals) {
    while (fs.existsSync(trash)) {
      if (!removal.isRunning()) {
        log(`detached removal exited, tree left: ${trash}`);
        break;
      }
      if (Date.now() >= deadline) {
        log(`detached removal still running at the wait bound, tree left: ${trash}`);
        break;
      }
      pause(250);
    }
  }
}

export class GitWorkspace implements WorkspacePort {
  readonly slotRoot: string;

  /** Dependency population result per attempt worktree path, for diagnostics. Checkouts run concurrently, so one slot is not enough. */
  private readonly populations = new Map<string, PopulationResult>();
  /** Renamed-out attempt trees this instance handed to a detached removal. dispose() waits for exactly these. */
  private readonly detachedTrash = new Map<string, DetachedRemoval>();
  private readonly pool: DependencyPool | null;
  /** This instance's trees in the removing folder carry this name, so its remover leaves everything else alone. */
  private readonly trashPrefix = `${randomBytes(4).toString("hex")}-`;
  private readonly remover: AttemptTreeRemover;

  constructor(readonly repo: string, slotRoot?: string, dependencies?: DependencyOptions) {
    this.slotRoot = slotRoot ?? fs.mkdtempSync(path.join(os.tmpdir(), "ef095-slots-"));
    this.remover = startAttemptTreeRemover({
      folder: `${this.slotRoot}-removing`,
      prefix: this.trashPrefix,
      lease: path.join(this.slotRoot, `.removing-${this.trashPrefix.slice(0, -1)}`),
    });
    this.pool = dependencies ? new DependencyPool(dependencies) : null;
    this.ensureWindowsLongPaths();
    // Every start sweeps. The hand-off does not wait, and sweepLeftoverRemovals logs instead of throwing.
    this.sweepLeftoverRemovals();
  }

  private ensureWindowsLongPaths(): void {
    if (process.platform !== "win32") return;
    if (!fs.existsSync(path.join(this.repo, ".git"))) return;
    this.git(["config", "core.longpaths", "true"]);
  }

  init(): void {
    fs.mkdirSync(this.repo, { recursive: true });
    this.must(["init", "-b", "harness/integration"]);
    this.ensureWindowsLongPaths();
    fs.writeFileSync(path.join(this.repo, "README.md"), "synthetic project\n", "utf8");
    this.must(["add", "README.md"]);
    this.must(["commit", "-m", "init"]);
    this.must(["checkout", "--detach"]);
  }

  branch(name: string, from: string): void {
    this.must(["branch", name, from]);
  }

  /**
   * Deletes a local branch and reports whether it is gone. Callers remove the attempt worktree first. Forced (-D)
   * because an attempt commit is not an ancestor of any integration branch, so git's merged check would keep it.
   * A branch that is already gone returns false. A branch checked out in the repository itself is refused by git.
   */
  dropBranch(name: string): boolean {
    if (this.git(["show-ref", "--verify", "--quiet", `refs/heads/${name}`]).status !== 0) return false;
    return this.git(["branch", "-D", name]).status === 0;
  }

  /** The population result of the checkout that produced `worktreePath`, or null when none ran. */
  populationFor(worktreePath: string): PopulationResult | null {
    return this.populations.get(worktreePath) ?? null;
  }

  /**
   * Deletes every harness/t attempt ref except the `keep` set. Attempt refs of a feature that is accepted but not yet merged
   * are passed in `keep`. Anything else is residue from an earlier process (a crash, or a feature refused after its accepted
   * attempt), so it is swept at the start of a build.
   */
  sweepAttemptBranches(keep: ReadonlySet<string> = new Set()): number {
    const listed = this.git(["for-each-ref", "--format=%(refname:short)", "refs/heads/harness/t"]);
    if (listed.status !== 0) return 0;
    let removed = 0;
    for (const name of listed.stdout.split(/\r?\n/).filter((line) => line.length > 0)) {
      if (keep.has(name)) continue;
      if (this.dropBranch(name)) removed++;
    }
    return removed;
  }

  head(ref: string): string {
    return this.must(["rev-parse", ref]).stdout.trim();
  }

  /**
   * Checks `ref` out into a fresh attempt folder under `<slotRoot>/attempts`. The sandbox helper prepares the folder
   * EMPTY and applies the Tier C marks, this app fills it with `git worktree add`, and the helper seals it. Sandboxed
   * commands run only in a folder prepared this way, never in the repository itself.
   */
  async checkout(ref: string, slotName: string): Promise<string> {
    const attemptRoot = path.join(this.slotRoot, "attempts");
    const attemptId = attemptIdForSlot(slotName);
    // Each checkout is a fresh attempt: drop an earlier slot and its sealed record before preparing.
    this.removeSlot(attemptLayout(attemptRoot, attemptId).worktreePath);
    // The warm-pool refills pause for the whole checkout, so no install competes with worktree add or the seal.
    this.pool?.hold();
    try {
      const sealed = await checkoutAttemptFolder({
        attemptRoot,
        attemptId,
        fill: async (worktree) => {
          // checkout.workers=0 writes the files on every CPU: about 1.5 s against 4 s for one worker on a 5.4k-file repo.
          this.must(["-c", "checkout.workers=0", "worktree", "add", "--detach", worktree, ref]);
          // Dependencies arrive before the seal, as Medium-integrity trees renamed in from outside the Low tree.
          if (this.pool !== null) {
            if (detectPackageManager(worktree) !== null) this.ignorePackages(worktree);
            this.populations.set(worktree, await populateWorktree(worktree, this.pool));
          }
        },
      });
      return sealed.worktreePath;
    } finally {
      this.pool?.release();
    }
  }

  /**
   * Installs the packages the lockfile of a worktree this workspace did not create (the merge queue's) names. They go
   * straight into it: a prepared folder already holds an empty `node_modules` that cannot be replaced, so a warm tree
   * cannot be renamed in.
   */
  async addPackages(worktree: string): Promise<void> {
    if (this.pool === null) return;
    const manager = detectPackageManager(worktree);
    if ((manager !== "pnpm" && manager !== "npm") || !this.ignorePackages(worktree)) return;
    this.pool.hold();
    try {
      await this.pool.installInto(manager, worktree, false);
    } catch (error) {
      // The check still runs: the type error it then reports names the package that is missing.
      this.pool.log(`packages were not installed for ${path.basename(worktree)}: ${errorText(error)}`);
    } finally {
      this.pool.release();
    }
  }

  /**
   * Gives a worktree a running agent works in the packages `files` asks for (package.json files, config and lockfile).
   * The install runs in a fresh folder holding only those files, never in the worktree: nothing the agent wrote there
   * is read by the package manager on the host. The finished `node_modules` then replaces the worktree's. Throws when
   * it cannot, and the worktree keeps what it had.
   */
  async installStagedPackages(worktree: string, manager: "pnpm" | "npm", files: ReadonlyMap<string, Uint8Array>): Promise<void> {
    const pool = this.pool;
    if (pool === null || !this.ignorePackages(worktree)) throw new Error("this checkout cannot take installed packages");
    pool.hold();
    const stage = pool.stagingDir();
    const aside = pool.stagingDir();
    try {
      for (const [file, bytes] of files) {
        const target = path.join(stage, ...file.split("/"));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, bytes);
      }
      await pool.installInto(manager, stage, false);
      const dirs = moduleDirsIn(stage);
      await pool.protectTrees(stage, dirs);
      const moved: string[] = [];
      try {
        for (const dir of dirs) {
          if (!fs.existsSync(path.join(worktree, dir))) continue;
          fs.mkdirSync(path.dirname(path.join(aside, dir)), { recursive: true });
          fs.renameSync(path.join(worktree, dir), path.join(aside, dir));
          moved.push(dir);
        }
        attachStage(stage, dirs, worktree);
      } catch (error) {
        for (const dir of moved) fs.renameSync(path.join(aside, dir), path.join(worktree, dir));
        throw error;
      }
    } finally {
      deleteOwnedFolder(stage, path.dirname(stage));
      deleteOwnedFolderAsync(aside, path.dirname(aside)).catch(() => undefined);
      pool.release();
    }
  }

  /**
   * `git add -A` must never pick up installed packages. A tree whose ignore rules miss `node_modules` (a first feature
   * that brought a `package.json` and no `.gitignore`) gets the line in this clone's own exclude file, which every
   * worktree of it reads and nothing commits. False when a rule in the tree brings them back.
   */
  private ignorePackages(worktree: string): boolean {
    const ignored = (): boolean => this.gitIn(worktree, ["check-ignore", "-q", "node_modules/probe"]).status === 0;
    if (ignored()) return true;
    const exclude = path.resolve(worktree, this.mustIn(worktree, ["rev-parse", "--git-path", "info/exclude"]).stdout.trim());
    fs.mkdirSync(path.dirname(exclude), { recursive: true });
    const lines = fs.existsSync(exclude) ? fs.readFileSync(exclude, "utf8").split(/\r?\n/) : [];
    if (!lines.includes("node_modules/")) fs.appendFileSync(exclude, "\nnode_modules/\n");
    return ignored();
  }

  /** Host-only merge slot. Git runs here, never a sandboxed command, so it is neither prepared nor marked. */
  private plainCheckout(ref: string, slotName: string): string {
    const slot = path.join(this.slotRoot, slotName);
    removeTreeWithRetry(slot);
    fs.mkdirSync(this.slotRoot, { recursive: true });
    this.must(["worktree", "add", "--detach", slot, ref]);
    return slot;
  }

  /**
   * Takes an attempt worktree off the checkout path. The worktree is renamed out of the slot folder (one rename, no ACL
   * write), git forgets it, and a detached process releases the Tier C marks and deletes the tree in the background. The
   * release walks every object in the tree, so the caller never waits for it. Returns false when the rename is refused:
   * the caller then removes the tree in place, as before.
   */
  private detachAttempt(attemptRoot: string, id: string, resolved: string): boolean {
    if (fs.existsSync(resolved)) {
      const trashRoot = `${this.slotRoot}-removing`;
      // No removal script means no detached delete: leave the tree where it is and let the caller remove it in place.
      if (!detachedRemovalAvailable()) {
        console.error(`GitWorkspace: detached removal script missing, tree left in place: ${resolved}`);
        return false;
      }
      const trash = path.join(trashRoot, `${this.trashPrefix}${randomBytes(6).toString("hex")}`);
      try {
        fs.mkdirSync(trashRoot, { recursive: true });
        fs.renameSync(resolved, trash);
      } catch {
        return false;
      }
      let removal: DetachedRemoval;
      try {
        removal = this.remover.arrived(trash);
      } catch (error) {
        // The child could not start: put the tree back where it was and let the caller remove it in place.
        fs.renameSync(trash, resolved);
        console.error(`GitWorkspace: detached removal did not start, tree restored: ${resolved}: ${errorText(error)}`);
        return false;
      }
      this.git(["worktree", "prune"]);
      this.detachedTrash.set(trash, removal);
    } else if (this.mayBeRegistered(resolved)) {
      this.git(["worktree", "prune"]);
    }
    // The temp folder, marker and lock are small and carry no user deny, so they are removed here.
    disposeAttemptFolder(attemptLayout(attemptRoot, id), undefined, { releaseMarks: false });
    return true;
  }

  /** False when git's own list of worktrees has no folder of that name, so there is nothing to prune. */
  private mayBeRegistered(worktree: string): boolean {
    try {
      const admin = path.join(this.repo, ".git", "worktrees");
      if (!fs.statSync(path.join(this.repo, ".git")).isDirectory()) return true;
      if (!fs.existsSync(admin)) return false;
      const name = path.basename(worktree).toLowerCase();
      return fs.readdirSync(admin).some((entry) => path.basename(path.dirname(fs.readFileSync(path.join(admin, entry, "gitdir"), "utf8").trim())).toLowerCase() === name);
    } catch {
      return true;
    }
  }

  removeSlot(slot: string): void {
    if (!slot) return;
    const resolved = path.resolve(slot);
    const attemptRoot = path.dirname(resolved);
    const id = path.basename(resolved);
    const isAttempt = path.basename(attemptRoot) === "attempts" && ATTEMPT_ID.test(id);
    if (isAttempt && this.detachAttempt(attemptRoot, id, resolved)) return;
    // The protection marks the app placed (user-SID DELETE denies on .git and node_modules, DELETE_CHILD on the root)
    // would block git and rm from deleting the slot. Release them first, so the app's own removal never races them.
    if (isAttempt) releaseAttemptFolderMarks(attemptLayout(attemptRoot, id));
    let removed = this.git(["worktree", "remove", "--force", resolved]);
    if (removed.status !== 0) {
      this.git(["worktree", "prune"]);
      removed = this.git(["worktree", "remove", "--force", resolved]);
    }
    if (removed.status !== 0) {
      // Bounded backoff while a handle is still held. Fails with AttemptFolderLockedError naming the path.
      removeTreeWithRetry(resolved);
      this.git(["worktree", "prune"]);
    }
    // An attempt slot also owns its sibling temp folder, marker and lock. Remove them with the worktree.
    if (isAttempt) disposeAttemptFolder(attemptLayout(attemptRoot, id), undefined, { releaseMarks: false });
  }

  commitAll(slot: string, message: string): string | null {
    this.mustIn(slot, ["add", "-A"]);
    const names = this.mustIn(slot, ["diff", "--cached", "--name-only"]).stdout.trim();
    if (!names) return null;
    this.mustIn(slot, ["commit", "-m", message]);
    return this.mustIn(slot, ["rev-parse", "HEAD"]).stdout.trim();
  }

  changedPathsBetween(baseSha: string, tipSha: string): string[] {
    const output = this.must(["diff", "--name-only", `${baseSha}..${tipSha}`]).stdout;
    return output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  changedPaths(sha: string): string[] {
    const output = this.must(["diff-tree", "--no-commit-id", "--name-only", "-r", sha]).stdout;
    return output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  showPatch(sha: string): string {
    return this.must(["show", "--format=", "--unified=3", sha]).stdout;
  }

  showRangePatch(baseSha: string, tipSha: string): string {
    return this.must(["diff", "--unified=3", `${baseSha}..${tipSha}`]).stdout;
  }

  commitTree(tree: string, parent: string, message: string): string {
    return this.must(["commit-tree", tree, "-p", parent, "-m", message]).stdout.trim();
  }

  treeOf(sha: string): string {
    return this.must(["rev-parse", `${sha}^{tree}`]).stdout.trim();
  }

  point(ref: string, sha: string): void {
    this.must(["update-ref", ref, sha]);
  }

  casUpdate(ref: string, next: string, expected: string): boolean {
    const result = this.git(["update-ref", ref, next, expected]);
    return result.status === 0;
  }

  refName(branch: string): string {
    return branch.startsWith("refs/") ? branch : `refs/heads/${branch}`;
  }

  land(branch: string, candidateSha: string, message: string): { ok: true; sha: string; previous: string } | { ok: false; message: string } {
    const previous = this.head(branch);
    const sha = this.commitTree(this.treeOf(candidateSha), previous, message);
    const moved = this.casUpdate(this.refName(branch), sha, previous);
    if (!moved) return { ok: false, message: `CAS update-ref rejected for ${branch}` };
    return { ok: true, sha, previous };
  }

  rollback(branch: string, previous: string, current: string): boolean {
    return this.casUpdate(this.refName(branch), previous, current);
  }

  mergeIntoIntegration(featureBranch: string): { ok: true; sha: string; previous: string } | { ok: false; message: string } {
    const previous = this.head("harness/integration");
    const slot = this.plainCheckout(previous, `merge-${Date.now()}`);
    try {
      const merged = this.gitIn(slot, ["merge", "--no-ff", "--no-edit", featureBranch, "-m", `integrate ${featureBranch}`]);
      if (merged.status !== 0) {
        this.gitIn(slot, ["merge", "--abort"]);
        return { ok: false, message: (merged.stderr || merged.stdout || "merge failed").trim() };
      }
      const sha = this.mustIn(slot, ["rev-parse", "HEAD"]).stdout.trim();
      const moved = this.casUpdate("refs/heads/harness/integration", sha, previous);
      if (!moved) return { ok: false, message: "CAS update-ref rejected for harness/integration" };
      return { ok: true, sha, previous };
    } finally {
      this.removeSlot(slot);
    }
  }

  logSubjects(ref: string): string[] {
    const output = this.git(["log", "--format=%s", ref]);
    if (output.status !== 0) return [];
    return output.stdout.split(/\r?\n/).filter((line) => line.length > 0);
  }

  /**
   * Startup sweep: hands every attempt tree a crashed run left under `<slotRoot>-removing` to a detached removal, and
   * returns how many it started. Only this project's own removing folder is read. Junctions and symbolic links are
   * skipped: the release walks the tree a link points at, so a link would reach outside the slot root. The hand-off does
   * not wait, and a failure is logged rather than thrown. These trees are not recorded for dispose(): a crashed run's
   * leftover is never waited on.
   */
  sweepLeftoverRemovals(): number {
    const trashRoot = `${this.slotRoot}-removing`;
    try {
      if (!fs.existsSync(trashRoot)) return 0;
      let names: string[];
      try {
        names = fs.readdirSync(trashRoot);
      } catch (error) {
        console.error(`GitWorkspace startup sweep could not read ${trashRoot}: ${errorText(error)}`);
        return 0;
      }
      let scheduled = 0;
      for (const name of names) {
        const trash = path.join(trashRoot, name);
        if (!isInsideDirectory(trashRoot, trash)) continue;
        let stat: fs.Stats;
        try {
          stat = fs.lstatSync(trash);
        } catch (error) {
          console.error(`GitWorkspace startup sweep could not stat ${trash}: ${errorText(error)}`);
          continue;
        }
        if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
        try {
          scheduleAttemptTreeRemoval(trash);
          scheduled++;
        } catch (error) {
          console.error(`GitWorkspace startup sweep could not schedule removal of ${trash}: ${errorText(error)}`);
        }
      }
      // No repository yet (construction can run before init): there is no worktree list to prune.
      if (scheduled > 0 && fs.existsSync(this.repo)) {
        try {
          this.git(["worktree", "prune"]);
        } catch (error) {
          console.error(`GitWorkspace startup sweep could not prune worktrees: ${errorText(error)}`);
        }
      }
      return scheduled;
    } catch (error) {
      console.error(`GitWorkspace startup sweep of ${trashRoot} failed: ${errorText(error)}`);
      return 0;
    }
  }

  dispose(): void {
    const listed = this.git(["worktree", "list", "--porcelain"]);
    const paths = listed.stdout
      .split(/\r?\n/)
      .filter((line) => line.startsWith("worktree "))
      .map((line) => line.slice("worktree ".length).trim())
      .filter((item) => onDisk(item) !== onDisk(this.repo));
    for (const item of paths) this.removeSlot(item);
    // Attempt folders this instance created but git no longer lists (for example after a crash) are removed too.
    const attemptsDir = path.join(this.slotRoot, "attempts");
    if (fs.existsSync(attemptsDir)) {
      const ids = new Set<string>();
      for (const entry of fs.readdirSync(attemptsDir)) {
        const id = attemptIdOfEntry(entry);
        if (id !== null) ids.add(id);
      }
      for (const id of ids) disposeAttemptFolder(attemptLayout(attemptsDir, id));
    }
    this.awaitDetachedRemovals();
    removeTreeWithRetry(this.slotRoot);
  }

  /**
   * Waits, bounded, for the detached removals this instance started, then removes their empty folder. The removing folder
   * sits beside the slot root, so the slot root cannot be deleted whole while one of them still runs. Only this instance's
   * own trees are waited for: a tree a crashed run left behind is never waited on.
   */
  private awaitDetachedRemovals(): void {
    this.remover.finish();
    waitForDetachedRemovals(this.detachedTrash, Date.now() + 300_000);
    this.detachedTrash.clear();
    const trashRoot = `${this.slotRoot}-removing`;
    try {
      if (fs.existsSync(trashRoot) && fs.readdirSync(trashRoot).length === 0) fs.rmdirSync(trashRoot);
    } catch {
      // Windows refuses while the remover takes its last look. An empty folder does no harm.
    }
  }

  porcelain(): string {
    return this.git(["status", "--porcelain"]).stdout.trim();
  }

  private must(args: string[]): GitResult {
    const result = this.git(args);
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
    }
    return result;
  }

  private mustIn(cwd: string, args: string[]): GitResult {
    const result = this.gitIn(cwd, args);
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
    }
    return result;
  }

  private git(args: string[]): GitResult {
    return this.gitIn(this.repo, args);
  }

  private gitIn(cwd: string, args: string[]): GitResult {
    const known = revFromFiles(cwd, args);
    if (known !== null) return { status: 0, stdout: known, stderr: "" };
    const result = spawnSync(
      "git",
      ["-c", "safe.directory=*", "-c", "user.name=EF Harness", "-c", "user.email=foundation@ef-harness.local", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", "-c", "core.longpaths=true", ...args],
      {
        cwd,
        encoding: "utf8",
        windowsHide: true,
        // Synchronous: a git that never returns would stop the whole backend, Stop included.
        timeout: 5 * 60_000,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "EF Harness",
          GIT_AUTHOR_EMAIL: "foundation@ef-harness.local",
          GIT_COMMITTER_NAME: "EF Harness",
          GIT_COMMITTER_EMAIL: "foundation@ef-harness.local",
          GIT_PAGER: "cat",
          GIT_TERMINAL_PROMPT: "0",
        },
      },
    );
    return {
      status: result.status ?? 1,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  }
}
