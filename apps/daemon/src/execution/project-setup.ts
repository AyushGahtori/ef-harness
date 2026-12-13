/**
 * BuildCoordinator: the project file, the package lockfile and the type check.
 *
 * Worktrees get their packages from the lockfile on `harness/integration` (install scripts off, one shared store). A new
 * project has no lockfile, so nothing was installed and only syntax could be checked. The harness writes the lockfile
 * there itself, after the developer allows it once for the project (`/build install`), and again when a package.json
 * changes. With TypeScript installed, a task's own type errors then fail its verification.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dependencyStoreRootOf, type GitWorkspace } from "@ef-harness/planner";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { BuildCoordinator } from "./build-coordinator.js";
import { projectDataDirOf, sqlRun } from "./build-coordinator-support.js";

export const META_PACKAGE_INSTALL = "package_install";
const META_LOCK_INPUTS = "lockfile_inputs";
const META_ASKED = "package_install_asked";
export const PROJECT_FILE = ".ef/project.yaml";
const BRANCH = "harness/integration";

export type LockfileRunner = (manager: "pnpm" | "npm", stage: string, storeRoot: string) => Promise<void>;

interface PackageJson {
  readonly packageManager?: string;
  readonly scripts?: Record<string, string>;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}

/** What every later step needs to know about the project, from its own package.json. */
export function describeProject(pkg: PackageJson, manager: "pnpm" | "npm"): string {
  const all = { ...pkg.dependencies, ...pkg.devDependencies };
  const framework = "next" in all ? "nextjs" : "vite" in all ? "vite" : "express" in all ? "express" : "node";
  const exec = manager === "pnpm" ? "pnpm exec" : "npx";
  const fields: Record<string, string> = {
    framework,
    packageManager: manager,
    install: `${manager} install`,
    test: pkg.scripts?.["test"] ? `${manager} run test` : "vitest" in all ? `${exec} vitest run` : "",
    typecheck: pkg.scripts?.["typecheck"] ? `${manager} run typecheck` : "typescript" in all ? `${exec} tsc --noEmit` : "",
  };
  return `${Object.entries(fields)
    .filter(([, value]) => value !== "")
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n")}\n`;
}

export async function prepareProject(self: BuildCoordinator, runtime: ActiveProjectRuntime, git: GitWorkspace): Promise<void> {
  const repo = git.repo;
  const show = (file: string): string | null => {
    const out = spawnSync("git", ["-C", repo, "show", `${BRANCH}:${file}`], { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    return out.status === 0 ? out.stdout : null;
  };
  const rootPackage = show("package.json");
  if (rootPackage === null) return;
  let pkg: PackageJson;
  try {
    pkg = JSON.parse(rootPackage) as PackageJson;
  } catch {
    return;
  }
  if (show("yarn.lock") !== null) return;
  const manager = show("package-lock.json") !== null || pkg.packageManager?.startsWith("npm") ? "npm" : "pnpm";
  const lockName = manager === "pnpm" ? "pnpm-lock.yaml" : "package-lock.json";
  const changes = new Map<string, string>();
  if (show(PROJECT_FILE) === null) changes.set(PROJECT_FILE, describeProject(pkg, manager));
  // The attached packages must never be committed by a task's `git add -A`.
  const ignore = show(".gitignore") ?? "";
  if (!/^\/?node_modules\/?\s*$/m.test(ignore)) changes.set(".gitignore", `${ignore}${ignore && !ignore.endsWith("\n") ? "\n" : ""}node_modules/\n`);

  // What an install reads besides the lockfile: every package.json and packed local package, with its content id.
  const listed = spawnSync("git", ["-C", repo, "ls-tree", "-r", BRANCH], { encoding: "utf8", windowsHide: true })
    .stdout.split(/\r?\n/)
    .map((line) => line.split("\t"))
    .filter(([, file]) => file !== undefined && !file.includes("node_modules/") && (path.posix.basename(file) === "package.json" || file.endsWith(".tgz")));
  const manifests = listed.map(([, file]) => file!);
  const wanted = manifests.some((file) => file.endsWith("package.json") && /"(d|devD)ependencies"\s*:\s*\{\s*"/.test(show(file) ?? ""));
  const inputs = createHash("sha256").update(JSON.stringify(listed)).digest("hex");
  const locked = show(lockName);
  const known = runtime.stateDb.getMeta(META_LOCK_INPUTS);
  // A lockfile the developer brought is theirs; it is only refreshed once a package.json changes.
  if (locked !== null && !known) runtime.stateDb.setMeta(META_LOCK_INPUTS, inputs);
  const stale = wanted && (locked === null || (Boolean(known) && known !== inputs));

  if (stale && runtime.stateDb.getMeta(META_PACKAGE_INSTALL) !== "allowed") {
    askToInstall(self, runtime);
  } else if (stale) {
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), "ef-lock-"));
    try {
      for (const file of [...manifests, ".npmrc", "pnpm-workspace.yaml", lockName]) {
        // Bytes, not text: a packed package is binary.
        const out = spawnSync("git", ["-C", repo, "cat-file", "blob", `${BRANCH}:${file}`], { windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
        if (out.status !== 0) continue;
        const target = path.join(stage, ...file.split("/"));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, out.stdout);
      }
      const run = self.opts.lockfileRunner ?? writeLockfile;
      await run(manager, stage, dependencyStoreRootOf(projectDataDirOf(runtime)));
      changes.set(lockName, fs.readFileSync(path.join(stage, lockName), "utf8"));
      runtime.stateDb.setMeta(META_LOCK_INPUTS, inputs);
    } catch (error) {
      self.emit([{ type: "build.install_failed", payload: { detail: error instanceof Error ? error.message : String(error) } }]);
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
  if (changes.size > 0) {
    commitToIntegration(repo, changes);
    self.emit([{ type: "build.project_prepared", payload: { files: [...changes.keys()], packageManager: manager } }]);
  }
}

function askToInstall(self: BuildCoordinator, runtime: ActiveProjectRuntime): void {
  if (runtime.stateDb.getMeta(META_ASKED)) return;
  runtime.stateDb.setMeta(META_ASKED, "1");
  const subject =
    "This project needs packages installed before it can be type-checked. It downloads them from the internet with install scripts off. Allow it with /build install.";
  sqlRun(
    runtime.stateDb,
    `INSERT OR IGNORE INTO inbox_items(id, kind, subject, owner_role, priority, status, payload, created_at)
     VALUES ('inbox-package-install', 'approval', ?, 'developer', 90, 'open', ?, ?)`,
    [subject, JSON.stringify({ topic: META_PACKAGE_INSTALL }), self.now()],
  );
  self.emit([{ type: "build.install_needs_permission", payload: { detail: subject } }]);
}

const writeLockfile: LockfileRunner = (manager, stage, storeRoot) => {
  const args =
    manager === "pnpm"
      ? ["install", "--lockfile-only", "--ignore-scripts", "--store-dir", path.join(storeRoot, "pnpm-store"), "--reporter", "silent"]
      : ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", "--cache", path.join(storeRoot, "npm-cache")];
  const windows = process.platform === "win32";
  return new Promise((resolve, reject) => {
    // pnpm and npm are .cmd shims on Windows, and only a shell can start those.
    const child = spawn(windows ? `${manager}.cmd` : manager, windows ? args.map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg)) : args, {
      cwd: stage,
      shell: windows,
      windowsHide: true,
      env: { ...process.env, CI: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10 * 60_000,
    });
    let output = "";
    const keep = (chunk: Buffer) => (output = `${output}${chunk.toString("utf8")}`.slice(-2000));
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${manager} could not resolve the packages: ${output.trim()}`))));
  });
};

/** Adds files to `harness/integration` without checking it out: a temporary index, then a commit. */
function commitToIntegration(repo: string, files: ReadonlyMap<string, string>): void {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ef-index-"));
  const env = {
    ...process.env,
    GIT_INDEX_FILE: path.join(scratch, "index"),
    GIT_AUTHOR_NAME: "Harness",
    GIT_AUTHOR_EMAIL: "harness@local.invalid",
    GIT_COMMITTER_NAME: "Harness",
    GIT_COMMITTER_EMAIL: "harness@local.invalid",
  };
  const git = (args: string[], input?: string): string => {
    const out = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", windowsHide: true, env, ...(input === undefined ? {} : { input }) });
    if (out.status !== 0) throw new Error(`git ${args[0]} failed: ${out.stderr}`);
    return out.stdout.trim();
  };
  try {
    const tip = git(["rev-parse", BRANCH]);
    git(["read-tree", tip]);
    for (const [file, text] of files) {
      const blob = git(["hash-object", "-w", "--stdin"], text);
      git(["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`]);
    }
    const commit = git(["commit-tree", git(["write-tree"]), "-p", tip, "-m", "chore: project setup"]);
    git(["update-ref", `refs/heads/${BRANCH}`, commit, tip]);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * The type errors of `tree` that are in `files` (null: all of them), or "". A tree with no installed TypeScript or no
 * tsconfig.json has nothing to check.
 */
export async function typeErrors(
  tree: string,
  files: readonly string[] | null,
  run: (command: readonly string[]) => Promise<{ readonly exitCode: number; readonly output: string }>,
): Promise<string> {
  const compiler = path.join(tree, "node_modules", "typescript", "bin", "tsc");
  if (!fs.existsSync(compiler) || !fs.existsSync(path.join(tree, "tsconfig.json"))) return "";
  const result = await run([process.execPath, compiler, "--noEmit", "--pretty", "false", "-p", "tsconfig.json"]);
  if (result.exitCode === 0) return "";
  const wanted = files === null ? null : new Set(files.map((file) => file.replaceAll("\\", "/")));
  const errors = result.output.split(/\r?\n/).filter((line) => {
    const found = /^(.+?)\(\d+,\d+\): error TS\d+/.exec(line);
    return found !== null && (wanted === null || wanted.has(found[1]!.replaceAll("\\", "/")));
  });
  return errors.slice(0, 20).join("\n");
}
