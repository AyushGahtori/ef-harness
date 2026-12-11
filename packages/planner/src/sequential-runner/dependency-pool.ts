import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defaultAttemptFolderAcl } from "@ef-harness/sandbox";
import {
  AttachRefusedError,
  absoluteLinksIn,
  attachStage,
  detectPackageManager,
  installStage,
  linkRefusals,
  lockfileKey,
  mirrorInputs,
  moduleDirsIn,
  type PackageManager,
  type PopulationResult,
} from "./dependency-population.js";

/*
 * A warm pool of finished node_modules trees, one lockfile key at a time. Ready entries live under the store root, on the
 * same volume as the worktrees, so a hit is a claim plus a rename. The pool holds at most `capacity()` ready entries, read
 * at each refill (the agent slot cap). Refills run one install at a time, at below-normal priority. A checkout holds the
 * refills while it runs, so an install never competes with a checkout. A lockfile change gives a new key, and the old key's
 * entries are deleted.
 */

export type InstallRunner = (
  manager: "pnpm" | "npm",
  stage: string,
  storeRoot: string,
  lowPriority: boolean,
  signal?: AbortSignal,
) => Promise<void>;

export interface DependencyOptions {
  readonly storeRoot: string;
  /** Upper bound on ready entries, read at each refill: the agent slot cap. */
  readonly capacity: () => number;
  readonly log?: (message: string) => void;
  /** Test seam: replaces the real package-manager install. Production leaves it unset. */
  readonly install?: InstallRunner;
  /** Test seam: replaces the Medium-label write on one module folder. Production leaves it unset (broker on Windows). */
  readonly protect?: (dir: string) => Promise<void>;
}

interface ReadyMarker {
  readonly key: string;
  /** The path the tree was built at. Its absolute links name this path, even after the entry is renamed. */
  readonly root: string;
  readonly dirs: readonly string[];
  readonly links: readonly string[];
  readonly builtAt: number;
  /** True only after every module folder carries the Medium label. take() never claims an entry without it. */
  readonly protected: boolean;
}

/** Written in a key's folder when its trees cannot be carried into a worktree. Kept until the lockfile changes. */
const REFUSED_FILE = "refused.txt";

export class DependencyPool {
  private key: string | null = null;
  private manager: PackageManager | null = null;
  private template: string | null = null;
  private inFlight = 0;
  private refilling: Promise<void> | null = null;
  private refillAbort: AbortController | null = null;
  private holds = 0;
  private disposed = false;

  constructor(private readonly options: DependencyOptions) {}

  get storeRoot(): string {
    return this.options.storeRoot;
  }

  get root(): string {
    return path.join(this.options.storeRoot, "pool");
  }

  log(message: string): void {
    this.options.log?.(message);
  }

  /** A fresh folder for a one-off install, on the same volume as the pool. */
  stagingDir(): string {
    const dir = path.join(this.options.storeRoot, "staging", randomBytes(6).toString("hex"));
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  /**
   * Binds the pool to a lockfile key. A different key deletes every other key's entries, so a changed lockfile invalidates
   * the warm trees. The key's input template is copied once, from the first worktree that uses the key.
   */
  adopt(key: string, manager: PackageManager, sourceRoot: string): void {
    if (this.disposed || this.key === key) return;
    fs.mkdirSync(this.root, { recursive: true });
    for (const name of fs.readdirSync(this.root)) {
      if (name !== key) fs.rmSync(path.join(this.root, name), { recursive: true, force: true });
    }
    const keyDir = path.join(this.root, key);
    fs.mkdirSync(keyDir, { recursive: true });
    for (const name of fs.readdirSync(keyDir)) {
      if (name.startsWith("claim-")) fs.rmSync(path.join(keyDir, name), { recursive: true, force: true });
    }
    const template = path.join(keyDir, "template");
    if (!fs.existsSync(path.join(template, ".complete"))) {
      fs.rmSync(template, { recursive: true, force: true });
      fs.mkdirSync(template, { recursive: true });
      mirrorInputs(sourceRoot, template);
      fs.writeFileSync(path.join(template, ".complete"), key);
    }
    this.key = key;
    this.manager = manager;
    this.template = template;
  }

  /** Claims one ready entry for `key` by renaming it, so two checkouts can never take the same tree. Null on a miss. */
  take(key: string): string | null {
    if (this.disposed || this.key !== key) return null;
    const keyDir = path.join(this.root, key);
    for (const name of this.readyNames()) {
      const entryPath = path.join(keyDir, name);
      // Only a tree labelled Medium at refill is attached. An unlabelled one (an older build, or a refill that died after
      // its marker) is moved aside and deleted in the background, so the miss path labels its own tree before attach.
      if (!isProtectedEntry(entryPath)) {
        const trash = path.join(keyDir, `trash-${randomBytes(6).toString("hex")}`);
        try {
          fs.renameSync(entryPath, trash);
          fs.promises.rm(trash, { recursive: true, force: true }).catch(() => undefined);
        } catch {
          // Another checkout moved it first: nothing to do.
        }
        continue;
      }
      const claimed = path.join(keyDir, `claim-${randomBytes(6).toString("hex")}`);
      try {
        fs.renameSync(entryPath, claimed);
        return claimed;
      } catch {
        // Another checkout claimed it first: try the next entry.
      }
    }
    return null;
  }

  /**
   * Labels each module folder of a tree Medium, one label write each. A refill runs it in the background before the entry
   * is marked ready; a miss runs it on the staged tree before the attach. A failed write throws, so a tree is never made
   * ready, or attached, without its label.
   */
  async protectTrees(root: string, dirs: readonly string[]): Promise<void> {
    const protect = this.options.protect ?? protectPoolTree;
    for (const rel of dirs) await protect(path.join(root, rel));
  }

  /**
   * Starts a background refill up to the capacity. A refill already running is left to finish. Nothing starts while a
   * checkout holds the pool, and a key whose trees cannot be carried into a worktree is not refilled.
   */
  refill(): void {
    if (this.disposed || this.key === null || this.refilling !== null || this.holds > 0) return;
    if (this.refusalFor(this.key) !== null) return;
    this.refilling = this.runRefill().finally(() => {
      this.refilling = null;
    });
    this.refilling.catch(() => undefined);
  }

  /**
   * Pauses the refills while a checkout or populate is in flight. A refill install already running is stopped, its partial
   * tree is discarded, and the refill starts again on release. Holds nest: the refills resume when the last one is released.
   */
  hold(): void {
    this.holds += 1;
    this.refillAbort?.abort();
  }

  release(): void {
    this.holds = Math.max(0, this.holds - 1);
    if (this.holds > 0) return;
    // A stopped refill may still be unwinding: resume once it has finished.
    if (this.refilling !== null) this.refilling.then(() => this.refill(), () => this.refill());
    else this.refill();
  }

  /**
   * Records that a key's trees cannot be carried into a worktree, so no later checkout repeats the install for it. The
   * record lives in the key's folder, so a changed lockfile (a new key) starts clean.
   */
  refuse(key: string, detail: string): void {
    if (this.disposed) return;
    fs.mkdirSync(path.join(this.root, key), { recursive: true });
    fs.writeFileSync(path.join(this.root, key, REFUSED_FILE), detail);
  }

  /** Why a key's trees cannot be used, or null when they can. */
  refusalFor(key: string): string | null {
    const file = path.join(this.root, key, REFUSED_FILE);
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  }

  /** Waits for a running refill to finish. Used by tests and by the measurement. */
  async idle(): Promise<void> {
    while (this.refilling !== null) await this.refilling;
  }

  status(): { readonly key: string | null; readonly ready: number; readonly inFlight: number; readonly capacity: number; readonly holds: number } {
    return {
      key: this.key,
      ready: this.key === null ? 0 : this.readyNames().length,
      inFlight: this.inFlight,
      capacity: this.options.capacity(),
      holds: this.holds,
    };
  }

  /** Runs one install into `stage`: the injected runner in tests, the real package manager otherwise. */
  installInto(manager: "pnpm" | "npm", stage: string, lowPriority: boolean, signal?: AbortSignal): Promise<void> {
    const run = this.options.install ?? installStage;
    return run(manager, stage, this.options.storeRoot, lowPriority, signal);
  }

  /** Stops refills and removes every pooled tree. Called when the project closes. */
  dispose(): void {
    this.disposed = true;
    removeWarmPool(this.options.storeRoot);
  }

  private readyNames(): string[] {
    if (this.key === null) return [];
    const keyDir = path.join(this.root, this.key);
    if (!fs.existsSync(keyDir)) return [];
    return fs
      .readdirSync(keyDir)
      .filter((name) => name.startsWith("entry-") && fs.existsSync(path.join(keyDir, name, ".ready")))
      .sort();
  }

  private async runRefill(): Promise<void> {
    const key = this.key;
    const manager = this.manager;
    const template = this.template;
    if (key === null || manager === null || manager === "yarn" || template === null) return;
    // A lowered cap trims the surplus first, so the pool never holds more ready trees than the cap allows.
    for (const name of this.readyNames().slice(Math.max(0, this.options.capacity()))) {
      fs.rmSync(path.join(this.root, key, name), { recursive: true, force: true });
    }
    while (!this.disposed && this.key === key && this.holds === 0) {
      if (this.readyNames().length >= this.options.capacity()) return;
      const entry = path.join(this.root, key, `entry-${randomBytes(6).toString("hex")}`);
      const abort = new AbortController();
      this.refillAbort = abort;
      this.inFlight = 1;
      try {
        fs.mkdirSync(entry, { recursive: true });
        mirrorInputs(template, entry);
        await this.installInto(manager, entry, true, abort.signal);
        const root = path.resolve(entry);
        const dirs = moduleDirsIn(entry);
        const links = absoluteLinksIn(root, dirs);
        const refusals = linkRefusals(root, root, dirs, links);
        if (refusals.length > 0) {
          // A tree whose links cannot be carried into a worktree is never made ready. The key stops refilling.
          fs.rmSync(entry, { recursive: true, force: true });
          this.refuse(key, refusals.join("; "));
          this.log(`dependency pool refill refused for ${key}: ${refusals.join("; ")}`);
          return;
        }
        // Labelled before the marker is written: an entry is ready only once its label is on. A hold that arrived during the
        // label write discards the entry, as an install stopped by a hold does.
        await this.protectTrees(entry, dirs);
        if (abort.signal.aborted) throw new Error("refill stopped by a checkout hold");
        const marker: ReadyMarker = { key, root, dirs, links, builtAt: Date.now(), protected: true };
        fs.writeFileSync(path.join(entry, ".ready"), JSON.stringify(marker));
      } catch (error) {
        fs.rmSync(entry, { recursive: true, force: true });
        // A refill stopped by hold() is not a failure: it starts again when the hold is released.
        if (!abort.signal.aborted) {
          this.log(`dependency pool refill stopped: ${error instanceof Error ? error.message : String(error)}`);
        }
        return;
      } finally {
        this.inFlight = 0;
        if (this.refillAbort === abort) this.refillAbort = null;
      }
    }
  }
}

/** The store root for a project data directory. Warm trees, staging folders and the shared package-manager caches live here. */
export function dependencyStoreRootOf(dataDir: string): string {
  return path.join(dataDir, "dependency-store");
}

/**
 * Removes the warm trees and any unfinished staging folders under a store root. The shared pnpm store and npm cache are
 * kept: they are caches, and a later populate reuses them. Called when a project closes. The folders are renamed out of
 * the way at once and deleted in the background, so closing a project does not block on a delete of ~90,000 files.
 */
export function removeWarmPool(storeRoot: string): void {
  if (!fs.existsSync(storeRoot)) return;
  for (const name of ["pool", "staging"]) {
    const live = path.join(storeRoot, name);
    if (fs.existsSync(live)) fs.renameSync(live, path.join(storeRoot, `${name}-removing-${randomBytes(4).toString("hex")}`));
  }
  // Also finishes deletes left behind when an earlier daemon exited partway through one.
  for (const name of fs.readdirSync(storeRoot)) {
    if (/^(pool|staging)-removing-/.test(name)) {
      fs.promises.rm(path.join(storeRoot, name), { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/** The finished-tree marker of a pool entry: where it was built, its module folders, and its absolute links. */
function readyMarkerOf(entry: string): ReadyMarker {
  return JSON.parse(fs.readFileSync(path.join(entry, ".ready"), "utf8")) as ReadyMarker;
}

/** The Medium label is written at refill, so a claimed entry is attachable only when its marker says it was. */
function isProtectedEntry(entry: string): boolean {
  try {
    return readyMarkerOf(entry).protected === true;
  } catch {
    return false;
  }
}

/** Default label write for one pool tree: the Tier C broker on Windows, a no-op elsewhere. */
function protectPoolTree(dir: string): Promise<void> {
  return defaultAttemptFolderAcl().protectPool(dir);
}

/**
 * Gives a freshly added worktree its node_modules, before the worktree is sealed. A pool hit renames a warm tree in. A
 * miss installs into a staging folder, labels it Medium, and renames it in. Either way the trees arrive Medium-integrity,
 * outside the Low tree, so a sandboxed command cannot write into them.
 */
export async function populateWorktree(worktree: string, pool: DependencyPool): Promise<PopulationResult> {
  const started = performance.now();
  const elapsed = (): number => Math.round(performance.now() - started);
  const manager = detectPackageManager(worktree);
  if (manager === null) return { manager: null, method: "none", detail: null, ms: elapsed() };
  if (manager === "yarn") {
    return { manager, method: "none", detail: "yarn is not supported; the worktree keeps an empty node_modules", ms: elapsed() };
  }
  try {
    const key = lockfileKey(worktree, manager);
    const refused = pool.refusalFor(key);
    if (refused !== null) return { manager, method: "none", detail: `links refused for this lockfile: ${refused}`, ms: elapsed() };
    pool.adopt(key, manager, worktree);
    const entry = pool.take(key);
    if (entry !== null) {
      try {
        const marker = readyMarkerOf(entry);
        attachStage(entry, marker.dirs, worktree, { root: marker.root, links: marker.links });
      } catch (error) {
        // A claimed tree that will not attach is dropped, so it cannot be claimed again or leak on disk.
        fs.rmSync(entry, { recursive: true, force: true });
        throw error;
      }
      pool.refill();
      return { manager, method: "pool-hit", detail: null, ms: elapsed() };
    }
    pool.log(`dependency pool miss: populating ${manager} synchronously for ${path.basename(worktree)}`);
    const stage = pool.stagingDir();
    try {
      mirrorInputs(worktree, stage);
      await pool.installInto(manager, stage, false);
      const dirs = moduleDirsIn(stage);
      // Labelled before the attach: a miss never puts an unlabelled tree into the worktree.
      await pool.protectTrees(stage, dirs);
      attachStage(stage, dirs, worktree);
    } catch (error) {
      if (error instanceof AttachRefusedError) pool.refuse(key, error.refusals.join("; "));
      throw error;
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
    pool.refill();
    return { manager, method: "pool-miss", detail: null, ms: elapsed() };
  } catch (error) {
    return { manager, method: "none", detail: error instanceof Error ? error.message : String(error), ms: elapsed() };
  }
}
