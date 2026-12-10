import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { opencode } from "@ef-harness/runtime-adapters";
import { hostTierAvailabilityProbe } from "@ef-harness/sandbox";
import { createWindowsCompatibleCommandRunner } from "../execution/opencode-windows.js";
import {
  runStartupProbeJobInline,
  type SpawnedCommand,
  type StartupProbeJob,
} from "./startup-probe-job.js";

const DEFAULT_WORKER_FILE = fileURLToPath(new URL("./startup-probe-worker.js", import.meta.url));
const WORKER_TIMEOUT_MS = 120_000;

/** The argument lists the OpenCode probe runs, in order: the version, then the ACP check. */
export const OPENCODE_PROBE_ARG_LISTS: readonly (readonly string[])[] = [["--version"], ["acp", "--help"]];

/**
 * Runs one startup probe job on a worker thread, so its synchronous spawns do not freeze the event loop. A job that
 * throws rejects. A worker that cannot start or dies falls back to running the same job on this thread, so the
 * result is the same as the synchronous probe it replaces.
 */
export async function runStartupProbeJob<T>(
  job: StartupProbeJob,
  options: { readonly workerFile?: string; readonly timeoutMs?: number } = {},
): Promise<T> {
  try {
    return (await runInWorker(job, options.workerFile ?? DEFAULT_WORKER_FILE, options.timeoutMs ?? WORKER_TIMEOUT_MS)) as T;
  } catch (error) {
    if (error instanceof StartupProbeJobError) throw error;
    return (await runStartupProbeJobInline(job)) as T;
  }
}

class StartupProbeJobError extends Error {}

function runInWorker(job: StartupProbeJob, workerFile: string, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerFile, { workerData: job });
    let settled = false;
    const finish = (run: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      run();
    };
    const timer = setTimeout(() => finish(() => reject(new Error("startup probe worker timed out"))), timeoutMs);
    worker.once("message", (message: { ok: boolean; value?: unknown; message?: string }) =>
      finish(() => (message.ok ? resolve(message.value) : reject(new StartupProbeJobError(message.message ?? "probe failed")))),
    );
    worker.once("error", (error) => finish(() => reject(error)));
    worker.once("exit", (code) => finish(() => reject(new Error(`startup probe worker exited ${code}`))));
  });
}

/** The OpenCode command runner for the startup probe: the fixed commands run on a worker, and the probe reads them. */
export async function startupOpenCodeCommandRunner(binaryPath: string): Promise<opencode.CommandRunner> {
  const outputs = await runStartupProbeJob<SpawnedCommand[]>({
    job: "opencode",
    binaryPath,
    argLists: OPENCODE_PROBE_ARG_LISTS,
  });
  const byArgs = new Map(OPENCODE_PROBE_ARG_LISTS.map((args, index) => [JSON.stringify(args), outputs[index]]));
  const fallback = createWindowsCompatibleCommandRunner();
  return {
    run(binary: string, args: readonly string[]) {
      const hit = binary === binaryPath ? byArgs.get(JSON.stringify(args)) : undefined;
      return hit ?? fallback.run(binary, args);
    },
  };
}

/** The sandbox tier probe for the startup detection: the same probe, run on a worker. */
export function startupSandboxProbe(): ReturnType<typeof hostTierAvailabilityProbe> {
  return () => runStartupProbeJob<Awaited<ReturnType<ReturnType<typeof hostTierAvailabilityProbe>>>>({ job: "sandbox" });
}
