import { parentPort, workerData } from "node:worker_threads";
import { runStartupProbeJobInline, type StartupProbeJob } from "./startup-probe-job.js";

// Worker entry: runs one startup probe job and posts its value (or its error message) back to the daemon.
const job = workerData as StartupProbeJob;
runStartupProbeJobInline(job).then(
  (value) => parentPort?.postMessage({ ok: true, value }),
  (error: unknown) => parentPort?.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error) }),
);
