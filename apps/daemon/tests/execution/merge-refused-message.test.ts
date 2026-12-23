import { describe, expect, it } from "vitest";
import { mergeRefusedMessage } from "../../src/execution/build-outcome.js";

describe("what a build says when only the merge check failed", () => {
  it("names the feature, the script and the error", () => {
    const message = mergeRefusedMessage({
      "F-menu": "F-menu:features/F-menu/journey.test.mjs: node:internal/modules\n    at x\nError [ERR_MODULE_NOT_FOUND]: Cannot find module './menu.js'",
    });
    expect(message).toContain("All tasks passed, but F-menu could not be added");
    expect(message).toContain("the script features/F-menu/journey.test.mjs failed");
    expect(message).toContain("Cannot find module './menu.js'");
    expect(message).toContain("Build again");
    expect(message).not.toContain("stronger model");
  });

  it("names a failed step and counts the other features", () => {
    const message = mergeRefusedMessage({ "F-a": "build:pnpm: 'pnpm' is not recognized", "F-b": "x" });
    expect(message).toContain("F-a (and 1 more feature)");
    expect(message).toContain("the build step failed");
  });
});
