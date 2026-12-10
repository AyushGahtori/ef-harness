import { spawnSync } from "node:child_process";
import { hostTierAvailabilityProbe } from "@ef-harness/sandbox";
import { resolveCommandInvocation } from "../execution/opencode-windows.js";

/**
 * The synchronous work of the startup probes, separated so it can run on a worker thread. A `spawnSync` on a worker
 * does not block the daemon's event loop, so clients' RPCs are answered while the probes run.
 */
export type StartupProbeJob =
  | { readonly job: "opencode"; readonly binaryPath: string; readonly argLists: readonly (readonly string[])[] }
  | { readonly job: "sandbox" };

/** The same shape the synchronous OpenCode command runner returned. */
export interface SpawnedCommand {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs one job on the calling thread: the same calls the probes made before, with the same options. */
export async function runStartupProbeJobInline(job: StartupProbeJob): Promise<unknown> {
  if (job.job === "sandbox") return hostTierAvailabilityProbe()();
  return job.argLists.map((args): SpawnedCommand => runOpenCodeCommand(job.binaryPath, args));
}

function runOpenCodeCommand(binaryPath: string, args: readonly string[]): SpawnedCommand {
  const invoked = resolveCommandInvocation(binaryPath, args);
  const result = spawnSync(invoked.command, invoked.args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 15_000,
    shell: false,
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}
