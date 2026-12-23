import { describe, expect, it } from "vitest";
import { isDirectLandingCheck } from "../../src/execution/build-coordinator-merge.js";

describe("isDirectLandingCheck", () => {
  it("runs unit checks directly and skips browser/api checks during landing regression", () => {
    expect(isDirectLandingCheck({ surface: "unit" })).toBe(true);
    expect(isDirectLandingCheck({ surface: "browser" })).toBe(false);
    expect(isDirectLandingCheck({ surface: "api" })).toBe(false);
  });
});
