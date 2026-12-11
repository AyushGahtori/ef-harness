import { createRequire as __efCreateRequire } from "node:module";
import { fileURLToPath as __efFileURLToPath } from "node:url";
import { dirname as __efDirname } from "node:path";
const require = __efCreateRequire(import.meta.url);
const __filename = __efFileURLToPath(import.meta.url);
const __dirname = __efDirname(__filename);

// dist/bootstrap/l0-scan-worker.js
import { parentPort, workerData } from "node:worker_threads";
import { l0Scan } from "@ef-harness/brownfield";
var input = workerData;
try {
  const out = l0Scan.collectL0Snapshot(input.root, { deadlineMs: input.deadlineMs });
  parentPort?.postMessage({ ok: true, out });
} catch (error) {
  parentPort?.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error) });
}
