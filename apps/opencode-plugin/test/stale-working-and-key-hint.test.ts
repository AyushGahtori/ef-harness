import { describe, expect, it } from "vitest";
import { LiveProgress, failureHint } from "../src/server/live-progress.js";
import { milestoneFor } from "../src/server/progress.js";

// B9.4 and B9.5: a run that stopped, failed or finished its plan ends the live view (the follow's spinner clears), and a
// missing provider key says where to fix it.

const stage = (seq: number, payload: Record<string, unknown>) => ({ type: "pipeline.stage", seq, payload }) as never;

describe("the live view ends when the pipeline stops, fails or has a plan (B9.4)", () => {
  it("a stage that failed ends the run as failed, so the follow clears its spinner", () => {
    const progress = new LiveProgress({});
    progress.ingest(stage(1, { stage: "planning", status: "started" }), 0);
    expect(progress.result).toBeNull();
    progress.ingest(stage(2, { stage: "planning", status: "failed", message: "Feature 3 could not be planned." }), 0);
    expect(progress.result?.kind).toBe("failed");
    expect(progress.result?.text).toContain("Planning stopped at planning");
    expect(progress.result?.text).toContain("Feature 3 could not be planned.");
  });

  it("a stage that was stopped ends the run as failed", () => {
    const progress = new LiveProgress({});
    progress.ingest(stage(1, { stage: "architecture", status: "stopped" }), 0);
    expect(progress.result?.kind).toBe("failed");
    expect(progress.result?.text).toContain("at architecture");
  });

  it("the plan preview stage ends the run as done", () => {
    const progress = new LiveProgress({});
    progress.ingest(stage(1, { stage: "planning", status: "started" }), 0);
    progress.ingest(stage(2, { stage: "plan_preview", status: "complete" }), 0);
    expect(progress.result).toEqual(expect.objectContaining({ kind: "done", text: "The plan is ready." }));
  });

  it("a stage that is only running does not end the run", () => {
    const progress = new LiveProgress({});
    progress.ingest(stage(1, { stage: "planning", status: "started" }), 0);
    progress.ingest(stage(2, { stage: "planning", status: "running", elapsedMs: 5_000 }), 5_000);
    progress.ingest(stage(3, { stage: "research", status: "complete" }), 6_000);
    expect(progress.result).toBeNull();
  });
});

describe("a missing provider key names the fix (B9.5)", () => {
  const keyMessage = "No enabled provider key is configured in Settings under EF Harness.";

  it("the failure line says to add the key in Settings under EF Harness, then press Retry", () => {
    expect(failureHint(keyMessage)).toBe("Add an API key or connect a subscription/CLI in EF Center → Connections (or Settings under EF Harness), then press Retry.");
    const progress = new LiveProgress({});
    progress.ingest({ type: "pipeline.failed", seq: 4, payload: { stage: "planning", message: keyMessage } } as never, 0);
    expect(progress.result?.text).toContain("Add an API key or connect a subscription/CLI in EF Center → Connections (or Settings under EF Harness), then press Retry.");
  });

  it("the chat milestone says the same thing", () => {
    const milestone = milestoneFor({ type: "pipeline.failed", seq: 9, payload: { stage: "planning", message: keyMessage } } as never);
    expect(milestone?.text).toContain("Add an API key or connect a subscription/CLI in EF Center → Connections (or Settings under EF Harness), then press Retry.");
    expect(milestone?.text).toContain("/retry");
  });

  it("other failures keep the backend's own message", () => {
    expect(failureHint("Feature 3 could not be planned.")).toBe("Feature 3 could not be planned.");
  });
});
