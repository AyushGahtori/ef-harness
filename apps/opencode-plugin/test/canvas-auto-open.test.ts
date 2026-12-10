import { describe, expect, it } from "vitest";
import { CanvasAutoOpen } from "../src/server/canvas-auto-open.js";
import type { HarnessdEvent } from "../src/server/harnessd/client.js";
import { milestoneFor } from "../src/server/progress.js";

const ev = (type: string, payload: Record<string, unknown>, seq = 1, projectId = "p1"): HarnessdEvent =>
  ({ seq, type, payload, projectId }) as HarnessdEvent;

const architectureDone = (workItemId = "w1", extra: Record<string, unknown> = {}) =>
  ev("pipeline.stage", { stage: "architecture", status: "complete", workItemId, projectId: "p1", ...extra }, 10);
const published = (workItemId = "w1", revisionId = "r1") =>
  ev("canvas.architecture.published", { projectId: "p1", workItemId, revisionId, nodeCount: 12, edgeCount: 20 }, 11);

function setup(accepts: (event: HarnessdEvent) => boolean = () => true) {
  const opened: string[] = [];
  const auto = new CanvasAutoOpen({ open: (panel) => opened.push(panel), accepts });
  return { opened, auto };
}

describe("CanvasAutoOpen: the Canvas opens once per run, for live architecture events", () => {
  it("opens the Canvas once for one live architecture event", () => {
    const { opened, auto } = setup();
    expect(auto.onEvent(architectureDone(), true)).toBe(true);
    expect(opened).toEqual(["canvas"]);
  });

  it("opens once when both the stage completion and the publish event arrive for the same run", () => {
    const { opened, auto } = setup();
    auto.onEvent(architectureDone("w1"), true);
    auto.onEvent(published("w1", "r1"), true);
    expect(opened).toEqual(["canvas"]);
  });

  it("opens again for a later run of the same project", () => {
    const { opened, auto } = setup();
    auto.onEvent(architectureDone("w1"), true);
    auto.onEvent(architectureDone("w2"), true);
    expect(opened).toHaveLength(2);
  });

  it("does not open for a replayed event, and ignores other stages and other projects", () => {
    const { opened, auto } = setup((event) => event.projectId === "p1");
    expect(auto.onEvent(architectureDone("w1"), false)).toBe(false);
    expect(auto.onEvent(published("w1"), false)).toBe(false);
    expect(auto.onEvent(ev("pipeline.stage", { stage: "planning", status: "complete", workItemId: "w1" }), true)).toBe(false);
    expect(auto.onEvent(ev("pipeline.stage", { stage: "architecture", status: "started", workItemId: "w1" }), true)).toBe(false);
    expect(auto.onEvent(ev("pipeline.stage", { stage: "architecture", status: "complete", workItemId: "w9" }, 4, "other"), true)).toBe(false);
    expect(opened).toEqual([]);
  });
});

describe("catching up: events replayed by the client's subscribe are history", () => {
  it("does not open the Canvas for a replayed architecture event, and does for a live one", () => {
    const { opened, auto } = setup();
    // `live` is `!client.catchingUp`: true only once the subscribe batch that replays missed events has been read.
    let catchingUp = true;
    auto.onEvent(architectureDone("w1"), !catchingUp);
    expect(opened).toEqual([]);
    catchingUp = false;
    auto.onEvent(published("w1"), !catchingUp);
    expect(opened).toEqual(["canvas"]);
  });
});

describe("the architecture-ready chat line names /canvas", () => {
  it("says Architecture ready with the component count when the payload has it", () => {
    expect(milestoneFor(ev("pipeline.stage", { stage: "architecture", status: "complete", nodeCount: 12, edgeCount: 20 }))?.text).toBe(
      "Architecture ready (12 components). Opening it in the Canvas panel — or type /canvas.",
    );
    expect(milestoneFor(ev("pipeline.stage", { stage: "architecture", status: "complete" }))?.text).toBe(
      "Architecture ready. Opening it in the Canvas panel — or type /canvas.",
    );
  });
});
