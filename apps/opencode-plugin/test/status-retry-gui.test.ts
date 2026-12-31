import { describe, expect, it } from "vitest";
import { askStatusUntilAnswered, statusRetryDelayMs, STATUS_RETRY_MAX_ATTEMPTS } from "../src/gui/status-retry.js";

// B8: the window's status ask. A failure (the folder's plugin instance is not up yet, or the RPC is unavailable) boots the
// folder once and asks again, bounded. Fake timers are replaced by a manual scheduler the test drives.

function harness() {
  const scheduled: Array<{ run: () => void; delayMs: number }> = [];
  const puts: unknown[] = [];
  let boots = 0;
  return {
    scheduled,
    puts,
    boots: () => boots,
    ports: {
      put: (value: unknown) => {
        puts.push(value);
      },
      boot: () => {
        boots += 1;
      },
      schedule: (run: () => void, delayMs: number) => {
        scheduled.push({ run, delayMs });
      },
    },
  };
}

/** Runs scheduled asks one at a time until none is left (bounded so a bug cannot loop forever). */
async function drain(scheduled: Array<{ run: () => void; delayMs: number }>, max = 200): Promise<void> {
  for (let i = 0; i < max && scheduled.length > 0; i += 1) {
    const next = scheduled.shift()!;
    next.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe("GUI status ask (B8)", () => {
  it("retries after an RPC that is unavailable, boots the folder once, and stops at the first answer", async () => {
    const h = harness();
    let calls = 0;
    const ask = async (): Promise<string> => {
      calls += 1;
      if (calls < 3) throw new Error("RPC is unavailable: ef-harness");
      return "status-ok";
    };
    await askStatusUntilAnswered({ ask, ...h.ports });
    await drain(h.scheduled);
    expect(calls).toBe(3);
    expect(h.boots()).toBe(1);
    expect(h.puts).toEqual(["status-ok"]);
    expect(h.scheduled).toHaveLength(0);
  });

  it("gives up after the bounded number of asks instead of looping", async () => {
    const h = harness();
    let calls = 0;
    const ask = async (): Promise<string> => {
      calls += 1;
      throw new Error("RPC is unavailable: ef-harness");
    };
    await askStatusUntilAnswered({ ask, ...h.ports, maxAttempts: 4 });
    await drain(h.scheduled);
    expect(calls).toBe(5); // the first ask, then four retries
    expect(h.boots()).toBe(1);
    expect(h.puts).toEqual([]);
  });

  it("paces the retries: 250 ms, 500 ms, 1 s, 2 s, then 5 s, for at least as long as 60 asks a second apart did", () => {
    expect([0, 1, 2, 3, 4, 9].map(statusRetryDelayMs)).toEqual([250, 500, 1_000, 2_000, 5_000, 5_000]);
    const total = Array.from({ length: STATUS_RETRY_MAX_ATTEMPTS }, (_, attempt) => statusRetryDelayMs(attempt)).reduce((sum, ms) => sum + ms, 0);
    expect(total).toBeGreaterThanOrEqual(290_000);
  });
});
