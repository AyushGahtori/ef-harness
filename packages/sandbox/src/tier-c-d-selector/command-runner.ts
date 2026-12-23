import { spawn } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";

export interface CommandOutput {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly notFound: boolean;
}

export interface CommandRunOptions {
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly cwd?: string;
  /** The child's whole environment. Defaults to this process's own. */
  readonly env?: NodeJS.ProcessEnv;
  /** Run through the platform shell. Windows .cmd and .bat files need this to start. */
  readonly shell?: boolean;
  /** Stdout and stderr are each cut at this many characters. Defaults to 256 KiB. */
  readonly maxOutputChars?: number;
}

export interface CommandRunner {
  run(command: string, args: readonly string[], options: CommandRunOptions): Promise<CommandOutput>;
}

/** The process operations the runner depends on. Tests inject a fake; production uses Node and the OS tree kill. */
export interface ProcessPort {
  spawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess;
  /** Stops the child and every process it started. Resolves once the OS has been asked to stop them. */
  killTree(child: ChildProcess): Promise<void>;
}

const OUTPUT_CAP = 256 * 1024;

function appendCapped(current: string, chunk: string, limit: number): string {
  if (current.length >= limit) return current;
  return (current + chunk).slice(0, limit);
}

function isEnoent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

/**
 * Stops a child and its descendants. On Windows, `taskkill /T` walks the process tree, so a `ping` started by a
 * `.cmd` shell dies with it. On POSIX the child was started as a process-group leader, so the whole group is signalled.
 */
export function killProcessTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) {
    child.kill();
    return Promise.resolve();
  }
  if (process.platform === "win32") {
    return new Promise((resolve) => {
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      const done = (): void => {
        child.kill();
        resolve();
      };
      killer.on("error", done);
      killer.on("close", done);
    });
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
  return Promise.resolve();
}

const nodeProcessPort: ProcessPort = {
  spawn: (command, args, options) => spawn(command, [...args], options),
  killTree: killProcessTree,
};

export function spawnCommand(
  command: string,
  args: readonly string[],
  options: CommandRunOptions,
  port: ProcessPort = nodeProcessPort,
): Promise<CommandOutput> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: CommandOutput): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const limit = options.maxOutputChars ?? OUTPUT_CAP;
    const child: ChildProcess = port.spawn(command, args, {
      cwd: options.cwd,
      ...(options.env ? { env: options.env } : {}),
      shell: options.shell === true,
      windowsHide: true,
      // Own process group on POSIX so a timeout can signal every descendant.
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout = appendCapped(stdout, chunk, limit);
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr = appendCapped(stderr, chunk, limit);
    });
    // Set once the tree kill starts. The shell's own close can arrive before the kill resolves, so close waits on it.
    let treeStop: Promise<void> | null = null;
    const stopTree = (): void => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", stopTree);
      if (treeStop !== null) return;
      treeStop = port.killTree(child).then(() => finish({ code: null, stdout, stderr, timedOut: true, notFound: false }));
    };
    const timer = setTimeout(stopTree, options.timeoutMs);
    options.signal?.addEventListener("abort", stopTree, { once: true });
    child.on("error", (error) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", stopTree);
      finish({
        code: 1,
        stdout,
        stderr: appendCapped(stderr, error.message, limit),
        timedOut: false,
        notFound: isEnoent(error),
      });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", stopTree);
      // A tree stop already in progress reports the timeout when its kill resolves.
      if (treeStop !== null) return;
      finish({ code, stdout, stderr, timedOut: false, notFound: false });
    });
  });
}

export function createProcessRunner(): CommandRunner {
  return { run: spawnCommand };
}
