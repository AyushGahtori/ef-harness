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
): ReturnType<typeof opencode.commandForBinary> {
  return opencode.commandForBinary(binaryPath, args);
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
        windowsVerbatimArguments: invoked.windowsVerbatimArguments,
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
      windowsVerbatimArguments: invoked.windowsVerbatimArguments,
    });
    return new opencode.AcpConnection(child);
  };
}
