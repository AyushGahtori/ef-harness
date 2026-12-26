import path from "node:path";
import { describe, expect, it } from "vitest";
import { latestInput, opIdFor } from "../src/server/brain-model.js";
import { resolveConfig } from "../src/server/config.js";
import { describePlan, readPlanSummary } from "../src/server/plan-flow.js";
import { milestoneFor } from "../src/server/progress.js";

const ev = (type: string, payload: Record<string, unknown>, seq = 1) => ({ seq, type, payload });

describe("milestoneFor", () => {
  it("turns stage completions, plan readiness and build completion into lines", () => {
    expect(milestoneFor(ev("pipeline.stage", { stage: "architecture", status: "complete", nodeCount: 7 }))?.text).toBe(
      "Architecture ready (7 components). Opening it in the Canvas panel — or type /canvas.",
    );
    expect(milestoneFor(ev("pipeline.plan_preview", { planId: "p1", taskCount: 12, peakWorkers: 4 }))?.text).toBe("Plan ready (12 tasks, up to 4 workers). Waiting for your Start build.");
    expect(milestoneFor(ev("build.completed", {}))?.text).toBe("Build complete");
  });
  it("ignores noisy events", () => {
    expect(milestoneFor(ev("model.thinking.delta", { textDelta: "x" }))).toBeNull();
    expect(milestoneFor(ev("pipeline.stage", { stage: "research", status: "started" }))).toBeNull();
    expect(milestoneFor(ev("spend.updated", {}))).toBeNull();
  });
  it("keys let the feed post each milestone once", () => {
    const a = milestoneFor(ev("build.task_accepted", { taskId: "T-014" }, 5));
    const b = milestoneFor(ev("build.task_accepted", { taskId: "T-014" }, 9));
    expect(a?.key).toBe(b?.key);
    expect(a?.text).toBe("Task T-014 accepted");
  });
});

describe("latestInput / opIdFor", () => {
  const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
  it("reads the latest user text and ignores system and earlier turns", () => {
    const input = latestInput([{ role: "system", content: "s" }, user("first"), { role: "assistant", content: [] }, user("second")]);
    expect(input).toMatchObject({ kind: "text", text: "second", messageCount: 4 });
  });
  it("reads question answers from a tool result", () => {
    const input = latestInput([user("x"), { role: "tool", content: [{ type: "tool-result", toolCallId: "ef-q-1", toolName: "question", output: { type: "text", value: "answers" } }] }]);
    expect(input).toEqual({ kind: "answers", toolCallId: "ef-q-1", resultText: "answers" });
  });
  it("op ids are stable for a retried call and differ for the same words later in the chat", () => {
    const a = latestInput([user("hello")]);
    const b = latestInput([user("hello"), { role: "assistant", content: [] }, user("hello")]);
    if (a.kind !== "text" || b.kind !== "text") throw new Error("expected text");
    expect(opIdFor("ses_1", a)).toBe(opIdFor("ses_1", a));
    expect(opIdFor("ses_1", a)).not.toBe(opIdFor("ses_1", b));
    expect(opIdFor("ses_1", a)).not.toBe(opIdFor("ses_2", a));
  });
});

describe("plan summary", () => {
  it("reads the plan preview section into one sentence", () => {
    const summary = readPlanSummary({ plan: { planId: "plan-9" }, planPreview: { available: true, approved: false, taskCount: 18, peakWorkers: 3, plannedCostLabel: "$2.40", wallClockLabel: "35 min", preset: "balanced" } });
    expect(summary.planId).toBe("plan-9");
    expect(describePlan(summary)).toBe("Plan ready: 18 tasks, up to 3 workers at once, about 35 min, estimated cost $2.40.");
    // The planner's own label, said once and without the comparison.
    expect(describePlan({ ...summary, wallClock: "~44 min with 5 parallel workers vs ~193 min sequential" })).toContain("at once, about 44 min, estimated");
    expect(describePlan(readPlanSummary({}))).toMatch(/not ready/);
  });
});

describe("resolveConfig", () => {
  it("options win over environment, environment over defaults; unix sockets default into the profile", () => {
    const config = resolveConfig({ pipePath: "/tmp/x.sock" }, { EF_HARNESS_PROFILE: "/tmp/prof", EF_HARNESS_PIPE: "/tmp/y.sock" });
    expect(config.pipePath).toBe("/tmp/x.sock");
    // The config joins with the platform separator (backslashes on Windows), so the expectation joins the same way.
    expect(config.tokenPath).toBe(path.join("/tmp/prof", "session.token"));
    const fromEnv = resolveConfig({}, { EF_HARNESS_PROFILE: "/tmp/prof", EF_HARNESS_PIPE: "/tmp/y.sock" });
    expect(fromEnv.pipePath).toBe("/tmp/y.sock");
    if (process.platform !== "win32") expect(resolveConfig({}, { EF_HARNESS_PROFILE: "/tmp/prof" }).pipePath).toBe("/tmp/prof/harnessd.sock");
    // On Windows the default is the per-user named pipe, not a file in the profile.
    else expect(resolveConfig({}, { EF_HARNESS_PROFILE: "/tmp/prof" }).pipePath.startsWith("\\\\.\\pipe\\efharness-")).toBe(true);
  });
});
