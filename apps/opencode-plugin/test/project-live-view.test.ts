import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import type { HarnessdEvent } from "../src/server/harnessd/client.js";
import { catchUpLine, featuresFromResumeStatus } from "../src/server/catch-up.js";
import { PlanningFollower, type FollowDeps } from "../src/server/planning-follow.js";

// B10: a planning run is shown to every chat of its project, whoever started it. A chat attaches once per run, gets one
// catch-up line first, then the lines from then on. Recovery posts one Continue / Retry card per key.

// A follower holds an idle timer until it is stopped.
const followers: PlanningFollower[] = [];
afterEach(() => {
  for (const follower of followers.splice(0)) follower.stop();
});

const PROJECT = "proj-1";
const ev = (type: string, payload: Record<string, unknown>): HarnessdEvent => ({ seq: 1, type, payload }) as never;

interface Speak {
  readonly sessionID: string;
  readonly outcome: { text: string; follow?: { run: (write: (line: string) => void) => Promise<{ text: string }> }; question?: unknown };
}

function rig(options: { sessions?: string[]; busy?: boolean; features?: boolean; projectId?: string | null } = {}) {
  const bus = new EventEmitter();
  const sessions: string[] = [...(options.sessions ?? [])];
  let busy = options.busy ?? false;
  const spoken: Speak[] = [];
  const cards: Array<{ text: string; key: string }> = [];
  const deps: FollowDeps = {
    client: bus as never,
    sessions: () => sessions,
    busy: () => busy,
    speak: async (sessionID, outcome) => {
      spoken.push({ sessionID, outcome: outcome as never });
    },
    accepts: () => true,
    projectId: () => (options.projectId === undefined ? PROJECT : options.projectId),
    recoveryOffer: async (text, key) => {
      cards.push({ text, key });
      return { text, question: { toolCallId: `t-${cards.length}`, input: {} } } as never;
    },
    features:
      options.features === false
        ? undefined
        : async () => ({ cachedFeatureCount: 5, totalFeatureCount: 7 }),
    costUsd: () => 2.8,
    log: () => undefined,
    idleCloseMs: 60_000,
  };
  const follower = new PlanningFollower(deps);
  follower.start();
  followers.push(follower);
  return {
    bus,
    follower,
    spoken,
    cards,
    sessions,
    setBusy: (value: boolean) => {
      busy = value;
    },
  };
}

/** Lets pending catch-up reads and writer hand-offs run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("a run started without a chat streams into a chat that sends 'continue' (B10.1)", () => {
  it("the catch-up first, then the live lines from the attach on", async () => {
    const r = rig({ sessions: [] });
    // The run starts after the restart, with no chat open: the event is tracked, nothing is shown yet.
    r.bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "running", projectId: PROJECT }));
    r.bus.emit("event", ev("pipeline.activity", { stage: "planning", kind: "task", index: 34, total: 60, text: "Writing task 34 of 60: Login", projectId: PROJECT }));
    expect(r.spoken).toHaveLength(0);

    // The owner types "continue": the chat attaches.
    r.sessions.push("ses-continue");
    r.follower.attach("ses-continue");
    expect(r.spoken).toHaveLength(1);
    expect(r.spoken[0]!.sessionID).toBe("ses-continue");

    const lines: string[] = [];
    const closing = r.spoken[0]!.outcome.follow!.run((line) => lines.push(line));
    await settle();
    r.bus.emit("event", ev("model.thinking.started", { callId: "c9", label: "Task T-9", projectId: PROJECT }));
    r.bus.emit("event", ev("pipeline.plan_preview", { taskCount: 60, projectId: PROJECT }));
    await closing;

    expect(lines[0]).toBe("Planning is running: 5 of 7 features done, writing tasks (34 of 60), $2.80 so far.");
    expect(lines).toContain("Model call started: Task T-9");
    expect(lines.filter((line) => line.startsWith("Planning is running"))).toHaveLength(1);
  });
});

describe("two chats on one project both stream (B10.1)", () => {
  it("each chat gets the lines once; attaching a chat again does not add a second turn", async () => {
    const r = rig({ sessions: ["ses-a", "ses-b"] });
    r.bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "started", projectId: PROJECT }));
    expect(r.spoken.map((s) => s.sessionID)).toEqual(["ses-a", "ses-b"]);

    const linesA: string[] = [];
    const linesB: string[] = [];
    const closeA = r.spoken[0]!.outcome.follow!.run((line) => linesA.push(line));
    const closeB = r.spoken[1]!.outcome.follow!.run((line) => linesB.push(line));
    r.bus.emit("event", ev("model.thinking.started", { callId: "c1", label: "Task T-1", projectId: PROJECT }));
    r.bus.emit("event", ev("pipeline.plan_preview", { taskCount: 3, projectId: PROJECT }));
    await Promise.all([closeA, closeB]);

    expect(linesA).toEqual(linesB);
    expect(linesA.filter((line) => line === "Model call started: Task T-1")).toHaveLength(1);

    r.follower.attach("ses-a");
    r.follower.attach("ses-b");
    expect(r.spoken).toHaveLength(2);
  });
});

describe("a chat in another project gets nothing (B10.1)", () => {
  it("events that name another project are not shown here", () => {
    const r = rig({ sessions: ["ses-here"] });
    r.bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "started", projectId: "proj-other" }));
    r.bus.emit("event", ev("recovery.pipeline_resumed", { projectId: "proj-other", claimId: "x" }));
    expect(r.spoken).toHaveLength(0);
    expect(r.cards).toHaveLength(0);
  });

  it("a run with no chat of this project in the window opens no view", () => {
    const r = rig({ sessions: [] });
    r.bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "started", projectId: PROJECT }));
    r.bus.emit("event", ev("pipeline.activity", { stage: "planning", kind: "task", index: 2, total: 9, projectId: PROJECT }));
    expect(r.spoken).toHaveLength(0);
  });
});

describe("the catch-up line (B10.2)", () => {
  it("says the features done, the task being written, and the cost", () => {
    expect(
      catchUpLine({
        features: { cachedFeatureCount: 5, totalFeatureCount: 7 },
        task: { index: 34, total: 60 },
        stage: "planning",
        costUsd: 2.8,
      }),
    ).toBe("Planning is running: 5 of 7 features done, writing tasks (34 of 60), $2.80 so far.");
  });

  it("says only what it knows", () => {
    expect(catchUpLine({ features: null, task: null, stage: null, costUsd: null })).toBe("Planning is running.");
    expect(catchUpLine({ features: null, task: null, stage: "architecture", costUsd: null })).toBe("Planning is running: now in architecture.");
  });

  it("reads the feature counts out of resume.status and ignores anything else", () => {
    expect(featuresFromResumeStatus({ cachedFeatureCount: 5, totalFeatureCount: 7, label: "x" })).toEqual({
      cachedFeatureCount: 5,
      totalFeatureCount: 7,
    });
    expect(featuresFromResumeStatus({ label: "x" })).toBeNull();
    expect(featuresFromResumeStatus(null)).toBeNull();
  });

  it("a catch-up read that fails still lets the chat get the live lines", async () => {
    const bus = new EventEmitter();
    const spoken: Speak[] = [];
    // The chat opens after the run has started, so it attaches through the catch-up path.
    const sessions: string[] = [];
    const follower = new PlanningFollower({
      client: bus as never,
      sessions: () => sessions,
      busy: () => false,
      speak: async (sessionID, outcome) => void spoken.push({ sessionID, outcome: outcome as never }),
      accepts: () => true,
      projectId: () => PROJECT,
      features: async () => {
        throw new Error("daemon busy");
      },
      log: () => undefined,
      idleCloseMs: 60_000,
    });
    follower.start();
    followers.push(follower);
    bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "running", projectId: PROJECT }));
    sessions.push("ses-1");
    follower.attach("ses-1");
    const lines: string[] = [];
    const closing = spoken[0]!.outcome.follow!.run((line) => lines.push(line));
    await settle();
    bus.emit("event", ev("pipeline.plan_preview", { taskCount: 1, projectId: PROJECT }));
    await closing;
    expect(lines[0]).toBe("Planning is running: now in planning.");
  });
});

describe("a chat that attaches while a chat turn is busy waits for it (B10.1)", () => {
  it("attaches once the turns go idle, and not before", () => {
    const r = rig({ sessions: [], busy: true });
    r.bus.emit("event", ev("pipeline.stage", { stage: "planning", status: "running", projectId: PROJECT }));
    r.sessions.push("ses-late");
    r.follower.attach("ses-late");
    expect(r.spoken).toHaveLength(0);
    r.setBusy(false);
    r.follower.flushPending();
    expect(r.spoken.map((s) => s.sessionID)).toEqual(["ses-late"]);
  });
});

describe("the recovery card (B10.3)", () => {
  it("is posted once per recovery key, in the first chat that attaches", async () => {
    const r = rig({ sessions: [] });
    r.bus.emit("event", ev("recovery.pipeline_resumed", { projectId: PROJECT, claimId: "claim-9" }));
    expect(r.cards).toHaveLength(0);

    r.sessions.push("ses-a");
    r.follower.attach("ses-a");
    await settle();
    expect(r.cards).toEqual([expect.objectContaining({ key: `recovery:${PROJECT}:claim-9` })]);
    expect(r.spoken.filter((s) => s.outcome.question !== undefined).map((s) => s.sessionID)).toEqual(["ses-a"]);

    r.sessions.push("ses-b");
    r.follower.attach("ses-b");
    r.bus.emit("event", ev("recovery.pipeline_resumed", { projectId: PROJECT, claimId: "claim-9" }));
    await settle();
    expect(r.cards).toHaveLength(1);
    expect(r.spoken.filter((s) => s.outcome.question !== undefined)).toHaveLength(1);
  });

  it("the card offers Continue and Retry from where it stopped", async () => {
    const r = rig({ sessions: [] });
    r.bus.emit("event", ev("recovery.pipeline_resumed", { projectId: PROJECT, claimId: "claim-4" }));
    r.follower.attach("ses-a");
    await settle();
    expect(r.cards[0]!.text).toContain("Continue");
  });

  it("a new recovery claim gets its own card, and the chats that are open get it at once", async () => {
    const r = rig({ sessions: ["ses-a"] });
    r.bus.emit("event", ev("recovery.pipeline_resumed", { projectId: PROJECT, claimId: "claim-1" }));
    r.bus.emit("event", ev("recovery.pipeline_resumed", { projectId: PROJECT, claimId: "claim-2" }));
    await settle();
    expect(r.cards.map((c) => c.key)).toEqual([`recovery:${PROJECT}:claim-1`, `recovery:${PROJECT}:claim-2`]);
  });
});
