// covers: AREA-BOOT — startup probes run on a worker thread: a slow probe does not hold up the event loop, and its value comes back unchanged
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runStartupProbeJob } from "../../src/bootstrap/startup-probe-runner.js";
import { repoRoot } from "@ef-harness/test-kit";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-startup-probe-"));
afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A fake slow probe: it blocks its own thread for `busyMs`, then answers with `value`. */
function writeSlowProbeWorker(busyMs: number, value: unknown): string {
  const file = path.join(dir, `slow-probe-${busyMs}.mjs`);
  fs.writeFileSync(
    file,
    [
      'import { parentPort } from "node:worker_threads";',
      `const end = Date.now() + ${busyMs};`,
      "while (Date.now() < end) { /* synchronous work */ }",
      `parentPort.postMessage({ ok: true, value: ${JSON.stringify(value)} });`,
    ].join("\n"),
  );
  return file;
}

describe("startup probe off the event loop", () => {
  it("lets a timer fire within 200 ms while a slow probe runs, and returns the probe's value", async () => {
    const workerFile = writeSlowProbeWorker(600, { tiers: { available: true } });
    const started = Date.now();
    let timerFiredAfterMs = -1;
    const timer = new Promise<void>((resolve) =>
      setTimeout(() => {
        timerFiredAfterMs = Date.now() - started;
        resolve();
      }, 0),
    );
    const probe = runStartupProbeJob<{ tiers: { available: boolean } }>({ job: "sandbox" }, { workerFile });
    await timer;
    const value = await probe;
    expect(timerFiredAfterMs).toBeGreaterThanOrEqual(0);
    expect(timerFiredAfterMs).toBeLessThan(200);
    expect(Date.now() - started).toBeGreaterThanOrEqual(500);
    expect(value).toEqual({ tiers: { available: true } });
  });

  it("rejects when the probe job itself reports an error", async () => {
    const file = path.join(dir, "failing-probe.mjs");
    fs.writeFileSync(
      file,
      [
        'import { parentPort } from "node:worker_threads";',
        'parentPort.postMessage({ ok: false, message: "tier probe failed" });',
      ].join("\n"),
    );
    await expect(runStartupProbeJob({ job: "sandbox" }, { workerFile: file })).rejects.toThrow("tier probe failed");
  });
});
