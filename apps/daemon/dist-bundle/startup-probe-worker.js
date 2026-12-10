import { createRequire as __efCreateRequire } from "node:module";
import { fileURLToPath as __efFileURLToPath } from "node:url";
import { dirname as __efDirname } from "node:path";
const require = __efCreateRequire(import.meta.url);
const __filename = __efFileURLToPath(import.meta.url);
const __dirname = __efDirname(__filename);

// dist/bootstrap/startup-probe-worker.js
import { parentPort, workerData } from "node:worker_threads";

// dist/bootstrap/startup-probe-job.js
import { spawnSync as spawnSync2 } from "node:child_process";
import { hostTierAvailabilityProbe } from "@ef-harness/sandbox";

// dist/execution/opencode-windows.js
import { spawn, spawnSync } from "node:child_process";
import { opencode } from "@ef-harness/runtime-adapters";
function resolveCommandInvocation(binaryPath, args) {
  if (process.platform === "win32" && isBatchScript(binaryPath)) {
    const comspec = process.env.ComSpec && process.env.ComSpec.trim().length > 0 ? process.env.ComSpec : "cmd.exe";
    return {
      command: comspec,
      args: ["/d", "/s", "/c", binaryPath, ...args]
    };
  }
  if (isNodeScript(binaryPath)) {
    return {
      command: process.execPath,
      args: [binaryPath, ...args]
    };
  }
  return {
    command: binaryPath,
    args: [...args]
  };
}
function isBatchScript(binaryPath) {
  const lower = binaryPath.toLowerCase();
  return lower.endsWith(".cmd") || lower.endsWith(".bat");
}
function isNodeScript(binaryPath) {
  const lower = binaryPath.toLowerCase();
  return lower.endsWith(".mjs") || lower.endsWith(".cjs") || lower.endsWith(".js");
}

// dist/bootstrap/startup-probe-job.js
async function runStartupProbeJobInline(job2) {
  if (job2.job === "sandbox")
    return hostTierAvailabilityProbe()();
  return job2.argLists.map((args) => runOpenCodeCommand(job2.binaryPath, args));
}
function runOpenCodeCommand(binaryPath, args) {
  const invoked = resolveCommandInvocation(binaryPath, args);
  const result = spawnSync2(invoked.command, invoked.args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 15e3,
    shell: false
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

// dist/bootstrap/startup-probe-worker.js
var job = workerData;
runStartupProbeJobInline(job).then((value) => parentPort?.postMessage({ ok: true, value }), (error) => parentPort?.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error) }));
