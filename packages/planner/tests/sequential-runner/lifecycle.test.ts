// covers: AREA-WORKTREE — bounds post-merge smoke at 30 seconds
import { useTestClock } from "@ef-harness/test-kit";
import { describe, expect, it } from "vitest";
import { PostMergeSmokeChecker, SMOKE_TIMEOUT_MS } from "../../src/sequential-runner/smoke.js";

describe("sequential-runner lifecycle", () => {
  it("bounds post-merge smoke at 30 seconds", async () => {
    expect(SMOKE_TIMEOUT_MS).toBe(30_000);
    let seen = 0;
    const checker = new PostMergeSmokeChecker([
      {
        run(_cwd, timeoutMs) {
          seen = timeoutMs;
          return { ok: true, error: "" };
        },
      },
    ]);
    const result = await checker.run(process.cwd());
    expect(seen).toBe(30_000);
    expect(result.ok).toBe(true);
    const clock = useTestClock();
    const started = clock.now();
    const slowRun = new PostMergeSmokeChecker([
      {
        run(_cwd, timeoutMs) {
          return new Promise((resolve) => {
            setTimeout(() => resolve({ ok: false, error: "smoke timeout" }), timeoutMs + 50);
          });
        },
      },
    ]).run(process.cwd(), 40);
    await clock.advance(40);
    const slow = await slowRun;
    expect(slow.ok).toBe(false);
    expect(slow.timedOut).toBe(true);
    expect(clock.now() - started).toBeLessThan(1_000);
  });

});
