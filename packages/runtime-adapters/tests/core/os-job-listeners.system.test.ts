// covers: AREA-RUNTIME — os job exit listeners do not accumulate across sessions
import { describe, expect, it } from "vitest";
import { OsWindowsJob } from "../../src/acp/os-boundary.js";

/**
 * Every OS job manager used to add a `process` exit listener that lived until dispose(), so each adapter instance that
 * was never disposed leaked one (MaxListenersExceededWarning in long-running daemons and test workers). The listener is
 * now held only while a job is live, so opening and closing sessions leaves the process listener count at its baseline.
 */
describe("OS job exit listeners do not accumulate across sessions", () => {
  it("20 sessions opened and closed on a real Windows job leave the exit listener count at its baseline", async () => {
    if (process.platform !== "win32") return;
      const baseline = process.listenerCount("exit");
      const jobs = new OsWindowsJob();
      for (let index = 0; index < 20; index += 1) {
        const { jobId } = await jobs.create(`listener-probe-${index}`);
        // One shared listener at most, however many managers are live in this process.
        expect(process.listenerCount("exit")).toBeLessThanOrEqual(baseline + 1);
        await jobs.close(jobId);
        expect(process.listenerCount("exit")).toBe(baseline);
      }
      expect(process.listenerCount("exit")).toBe(baseline);
  }, 20_000);
});
