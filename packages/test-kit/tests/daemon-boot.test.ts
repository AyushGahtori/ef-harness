// covers: AREA-TOOLING — the in-process daemon starts in under 600 ms and prints the measured time
import { afterEach, expect, it } from "vitest";
import { inProcessDaemon, type TestDaemon } from "../src/index.js";

let daemon: TestDaemon | undefined;

afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
});

it("starts the in-process daemon in under 600 ms and prints the timing", async () => {
  daemon = await inProcessDaemon();
  const { importMs, startMs } = daemon.boot;
  console.log(`[test-kit] inProcessDaemon boot: start ${startMs.toFixed(1)} ms, module import ${importMs.toFixed(1)} ms`);
  expect(startMs).toBeLessThan(600);
});

it("boots a second daemon on a new pipe and profile without importing the modules again", async () => {
  const started = performance.now();
  daemon = await inProcessDaemon();
  const elapsed = performance.now() - started;
  console.log(`[test-kit] second in-process daemon, whole call ${elapsed.toFixed(1)} ms, import ${daemon.boot.importMs.toFixed(1)} ms`);
  expect(daemon.boot.importMs).toBe(0);
});
