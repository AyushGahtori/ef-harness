import { spawn, spawnSync } from "node:child_process";
import { opencode } from "@ef-harness/runtime-adapters";

/**
 * Windows-safe invocation for the OpenCode CLI.
 *
 * `opencode.cmd` is a batch shim, so a direct `spawn` without a shell fails with ENOENT, and the
 * ACP transport needs the `acp` subcommand after the same resolution. Both helpers are shared by
 * the build coordinator and the live smoke probe so a real session is not silently impossible.
 */
export function resolveCommandInvocation(
  binaryPath: string,
  args: readonly string[],
): { readonly command: string; readonly args: readonly string[] } {
  if (process.platform === "win32" && isBatchScript(binaryPath)) {
    const comspec = process.env.ComSpec && process.env.ComSpec.trim().length > 0 ? process.env.ComSpec : "cmd.exe";
    return {
      command: comspec,
      args: ["/d", "/s", "/c", binaryPath, ...args],
    };
  }
  if (isNodeScript(binaryPath)) {
    return {
      command: process.execPath,
      args: [binaryPath, ...args],
    };
  }
  return {
    command: binaryPath,
    args: [...args],
  };
}

export function createWindowsCompatibleCommandRunner(): opencode.CommandRunner {
  return {
    run(binaryPath: string, args: readonly string[]) {
      const invoked = resolveCommandInvocation(binaryPath, args);
      const result = spawnSync(invoked.command, invoked.args, {
        encoding: "utf8",
        windowsHide: true,
        timeout: 15_000,
        shell: false,
      });
      return {
        status: result.status,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
      };
    },
  };
}

export function createWindowsCompatibleAcpSpawner(): (request: opencode.AcpSpawnRequest) => opencode.AcpConnection {
  return (request: opencode.AcpSpawnRequest): opencode.AcpConnection => {
    const invoked = resolveCommandInvocation(request.binaryPath, ["acp"]);
    const child = spawn(invoked.command, invoked.args, {
      cwd: request.cwd,
      env: request.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: false,
    });
    return new opencode.AcpConnection(child);
  };
}

function isBatchScript(binaryPath: string): boolean {
  const lower = binaryPath.toLowerCase();
  return lower.endsWith(".cmd") || lower.endsWith(".bat");
}

function isNodeScript(binaryPath: string): boolean {
  const lower = binaryPath.toLowerCase();
  return lower.endsWith(".mjs") || lower.endsWith(".cjs") || lower.endsWith(".js");
}
