// covers: AREA-BROWN — BrokenBuildEntryGate and lint: does not block on lint, a repo that never enforced it has hundreds of errors
import { describe, expect, it } from "vitest";
import { BrokenBuildEntryGate } from "../../src/test-health/broken-build-entry-gate.js";
import type { CommandReceipt } from "../../src/test-health/types.js";

function receipt(commandId: CommandReceipt["commandId"], exitCode: number): CommandReceipt {
  return { commandId, argv: [commandId], exitCode, durationMs: 1, reporterOutput: exitCode === 0 ? "" : "error TS2322: bad" };
}

describe("BrokenBuildEntryGate and lint", () => {
  const gate = new BrokenBuildEntryGate();

  it("does not block on lint, a repo that never enforced it has hundreds of errors", () => {
    const result = gate.evaluate([receipt("typecheck", 0), receipt("build", 0), receipt("lint", 1)]);
    expect(result.blocked).toBe(false);
    expect(result.advisoryFailures.map((item) => item.commandId)).toEqual(["lint"]);
  });

  it("still blocks on a broken typecheck or build, and still reports lint beside it", () => {
    const typecheck = gate.evaluate([receipt("typecheck", 1), receipt("build", 0), receipt("lint", 1)]);
    expect(typecheck.blocked).toBe(true);
    expect(typecheck.failedCommand?.commandId).toBe("typecheck");
    expect(typecheck.advisoryFailures).toHaveLength(1);

    const build = gate.evaluate([receipt("typecheck", 0), receipt("build", 2)]);
    expect(build.blocked).toBe(true);
    expect(build.failedCommand?.commandId).toBe("build");
    expect(build.advisoryFailures).toEqual([]);
  });

  it("passes a clean baseline with nothing to report", () => {
    const result = gate.evaluate([receipt("typecheck", 0), receipt("build", 0), receipt("lint", 0)]);
    expect(result).toMatchObject({ blocked: false, advisoryFailures: [] });
  });
});
