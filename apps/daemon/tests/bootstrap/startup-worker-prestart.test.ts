// covers: AREA-BOOT — the database worker is started before its job: it does nothing until the job arrives, and a worker that fails still gets the job done
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { prestartStartupWorker } from "../../src/bootstrap/startup-probe-runner.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-prestart-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  vi.doUnmock("node:worker_threads");
  vi.doUnmock("../../src/bootstrap/startup-probe-job.js");
  vi.resetModules();
});

function workerFile(name: string, lines: readonly string[]): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, lines.join("\n"));
  return file;
}

describe("prestarted startup worker", () => {
  it("runs nothing until the job message arrives", async () => {
    const listeners: ((job: unknown) => void)[] = [];
    const posted: unknown[] = [];
    const run = vi.fn(async () => "done");
    vi.resetModules();
    vi.doMock("node:worker_threads", () => ({
      workerData: null,
      parentPort: { once: (_event: string, listener: (job: unknown) => void) => listeners.push(listener), postMessage: (m: unknown) => posted.push(m) },
    }));
    vi.doMock("../../src/bootstrap/startup-probe-job.js", () => ({ runStartupProbeJobInline: run }));
    await import("../../src/bootstrap/startup-probe-worker.js");
    expect(run).not.toHaveBeenCalled();
    expect(listeners).toHaveLength(1);
    listeners[0]!({ job: "sandbox" });
    await vi.waitFor(() => expect(posted).toEqual([{ ok: true, value: "done" }]));
    expect(run).toHaveBeenCalledWith({ job: "sandbox" });
  });

  it("sends the job to the waiting worker and returns its answer", async () => {
    const file = workerFile("echo.mjs", [
      'import { parentPort, workerData } from "node:worker_threads";',
      'parentPort.once("message", (job) => parentPort.postMessage({ ok: true, value: { job: job.job, workerData } }));',
    ]);
    const worker = prestartStartupWorker({ workerFile: file });
    await expect(worker.run({ job: "sandbox" })).resolves.toEqual({ job: "sandbox", workerData: null });
    worker.dispose();
  });

  it("runs the job on this thread when the worker could not load, even if it failed before the job was sent", async () => {
    const worker = prestartStartupWorker({ workerFile: path.join(dir, "missing.mjs") });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect(worker.run({ job: "opencode", binaryPath: "unused", argLists: [] })).resolves.toEqual([]);
  });

  it("times out from when the job is sent, and falls back", async () => {
    const file = workerFile("silent.mjs", ['import { parentPort } from "node:worker_threads";', 'parentPort.on("message", () => {});']);
    const worker = prestartStartupWorker({ workerFile: file });
    await expect(worker.run({ job: "opencode", binaryPath: "unused", argLists: [] }, { timeoutMs: 200 })).resolves.toEqual([]);
  });
});
