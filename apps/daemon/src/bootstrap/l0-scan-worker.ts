// Runs the L0 collect pass on a worker thread (see l0-scan-runner.ts). Pure: no database and no daemon state, so the daemon's
// event loop stays free while a large folder is read.
import { parentPort, workerData } from "node:worker_threads";
import { l0Scan } from "@ef-harness/brownfield";

interface L0WorkerInput {
  readonly root: string;
  readonly deadlineMs: number;
}

const input = workerData as L0WorkerInput;
try {
  const out = l0Scan.collectL0Snapshot(input.root, { deadlineMs: input.deadlineMs });
  parentPort?.postMessage({ ok: true, out });
} catch (error) {
  parentPort?.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error) });
}
