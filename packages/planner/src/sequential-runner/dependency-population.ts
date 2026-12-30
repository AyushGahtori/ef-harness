import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { packageManagerEnv } from "@ef-harness/sandbox";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/*
 * Dependency population for an attempt worktree. The harness installs the project's dependencies, never the agent. An
 * install runs in a STAGING folder that sits outside the Low-integrity worktree tree, on the same volume. The finished
 * node_modules trees are then renamed into the worktree: an object keeps its own label on rename, so the moved tree stays
 * Medium-integrity and sandboxed commands cannot write into it. No per-file ACL walk is needed.
 *
 * pnpm installs with --node-linker=hoisted. The isolated layout writes an absolute link for every package (about 2,400 in a
 * populated project), and every one would have to be retargeted after the rename. The hoisted layout keeps those links to
 * the workspace packages only. Every install runs with --ignore-scripts: lifecycle scripts are third-party code, and this
 * runs on the host outside any sandbox.
 *
 * Absolute links are carried into the worktree only when the link sits in a node_modules folder and its target, resolved
 * with realpath, is a directory inside the worktree (linkRefusals). That covers workspace packages. Anything else, such
 * as a link into the main checkout or another worktree, a link that climbs out with .., or a missing target, is refused,
 * and nothing is attached.
 *
 * yarn is not supported (it is not installed on this host). The worktree keeps an empty node_modules in that case.
 */

export type PackageManager = "pnpm" | "npm" | "yarn";

export interface PopulationResult {
  readonly manager: PackageManager | null;
  readonly method: "pool-hit" | "pool-miss" | "none";
  /** Why the worktree has no dependencies, when method is "none". */
  readonly detail: string | null;
  readonly ms: number;
}

/**
 * A finished tree and the absolute links it holds. The links point into `root`, the path the tree was built at. A pool
 * entry is renamed before it is attached, so `root` is the only place those links can be matched against.
 */
export interface BuiltTree {
  readonly root: string;
  /** Relative paths, inside the tree, of links whose absolute target lies inside `root`. */
  readonly links: readonly string[];
}

/** Thrown when an install is stopped on purpose (a checkout paused the refills). The partial tree is discarded. */
export class InstallAbortedError extends Error {
  constructor() {
    super("install aborted");
    this.name = "InstallAbortedError";
  }
}

/** Thrown when a tree has links that cannot be carried into a worktree. Nothing is attached. */
export class AttachRefusedError extends Error {
  constructor(readonly refusals: readonly string[]) {
    super(`refused to attach: ${refusals.join("; ")}`);
    this.name = "AttachRefusedError";
  }
}

const INSTALL_TIMEOUT_MS = 15 * 60_000;
const ROOT_FILES = ["pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc", "package-lock.json", "yarn.lock"];

export function detectPackageManager(root: string): PackageManager | null {
  if (fs.existsSync(path.join(root, "pnpm-lock.yaml"))) return "pnpm";
  if (fs.existsSync(path.join(root, "package-lock.json"))) return "npm";
  if (fs.existsSync(path.join(root, "yarn.lock"))) return "yarn";
  return null;
}

/**
 * Relative paths of everything an install reads: the root lockfile and config, every package.json, and every packed
 * local dependency (.tgz). Skips node_modules and dot-folders such as .git.
 */
export function installInputs(root: string): string[] {
  const out: string[] = ROOT_FILES.filter((name) => fs.existsSync(path.join(root, name)));
  const stack = [""];
  while (stack.length > 0) {
    const rel = stack.pop() ?? "";
    for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const childRel = path.join(rel, entry.name);
      if (entry.isDirectory()) stack.push(childRel);
      else if (entry.isFile() && (entry.name === "package.json" || entry.name.endsWith(".tgz"))) out.push(childRel);
    }
  }
  return out.sort();
}

/** Hash of everything an install depends on, keyed by manager. A change to any of it invalidates the warm pool. */
export function lockfileKey(root: string, manager: PackageManager): string {
  const digest = createHash("sha256").update(manager);
  for (const rel of installInputs(root)) {
    digest.update(rel);
    digest.update(fs.readFileSync(path.join(root, rel)));
  }
  return digest.digest("hex").slice(0, 24);
}

/** Copies every install input from `source` into the staging folder `stage`, keeping relative paths. */
export function mirrorInputs(source: string, stage: string): void {
  for (const rel of installInputs(source)) {
    const target = path.join(stage, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(source, rel), target);
  }
}

/** Relative paths of the node_modules folders in a staged project. Does not descend into them. */
export function moduleDirsIn(stage: string): string[] {
  const out: string[] = [];
  const stack = [""];
  while (stack.length > 0) {
    const rel = stack.pop() ?? "";
    for (const entry of fs.readdirSync(path.join(stage, rel), { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const childRel = path.join(rel, entry.name);
      if (entry.name === "node_modules") out.push(childRel);
      else stack.push(childRel);
    }
  }
  return out.sort();
}

/**
 * Installs the staged project. The first attempt is offline against the shared store, so a warm store needs no network.
 * The second is allowed to fetch what the store does not hold yet. A stopped install throws InstallAbortedError.
 */
export async function installStage(
  manager: "pnpm" | "npm",
  stage: string,
  storeRoot: string,
  lowPriority: boolean,
  signal?: AbortSignal,
): Promise<void> {
  if (manager === "pnpm" && isPnpmStubLockfileWithDeps(stage)) {
    throw new Error("pnpm install skipped: pnpm-lock.yaml is a stub lockfile with no locked packages");
  }
  fs.mkdirSync(storeRoot, { recursive: true });
  const offline = await runInstall(manager, stage, storeRoot, true, lowPriority, signal);
  if (signal?.aborted) throw new InstallAbortedError();
  if (offline.status === 0) return;
  if (/ERR_PNPM_OUTDATED_LOCKFILE|cannot install with "frozen-lockfile"/i.test(offline.stderr)) {
    throw new Error(`${manager} install failed: ${firstLine(offline.stderr)}`);
  }
  const online = await runInstall(manager, stage, storeRoot, false, lowPriority, signal);
  if (signal?.aborted) throw new InstallAbortedError();
  if (online.status !== 0) throw new Error(`${manager} install failed: ${firstLine(online.stderr)}`);
}

/** True when Phase 0 wrote a bare `lockfileVersion` stub while package.json lists dependencies that `--frozen-lockfile` cannot resolve. */
function isPnpmStubLockfileWithDeps(stage: string): boolean {
  const lockPath = path.join(stage, "pnpm-lock.yaml");
  const pkgPath = path.join(stage, "package.json");
  if (!fs.existsSync(lockPath) || !fs.existsSync(pkgPath)) return false;
  const lockText = fs.readFileSync(lockPath, "utf8");
  if (/^(?:importers|packages|dependencies|devDependencies)\s*:/m.test(lockText)) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
    const count = (field: string): number =>
      pkg[field] && typeof pkg[field] === "object" && !Array.isArray(pkg[field])
        ? Object.keys(pkg[field] as Record<string, unknown>).length
        : 0;
    return count("dependencies") + count("devDependencies") + count("optionalDependencies") > 0;
  } catch {
    return false;
  }
}

/**
 * Moves the staged node_modules folders into the worktree. Every absolute link is checked first (linkRefusals). If any is
 * refused, nothing is changed and AttachRefusedError is thrown. Otherwise the carried links are retargeted, then the folders
 * are renamed in, and the staging folder is removed.
 */
export function attachStage(stage: string, moduleDirs: readonly string[], worktree: string, built: BuiltTree | null = null): void {
  const from = path.resolve(stage);
  const to = path.resolve(worktree);
  for (const rel of moduleDirs) {
    if (fs.existsSync(path.join(to, rel))) throw new Error(`cannot attach: ${path.join(to, rel)} already exists`);
  }
  // A built tree's links name the build path; a fresh stage's links name the stage itself.
  const linkRoot = built?.root ?? from;
  const links = built?.links ?? absoluteLinksIn(from, moduleDirs);
  const refusals = linkRefusals(from, linkRoot, moduleDirs, links, to);
  if (refusals.length > 0) throw new AttachRefusedError(refusals);
  for (const rel of links) retargetLink(path.join(from, rel), linkRoot, to);
  for (const rel of moduleDirs) {
    fs.mkdirSync(path.dirname(path.join(to, rel)), { recursive: true });
    fs.renameSync(path.join(from, rel), path.join(to, rel));
  }
  fs.rmSync(from, { recursive: true, force: true });
}

/**
 * Relative paths, inside the module folders, of every absolute link. Relative links keep resolving after the move, so they
 * are not listed. Walked once, when a tree is built, so a pool hit does not walk the tree again. linkRefusals decides which
 * of these can be carried.
 */
export function absoluteLinksIn(root: string, moduleDirs: readonly string[]): string[] {
  const from = path.resolve(root);
  const out: string[] = [];
  for (const rel of moduleDirs) {
    const stack = [path.join(from, rel)];
    while (stack.length > 0) {
      const current = stack.pop() ?? from;
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        if (entry.isFile()) continue;
        const full = path.join(current, entry.name);
        const stat = fs.lstatSync(full);
        if (stat.isDirectory()) {
          stack.push(full);
          continue;
        }
        if (!stat.isSymbolicLink()) continue;
        if (path.isAbsolute(fs.readlinkSync(full))) out.push(path.relative(from, full));
      }
    }
  }
  return out.sort();
}

/**
 * Why each absolute link cannot be carried. A link is carried only when it sits in a node_modules folder, its target lies
 * under the built tree (`linkRoot`, the path the links name), and that target resolves, through realpath, to a directory
 * inside the tree the links will live in (`into`: the worktree at attach time, the built tree when a pool entry is built).
 * A target inside a node_modules folder that is about to move is checked where it is now, in `from`. Returns one message
 * per refused link; an empty list means all may be carried.
 */
export function linkRefusals(
  from: string,
  linkRoot: string,
  moduleDirs: readonly string[],
  links: readonly string[],
  into: string = from,
): string[] {
  const refusals: string[] = [];
  for (const rel of links) {
    if (!moduleDirs.some((dir) => rel === dir || rel.startsWith(dir + path.sep))) {
      refusals.push(`${rel}: link is not inside a node_modules folder`);
      continue;
    }
    const target = path.resolve(fs.readlinkSync(path.join(from, rel)));
    const relTarget = path.relative(linkRoot, target);
    if (below(linkRoot, target) === null) {
      refusals.push(`${rel}: target ${target} lies outside the built tree`);
      continue;
    }
    const moved = moduleDirs.some((dir) => relTarget === dir || relTarget.startsWith(dir + path.sep));
    const home = moved ? from : into;
    const real = realPathOrNull(path.join(home, relTarget));
    if (real === null) {
      refusals.push(`${rel}: target ${relTarget} is missing under ${home}`);
      continue;
    }
    if (below(fs.realpathSync.native(home), real) === null) {
      refusals.push(`${rel}: target ${relTarget} resolves outside ${home}`);
      continue;
    }
    if (!fs.statSync(real).isDirectory()) refusals.push(`${rel}: target ${relTarget} is not a directory`);
  }
  return refusals;
}

function realPathOrNull(file: string): string | null {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return null;
  }
}

/**
 * The part of `candidate` below `root`, or null when it is `root` itself, outside it, or a `..` escape. Case is ignored on
 * win32. Paths are resolved first, so a `..` segment cannot step out of `root`.
 */
function below(root: string, candidate: string): string | null {
  const norm = (value: string): string => (process.platform === "win32" ? value.toLowerCase() : value);
  const rel = path.relative(norm(path.resolve(root)), norm(path.resolve(candidate)));
  if (rel === "" || path.isAbsolute(rel) || rel === ".." || rel.startsWith(`..${path.sep}`)) return null;
  return rel;
}

/** Points one carried link at the same place under `to`, as a junction. Callers have already checked it with linkRefusals. */
function retargetLink(link: string, linkRoot: string, to: string): void {
  const relTarget = path.relative(linkRoot, path.resolve(fs.readlinkSync(link)));
  const next = path.join(to, relTarget);
  removeLink(link);
  if (process.platform === "win32") fs.symlinkSync(next, link, "junction");
  else fs.symlinkSync(next, link, "dir");
}

function removeLink(link: string): void {
  try {
    fs.unlinkSync(link);
  } catch {
    // A Windows junction is removed as a directory, which leaves its target alone.
    fs.rmdirSync(link);
  }
}

function installArgs(manager: "pnpm" | "npm", storeRoot: string, offline: boolean): string[] {
  const mode = offline ? "--offline" : "--prefer-offline";
  if (manager === "pnpm") {
    return [
      "install",
      "--frozen-lockfile",
      "--ignore-scripts",
      "--node-linker=hoisted",
      "--store-dir",
      path.join(storeRoot, "pnpm-store"),
      "--reporter",
      "silent",
      mode,
    ];
  }
  return ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel", "error", "--cache", path.join(storeRoot, "npm-cache"), mode];
}

/**
 * Verifies that every symlink/junction inside `worktree/node_modules` resolves strictly within `worktree`.
 * Next.js 16 Turbopack panics (`vercel/next.js#98111`) if any `node_modules` entry symlinks outside the worktree root.
 */
export function verifyWorktreeModulesBoundary(worktree: string): {
  readonly ok: boolean;
  readonly escapedLinks: readonly string[];
} {
  const root = path.resolve(worktree);
  const realRoot = realPathOrNull(root) ?? root;
  const dirs = moduleDirsIn(root);
  const escapedLinks: string[] = [];
  for (const rel of dirs) {
    const stack = [path.join(root, rel)];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        if (entry.isFile()) continue;
        const full = path.join(current, entry.name);
        const stat = fs.lstatSync(full);
        if (stat.isDirectory()) {
          stack.push(full);
          continue;
        }
        if (!stat.isSymbolicLink()) continue;
        const target = realPathOrNull(full);
        if (target === null || below(realRoot, target) === null) {
          escapedLinks.push(path.relative(root, full));
        }
      }
    }
  }
  return { ok: escapedLinks.length === 0, escapedLinks };
}

/**
 * Resolves `pnpm.cjs` directly so Windows installs can invoke `node.exe <pnpm.cjs>` with `shell: false`,
 * avoiding `.cmd` argument-quoting bugs while falling back safely to `pnpm.cmd` when unavailable.
 */
export function resolveDirectPnpmScript(): string | null {
  const candidates: string[] = [];
  const envExec = process.env.npm_execpath;
  if (envExec && /pnpm(?:\.cjs|\.mjs|\.js)$/i.test(envExec) && fs.existsSync(envExec)) {
    candidates.push(envExec);
  }
  if (process.platform === "win32") {
    const pathDirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
    for (const dir of pathDirs) {
      candidates.push(
        path.join(dir, "node_modules", "pnpm", "bin", "pnpm.cjs"),
        path.join(dir, "..", "node_modules", "pnpm", "bin", "pnpm.cjs"),
      );
    }
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return path.resolve(candidate);
    } catch {
      // ignore inaccessible candidate
    }
  }
  return null;
}

function runInstall(
  manager: "pnpm" | "npm",
  cwd: string,
  storeRoot: string,
  offline: boolean,
  lowPriority: boolean,
  signal?: AbortSignal,
): Promise<{ readonly status: number; readonly stderr: string }> {
  return new Promise((resolve) => {
    const windows = process.platform === "win32";
    const args = installArgs(manager, storeRoot, offline);
    const directPnpm = manager === "pnpm" ? resolveDirectPnpmScript() : null;
    // Prefer direct `node.exe <pnpm.cjs>` (no shell, no .cmd quoting bugs); fall back to `.cmd` shim on Windows.
    const child =
      directPnpm !== null
        ? spawn(process.execPath, [directPnpm, ...args], {
            cwd,
            shell: false,
            windowsHide: true,
            env: packageManagerEnv({ CI: "1" }),
            stdio: ["ignore", "ignore", "pipe"],
          })
        : spawn(windows ? `${manager}.cmd` : manager, windows ? args.map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg)) : args, {
            cwd,
            shell: windows,
            windowsHide: true,
            env: packageManagerEnv({ CI: "1" }),
            stdio: ["ignore", "ignore", "pipe"],
          });
    if (lowPriority && child.pid !== undefined) {
      try {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // Priority is best effort: the install still runs, at normal priority.
      }
    }
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(-4000);
    });
    const onAbort = (): void => killTree(child);
    const timer = setTimeout(onAbort, INSTALL_TIMEOUT_MS);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    const finish = (status: number, text: string): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ status, stderr: text });
    };
    child.on("error", (error) => finish(1, error.message));
    // A helper it started can inherit the pipes and keep "close" away long after it ended.
    child.on("exit", () => setTimeout(() => child.stderr?.destroy(), 5_000).unref());
    child.on("close", (code) => finish(code ?? 1, stderr));
  });
}

/** Stops an install and everything it started. On Windows the package manager is a .cmd shim, so the whole tree is killed. */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
  else child.kill("SIGTERM");
}

function firstLine(text: string): string {
  return text.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? "no output";
}
