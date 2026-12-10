import { runCommandAsync, type ExecOptions } from "./exec-file-async.js";

/** The daemon's live attempt diff is bounded at 20 s, as it was when this ran synchronously. */
export const ATTEMPT_DIFF_TIMEOUT_MS = 20_000;

/**
 * The diff between an attempt's base commit and its candidate sha, read from the project repository without blocking the
 * event loop. Returns null when git fails or times out, which is the same shape the caller already handled.
 */
export async function readAttemptDiff(
  workspaceDir: string,
  base: string,
  sha: string,
  options: ExecOptions = {},
): Promise<string | null> {
  const out = await runCommandAsync("git", ["-C", workspaceDir, "diff", `${base}..${sha}`], {
    timeoutMs: ATTEMPT_DIFF_TIMEOUT_MS,
    ...options,
  });
  return out.status === 0 ? out.stdout : null;
}
