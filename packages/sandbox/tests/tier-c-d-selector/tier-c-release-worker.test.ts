// covers: AREA-SANDBOX — a forced release-worker error fails that release and does not crash the process
import { useTestClock } from "@ef-harness/test-kit";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const FAULT = "EF_HARNESS_TIER_C_RELEASE_FAULT";

afterEach(() => {
  delete process.env[FAULT];
});

describe("Tier C release worker", () => {
  // The fault fires inside the release worker thread before any lane starts, so no PowerShell process is spawned.
  it("a forced worker error fails that release and does not crash the process", async () => {
    // The fast project shares module state across files in one fork. A lane cached by an earlier file would not carry
    // this fault, so load a fresh broker module after the env is set.
    vi.resetModules();
    const { TierCBroker } = await import("../../src/tier-c-d-selector/tier-c-broker.js");
    process.env[FAULT] = "throw-uncaught";
    const crashes: unknown[] = [];
    const onCrash = (error: unknown): void => {
      crashes.push(error);
    };
    process.on("uncaughtException", onCrash);
    const logged: string[] = [];
    const stderr = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array): boolean => {
      logged.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    const broker = new TierCBroker(path.join(os.tmpdir(), "ef-tier-c-release-fault.ps1"));
    try {
      expect(() => broker.releaseSync([{ path: os.tmpdir(), isDirectory: true }])).toThrow(/forced tier c release worker failure/);
      const clock = useTestClock();
      await clock.advance(50);
      expect(crashes).toEqual([]);
      expect(logged.join("\n")).toContain("forced tier c release worker failure");
    } finally {
      process.stderr.write = stderr;
      process.off("uncaughtException", onCrash);
      delete process.env[FAULT];
    }
  });
});
