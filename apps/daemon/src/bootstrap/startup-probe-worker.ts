import { parentPort, workerData } from "node:worker_threads";
import { runStartupProbeJobInline, type StartupProbeJob } from "./startup-probe-job.js";

// Worker entry: runs one startup probe job and posts its value (or its error message) back to the daemon. The job is the
// workerData; a worker started ahead of time has none, and does nothing until the daemon sends the job as a message.
const run = (job: StartupProbeJob): void => {
  runStartupProbeJobInline(job).then(
    (value) => parentPort?.postMessage({ ok: true, value }),
    (error: unknown) => parentPort?.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error) }),
  );
};
if (workerData === null || workerData === undefined) parentPort?.once("message", run);
else run(workerData as StartupProbeJob);
