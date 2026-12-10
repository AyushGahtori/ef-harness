// covers: AREA-SANDBOX — a lane that exits is a failed release, not a process crash
import { useTestClock } from "@ef-harness/test-kit";
import os from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { TierCBroker } from "../../src/tier-c-d-selector/tier-c-broker.js";
import path from "node:path";

const FAULT = "EF_HARNESS_TIER_C_RELEASE_FAULT";

afterEach(() => {
  delete process.env[FAULT];
});

describe("Tier C release worker", () => {
  // A missing lane script makes the release worker start a real PowerShell process, so this runs in the system tier.
  it("a lane that exits is a failed release, not a process crash", async () => {
    delete process.env[FAULT];
    const crashes: unknown[] = [];
    const onCrash = (error: unknown): void => {
      crashes.push(error);
    };
    process.on("uncaughtException", onCrash);
    const broker = new TierCBroker(path.join(os.tmpdir(), "ef-tier-c-release-missing.ps1"));
    try {
      expect(() => broker.releaseSync([{ path: os.tmpdir(), isDirectory: false }])).toThrow(/Tier C release/);
      const clock = useTestClock();
      await clock.advance(50);
      expect(crashes).toEqual([]);
    } finally {
      process.off("uncaughtException", onCrash);
    }
  });
});
