import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { reduce } from "../../src/swarm/store/reducer.js";
import { createSwarmModel, type SwarmModel } from "../../src/swarm/store/model.js";
import {
  JOY_WINDOW_MS,
  MOOD_HOLD_MS,
  MOOD_PRIORITY,
  MOOD_WORD,
  SAD_WINDOW_MS,
  SLEEPY_IDLE_MS,
  computeMood,
  matchingMoods,
  pickMood,
  type Mood,
  type MoodState,
} from "../../src/swarm/mood/moodEngine.js";
import { envelope, PROJECT, T0 } from "./fixtures.js";

const NOW = T0 + 600_000;
const PHASES = ["discovery", "spec", "architecture", "planning", "build"] as const;

function build(events: SwarmEvent[]): SwarmModel {
  let model = createSwarmModel(PROJECT);
  events.forEach((event, index) => {
    model = reduce(model, envelope(index + 1, event));
  });
  return model;
}

const started = (at: number): SwarmEvent => ({ t: "swarm.started", at, goal: { title: "Goal", summary: "Summary" }, phases: [] });
const spawn = (id: string, at: number): SwarmEvent => ({
  t: "worker.spawned",
  at,
  worker: { id, handle: id, hueSlot: 0, role: "builder", model: "model-z", threadId: null },
});
const status = (id: string, value: "working" | "idle" | "error", at: number): SwarmEvent => ({ t: "worker.status", at, id, status: value });
const failed = (at: number, retrying = false): SwarmEvent => ({ t: "task.failed", at, id: "w1", taskId: `t-${String(at)}`, error: "boom", retrying });
const completed = (at: number): SwarmEvent => ({ t: "task.completed", at, id: "w1", taskId: `c-${String(at)}`, summary: "done" });
const phaseDone = (phase: (typeof PHASES)[number], at: number): SwarmEvent => ({ t: "phase.completed", at, phase });
const budget = (usedUsd: number, limitUsd: number, at: number): SwarmEvent => ({ t: "budget.updated", at, usedUsd, limitUsd, tokens: 1 });
const question = (at: number): SwarmEvent => ({ t: "question.pending", at, questionId: "q-1", text: "Which database?" });

function moodOf(model: SwarmModel, now: number = NOW): Mood {
  return pickMood(model, now);
}

describe("moodEngine: the mood table", () => {
  it("has ten moods in the spec priority order, each with a visible word", () => {
    expect(MOOD_PRIORITY).toEqual(["angry", "sad", "curious", "joyful", "proud", "happy", "worried", "focused", "sleepy", "neutral"]);
    for (const mood of MOOD_PRIORITY) expect(MOOD_WORD[mood]).toBeTruthy();
    expect(MOOD_WORD.neutral).toBe("Calm");
  });

  it("an empty run is curious (Head curious, spec §12)", () => {
    expect(moodOf(createSwarmModel(PROJECT))).toBe("curious");
  });

  it("a run with events and no trigger is neutral", () => {
    expect(moodOf(build([started(NOW)]))).toBe("neutral");
  });
});

describe("moodEngine: one case per mood", () => {
  it("angry: two failures inside 60 s", () => {
    const model = build([spawn("w1", NOW - 20_000), failed(NOW - 10_000), failed(NOW - 5_000)]);
    expect(moodOf(model)).toBe("angry");
  });

  it("angry: the budget is exceeded", () => {
    expect(moodOf(build([budget(11, 10, NOW)]))).toBe("angry");
  });

  it("angry: a build thread has failed", () => {
    const model = build([
      { t: "thread.upserted", at: NOW, thread: { id: "t-b", title: "Build", phase: "build", status: "failed", description: "", done: 0, total: 1 } },
    ]);
    expect(moodOf(model)).toBe("angry");
  });

  it("sad: one failure inside 30 s", () => {
    const model = build([spawn("w1", NOW - 20_000), failed(NOW - 10_000)]);
    expect(matchingMoods(model, NOW).has("sad")).toBe(true);
    expect(matchingMoods(model, NOW).has("angry")).toBe(false);
    expect(moodOf(model)).toBe("sad");
  });

  it("sad: a worker crashed inside 30 s", () => {
    const model = build([spawn("w1", NOW - 40_000), status("w1", "error", NOW - 5_000)]);
    expect(moodOf(model)).toBe("sad");
  });

  it("curious: a question is waiting for the user", () => {
    expect(moodOf(build([started(NOW - 1_000), question(NOW)]))).toBe("curious");
  });

  it("joyful: a phase completed inside 4 s", () => {
    expect(moodOf(build([phaseDone("discovery", NOW - 1_000)]))).toBe("joyful");
  });

  it("proud: every pipeline phase is done and the last one is older than 4 s", () => {
    const model = build(PHASES.map((phase) => phaseDone(phase, NOW - 60_000)));
    expect(matchingMoods(model, NOW).has("proud")).toBe(true);
    expect(moodOf(model)).toBe("proud");
  });

  it("happy: a task completed inside 4 s", () => {
    expect(moodOf(build([spawn("w1", NOW - 2_000), completed(NOW - 1_000)]))).toBe("happy");
  });

  it("worried: a task is retrying", () => {
    const model = build([spawn("w1", NOW - 120_000), failed(NOW - 120_000, true), status("w1", "idle", NOW)]);
    expect(matchingMoods(model, NOW)).toEqual(new Set<Mood>(["worried"]));
    expect(moodOf(model)).toBe("worried");
  });

  it("worried: the budget is above 80% but not exceeded", () => {
    const model = build([budget(9, 10, NOW)]);
    expect(matchingMoods(model, NOW).has("worried")).toBe(true);
    expect(matchingMoods(model, NOW).has("angry")).toBe(false);
    expect(moodOf(model)).toBe("worried");
  });

  it("focused: a worker is working and nothing above it applies", () => {
    expect(moodOf(build([spawn("w1", NOW - 1_000), status("w1", "working", NOW)]))).toBe("focused");
  });

  it("sleepy: no events for two minutes and no worker running", () => {
    expect(moodOf(build([started(NOW - SLEEPY_IDLE_MS)]))).toBe("sleepy");
  });
});

describe("moodEngine: priority conflicts", () => {
  it("angry beats everything it overlaps with", () => {
    const model = build([spawn("w1", NOW - 20_000), status("w1", "working", NOW - 15_000), failed(NOW - 10_000), failed(NOW - 5_000), question(NOW)]);
    expect(matchingMoods(model, NOW).has("focused")).toBe(true);
    expect(matchingMoods(model, NOW).has("curious")).toBe(true);
    expect(moodOf(model)).toBe("angry");
  });

  it("sad beats curious and focused", () => {
    const model = build([spawn("w1", NOW - 20_000), status("w1", "working", NOW - 15_000), question(NOW - 5_000), failed(NOW - 10_000)]);
    expect(moodOf(model)).toBe("sad");
  });

  it("joyful beats proud when a phase finished in the last 4 s", () => {
    const model = build([...PHASES.slice(0, 4).map((phase) => phaseDone(phase, NOW - 60_000)), phaseDone("build", NOW - 1_000)]);
    expect(matchingMoods(model, NOW).has("proud")).toBe(true);
    expect(matchingMoods(model, NOW).has("joyful")).toBe(true);
    expect(moodOf(model)).toBe("joyful");
  });

  it("happy beats focused", () => {
    const model = build([spawn("w1", NOW - 3_000), status("w1", "working", NOW - 2_500), completed(NOW - 1_000)]);
    expect(moodOf(model)).toBe("happy");
  });
});

describe("moodEngine: window boundaries", () => {
  it("a failure exactly 60 s old no longer counts toward angry", () => {
    const model = build([spawn("w1", NOW - 70_000), failed(NOW - 60_000), failed(NOW - 10_000)]);
    expect(matchingMoods(model, NOW).has("angry")).toBe(false);
  });

  it("a failure 59.999 s old still counts toward angry", () => {
    const model = build([spawn("w1", NOW - 70_000), failed(NOW - 59_999), failed(NOW - 10_000)]);
    expect(matchingMoods(model, NOW).has("angry")).toBe(true);
  });

  it("a failure exactly 30 s old no longer counts toward sad", () => {
    const model = build([spawn("w1", NOW - 40_000), failed(NOW - SAD_WINDOW_MS)]);
    expect(matchingMoods(model, NOW).has("sad")).toBe(false);
  });

  it("a failure 29.999 s old still counts toward sad", () => {
    const model = build([spawn("w1", NOW - 40_000), failed(NOW - 29_999)]);
    expect(matchingMoods(model, NOW).has("sad")).toBe(true);
  });

  it("a phase exactly 4 s old is no longer joyful", () => {
    const model = build([phaseDone("discovery", NOW - JOY_WINDOW_MS)]);
    expect(matchingMoods(model, NOW).has("joyful")).toBe(false);
  });

  it("a task 3.999 s old is still happy, and exactly 4 s old is not", () => {
    expect(matchingMoods(build([completed(NOW - 3_999)]), NOW).has("happy")).toBe(true);
    expect(matchingMoods(build([completed(NOW - JOY_WINDOW_MS)]), NOW).has("happy")).toBe(false);
  });

  it("sleepy begins at exactly 120 s without events, not a millisecond earlier", () => {
    expect(matchingMoods(build([started(NOW - SLEEPY_IDLE_MS + 1)]), NOW).has("sleepy")).toBe(false);
    expect(matchingMoods(build([started(NOW - SLEEPY_IDLE_MS)]), NOW).has("sleepy")).toBe(true);
  });

  it("a worker crash older than 30 s does not make the Head sad", () => {
    const model = build([spawn("w1", NOW - 60_000), status("w1", "error", NOW - SAD_WINDOW_MS)]);
    expect(matchingMoods(model, NOW).has("sad")).toBe(false);
  });

  it("budget below 80% is not worried; at 80% and above it is (coordinator warning threshold)", () => {
    expect(matchingMoods(build([budget(7.99, 10, NOW)]), NOW).has("worried")).toBe(false);
    expect(matchingMoods(build([budget(8, 10, NOW)]), NOW).has("worried")).toBe(true);
    expect(matchingMoods(build([budget(9.99, 10, NOW)]), NOW).has("worried")).toBe(true);
  });

  it("reaching 100% of the limit makes the Head angry", () => {
    expect(matchingMoods(build([budget(10, 10, NOW)]), NOW).has("angry")).toBe(true);
    expect(matchingMoods(build([budget(9.99, 10, NOW)]), NOW).has("angry")).toBe(false);
  });

  it("a budget with no limit (0) never makes the Head angry or worried", () => {
    const model = build([budget(999, 0, NOW)]);
    expect(matchingMoods(model, NOW).has("angry")).toBe(false);
    expect(matchingMoods(model, NOW).has("worried")).toBe(false);
  });
});

describe("moodEngine: the 2.5 s hold", () => {
  const curiousModel = build([started(NOW - 1_000), question(NOW - 1_000)]);
  const neutral: MoodState = { mood: "neutral", since: NOW - 1_000 };

  it("keeps the previous mood while it has held for less than 2.5 s", () => {
    const next = computeMood(curiousModel, neutral.since + MOOD_HOLD_MS - 1, neutral);
    expect(next).toBe(neutral);
  });

  it("switches once the previous mood has held for exactly 2.5 s", () => {
    const at = neutral.since + MOOD_HOLD_MS;
    expect(computeMood(curiousModel, at, neutral)).toEqual({ mood: "curious", since: at });
  });

  it("returns the same object when the candidate equals the current mood", () => {
    const current: MoodState = { mood: "curious", since: NOW - 10_000 };
    expect(computeMood(curiousModel, NOW, current)).toBe(current);
  });

  it("starts a mood immediately when there is no previous one", () => {
    expect(computeMood(curiousModel, NOW, null)).toEqual({ mood: "curious", since: NOW });
  });

  it("a clock that moved backwards does not freeze the face", () => {
    const future: MoodState = { mood: "neutral", since: NOW + 5_000 };
    expect(computeMood(curiousModel, NOW, future)).toEqual({ mood: "curious", since: NOW });
  });

  it("a flicker back to the old mood within the hold does not reset the timer", () => {
    const calm = build([started(NOW)]);
    const first = computeMood(calm, 10_000, null);
    const flicker = computeMood(curiousModel, 10_500, first);
    expect(flicker).toBe(first);
    const back = computeMood(calm, 11_000, flicker);
    expect(back).toBe(first);
  });
});
