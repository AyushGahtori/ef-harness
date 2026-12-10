import { execFile } from "node:child_process";

/** A git or other short helper command on the daemon loop is bounded: a hung process is killed after this. */
export const DEFAULT_EXEC_TIMEOUT_MS = 10_000;

/**
 * The same shape the sync call sites read from spawnSync: `status` is the exit code (null when there is none, a spawn
 * failure or a timeout), `stdout` is text ("" on failure). A timed-out command is a failure, so callers that check
 * `status === 0` already take their failure branch.
 */
export interface CommandResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface ExecOptions {
  readonly cwd?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxBuffer?: number | undefined;
  /** Test seam. Production uses node:child_process execFile. */
  readonly run?: ExecFileRunner | undefined;
}

type ExecError = (NodeJS.ErrnoException & { killed?: boolean; signal?: NodeJS.Signals | null }) | null;

export type ExecFileRunner = (
  file: string,
  args: readonly string[],
  options: { cwd?: string; encoding: "utf8"; timeout: number; maxBuffer: number; windowsHide: boolean },
  callback: (error: ExecError, stdout: string, stderr: string) => void,
) => void;

const defaultRunner: ExecFileRunner = (file, args, options, callback) => {
  execFile(file, [...args], options, (error, stdout, stderr) => {
    callback(error as ExecError, String(stdout), String(stderr));
  });
};

/** Runs one command without blocking the event loop. Never rejects: every failure comes back as a non-zero result. */
export function runCommandAsync(file: string, args: readonly string[], options: ExecOptions = {}): Promise<CommandResult> {
  const run = options.run ?? defaultRunner;
  return new Promise<CommandResult>((resolve) => {
    run(
      file,
      args,
      {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        encoding: "utf8",
        timeout: options.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
        maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ status: 0, stdout, stderr, timedOut: false });
          return;
        }
        // execFile kills a timed-out child and sets `killed`. A missing binary has a string code (ENOENT) and no status.
        const timedOut = error.killed === true;
        const status = typeof error.code === "number" ? error.code : null;
        resolve({ status: timedOut ? null : status, stdout: timedOut ? "" : stdout, stderr, timedOut });
      },
    );
  });
}
