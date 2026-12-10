// covers: AREA-WORKTREE — succeeds after EBUSY twice, waiting 50 then 100 ms
import { describe, expect, it } from "vitest";
import { PathBusyError, SlotBusyError } from "../../src/worktrees/errors.js";
import { WINDOWS_LOCK_RETRY_DELAYS_MS, rmWithRetry } from "../../src/worktrees/git-ops.js";

function busy(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

describe("rmWithRetry on locked Windows paths", () => {
  it("succeeds after EBUSY twice, waiting 50 then 100 ms", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    await rmWithRetry("C:/wt/slot-1/.git/index.lock", async (ms) => void sleeps.push(ms), 6, 50, {
      rm: async () => {
        calls += 1;
        if (calls <= 2) throw busy("EBUSY");
      },
    });
    expect(calls).toBe(3);
    expect(sleeps).toEqual([50, 100]);
  });

  it("uses the 50/100/200/400/800 ms ladder and ends in a typed error naming the path", async () => {
    const sleeps: number[] = [];
    const target = "C:/wt/slot-1";
    let gaveUp: string | null = null;
    const attempt = rmWithRetry(target, async (ms) => void sleeps.push(ms), 6, 50, {
      rm: async () => {
        throw busy("EPERM");
      },
      onGiveUp: async (path) => {
        gaveUp = path;
      },
    });
    await expect(attempt).rejects.toBeInstanceOf(PathBusyError);
    await expect(attempt).rejects.toBeInstanceOf(SlotBusyError);
    await attempt.catch((error: PathBusyError) => {
      expect(error.path).toBe(target);
      expect(error.message).toContain(target);
      expect(error.holderHint).toMatch(/git child|editor|antivirus/);
    });
    expect(sleeps).toEqual([...WINDOWS_LOCK_RETRY_DELAYS_MS]);
    expect(gaveUp).toBe(target);
  });

  it("five failures with five attempts produce the typed error", async () => {
    let calls = 0;
    await expect(
      rmWithRetry("D:/x", async () => undefined, 5, 50, {
        rm: async () => {
          calls += 1;
          throw busy("ENOTEMPTY");
        },
      }),
    ).rejects.toBeInstanceOf(PathBusyError);
    expect(calls).toBe(5);
  });

  it("awaits beforeCleanup first and treats ENOENT as done", async () => {
    const order: string[] = [];
    await rmWithRetry("D:/y", async () => undefined, 3, 10, {
      beforeCleanup: async () => void order.push("before"),
      rm: async () => {
        order.push("rm");
        throw busy("ENOENT");
      },
    });
    expect(order).toEqual(["before", "rm"]);
  });
});
