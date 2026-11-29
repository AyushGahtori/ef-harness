import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Follows the branch this checkout is already on. A push to that branch
 * shows Update. The page cannot choose a different branch or command.
 */
const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

export type UpdatePhase =
  | "checking"
  | "current"
  | "behind"
  | "offline"
  | "unsupported"
  | "updating"
  | "restarting"
  | "error";

export interface UpdateStatus {
  readonly phase: UpdatePhase;
  readonly branch: string;
  readonly behind: number;
  readonly message: string;
}

export interface CommandResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CommandRunOptions {
  readonly shell?: boolean;
  readonly timeoutMs?: number;
}

export interface CommandRunner {
  run(command: string, args: readonly string[], options?: CommandRunOptions): Promise<CommandResult>;
}

export interface UpdateCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly shell: boolean;
  readonly timeoutMs: number;
  readonly progress: string;
  readonly failure: string;
}

export function isUpdateBranchName(branch: string): boolean {
  return (
    branch !== "HEAD" &&
    !branch.includes("..") &&
    !branch.includes("//") &&
    !branch.includes("@{") &&
    !branch.endsWith("/") &&
    !branch.endsWith(".") &&
    BRANCH_NAME.test(branch)
  );
}

export function updateCommands(): readonly UpdateCommand[] {
  const shell = process.platform === "win32";
  return [
    {
      command: "pnpm",
      args: ["install", "--frozen-lockfile"],
      shell,
      timeoutMs: 5 * 60_000,
      progress: "Installing dependencies...",
      failure: "Update downloaded, but install failed.",
    },
    {
      command: "pnpm",
      args: ["build"],
      shell,
      timeoutMs: 15 * 60_000,
      progress: "Building...",
      failure: "Update downloaded, but the build failed.",
    },
  ];
}

export function spawnCommandRunner(cwd: string): CommandRunner {
  return {
    run(command, args, options) {
      return runProcess(cwd, command, args, options);
    },
  };
}

export class BranchUpdateService {
  private tail: Promise<void> = Promise.resolve();
  private pendingBuild = false;
  private restarting = false;
  private lastBranch = "";

  constructor(private readonly runner: CommandRunner) {}

  check(): Promise<UpdateStatus> {
    return this.enqueue(() => this.inspect());
  }

  apply(onProgress: (status: UpdateStatus) => void = () => undefined): Promise<UpdateStatus> {
    return this.enqueue(() => this.install(onProgress));
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task, task);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async inspect(): Promise<UpdateStatus> {
    try {
      if (this.restarting) {
        return { phase: "restarting", branch: this.lastBranch, behind: 0, message: "Restarting..." };
      }
      const compared = await this.compare();
      if (compared.phase === "current" && this.pendingBuild) {
        return {
          phase: "behind",
          branch: compared.branch,
          behind: 0,
          message: "Finish building the downloaded update.",
        };
      }
      return compared;
    } catch {
      return { phase: "error", branch: this.lastBranch, behind: 0, message: "Could not check for an update." };
    }
  }

  private async compare(): Promise<UpdateStatus> {
    const parsed = await this.runner.run("git", ["rev-parse", "--abbrev-ref", "HEAD"], { timeoutMs: 15_000 });
    const branch = parsed.stdout.trim();
    if (parsed.code !== 0 || !isUpdateBranchName(branch)) {
      return { phase: "unsupported", branch: "", behind: 0, message: "" };
    }
    this.lastBranch = branch;
    const fetched = await this.runner.run("git", ["fetch", "--no-tags", "origin", branch], { timeoutMs: 120_000 });
    if (fetched.code !== 0) {
      if (looksOffline(fetched)) return { phase: "offline", branch, behind: 0, message: "" };
      return { phase: "error", branch, behind: 0, message: "Could not reach the update branch." };
    }
    const revision = `origin/${branch}`;
    const counted = await this.runner.run("git", ["rev-list", "--count", `HEAD..${revision}`], { timeoutMs: 30_000 });
    if (counted.code !== 0) {
      return { phase: "error", branch, behind: 0, message: "Could not compare this checkout with the branch." };
    }
    const behind = Number.parseInt(counted.stdout.trim(), 10);
    if (!Number.isFinite(behind) || behind < 0) {
      return { phase: "error", branch, behind: 0, message: "Could not compare this checkout with the branch." };
    }
    if (behind === 0) return { phase: "current", branch, behind: 0, message: "" };
    const commits = behind === 1 ? "1 commit behind" : `${String(behind)} commits behind`;
    return { phase: "behind", branch, behind, message: `${commits} origin/${branch}` };
  }

  private async install(onProgress: (status: UpdateStatus) => void): Promise<UpdateStatus> {
    try {
      if (this.restarting) {
        return { phase: "restarting", branch: this.lastBranch, behind: 0, message: "Restarting..." };
      }
      onProgress({ phase: "updating", branch: this.lastBranch, behind: 0, message: "Updating..." });
      const status = await this.inspect();
      if (status.phase !== "behind") return status;
      const branch = status.branch;
      onProgress({ phase: "updating", branch, behind: status.behind, message: "Downloading the branch..." });
      const merged = await this.runner.run("git", ["merge", "--ff-only", `origin/${branch}`], { timeoutMs: 60_000 });
      if (merged.code !== 0) {
        return {
          phase: "error",
          branch,
          behind: status.behind,
          message: "Update stopped. This checkout could not fast-forward.",
        };
      }
      this.pendingBuild = true;
      for (const step of updateCommands()) {
        onProgress({ phase: "updating", branch, behind: status.behind, message: step.progress });
        const built = await this.runner.run(step.command, step.args, { shell: step.shell, timeoutMs: step.timeoutMs });
        if (built.code !== 0) return { phase: "error", branch, behind: status.behind, message: step.failure };
      }
      this.pendingBuild = false;
      this.restarting = true;
      return { phase: "restarting", branch, behind: 0, message: "Restarting..." };
    } catch {
      return { phase: "error", branch: this.lastBranch, behind: 0, message: "Update failed." };
    }
  }
}

export interface BranchUpdateWatch {
  readonly ready: Promise<void>;
  check(): Promise<void>;
  apply(): Promise<void>;
  stop(): void;
}

export function startBranchUpdateWatch(options: {
  readonly repoRoot: string;
  readonly send: (status: UpdateStatus) => void;
  readonly relaunch: () => void;
  readonly parkDaemon?: () => Promise<void>;
  readonly runner?: CommandRunner;
  readonly intervalMs?: number;
  readonly schedule?: (ms: number, fn: () => void) => { cancel(): void };
}): BranchUpdateWatch {
  if (!options.runner && !hasGitCheckout(options.repoRoot)) {
    return {
      ready: Promise.resolve(),
      check: () => Promise.resolve(),
      apply: () => Promise.resolve(),
      stop: () => undefined,
    };
  }
  const service = new BranchUpdateService(options.runner ?? spawnCommandRunner(options.repoRoot));
  const intervalMs = options.intervalMs ?? 60_000;
  const schedule = options.schedule ?? defaultSchedule;
  let stopped = false;
  const check = async (): Promise<void> => {
    if (stopped) return;
    const status = await service.check();
    if (!stopped) options.send(status);
  };
  const apply = async (): Promise<void> => {
    if (stopped) return;
    const status = await service.apply((progress) => {
      if (!stopped) options.send(progress);
    });
    if (stopped) return;
    options.send(status);
    if (status.phase !== "restarting") return;
    try {
      await options.parkDaemon?.();
    } catch {
      // The next launch starts harnessd again.
    }
    if (!stopped) options.relaunch();
  };
  const ready = check().catch(() => {
    options.send({ phase: "error", branch: "", behind: 0, message: "Could not check for an update." });
  });
  const timer = schedule(intervalMs, () => {
    void check();
  });
  return {
    ready,
    check,
    apply,
    stop() {
      stopped = true;
      timer.cancel();
    },
  };
}

export function bindBranchUpdates(options: {
  readonly repoRoot: string | undefined;
  readonly ipcMain: { on(channel: string, listener: () => void): void } | undefined;
  readonly parkDaemon: () => Promise<void>;
  readonly send: (status: UpdateStatus) => void;
  readonly relaunch: () => void;
}): void {
  if (!options.repoRoot || !options.ipcMain) return;
  const watch = startBranchUpdateWatch({
    repoRoot: options.repoRoot,
    send: options.send,
    relaunch: options.relaunch,
    parkDaemon: options.parkDaemon,
  });
  options.ipcMain.on("ef-update-apply", () => {
    void watch.apply();
  });
}

function hasGitCheckout(repoRoot: string): boolean {
  return fs.existsSync(path.join(repoRoot, ".git"));
}

function defaultSchedule(ms: number, fn: () => void): { cancel(): void } {
  const timer = setInterval(() => {
    fn();
  }, ms);
  return {
    cancel() {
      clearInterval(timer);
    },
  };
}

function looksOffline(result: CommandResult): boolean {
  const text = `${result.stderr}\n${result.stdout}`.toLowerCase();
  return (
    text.includes("could not resolve") ||
    text.includes("failed to connect") ||
    text.includes("connection timed out") ||
    text.includes("operation timed out") ||
    text.includes("network is unreachable") ||
    text.includes("temporary failure") ||
    text.includes("unable to access") ||
    text.includes("the remote end hung up") ||
    text.includes("couldn't connect") ||
    text.includes("no such host")
  );
}

function runProcess(
  cwd: string,
  command: string,
  args: readonly string[],
  options: CommandRunOptions | undefined,
): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      shell: options?.shell === true,
      windowsHide: true,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GCM_INTERACTIVE: "Never",
      },
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: CommandResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    if (options?.timeoutMs !== undefined) {
      timer = setTimeout(() => {
        child.kill();
        finish({ code: 1, stdout, stderr: `${stderr}\ntimed out` });
      }, options.timeoutMs);
    }
    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (stdout.length < 16_000) stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      if (stderr.length < 16_000) stderr += String(chunk);
    });
    child.on("error", (error) => {
      finish({ code: 1, stdout, stderr: `${stderr}\n${error.message}` });
    });
    child.on("close", (code) => {
      finish({ code, stdout, stderr });
    });
  });
}
