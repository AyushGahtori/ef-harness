/**
 * `preview.start` with no command: run the project's own dev server, the way its developer would.
 *
 * The command and port come from `.ef/project.yaml` (else the package.json scripts). It runs in the developer's folder
 * once the build has been put there, and until then in a checkout of `harness/integration` that only Preview uses, so
 * "Run it" never changes the developer's folder. Packages are installed first when the folder has none, with install
 * scripts off. The whole process tree sits in a job that dies with the daemon.
 */
import { keptOutTokenNotice, packageManagerEnv } from "@ef-harness/sandbox";
import { deleteOwnedFolder } from "@ef-harness/db";
import { runCommandAsync } from "../bootstrap/exec-file-async.js";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { readProjectConfig } from "../execution/project-setup.js";
import { DEV_JOB_LIMITS, leaseLoopbackPort, lineForPort, outputTail, serverEnv, shellLine, wait, waitForServer } from "./dev-process.js";
import { PreviewJobSupervisor } from "./preview-job-supervisor.js";
import type { SupervisedProcess, WindowsJobSupervisor } from "./ports.js";

const INTEGRATION = "refs/heads/harness/integration";
const INSTALL_TIMEOUT_MS = 10 * 60_000;
const READY_TIMEOUT_MS = 3 * 60_000;

export interface DevTarget {
  /** The folder the server runs in. */
  readonly dir: string;
  readonly command: string;
  /** package.json scripts, to start the server on the port EF picks. */
  readonly scripts?: Readonly<Record<string, string>>;
  /** The port the project usually answers on; another is taken when it is busy. */
  readonly port: number;
  /** The install line to run first, or null when the packages are already there. */
  readonly install: string | null;
}

export interface DevServerSnapshot {
  readonly state: "idle" | "installing" | "starting" | "running" | "failed";
  readonly mode: "web";
  readonly port: number | null;
  readonly url: string | null;
  readonly origin: string | null;
  readonly path: string;
  readonly pill: string | null;
  readonly banner: string | null;
  readonly reason?: string;
  readonly worktreePath: string;
  readonly commitSha: string | null;
}

function git(dir: string, args: readonly string[]): { readonly ok: boolean; readonly out: string; readonly err: string } {
  const result = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true });
  return { ok: result.status === 0, out: (result.stdout ?? "").trim(), err: (result.stderr ?? "").trim() };
}

/**
 * The developer's folder when it already holds the latest build (or there is no build), else a private checkout of
 * `harness/integration`, moved to its tip.
 */
export async function previewDirOf(repoPath: string, dataDir: string): Promise<string> {
  const tip = await gitBeside(repoPath, ["rev-parse", "--verify", "-q", INTEGRATION]);
  if (!tip.ok || (await gitBeside(repoPath, ["merge-base", "--is-ancestor", tip.out, "HEAD"])).ok) return repoPath;
  const checkout = path.join(dataDir, "preview-checkout");
  if (fs.existsSync(path.join(checkout, ".git"))) {
    // This worktree belongs to Preview alone, so whatever an install left in it may be overwritten.
    const moved = await gitBeside(checkout, ["checkout", "--force", "--detach", tip.out]);
    if (!moved.ok) throw new Error(`Preview could not move to the latest build: ${moved.err}`);
    return checkout;
  }
  deleteOwnedFolder(checkout, dataDir);
  await gitBeside(repoPath, ["worktree", "prune"]);
  const added = await gitBeside(repoPath, ["worktree", "add", "--detach", checkout, tip.out]);
  if (!added.ok) throw new Error(`Preview could not check out the build: ${added.err}`);
  return checkout;
}

/** For the slow commands (a checkout of a large project): they run beside the event loop (S7). */
async function gitBeside(dir: string, args: readonly string[]): Promise<{ readonly ok: boolean; readonly out: string; readonly err: string }> {
  const result = await runCommandAsync("git", ["-C", dir, ...args], { timeoutMs: 600_000 });
  return { ok: result.status === 0, out: result.stdout.trim(), err: result.stderr.trim() };
}

interface PackageJson {
  readonly scripts?: Record<string, string>;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}

function packageOf(dir: string): PackageJson | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as PackageJson;
  } catch {
    return null;
  }
}

/** What to run for this project, or null when it has nothing Preview can start. */
export async function devTargetOf(repoPath: string, dataDir: string): Promise<DevTarget | null> {
  const dir = await previewDirOf(repoPath, dataDir);
  const config = readProjectConfig(dir);
  const pkg = packageOf(dir);
  const manager = config?.packageManager ?? (fs.existsSync(path.join(dir, "package-lock.json")) ? "npm" : "pnpm");
  const script = (name: string): string | undefined => (pkg?.scripts?.[name] ? `${manager} run ${name}` : undefined);
  const command = config?.dev ?? script("dev") ?? config?.start ?? script("start");
  if (command === undefined) return null;
  const hasPackages = Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies }).length > 0;
  const missing = hasPackages && !fs.existsSync(path.join(dir, "node_modules"));
  return {
    dir,
    command,
    scripts: pkg?.scripts ?? {},
    port: config?.port ?? 3000,
    install: missing ? `${config?.install ?? `${manager} install`} --ignore-scripts` : null,
  };
}

export class ProjectDevServer {
  private jobs: WindowsJobSupervisor | null = null;
  private job: SupervisedProcess | null = null;
  private starting: Promise<DevServerSnapshot> | null = null;
  private state: DevServerSnapshot["state"] = "idle";
  private port: number | null = null;
  private origin: string | null = null;
  private route = "/";
  private reason: string | null = null;
  private quit = false;
  private release: (() => void) | null = null;

  constructor(
    private target: DevTarget,
    private readonly stateDir: string,
    private readonly onChange: (snapshot: DevServerSnapshot) => void = () => undefined,
    private readonly readyTimeoutMs = READY_TIMEOUT_MS,
  ) {}

  /** Whether this server can serve `target`: the same command in the same folder. */
  serves(target: DevTarget): boolean {
    return !this.quit && target.dir === this.target.dir && target.command === this.target.command;
  }

  snapshot(): DevServerSnapshot {
    const sha = git(this.target.dir, ["rev-parse", "HEAD"]);
    return {
      state: this.state,
      mode: "web",
      port: this.port,
      url: this.origin === null ? null : `${this.origin}${this.route}`,
      origin: this.origin,
      path: this.route,
      pill: this.state === "installing" ? "Installing packages" : this.state === "starting" ? "Starting" : null,
      banner: this.reason,
      ...(this.reason === null ? {} : { reason: this.reason }),
      worktreePath: this.target.dir,
      commitSha: sha.ok ? sha.out : null,
    };
  }

  /** Starts the server, or returns the one already running. Two calls at once share one start. */
  openPreview(input?: { readonly reason?: "tab" | "pop-out"; readonly path?: string }): Promise<DevServerSnapshot> {
    const route = input?.path;
    if (route !== undefined && route.startsWith("/") && !route.startsWith("//") && !route.includes("\\")) this.route = route;
    if (this.starting) return this.starting;
    if (this.state === "running" && this.job && !this.job.poll()) return Promise.resolve(this.snapshot());
    this.starting = this.start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  async quitHarness(): Promise<void> {
    this.quit = true;
    const jobs = this.jobs as PreviewJobSupervisor | null;
    this.jobs = null;
    this.job = null;
    this.release?.();
    this.state = "idle";
    this.origin = null;
    this.port = null;
    await jobs?.close();
  }

  private async start(): Promise<DevServerSnapshot> {
    this.reason = null;
    this.origin = null;
    try {
      if (this.job) await this.jobs?.terminate(this.job.jobId);
      if (this.target.install !== null) await this.install(this.target.install);
      this.release?.();
      const lease = await leaseLoopbackPort(this.target.port);
      this.release = lease.release;
      this.port = lease.port;
      this.set("starting");
      this.job = await this.spawn(lineForPort(this.target.command, this.target.scripts ?? {}, this.port), serverEnv(this.port));
      this.origin = await waitForServer(this.job, this.port, this.target.command, this.readyTimeoutMs);
      this.port = Number(new URL(this.origin).port);
      this.set("running");
    } catch (error) {
      if (this.job) await this.jobs?.terminate(this.job.jobId);
      this.job = null;
      this.release?.();
      this.origin = null;
      this.reason = error instanceof Error ? error.message : String(error);
      this.set("failed");
    }
    return this.snapshot();
  }

  private set(state: DevServerSnapshot["state"]): void {
    this.state = state;
    this.onChange(this.snapshot());
  }

  private spawn(line: string, env: Readonly<Record<string, string>>): Promise<SupervisedProcess> {
    if (this.quit) throw new Error("Preview was closed");
    if (!this.jobs) {
      fs.mkdirSync(this.stateDir, { recursive: true });
      this.jobs = new PreviewJobSupervisor(path.join(this.stateDir, "dev-server-jobs.sqlite"), DEV_JOB_LIMITS);
    }
    return this.jobs.spawn({ ...shellLine(line), cwd: this.target.dir, env });
  }

  private async install(line: string): Promise<void> {
    this.set("installing");
    const job = await this.spawn(line, packageManagerEnv({ CI: "1", FORCE_COLOR: "0" }));
    const done = await Promise.race([job.exited, wait(INSTALL_TIMEOUT_MS).then(() => null)]);
    const output = outputTail(job);
    await this.jobs?.terminate(job.jobId);
    if (done === null) throw new Error("Installing the packages took more than 10 minutes and was stopped.");
    if (done.code !== 0) throw new Error(keptOutTokenNotice(this.target.dir, output) ?? `The packages could not be installed (\`${line}\`):\n${output}`);
    this.target = { ...this.target, install: null };
  }
}
