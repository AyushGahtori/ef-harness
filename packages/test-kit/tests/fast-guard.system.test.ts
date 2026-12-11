// covers: AREA-TOOLING — the fast guard makes every process-starting call in a fast test throw FastTierViolation
import childProcess from "node:child_process";
import { describe, expect, it } from "vitest";
import { FastTierViolation, GUARDED_SPAWN_FUNCTIONS } from "../src/violation.js";

describe("fast guard", () => {
  it("makes spawn throw FastTierViolation in a fast test", () => {
    expect(() => childProcess.spawn(process.execPath, ["-e", "0"])).toThrow(FastTierViolation);
    expect(() => childProcess.spawn(process.execPath, ["-e", "0"])).toThrow(/started a process/);
  });

  it.each(GUARDED_SPAWN_FUNCTIONS)("blocks child_process.%s", (name) => {
    const fn = (childProcess as unknown as Record<string, (...args: unknown[]) => unknown>)[name];
    expect(() => fn?.("node", [])).toThrow(FastTierViolation);
  });

  it("names the file and the way out in the message", () => {
    try {
      childProcess.spawnSync("node", ["-e", "0"]);
      expect.unreachable("spawnSync should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(FastTierViolation);
      expect((error as Error).message).toContain("fast-guard.test.ts");
      expect((error as Error).message).toContain("*.system.test.ts");
    }
  });
});
