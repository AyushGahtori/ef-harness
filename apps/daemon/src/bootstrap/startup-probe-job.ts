import { spawnSync } from "node:child_process";
import { runDailyRollingBackup, type DailyRollingBackupOptions } from "@ef-harness/db";
import { hostTierAvailabilityProbe } from "@ef-harness/sandbox";
import { prepareM1Database } from "./databases.js";
import { prepareDatabases } from "./prepare-databases.js";
import { resolveCommandInvocation } from "../execution/opencode-windows.js";

/**
 * The synchronous work of the startup probes and of the slow database jobs (S2 step 4), separated so it can run on a
 * worker thread. A `spawnSync` on a worker
 * does not block the daemon's event loop, so clients' RPCs are answered while the probes run.
 */
export type StartupProbeJob =
  | { readonly job: "opencode"; readonly binaryPath: string; readonly argLists: readonly (readonly string[])[] }
  | { readonly job: "sandbox" }
  | { readonly job: "heal-m1"; readonly databasePath: string }
  | { readonly job: "prepare-databases"; readonly globalPath: string; readonly statePath: string; readonly appVersion: string }
  | { readonly job: "daily-backup"; readonly options: Omit<DailyRollingBackupOptions, "conn" | "diskSpace"> };

/** What the m1 check found, with the log lines it wrote (a worker cannot write the daemon's log). */
export interface HealedM1 {
  readonly degraded: string | null;
  readonly logs: readonly { readonly level: "warn" | "error"; readonly message: string; readonly fields: Record<string, unknown> }[];
}

/** The same shape the synchronous OpenCode command runner returned. */
export interface SpawnedCommand {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs one job on the calling thread: the same calls the probes made before, with the same options. */
export async function runStartupProbeJobInline(job: StartupProbeJob): Promise<unknown> {
  if (job.job === "sandbox") return hostTierAvailabilityProbe()();
  if (job.job === "daily-backup") return runDailyRollingBackup(job.options);
  if (job.job === "prepare-databases") return prepareDatabases(job.globalPath, job.statePath, job.appVersion);
  if (job.job === "heal-m1") {
    const logs: HealedM1["logs"][number][] = [];
    const { degraded } = prepareM1Database(job.databasePath, (level, message, fields) => logs.push({ level, message, fields: fields ?? {} }));
    return { degraded, logs } satisfies HealedM1;
  }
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
