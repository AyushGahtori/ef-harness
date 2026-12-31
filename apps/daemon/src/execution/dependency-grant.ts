/**
 * `harness.request_dependency`: the package is installed at once, inside the running attempt. EF adds it to the right
 * package.json, resolves the lockfile with install scripts off and swaps the worktree's `node_modules`. The lockfile
 * itself is not written into the worktree: it reaches `harness/integration` when the build finishes, as before.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deleteOwnedFolder, type ProjectStateDb } from "@ef-harness/db";
import { formatLike } from "@ef-harness/integrator";
import { dependencyStoreRootOf, isCanonicalLockfile, type GitWorkspace } from "@ef-harness/planner";
import { checkTyposquat, keptOutTokenNotice } from "@ef-harness/sandbox";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { BuildCoordinator } from "./build-coordinator.js";
import { projectDataDirOf, sqlRun } from "./build-coordinator-support.js";
import { execGit } from "./git-exec.js";
import { askToInstall, META_PACKAGE_INSTALL, writeLockfile, type LockfileRunner } from "./project-setup.js";
import { VALID_NPM_PACKAGE, type recordDependencyRequest } from "./worker-tools.js";

export const MAX_GRANTS_PER_TASK = 5;
const SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;
/** Versions only: no URL, path, git or alias specifier can be written with these characters. */
const VERSION_RANGE = /^(?=.*[\dxX*])[\d.xX*^~<>=| v]+(?:-[0-9A-Za-z.-]+)?$/;

interface DependencyHost {
  readonly emit: BuildCoordinator["emit"];
  readonly lockfile: LockfileRunner;
  readonly storeRoot: string;
  readonly askToInstall: () => void;
  readonly now: () => number;
}

export interface Grant {
  readonly name: string;
  readonly range: string;
  readonly section: "dependencies" | "devDependencies";
  readonly manifest: string;
  readonly reason: string;
}

interface GrantAttempt {
  readonly stateDb: ProjectStateDb;
  readonly git: GitWorkspace;
  readonly worktreePath: string;
  readonly taskId: string;
  readonly attemptId: string;
  readonly writeScope: readonly string[];
}

interface Request {
  readonly packageName: string;
  readonly version?: string | null;
  readonly reason: string;
  readonly dev?: boolean;
}

interface Answer {
  readonly ok: boolean;
  readonly summary: string;
  readonly message: string;
}

type Manifest = Record<string, unknown> & Partial<Record<(typeof SECTIONS)[number], Record<string, string>>>;

const hosts = new WeakMap<ProjectStateDb, DependencyHost>();
/** Installs share one package store: one at a time in a project. */
const chains = new WeakMap<ProjectStateDb, Promise<unknown>>();

/** What a coding worker of this build needs for an install. */
export function registerDependencyHost(self: BuildCoordinator, runtime: ActiveProjectRuntime): void {
  hosts.set(runtime.stateDb, {
    emit: (events) => self.emit(events),
    lockfile: self.opts.lockfileRunner ?? writeLockfile,
    storeRoot: dependencyStoreRootOf(projectDataDirOf(runtime)),
    askToInstall: () => askToInstall(self, runtime),
    now: self.now,
  });
}

export function readGrants(stateDb: ProjectStateDb, taskId: string): Grant[] {
  try {
    return JSON.parse(stateDb.getMeta(`dependency_grants:${taskId}`) ?? "[]") as Grant[];
  } catch {
    return [];
  }
}

export function grantDependency(
  attempt: GrantAttempt,
  request: Request,
  record: typeof recordDependencyRequest,
): Promise<Answer> {
  const run = (chains.get(attempt.stateDb) ?? Promise.resolve()).then(() => grant(attempt, request, record));
  chains.set(attempt.stateDb, run.catch(() => undefined));
  return run;
}

const refuse = (summary: string, message: string): Answer => ({ ok: false, summary, message });

async function grant(attempt: GrantAttempt, request: Request, record: typeof recordDependencyRequest): Promise<Answer> {
  const name = request.packageName.trim();
  if (!VALID_NPM_PACKAGE.test(name)) {
    return refuse("invalid_dependency_request", `Invalid npm package name "${name}". Provide a valid package name (e.g. "zod" or "@radix-ui/react-dialog").`);
  }
  const wanted = request.version?.trim() === "latest" ? "" : (request.version?.trim() ?? "");
  if (wanted !== "" && (wanted.length > 64 || !VERSION_RANGE.test(wanted))) {
    return refuse("invalid_dependency_request", `"${wanted}" is not a version range. Give one such as "^3.0.0", or leave version out.`);
  }
  const { stateDb, worktreePath, taskId } = attempt;
  const host = hosts.get(stateDb);
  if (host === undefined || stateDb.getMeta(META_PACKAGE_INSTALL) !== "allowed") {
    const noted = record(stateDb, { taskId, ...request, packageName: name, now: host?.now() ?? Date.now() });
    host?.askToInstall();
    return { ok: noted.ok, summary: `dependency_requested:${name}`, message: noted.message };
  }
  if (/^att-(merge|wire)-/.test(attempt.attemptId)) {
    return refuse("dependency_refused", "This job only joins finished work: it cannot add packages. Use what package.json already lists.");
  }

  const manifestPath = manifestFor(worktreePath, attempt.writeScope);
  const file = path.join(worktreePath, ...manifestPath.split("/"));
  const before = fs.existsSync(file) ? fs.readFileSync(file) : null;
  const manifest = before === null ? null : parseManifest(before.toString("utf8"));
  if (before === null || manifest === null) return refuse("dependency_refused", `${manifestPath} is missing or is not valid JSON.`);
  const listed = SECTIONS.map((section) => manifest[section]?.[name]).find((range) => range !== undefined);
  const present = installedVersion(worktreePath, manifestPath, name);
  if (listed !== undefined && present !== null) {
    return refuse("dependency_already_installed", `${name} is already installed (version ${present}). Import it; no request is needed.`);
  }

  const grants = readGrants(stateDb, taskId);
  if (listed === undefined) {
    const lookalike = checkTyposquat(name);
    if (lookalike !== null) {
      return refuse("dependency_refused", `${name} looks like a misspelling of the well-known package ${lookalike.similarTo}. Use ${lookalike.similarTo} if that is what you mean.`);
    }
    if (new Set(grants.map((item) => item.name)).size >= MAX_GRANTS_PER_TASK && !grants.some((item) => item.name === name)) {
      return refuse("dependency_refused", `This task already added ${String(MAX_GRANTS_PER_TASK)} packages. Use those, Node's own modules, or call harness.flag_blocked.`);
    }
  }

  const head = await headFiles(worktreePath);
  if (head.has("yarn.lock")) return refuse("dependency_refused", "This project uses yarn, which EF cannot install. Use what is installed, or call harness.flag_blocked.");
  const packageManager = (parseManifest(head.get("package.json")?.toString("utf8") ?? "") as { packageManager?: string } | null)?.packageManager;
  const manager = head.has("package-lock.json") || packageManager?.startsWith("npm") ? "npm" : "pnpm";
  const section = request.dev === true ? "devDependencies" : "dependencies";
  const added: Grant | null = listed === undefined ? { name, range: wanted || "latest", section, manifest: manifestPath, reason: request.reason.trim().slice(0, 300) } : null;

  const startedAt = Date.now();
  host.emit([{ type: "build.install_started", payload: { manager, manifests: 1, phase: "task_request", taskId, package: name } }]);
  const finished = (ok: boolean, detail?: string): void =>
    host.emit([{ type: "build.install_completed", payload: { manager, ok, durationMs: Date.now() - startedAt, phase: "task_request", taskId, package: name, ...(detail === undefined ? {} : { detail }) } }]);
  try {
    // The manifests as committed plus what EF added for this task; a worker that owns package.json keeps its edits.
    const files = new Map(head);
    const owns = attempt.writeScope.some((scope) => scope.replace(/^\.\//, "") === manifestPath);
    const committed = owns ? undefined : head.get(manifestPath)?.toString("utf8");
    let staged = committed ?? before.toString("utf8");
    for (const item of [...grants.filter((entry) => entry.manifest === manifestPath), ...(added === null ? [] : [added])]) {
      staged = withDependency(staged, item);
    }
    files.set(manifestPath, Buffer.from(staged, "utf8"));
    const lockName = manager === "pnpm" ? "pnpm-lock.yaml" : "package-lock.json";
    files.set(lockName, Buffer.from(await resolveLock(host, manager, lockName, files), "utf8"));
    await attempt.git.installStagedPackages(worktreePath, manager, files);
    const version = installedVersion(worktreePath, manifestPath, name);
    if (version === null) throw new Error(`${name} was not in node_modules after the install`);
    if (added === null) {
      finished(true);
      return { ok: true, summary: `dependency_installed:${name}`, message: `Installed ${name}@${version}. Import it now; package.json is already updated, do not edit it.` };
    }
    const kept: Grant = { ...added, range: wanted || `^${version}` };
    fs.writeFileSync(file, withDependency(before.toString("utf8"), kept));
    const all = [...grants.filter((item) => item.name !== name || item.manifest !== manifestPath), kept];
    stateDb.setMeta(`dependency_grants:${taskId}`, JSON.stringify(all));
    noteForOwner(stateDb, taskId, all, host.now());
    finished(true);
    return { ok: true, summary: `dependency_installed:${name}`, message: `Installed ${name}@${version}. Import it now; package.json is already updated, do not edit it.` };
  } catch (error) {
    fs.writeFileSync(file, before);
    const detail = (error instanceof Error ? error.message : String(error)).slice(0, 800);
    finished(false, detail);
    return refuse("dependency_install_failed", `${name} could not be installed: ${detail}\npackage.json is unchanged. Check the name and version, or manage without it.`);
  }
}

/** The package.json nearest to everything the task may write, else the root one. */
function manifestFor(worktree: string, writeScope: readonly string[]): string {
  const nearest = writeScope.map((scope) => {
    const literal = scope.replaceAll("\\", "/").replace(/^\.\//, "").replace(/[*?{[].*$/, "");
    for (let dir = path.posix.dirname(`${literal}x`); dir !== "." && dir !== "/"; dir = path.posix.dirname(dir)) {
      if (!dir.split("/").includes("..") && fs.existsSync(path.join(worktree, dir, "package.json"))) return `${dir}/package.json`;
    }
    return "package.json";
  });
  return new Set(nearest).size === 1 ? nearest[0]! : "package.json";
}

function installedVersion(worktree: string, manifestPath: string, name: string): string | null {
  for (const dir of new Set([path.posix.dirname(manifestPath), "."])) {
    try {
      const found = JSON.parse(fs.readFileSync(path.join(worktree, dir, "node_modules", ...name.split("/"), "package.json"), "utf8")) as { version?: unknown };
      if (typeof found.version === "string") return found.version;
    } catch {
      // Not installed here.
    }
  }
  return null;
}

function parseManifest(text: string): Manifest | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Manifest) : null;
  } catch {
    return null;
  }
}

/** `text` with the package added, its list sorted as npm sorts it, and the file's own indentation kept. */
function withDependency(text: string, item: Grant): string {
  const manifest = parseManifest(text);
  if (manifest === null) throw new Error("package.json is not valid JSON");
  const list = { ...manifest[item.section], [item.name]: item.range };
  manifest[item.section] = Object.fromEntries(Object.entries(list).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return formatLike(text, manifest);
}

/** What an install reads, as committed: the package.json files, packed local packages, config and lockfile. */
async function headFiles(worktree: string): Promise<Map<string, Buffer>> {
  const listed = await execGit(["-C", worktree, "ls-tree", "-r", "-z", "--name-only", "HEAD"]);
  const files = new Map<string, Buffer>();
  for (const file of listed.stdout.split("\0")) {
    const base = path.posix.basename(file);
    const config = ["pnpm-lock.yaml", "package-lock.json", "yarn.lock", "pnpm-workspace.yaml", ".npmrc"].includes(file);
    if (file === "" || file.includes("node_modules/") || !(config || base === "package.json" || file.endsWith(".tgz"))) continue;
    const out = await execGit(["-C", worktree, "cat-file", "blob", `HEAD:${file}`]);
    if (out.status === 0) files.set(file, out.bytes);
  }
  return files;
}

async function resolveLock(host: DependencyHost, manager: "pnpm" | "npm", lockName: string, files: ReadonlyMap<string, Buffer>): Promise<string> {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "ef-grant-"));
  try {
    for (const [file, bytes] of files) {
      // The first setup's stand-in lockfile names nothing that could be installed.
      if (file === lockName && isCanonicalLockfile(bytes.toString("utf8"))) continue;
      const target = path.join(stage, ...file.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, bytes);
    }
    await host.lockfile(manager, stage, host.storeRoot).catch((error: unknown) => {
      const notice = keptOutTokenNotice(stage, error instanceof Error ? error.message : String(error));
      throw notice === null ? error : new Error(notice);
    });
    return fs.readFileSync(path.join(stage, lockName), "utf8");
  } finally {
    deleteOwnedFolder(stage, os.tmpdir());
  }
}

/** One line per task for the owner, however many packages it added. */
function noteForOwner(stateDb: ProjectStateDb, taskId: string, grants: readonly Grant[], now: number): void {
  const subject = `Packages added by ${taskId}: ${grants.map((item) => `${item.name}@${item.range}`).join(", ")}`.slice(0, 300);
  sqlRun(
    stateDb,
    `INSERT INTO inbox_items(id, kind, subject, owner_role, priority, status, payload, created_at)
     VALUES (?, 'fyi', ?, 'developer', 20, 'open', ?, ?)
     ON CONFLICT(id) DO UPDATE SET subject = excluded.subject, payload = excluded.payload`,
    [`inbox-deps-${taskId}`, subject, JSON.stringify({ taskId, packages: grants }), now],
  );
}

/**
 * The package.json files that differ between `base` and `head` only by packages EF added for these tasks. The scope
 * check lets exactly those through: any other change to them is still the worker's, and still out of scope.
 */
export async function grantedManifests(
  stateDb: ProjectStateDb,
  repo: string,
  base: string,
  head: string,
  taskIds: readonly string[],
): Promise<string[]> {
  const grants = taskIds.flatMap((taskId) => readGrants(stateDb, taskId));
  const allowed: string[] = [];
  for (const manifest of new Set(grants.map((item) => item.manifest))) {
    const at = async (ref: string): Promise<Manifest | null> => {
      const shown = await execGit(["-C", repo, "show", `${ref}:${manifest}`]);
      return shown.status === 0 ? parseManifest(shown.stdout) : null;
    };
    const before = await at(base);
    const after = await at(head);
    if (before === null || after === null) continue;
    for (const item of grants.filter((entry) => entry.manifest === manifest)) {
      const list = after[item.section];
      if (list?.[item.name] !== item.range || before[item.section]?.[item.name] !== undefined) continue;
      delete list[item.name];
      if (Object.keys(list).length === 0 && before[item.section] === undefined) delete after[item.section];
    }
    if (canonical(before) === canonical(after)) allowed.push(manifest);
  }
  return allowed;
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}
