// covers: S7 steps 2 and 3 (one status read for many asks, fewer when late) and S2 step 5 (the start-up step on screen).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { headerView, STARTING_TEXT } from "../src/gui/view-model.js";
import type { BackendState, EfStatus } from "../src/rpc.js";
import { withBootStep } from "../src/server/boot-step.js";
import { createStatusReuse, STATUS_BUSY_REUSE_MS, STATUS_REUSE_MS } from "../src/server/status-reuse.js";

describe("status reuse", () => {
  it("shares one read, reads again after a change or a second", async () => {
    let now = 0;
    let reads = 0;
    const reuse = createStatusReuse(async () => ({ n: (reads += 1), busy: false }), () => now);
    const [a, b] = await Promise.all([reuse.get(), reuse.get()]);
    expect([a.n, b.n]).toEqual([1, 1]);
    now = STATUS_REUSE_MS - 1;
    expect((await reuse.get()).n).toBe(1);
    reuse.changed();
    expect((await reuse.get()).n).toBe(2);
    now += STATUS_REUSE_MS;
    expect((await reuse.get()).n).toBe(3);
  });

  it("asks a late backend less often", async () => {
    let now = 0;
    let reads = 0;
    const reuse = createStatusReuse(async () => ({ n: (reads += 1), busy: true }), () => now);
    await reuse.get();
    reuse.changed();
    now = STATUS_BUSY_REUSE_MS - 1;
    expect((await reuse.get()).n).toBe(1);
    now = STATUS_BUSY_REUSE_MS;
    expect((await reuse.get()).n).toBe(2);
  });

  it("does not keep a failed read", async () => {
    let reads = 0;
    const reuse = createStatusReuse(async () => {
      reads += 1;
      if (reads === 1) throw new Error("no answer");
      return { busy: false };
    });
    await expect(reuse.get()).rejects.toThrow("no answer");
    await expect(reuse.get()).resolves.toEqual({ busy: false });
  });
});

describe("start-up step on screen", () => {
  const starting: BackendState = { state: "starting", attempt: 1, maxAutoAttempts: 4, reason: null, code: null, nextRetryAt: null, autoRetry: true };

  it("shows the step the daemon last reported, and nothing from an old start", () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-boot-step-"));
    try {
      fs.writeFileSync(path.join(profile, "harnessd-boot.json"), JSON.stringify({ pid: 1, phase: "open_databases", at: 100_000 }));
      const state = withBootStep(starting, profile, 101_000);
      expect(state.step).toBe("Opening databases…");
      expect(headerView({ live: { backend: state, connected: false } as unknown as EfStatus, restored: undefined }).text).toBe("Opening databases…");
      expect(withBootStep(starting, profile, 200_000).step).toBeUndefined();
      expect(headerView({ live: { backend: starting, connected: false } as unknown as EfStatus, restored: undefined }).text).toBe(STARTING_TEXT);
    } finally {
      fs.rmSync(profile, { recursive: true, force: true });
    }
  });
});
