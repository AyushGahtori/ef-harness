/**
 * BuildCoordinator: the project file, the package lockfile and the type check.
 *
 * Worktrees get their packages from the lockfile on `harness/integration` (install scripts off, one shared store). A new
 * project has no lockfile, so nothing was installed and only syntax could be checked. The harness writes the lockfile
 * there itself, after the developer allows it once for the project (the Start card, the card after a build, or
 * `/build install`), and again when a package.json changes. With TypeScript installed, a task's own type errors then fail its verification.
 */
import { keptOutTokenNotice, packageManagerEnv } from "@ef-harness/sandbox";
import { spawn, spawnSync } from "node:child_process";
import { execGit } from "./git-exec.js";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { repoProfile } from "@ef-harness/brownfield";
import { TEST_RUNNER_SOURCE } from "./test-reminder.js";
import { appFiles, DATABASE_MODULE, dependencyStoreRootOf, featureJourneyTestPath, isCanonicalLockfile, isUntouchedAppFile, plannedDatabaseFiles, renewedStarterFiles, TEST_RUNNER, type GitWorkspace } from "@ef-harness/planner";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { BuildCoordinator } from "./build-coordinator.js";
import type { ProjectStateDb } from "@ef-harness/db";
import { projectDataDirOf, sqlRun } from "./build-coordinator-support.js";
import { readVerificationCache, writeVerificationCache } from "./verification-cache.js";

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
  const script = (name: string): boolean => Boolean(pkg.scripts?.[name]);
  const port = framework === "vite" ? 5173 : 3000;
  const fields: Record<string, string> = {
    framework,
    packageManager: manager,
    install: `${manager} install`,
    // What Preview starts, and on which port it usually answers.
    dev: script("dev") ? `${manager} run dev` : framework === "nextjs" ? `${exec} next dev` : framework === "vite" ? `${exec} vite` : "",
    build: script("build") ? `${manager} run build` : "",
    start: script("start") ? `${manager} run start` : framework === "nextjs" ? `${exec} next start` : "",
    port: String(port),
    test: pkg.scripts?.["test"] ? `${manager} run test` : "vitest" in all ? `${exec} vitest run` : "",
    typecheck: pkg.scripts?.["typecheck"] ? `${manager} run typecheck` : "typescript" in all ? `${exec} tsc --noEmit` : "",
  };
  return `${Object.entries(fields)
    .filter(([, value]) => value !== "")
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n")}\n`;
}

/** What `.ef/project.yaml` says about running the project. */
export interface ProjectYamlConfig {
  readonly framework: string;
  readonly packageManager: "pnpm" | "npm";
  readonly install?: string;
  readonly dev?: string;
  readonly build?: string;
  readonly start?: string;
  readonly test?: string;
  readonly typecheck?: string;
  readonly port?: number;
}

/** Reads the flat `key: value` lines `describeProject` writes (a developer may have edited them by hand). */
export function parseProjectYaml(text: string): ProjectYamlConfig {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const found = /^([A-Za-z]+):\s*(.*?)\s*(?:\s#.*)?$/.exec(line);
    if (found) fields.set(found[1]!, found[2]!.replace(/^(["'])(.*)\1$/, "$2"));
  }
  const port = Number(fields.get("port"));
  const optional = Object.fromEntries(
    (["install", "dev", "build", "start", "test", "typecheck"] as const).flatMap((key) => (fields.get(key) ? [[key, fields.get(key)!]] : [])),
  );
  return {
    framework: fields.get("framework") ?? "node",
    packageManager: fields.get("packageManager") === "npm" ? "npm" : "pnpm",
    ...optional,
    ...(Number.isInteger(port) && port > 0 && port < 65536 ? { port } : {}),
  };
}

/** The project's run settings: the file in the folder, else the one the build committed. Null when there is neither. */
export function readProjectConfig(repoPath: string, branch = BRANCH): ProjectYamlConfig | null {
  const onDisk = path.join(repoPath, ...PROJECT_FILE.split("/"));
  if (fs.existsSync(onDisk)) return parseProjectYaml(fs.readFileSync(onDisk, "utf8"));
  const committed = spawnSync("git", ["-C", repoPath, "show", `${branch}:${PROJECT_FILE}`], { encoding: "utf8", windowsHide: true });
  return committed.status === 0 ? parseProjectYaml(committed.stdout) : null;
}

/** Whether this project wants packages and nobody has allowed them yet: its app cannot be type checked or started. */
export function installWaiting(runtime: ActiveProjectRuntime): boolean {
  return Boolean(runtime.stateDb.getMeta(META_ASKED)) && runtime.stateDb.getMeta(META_PACKAGE_INSTALL) !== "allowed";
}

/** What a build, a test run or the running app writes: never part of a task's work, and never committed. */
const NEW_APP_IGNORES: readonly string[] = ["node_modules/", "dist/", ".next/", "coverage/", "test-results/", "playwright-report/", ".env", ".env.local", "*.sqlite", "*.sqlite-*", "*.log"];

/** The `.gitignore` the project should have, or null when it is fine. A person's own file only gets the line EF needs. */
export function ignoreFileFor(now: string): string | null {
  const lines = now.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  if (lines.every((line) => NEW_APP_IGNORES.includes(line))) return NEW_APP_IGNORES.every((line) => lines.includes(line)) ? null : `${NEW_APP_IGNORES.join("\n")}\n`;
  return /^\/?node_modules\/?\s*$/m.test(now) ? null : `${now}${now.endsWith("\n") ? "" : "\n"}node_modules/\n`;
}

/** Returns why the allowed install failed, or null. The build must not carry on when it did. */
export async function prepareProject(self: BuildCoordinator, runtime: ActiveProjectRuntime, git: GitWorkspace): Promise<string | null> {
  const repo = git.repo;
  const show = (file: string) => showAt(repo, BRANCH, file);
  const rootPackage = await show("package.json");
  if (rootPackage === null) return null;
  let pkg: PackageJson;
  try {
    pkg = JSON.parse(rootPackage) as PackageJson;
  } catch {
    return null;
  }
  if ((await show("yarn.lock")) !== null) return null;
  let failure: string | null = null;
  const manager = (await show("package-lock.json")) !== null || pkg.packageManager?.startsWith("npm") ? "npm" : "pnpm";
  const lockName = manager === "pnpm" ? "pnpm-lock.yaml" : "package-lock.json";
  const changes = new Map<string, string>();
  if ((await show(PROJECT_FILE)) === null) changes.set(PROJECT_FILE, describeProject(pkg, manager));
  // The attached packages must never be committed by a task's `git add -A`.
  const ignore = (await show(".gitignore")) ?? "";
  const ignores = ignoreFileFor(ignore);
  if (ignores !== null) changes.set(".gitignore", ignores);
  if (!repoProfile.isExistingRepo(repoProfile.readRepoProfile(runtime.stateDb)) && (await show(TEST_RUNNER)) !== TEST_RUNNER_SOURCE) {
    changes.set(TEST_RUNNER, TEST_RUNNER_SOURCE);
  }

  const { manifests, inputs } = await installInputs(repo, BRANCH);
  const wanted = await asksForPackages(manifests, show);
  const locked = await lockAt(show, lockName);
  const known = runtime.stateDb.getMeta(META_LOCK_INPUTS);
  // A lockfile the developer brought is theirs; it is only refreshed once a package.json changes.
  if (locked !== null && !known) runtime.stateDb.setMeta(META_LOCK_INPUTS, inputs);
  const stale = wanted && (locked === null || (Boolean(known) && known !== inputs));

  if (stale && runtime.stateDb.getMeta(META_PACKAGE_INSTALL) !== "allowed") {
    askToInstall(self, runtime);
  } else if (stale) {
    const installStartedAt = Date.now();
    self.emit([{ type: "build.install_started", payload: { manager, manifests: manifests.length, phase: "prepare" } }]);
    try {
      changes.set(lockName, await lockfileAt(self, runtime, repo, BRANCH, manager, manifests));
      runtime.stateDb.setMeta(META_LOCK_INPUTS, inputs);
      self.emit([{ type: "build.install_completed", payload: { manager, ok: true, durationMs: Date.now() - installStartedAt, phase: "prepare" } }]);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      self.emit([
        { type: "build.install_completed", payload: { manager, ok: false, durationMs: Date.now() - installStartedAt, phase: "prepare", detail: failure } },
        { type: "build.install_failed", payload: { detail: failure } },
      ]);
    }
  }
  if (changes.size > 0) {
    await commitToIntegration(repo, changes);
    self.emit([{ type: "build.project_prepared", payload: { files: [...changes.keys()], packageManager: manager } }]);
  }
  return failure;
}

/** Whether any package.json among `manifests` asks for a package. */
async function asksForPackages(manifests: readonly string[], show: (file: string) => Promise<string | null>): Promise<boolean> {
  for (const file of manifests) {
    if (file.endsWith("package.json") && /"(d|devD)ependencies"\s*:\s*\{\s*"/.test((await show(file)) ?? "")) return true;
  }
  return false;
}

/** The real lockfile, or null. The first setup's own stand-in lists names only: no package can be installed from it. */
async function lockAt(show: (file: string) => Promise<string | null>, lockName: string): Promise<string | null> {
  const text = await show(lockName);
  return text !== null && isCanonicalLockfile(text) ? null : text;
}

/** A file's text at `ref`, or null when it is not there. */
async function showAt(repo: string, ref: string, file: string): Promise<string | null> {
  const out = await execGit(["-C", repo, "show", `${ref}:${file}`]);
  return out.status === 0 ? out.stdout : null;
}

/** The package.json and packed local packages at `ref`, one id for all of them together, and every file there (null when git could not say). */
async function installInputs(repo: string, ref: string): Promise<{ readonly manifests: readonly string[]; readonly inputs: string; readonly files: ReadonlySet<string> | null }> {
  const tree = await execGit(["-C", repo, "ls-tree", "-r", ref]);
  const lines = tree.stdout.split(/\r?\n/).map((line) => line.split("\t"));
  const listed = lines.filter(([, file]) => file !== undefined && !file.includes("node_modules/") && (path.posix.basename(file) === "package.json" || file.endsWith(".tgz")));
  const inputs = createHash("sha256").update(JSON.stringify(listed)).digest("hex");
  return { manifests: listed.map(([, file]) => file!), inputs, files: tree.status === 0 ? new Set(lines.map(([, file]) => file ?? "")) : null };
}

/** The lockfile that matches the manifests at `ref`, resolved in a throwaway folder with install scripts off. */
async function lockfileAt(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  repo: string,
  ref: string,
  manager: "pnpm" | "npm",
  manifests: readonly string[],
): Promise<string> {
  const lockName = manager === "pnpm" ? "pnpm-lock.yaml" : "package-lock.json";
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "ef-lock-"));
  try {
    for (const file of [...manifests, ".npmrc", "pnpm-workspace.yaml", lockName]) {
      // Bytes, not text: a packed package is binary.
      const out = await execGit(["-C", repo, "cat-file", "blob", `${ref}:${file}`]);
      if (out.status !== 0 || (file === lockName && isCanonicalLockfile(out.stdout))) continue;
      const target = path.join(stage, ...file.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, out.bytes);
    }
    const run = self.opts.lockfileRunner ?? writeLockfile;
    await run(manager, stage, dependencyStoreRootOf(projectDataDirOf(runtime))).catch((error: unknown) => {
      const notice = keptOutTokenNotice(stage, error instanceof Error ? error.message : String(error));
      throw notice === null ? error : new Error(notice);
    });
    return fs.readFileSync(path.join(stage, lockName), "utf8");
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

/**
 * The commit a task's checks should be checked out from. When the packages its manifests ask for are not the ones the
 * lockfile holds (this task, or an earlier one, added a package, or there is no lockfile yet), that is the task's commit
 * plus the matching lockfile,
 * so the checkout has the packages before the type check runs. Otherwise it is the task's own commit. The extra commit
 * is only checked out, never landed: the lockfile reaches `harness/integration` when the build finishes.
 */
export async function withTaskPackages(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  repo: string,
  sha: string,
  changedFiles: readonly string[],
): Promise<string> {
  const known = runtime.stateDb.getMeta(META_LOCK_INPUTS);
  const { manifests, inputs, files } = await installInputs(repo, sha);
  const changed = changedFiles.some((file) => path.posix.basename(file.replaceAll("\\", "/")) === "package.json");
  // A file that is not in the list needs no question to git.
  const show = async (file: string) => (files !== null && !files.has(file) ? null : await showAt(repo, sha, file));
  // A new project's first packages: nothing has written a lockfile yet, and a merge changes no file of its own.
  const unlocked =
    !known && (await lockAt(show, "pnpm-lock.yaml")) === null && (await show("package-lock.json")) === null && (await asksForPackages(manifests, show));
  if (!changed && !unlocked && (!known || known === inputs)) return sha;
  if (manifests.length === 0) return sha;
  if (runtime.stateDb.getMeta(META_PACKAGE_INSTALL) !== "allowed") {
    askToInstall(self, runtime);
    return sha;
  }
  if ((await show("yarn.lock")) !== null) return sha;
  const manager = (await show("package-lock.json")) !== null ? "npm" : "pnpm";
  const lockName = manager === "pnpm" ? "pnpm-lock.yaml" : "package-lock.json";
  const installStartedAt = Date.now();
  self.emit([{ type: "build.install_started", payload: { manager, manifests: manifests.length, phase: "task_check" } }]);
  try {
    const lock = await lockfileAt(self, runtime, repo, sha, manager, manifests);
    self.emit([{ type: "build.install_completed", payload: { manager, ok: true, durationMs: Date.now() - installStartedAt, phase: "task_check" } }]);
    return lock === (await show(lockName)) ? sha : await commitFiles(repo, sha, new Map([[lockName, lock]]), "chore: lockfile for this check");
  } catch (error) {
    // The check still runs: the type error it then reports names the package that is missing.
    const detail = error instanceof Error ? error.message : String(error);
    self.emit([
      { type: "build.install_completed", payload: { manager, ok: false, durationMs: Date.now() - installStartedAt, phase: "task_check", detail } },
      { type: "build.install_failed", payload: { detail } },
    ]);
    return sha;
  }
}

/**
 * The merge worktree gets the same packages a task's checkout does, so a feature that imports one can be type-checked. A
 * lockfile written for this only (a package was just added) is put back before anything is committed.
 */
export async function mergeWorktreePackages(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  worktree: string,
): Promise<() => void> {
  const at = (args: readonly string[]) => execGit(["-C", worktree, ...args]);
  const head = (await at(["rev-parse", "HEAD"])).stdout.trim();
  const source = head === "" ? "" : await withTaskPackages(self, runtime, git.repo, head, []);
  const before = new Map<string, Buffer | null>();
  if (source !== head) {
    for (const name of ["pnpm-lock.yaml", "package-lock.json"]) {
      const shown = await at(["show", `${source}:${name}`]);
      if (shown.status !== 0) continue;
      const file = path.join(worktree, name);
      before.set(file, fs.existsSync(file) ? fs.readFileSync(file) : null);
      fs.writeFileSync(file, shown.stdout);
    }
  }
  await git.addPackages(worktree);
  return () => {
    for (const [file, bytes] of before) {
      if (bytes === null) fs.rmSync(file, { force: true });
      else fs.writeFileSync(file, bytes);
    }
  };
}

/**
 * A checkout that checks are run in: it has the packages `ref` asks for, even when its lockfile does not name them yet.
 * Its HEAD may be a commit made only for this, so nothing committed in it may be landed.
 */
export async function checkoutForChecks(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  ref: string,
  slotName: string,
): Promise<string> {
  return git.checkout(await withTaskPackages(self, runtime, git.repo, ref, []), slotName);
}

export function askToInstall(self: BuildCoordinator, runtime: ActiveProjectRuntime): void {
  if (runtime.stateDb.getMeta(META_ASKED)) return;
  runtime.stateDb.setMeta(META_ASKED, "1");
  const subject =
    "This project needs packages installed before it can be type checked or started. EF downloads them from the internet with install scripts off. Allow it on the card after the build, or with /build install.";
  sqlRun(
    runtime.stateDb,
    `INSERT OR IGNORE INTO inbox_items(id, kind, subject, owner_role, priority, status, payload, created_at)
     VALUES ('inbox-package-install', 'approval', ?, 'developer', 90, 'open', ?, ?)`,
    [subject, JSON.stringify({ topic: META_PACKAGE_INSTALL }), self.now()],
  );
  self.emit([{ type: "build.install_needs_permission", payload: { detail: subject } }]);
}

export const writeLockfile: LockfileRunner = (manager, stage, storeRoot) => {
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
      env: packageManagerEnv({ CI: "1" }),
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10 * 60_000,
    });
    let output = "";
    const keep = (chunk: Buffer) => (output = `${output}${chunk.toString("utf8")}`.slice(-2000));
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.on("error", reject);
    // A helper it started can inherit the pipes and keep "close" away long after it ended.
    child.on("exit", () => setTimeout(() => (child.stdout?.destroy(), child.stderr?.destroy()), 5_000).unref());
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${manager} could not resolve the packages: ${output.trim()}`))));
  });
};

/** `parent` plus `files` (null removes one), as a new commit, without checking anything out: a temporary index, then `commit-tree`. */
async function commitFiles(repo: string, parent: string, files: ReadonlyMap<string, string | null>, message: string): Promise<string> {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ef-index-"));
  const env = {
    ...process.env,
    GIT_INDEX_FILE: path.join(scratch, "index"),
    GIT_AUTHOR_NAME: "Harness",
    GIT_AUTHOR_EMAIL: "harness@local.invalid",
    GIT_COMMITTER_NAME: "Harness",
    GIT_COMMITTER_EMAIL: "harness@local.invalid",
  };
  const git = async (args: string[], input?: string): Promise<string> => {
    const out = await execGit(["-C", repo, ...args], { env, ...(input === undefined ? {} : { input }) });
    if (out.status !== 0) throw new Error(`git ${args[0]} failed: ${out.stderr}`);
    return out.stdout.trim();
  };
  try {
    await git(["read-tree", parent]);
    for (const [file, text] of files) {
      if (text === null) {
        await git(["update-index", "--force-remove", "--", file]);
        continue;
      }
      const blob = await git(["hash-object", "-w", "--stdin"], text);
      await git(["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`]);
    }
    return await git(["commit-tree", await git(["write-tree"]), "-p", parent, "-m", message]);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** Adds files to `harness/integration` without checking it out. */
async function commitToIntegration(repo: string, files: ReadonlyMap<string, string | null>, message = "chore: project setup"): Promise<void> {
  const tip = (await execGit(["-C", repo, "rev-parse", BRANCH])).stdout.trim();
  const commit = await commitFiles(repo, tip, files, message);
  const moved = await execGit(["-C", repo, "update-ref", `refs/heads/${BRANCH}`, commit, tip]);
  if (moved.status !== 0) throw new Error(`git update-ref failed: ${moved.stderr}`);
}

/** Whether work of any feature is already in `harness/integration`. Before that, no app has run and no data can be lost. */
export async function featureWorkLanded(repo: string): Promise<boolean> {
  const found = await execGit(["-C", repo, "log", BRANCH, "-E", "--grep=^(Integrate |feat\\()", "-1", "--format=%H"]);
  return found.status === 0 && found.stdout.trim() !== "";
}

/**
 * The first setup writes the plan's tables once. When the plan changes before any feature landed, this puts the tables of
 * the new plan there; without it every task would be built on the tables of the old plan. Later a task changes them itself
 * (it also has to bring saved data along), and files somebody else changed are left alone. True when it wrote them.
 */
export async function renewPlannedTables(repo: string): Promise<boolean> {
  const planned = plannedDatabaseFiles(repo);
  if (planned === null) return false;
  const read = async (file: string): Promise<string | null> => {
    const shown = await execGit(["-C", repo, "show", `${BRANCH}:${file}`]);
    return shown.status === 0 ? shown.stdout.replaceAll("\r\n", "\n").trimEnd() : null;
  };
  const current = await read("db/schema.sql");
  const up = await read("db/migrations/0001_up.sql");
  // An app set up by an earlier version lacks the file that opens the database. Adding it changes no data.
  const missing = (await read(DATABASE_MODULE)) === null;
  if (current === null) {
    // Set up before the app had any table: there is no data to keep, so all of it comes, also after features landed.
    if (up !== null || !missing) return false;
    await commitToIntegration(repo, new Map(Object.entries(planned)), "chore: the database of the app");
    return true;
  }
  if ((current !== planned["db/schema.sql"]!.trimEnd() || missing) && current === up && !(await featureWorkLanded(repo))) {
    await commitToIntegration(repo, new Map(Object.entries(planned)), "chore: the tables of the changed plan");
    return true;
  }
  if (!missing) return false;
  await commitToIntegration(repo, new Map([[DATABASE_MODULE, planned[DATABASE_MODULE]!]]), "chore: the file that opens the database");
  return true;
}

/** The same for the router: an untouched starter of an earlier version gets it before the first feature is built. */
export async function renewStarter(repo: string): Promise<boolean> {
  const server = await execGit(["-C", repo, "show", `${BRANCH}:src/server.ts`]);
  const files = server.status === 0 ? renewedStarterFiles(server.stdout.replaceAll("\r\n", "\n")) : null;
  if (files === null || (await featureWorkLanded(repo))) return false;
  await commitToIntegration(repo, new Map(Object.entries(files)), "chore: the router of the app");
  return true;
}

/**
 * The files the person needs to use a new app: the start files and the page that says where things are. A file of the
 * person with the same name stays, and so does one the person changed or removed. True when something was written.
 */
export async function renewAppFiles(repo: string): Promise<boolean> {
  const inBranch = (file: string) => showAt(repo, BRANCH, file);
  const packageText = await inBranch("package.json");
  // A command line tool has nothing to open.
  if (packageText === null || (await inBranch("src/cli.ts")) !== null) return false;
  let start = "";
  try {
    start = (JSON.parse(packageText) as PackageJson).scripts?.["start"] ?? "";
  } catch {
    return false;
  }
  const facts = { othersCanOpen: /--host[ =]0\.0\.0\.0/.test(start), database: (await inBranch(DATABASE_MODULE)) !== null };
  const changes = new Map<string, string>();
  for (const [file, text] of Object.entries(appFiles(facts))) {
    const committed = await inBranch(file);
    const local = fs.existsSync(path.join(repo, file)) ? fs.readFileSync(path.join(repo, file), "utf8") : null;
    if ([committed, local].some((content) => content !== null && !isUntouchedAppFile(content))) continue;
    // It was in the person's folder once and they removed it.
    if (local === null && (await execGit(["-C", repo, "log", "HEAD", "-1", "--format=%H", "--", file])).stdout.trim() !== "") continue;
    if (committed?.replaceAll("\r\n", "\n") !== text.replaceAll("\r\n", "\n")) changes.set(file, text);
  }
  if (changes.size === 0) return false;
  await commitToIntegration(repo, changes, "chore: the start files of the app");
  return true;
}

/**
 * The journey of each feature is in the branch from the first setup on, and landing a feature runs the journeys of the
 * ones before it. A changed plan has other features: their journeys come in, and those of features it dropped go.
 */
export async function renewJourneys(repo: string, featureIds: readonly string[]): Promise<boolean> {
  const listed = await execGit(["-C", repo, "ls-tree", "-r", "-z", "--name-only", BRANCH, "--", "features/"]);
  if (listed.status !== 0 || featureIds.length === 0) return false;
  const changes = new Map<string, string | null>();
  for (const featureId of new Set(featureIds)) {
    const file = featureJourneyTestPath(featureId);
    const planned = path.join(repo, file);
    if (!fs.existsSync(planned)) continue;
    const text = fs.readFileSync(planned, "utf8").replaceAll("\r\n", "\n");
    const now = await execGit(["-C", repo, "show", `${BRANCH}:${file}`]);
    if (now.status !== 0 || now.stdout.replaceAll("\r\n", "\n").trimEnd() !== text.trimEnd()) changes.set(file, text);
  }
  const wanted = new Set(featureIds.map(featureJourneyTestPath));
  for (const file of listed.stdout.split("\0")) {
    if (/^features\/[^/]+\/journey\.test\.mjs$/.test(file) && !wanted.has(file)) changes.set(file, null);
  }
  if (changes.size === 0) return false;
  await commitToIntegration(repo, changes, "chore: the journeys of the changed plan");
  return true;
}

/**
 * The branch carries the plan's documents from the first setup on. A changed plan has other files, so the branch gets
 * the ones in the folder: workers and the person would otherwise read a plan that no longer exists.
 */
export async function renewPlanDocuments(repo: string): Promise<boolean> {
  const root = ".ef-harness/plans";
  const listed = await execGit(["-C", repo, "ls-tree", "-r", "-z", "--name-only", BRANCH, "--", `${root}/`]);
  const inBranch = listed.status === 0 ? listed.stdout.split("\0").filter(Boolean) : [];
  if (inBranch.length === 0 || !fs.existsSync(path.join(repo, root, "master-plan.md"))) return false;
  const changes = new Map<string, string | null>();
  for (const file of inBranch) {
    const planned = path.join(repo, file);
    if (!fs.existsSync(planned)) {
      changes.set(file, null);
      continue;
    }
    const text = fs.readFileSync(planned, "utf8").replaceAll("\r\n", "\n");
    const now = await execGit(["-C", repo, "show", `${BRANCH}:${file}`]);
    if (now.status !== 0 || now.stdout.replaceAll("\r\n", "\n").trimEnd() !== text.trimEnd()) changes.set(file, text);
  }
  if (changes.size === 0) return false;
  await commitToIntegration(repo, changes, "chore: the documents of the changed plan");
  return true;
}

/** The compiler names errors in source and settings files only, so a change to none of them cannot add one. */
const COMPILED = /\.(?:[cm]?[jt]sx?|json)$/i;
/** Files that already type checked clean while EF was running, by their git tree: the same files, the same answer. */
const cleanTrees = new Set<string>();

/** The git tree of a checkout with nothing uncommitted in it, or null. */
async function committedTree(tree: string): Promise<string | null> {
  const status = await execGit(["-C", tree, "status", "--porcelain"]);
  if (status.status !== 0 || status.stdout.trim() !== "") return null;
  const found = await execGit(["-C", tree, "rev-parse", "--show-prefix", "HEAD^{tree}"]);
  const [prefix, id] = found.stdout.split(/\r?\n/);
  return found.status === 0 && prefix === "" && id ? id : null;
}

/**
 * The type errors of `tree` that are in `files` (null: all of them), or "". A tree with no installed TypeScript or no
 * tsconfig.json has nothing to check.
 */
export async function typeErrors(
  tree: string,
  files: readonly string[] | null,
  run: (command: readonly string[]) => Promise<{ readonly exitCode: number; readonly output: string }>,
  stateDb?: ProjectStateDb | null,
): Promise<string> {
  if (files !== null && !files.some((file) => COMPILED.test(file))) return "";
  const compiler = path.join(tree, "node_modules", "typescript", "bin", "tsc");
  if (!fs.existsSync(compiler) || !fs.existsSync(path.join(tree, "tsconfig.json"))) return "";
  const id = await committedTree(tree);
  if (id !== null) {
    if (cleanTrees.has(id)) return "";
    const cached = readVerificationCache(stateDb, id, "tsc");
    if (cached?.passed === true) {
      cleanTrees.add(id);
      return "";
    }
  }
  const result = await run([process.execPath, compiler, "--noEmit", "--pretty", "false", "-p", "tsconfig.json"]);
  if (result.exitCode === 0) {
    if (id !== null) {
      cleanTrees.add(id);
      writeVerificationCache(stateDb, { treeSha: id, checkKind: "tsc", passed: true, summary: "tsc clean" });
    }
    return "";
  }
  const wanted = files === null ? null : new Set(files.map((file) => file.replaceAll("\\", "/")));
  const errors = result.output.split(/\r?\n/).filter((line) => {
    const found = /^(.+?)\(\d+,\d+\): error TS\d+/.exec(line);
    return found !== null && (wanted === null || wanted.has(found[1]!.replaceAll("\\", "/")));
  });
  return errors.slice(0, 20).join("\n");
}
