// covers: AREA-BROWN — baseline command chooses the repo's own test command
import { describe, expect, it } from "vitest";
import { resolveBaselineCommand } from "../../src/brownfield/baseline-test-health.js";

describe("baseline command resolution", () => {
  it("runs node --test with the daemon's node binary and TAP output", () => {
    expect(resolveBaselineCommand(["node", "--test"], "C:\\node\\node.exe")).toEqual([
      "C:\\node\\node.exe",
      "--test",
      "--test-reporter=tap",
    ]);
    expect(resolveBaselineCommand(["node.exe", "--test"], "C:\\node\\node.exe")[0]).toBe("C:\\node\\node.exe");
  });

  it("leaves a reporter the repo already chose, and leaves other tools alone", () => {
    expect(resolveBaselineCommand(["node", "--test", "--test-reporter=spec"], "C:\\node\\node.exe")).toEqual([
      "C:\\node\\node.exe",
      "--test",
      "--test-reporter=spec",
    ]);
    expect(resolveBaselineCommand(["npm", "test"], "C:\\node\\node.exe")).toEqual(["npm", "test"]);
    expect(resolveBaselineCommand([], "C:\\node\\node.exe")).toEqual([]);
  });
});
