import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { formatElapsed, LiveProgress } from "../src/server/live-progress.js";
import { PlanningFollower } from "../src/server/planning-follow.js";
import { failureDetails, ProgressFeed } from "../src/server/progress.js";
import { headerPhase } from "../src/server/rpc-handlers.js";
import { phaseLabel } from "../src/gui/view-model.js";
import type { HarnessdEvent } from "../src/server/harnessd/client.js";

// A follower holds an idle timer until it is stopped.
const followers: PlanningFollower[] = [];
afterEach(() => {
  for (const follower of followers.splice(0)) follower.stop();
});

let seq = 0;
const ev = (type: string, payload: Record<string, unknown>): HarnessdEvent => ({ seq: (seq += 1), id: `e${String(seq)}`, type, payload }) as unknown as HarnessdEvent;

describe("LiveProgress", () => {
  it("shows the step, a timer on heartbeats (not every 5 s), model calls with tokens and cost, and the finish", () => {
    const progress = new LiveProgress({ timerEveryMs: 15_000, costUsd: () => 1.84 });
    expect(progress.ingest(ev("pipeline.stage", { stage: "architecture", status: "started" }), 0)).toEqual(["Writing the architecture…"]);
    expect(progress.ingest(ev("model.thinking.started", { callId: "c1", label: "Architecture draft" }), 1))
      .toEqual(["Model call started: Architecture draft"]);
    expect(progress.ingest(ev("pipeline.stage", { stage: "architecture", status: "running", elapsedMs: 5_000 }), 5_000)).toEqual([]);
    const timer = progress.ingest(ev("pipeline.stage", { stage: "architecture", status: "running", elapsedMs: 130_000 }), 16_000);
    expect(timer).toEqual(["Writing the architecture… 2m 10s ($1.84)"]);
    const done = progress.ingest(ev("model.thinking.completed", { callId: "c1", elapsedMs: 4_000, reasoningTokens: 100, outputTokens: 200, status: "completed" }), 17_000);
    expect(done[0]).toBe("Model call finished: Architecture draft in 4s (300 tokens, 300 total, $1.84 so far)");
    expect(progress.ingest(ev("pipeline.stage", { stage: "architecture", status: "slow", elapsedMs: 120_000 }))[0]).toContain("taking longer than usual");
    expect(progress.ingest(ev("pipeline.stage", { stage: "planning", status: "complete", elapsedMs: 61_000 }))[0]).toContain("done in 1m 01s");
    expect(progress.result).toMatchObject({ kind: "done" });
  });
  it("records a failure as the end, with the reason", () => {
    const progress = new LiveProgress();
    progress.ingest(ev("pipeline.failed", { stage: "planning", message: "gate rejected" }));
    expect(progress.result).toEqual({ kind: "failed", text: "Planning stopped at planning: gate rejected" });
  });
  it("formats elapsed time", () => {
    expect([formatElapsed(45_000), formatElapsed(130_000), formatElapsed(3_900_000)]).toEqual(["45s", "2m 10s", "1h 05m"]);
  });
});

describe("PlanningFollower", () => {
  function setup(busy = false) {
    const bus = new EventEmitter();
    const outcomes: Array<{ text: string; follow?: { run: (write: (line: string) => void) => Promise<{ text: string }> } }> = [];
    const follower = new PlanningFollower({
      client: bus as never,
      sessions: () => ["s1"],
      busy: () => busy,
      speak: async (_session, outcome) => void outcomes.push(outcome as never),
      accepts: () => true,
      log: () => undefined,
    });
    follower.start();
    followers.push(follower);
    return { bus, outcomes };
  }
  it("opens a live turn when a planning stage starts with no chat turn running, streams lines and closes with the duration", async () => {
    const { bus, outcomes } = setup();
    bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "started" }));
    expect(outcomes).toHaveLength(1);
    const lines: string[] = [];
    const closing = outcomes[0]!.follow!.run((line) => lines.push(line));
    bus.emit("event", ev("model.thinking.started", { callId: "c", label: "Task T-1" }));
    bus.emit("event", ev("pipeline.plan_preview", { taskCount: 3 }));
    expect((await closing).text).toContain("The plan is ready");
    expect(lines).toEqual(["Planning the tasks…", "Model call started: Task T-1"]);
  });
  it("ends a failed run with the reason and /retry", async () => {
    const { bus, outcomes } = setup();
    bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "running", elapsedMs: 1 }));
    const closing = outcomes[0]!.follow!.run(() => undefined);
    bus.emit("event", ev("pipeline.failed", { stage: "planning", message: "boom" }));
    expect((await closing).text).toMatch(/boom[\s\S]*\/retry/);
  });
  it("does not open a second turn while one is active, nor when a chat turn is busy", () => {
    const first = setup();
    first.bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "started" }));
    first.bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "running" }));
    expect(first.outcomes).toHaveLength(1);
    const busy = setup(true);
    busy.bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "started" }));
    expect(busy.outcomes).toHaveLength(0);
  });
});

describe("a retry that started outside the chat", () => {
  it("posts a 'Planning resumed' line after a failure, once, when a stage starts again", async () => {
    const bus = new EventEmitter();
    const posted: string[] = [];
    const feed = new ProgressFeed(bus as never, () => ["s1"], async (input) => void posted.push(input.text), () => undefined);
    feed.start();
    bus.emit("event", ev("pipeline.failed", { stage: "planning", message: "x" }));
    bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "started" }));
    bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "started" }));
    await feed.drain();
    expect(posted.filter((text) => text.includes("Planning resumed"))).toHaveLength(1);
  });
});

describe("header and failure details", () => {
  it("says Planning stopped instead of Discovering after a planning failure", () => {
    expect(phaseLabel(headerPhase("discovering", true))).toBe("Planning stopped · Retry");
    expect(headerPhase("discovering", false)).toBe("discovering");
    expect(headerPhase("building", true)).toBe("building");
  });
  it("keeps the backslashes in the log path (it lost them before)", () => {
    const text = failureDetails({}, { LOCALAPPDATA: "C:/Users/a/AppData/Local" } as never);
    expect(text).toContain("EFHarness-dev");
    expect(text).toMatch(/logs.harnessd[.]jsonl/);
  });
});
