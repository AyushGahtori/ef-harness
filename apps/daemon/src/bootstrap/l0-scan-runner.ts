import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import type { l0Scan } from "@ef-harness/brownfield";

/** The walk stops at this many ms and returns a partial result (truncated: true). */
export const L0_COLLECT_DEADLINE_MS = 10_000;
/** A worker that has not answered by then is terminated and the open reports the failure. */
export const L0_COLLECT_TIMEOUT_MS = 30_000;

const BESIDE = new URL("./l0-scan-worker.js", import.meta.url);
/** Run from source (tests), a thread cannot load TypeScript: the built worker is used then. */
export const DEFAULT_L0_WORKER_FILE = existsSync(BESIDE) ? BESIDE : new URL("../../dist/bootstrap/l0-scan-worker.js", import.meta.url);

export type L0CollectOutcome = l0Scan.L0CollectResult;

/**
 * The L0 collect pass for `root`, run on a worker thread so the daemon's loop keeps answering RPCs. Resolves with the result
 * (no database writes: the caller persists it on the main thread). Rejects on a worker error or a timeout.
 */
export function collectL0InWorker(
  root: string,
  options: { readonly workerFile?: URL | string; readonly deadlineMs?: number; readonly timeoutMs?: number } = {},
): Promise<L0CollectOutcome> {
  const deadlineMs = options.deadlineMs ?? L0_COLLECT_DEADLINE_MS;
  const timeoutMs = options.timeoutMs ?? L0_COLLECT_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const worker = new Worker(options.workerFile ?? DEFAULT_L0_WORKER_FILE, { workerData: { root, deadlineMs } });
    let settled = false;
    const timer = setTimeout(() => {
      finish(() => reject(new Error(`L0 scan did not finish within ${String(timeoutMs)} ms`)));
      void worker.terminate();
    }, timeoutMs);
    const finish = (run: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      run();
    };
    worker.once("message", (message: { ok: boolean; out?: L0CollectOutcome; message?: string }) => {
      finish(() => {
        if (message.ok && message.out) resolve(message.out);
        else reject(new Error(message.message ?? "L0 scan failed"));
      });
      void worker.terminate();
    });
    worker.once("error", (error) => finish(() => reject(error)));
    worker.once("exit", (code) => finish(() => reject(new Error(`L0 scan worker exited with code ${String(code)}`))));
  });
}
