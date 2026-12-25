/** However a build ends, the next read of the project's summary must be new: nothing else may follow to correct it. */
import { describe, expect, it } from "vitest";
import { summaryInvalidatingEvent } from "../../src/bootstrap/daemon-server.js";

describe("the reused project summary", () => {
  it("is dropped when a build ends", () => {
    for (const type of ["build.completed", "build.failed", "build.paused", "build.stopped", "recovery.unexpected_end"]) {
      expect(summaryInvalidatingEvent(type), type).toBe(true);
    }
  });

  it("stays over the chatter of a running build", () => {
    expect(summaryInvalidatingEvent("build.task_debug")).toBe(false);
  });
});
