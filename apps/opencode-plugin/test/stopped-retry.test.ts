import { describe, expect, it } from "vitest";
import { planningRetryFromResume } from "../src/server/stopped-retry.js";

describe("a stopped plan offers the same retry card after a restart", () => {
  it("names the stage and the error for a failed planning run", () => {
    const retry = planningRetryFromResume({
      canResume: true,
      nextStage: "planning",
      interrupted: true,
      lastError: "Could not plan: Product catalog",
    });
    expect(retry?.stage).toBe("planning");
    expect(retry?.message).toContain("Planning stopped at planning: Could not plan: Product catalog");
    expect(retry?.message).toContain("/retry");
  });

  it("stays quiet for a saved plan and for a run that cannot resume", () => {
    expect(planningRetryFromResume({ canResume: true, nextStage: "plan_preview", interrupted: false, lastError: null })).toBeNull();
    expect(planningRetryFromResume({ canResume: false, nextStage: "planning", interrupted: true, lastError: "boom" })).toBeNull();
    expect(planningRetryFromResume(null)).toBeNull();
  });
});
