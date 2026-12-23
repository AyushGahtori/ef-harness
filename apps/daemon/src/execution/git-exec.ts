/**
 * Git without stalling the backend (S7): the same answers `spawnSync` gave, but the event loop keeps running while git
 * works, so status calls are still answered during a build.
 */
import { spawn } from "node:child_process";

export interface GitExecOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly input?: string;
  /** Kills git after this long. Without it a hung git (a prompt, a hook, a held lock) would stall the build forever. */
  readonly timeoutMs?: number;
}

export const GIT_TIMEOUT_MS = 5 * 60_000;
/** How long the output pipes may stay open after git has exited. */
const PIPE_GRACE_MS = 5_000;

export interface GitExecResult {
  /** Null when git could not start or was killed. */
  readonly status: number | null;
  readonly stdout: string;
  /** The same output as raw bytes, for files that are not text. */
  readonly bytes: Buffer;
  readonly stderr: string;
}

/** Never rejects: a git that cannot run is a result with no status. */
export function execGit(args: readonly string[], options: GitExecOptions = {}): Promise<GitExecResult> {
  return new Promise((resolve) => {
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const done = (status: number | null, failure = ""): void => {
      const bytes = Buffer.concat(out);
      resolve({ status, stdout: bytes.toString("utf8"), bytes, stderr: Buffer.concat(err).toString("utf8") || failure });
    };
    try {
      const child = spawn("git", [...args], {
        windowsHide: true,
        stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        ...(options.env === undefined ? {} : { env: options.env }),
        timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
      });
      child.stdout?.on("data", (chunk: Buffer) => out.push(chunk));
      child.stderr?.on("data", (chunk: Buffer) => err.push(chunk));
      child.on("error", (error) => done(null, error.message));
      let grace: NodeJS.Timeout | undefined;
      child.on("close", (code) => {
        clearTimeout(grace);
        done(code);
      });
      // A helper git started (or git itself behind its Windows launcher) can inherit the pipes and keep "close" away.
      child.on("exit", (code) => {
        grace = setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          done(code, "git exited but left its output open");
        }, PIPE_GRACE_MS);
      });
      if (options.input !== undefined) {
        // Git may exit before reading everything; its status says so.
        child.stdin?.on("error", () => undefined);
        child.stdin?.end(options.input);
      }
    } catch (error) {
      done(null, error instanceof Error ? error.message : String(error));
    }
  });
}
