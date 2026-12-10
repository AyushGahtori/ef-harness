// covers: AREA-BROWN — a failed brownfield step is logged as brownfield.step.failed
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HarnessDaemon, type HarnessdOptions } from "../../src/bootstrap/daemon-server.js";
import { logFilePath } from "../../src/bootstrap/paths.js";
import { tempDir, uniquePipe } from "@ef-harness/test-kit/temp.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function options(profileDir: string): HarnessdOptions {
  return {
    profileDir,
    pipePath: uniquePipe("ef-brownfield-step-failed-log"),
    daemonVersion: "test",
    sandboxTier: "off",
    idleMs: 60_000,
    handshakeMs: 1_000,
    simTask: false,
    simStepMs: 1,
    diffNote: "",
    largeDiffBytes: 0,
  };
}

describe("brownfield step failure log", () => {
  it("writes brownfield.step.failed into harnessd.jsonl with the step and message", () => {
    const dir = tempDir("ef-bf-step");
    dirs.push(dir);
    const daemon = new HarnessDaemon(options(dir));
    const emit = (
      daemon as unknown as {
        brownfieldEmit: () => (type: string, payload: Record<string, unknown>) => void;
      }
    ).brownfieldEmit();
    emit("brownfield.step.failed", {
      projectId: "p1",
      step: "test_health",
      code: "TierCLaunchError",
      message: "forced tier c release worker failure",
    });
    const log = fs.readFileSync(logFilePath(dir), "utf8");
    expect(log).toContain("brownfield.step.failed");
    expect(log).toContain("test_health");
    expect(log).toContain("forced tier c release worker failure");
    expect(log).toContain("TierCLaunchError");
  });
});
