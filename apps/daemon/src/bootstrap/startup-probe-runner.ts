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
  return runOrFallBack<T>(job, () => answerOf(spawnWorker(options.workerFile, job), options.timeoutMs));
}

/** A worker started before its job is known. It loads its code and then waits; it does nothing until `run`. */
export interface PrestartedWorker {
  /** Sends the one job, with the same result, timeout and fallback as runStartupProbeJob. */
  run<T>(job: StartupProbeJob, options?: { readonly timeoutMs?: number }): Promise<T>;
  /** Stops the worker when no job will be sent. Safe to call again, and after `run`. */
  dispose(): void;
}

export function prestartStartupWorker(options: { readonly workerFile?: string } = {}): PrestartedWorker {
  let spawned: SpawnedWorker | undefined;
  try {
    spawned = spawnWorker(options.workerFile, null);
  } catch {
    // A worker that cannot start: `run` does the job on this thread.
  }
  return {
    run<T>(job: StartupProbeJob, runOptions: { readonly timeoutMs?: number } = {}): Promise<T> {
      return runOrFallBack<T>(job, () => {
        if (!spawned) return Promise.reject(new Error("startup probe worker did not start"));
        spawned.worker.postMessage(job);
        return answerOf(spawned, runOptions.timeoutMs);
      });
    },
    dispose(): void {
      void spawned?.worker.terminate();
    },
  };
}

class StartupProbeJobError extends Error {}

async function runOrFallBack<T>(job: StartupProbeJob, inWorker: () => Promise<unknown>): Promise<T> {
  try {
    return (await inWorker()) as T;
  } catch (error) {
    if (error instanceof StartupProbeJobError) throw error;
    return (await runStartupProbeJobInline(job)) as T;
  }
}

type WorkerReply = { ok: boolean; value?: unknown; message?: string };
interface SpawnedWorker {
  readonly worker: Worker;
  readonly reply: Promise<WorkerReply>;
}

/** Listens from the start, so a worker that fails while it waits for its job is still seen. */
function spawnWorker(workerFile: string = DEFAULT_WORKER_FILE, job: StartupProbeJob | null): SpawnedWorker {
  const worker = new Worker(workerFile, { workerData: job });
  const reply = new Promise<WorkerReply>((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`startup probe worker exited ${code}`)));
  });
  // A disposed or failed worker whose job is never sent is not an unhandled rejection.
  reply.catch(() => undefined);
  return { worker, reply };
}

async function answerOf({ worker, reply }: SpawnedWorker, timeoutMs: number = WORKER_TIMEOUT_MS): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const message = await Promise.race([
      reply,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("startup probe worker timed out")), timeoutMs);
      }),
    ]);
    if (!message.ok) throw new StartupProbeJobError(message.message ?? "probe failed");
    return message.value;
  } finally {
    clearTimeout(timer);
    void worker.terminate();
  }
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
