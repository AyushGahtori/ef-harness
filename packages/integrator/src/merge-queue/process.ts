import { spawn } from "node:child_process";

/** A merge must not wait for ever on one command. */
const COMMAND_LIMIT_MS = 30 * 60_000;

export function spawnCaptured(
  command: string,
  args: readonly string[],
  cwd: string,
): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      cwd,
      windowsHide: true,
      shell: false,
      timeout: COMMAND_LIMIT_MS,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    // A helper it started can inherit the pipes and keep "close" away long after it ended.
    child.on("exit", () => setTimeout(() => (child.stdout.destroy(), child.stderr.destroy()), 5_000).unref());
    child.on("close", (status) => {
      resolve({ status: status ?? 1, stdout, stderr });
    });
  });
}
