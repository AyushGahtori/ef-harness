import { SWARM_PHASES } from "@ef-harness/shared-contracts/swarm-events.js";
import { budgetView, displayStatus, liveWorkers } from "../store/selectors.js";
import type { SwarmModel } from "../store/model.js";

/**
 * The Head's mood (spec §3.6). A pure function of the run state and the clock: no timers, no state of its own.
 * The caller evaluates it about once a second and passes the previous result back in, so the 2.5 s hold works.
 */

export type Mood = "angry" | "sad" | "curious" | "joyful" | "proud" | "happy" | "worried" | "focused" | "sleepy" | "neutral";

/** Highest priority first (spec §3.6). */
export const MOOD_PRIORITY: readonly Mood[] = [
  "angry",
  "sad",
  "curious",
  "joyful",
  "proud",
  "happy",
  "worried",
  "focused",
  "sleepy",
  "neutral",
];

export const MOOD_WORD: Readonly<Record<Mood, string>> = {
  angry: "Angry",
  sad: "Sad",
  curious: "Curious",
  joyful: "Joyful",
  proud: "Proud",
  happy: "Happy",
  worried: "Worried",
  focused: "Focused",
  sleepy: "Sleepy",
  neutral: "Calm",
};

/** The face does not change faster than this (spec §3.6, "min hold 2.5s"). */
export const MOOD_HOLD_MS = 2_500;
export const ANGRY_FAILURE_COUNT = 2;
export const ANGRY_WINDOW_MS = 60_000;
export const SAD_WINDOW_MS = 30_000;
export const JOY_WINDOW_MS = 4_000;
export const SLEEPY_IDLE_MS = 120_000;

export interface MoodState {
  readonly mood: Mood;
  /** Wall-clock ms when this mood began. */
  readonly since: number;
}

/** Every mood whose trigger matches right now, before priority is applied. Used by tests and by the Head's detail view. */
export function matchingMoods(model: SwarmModel, now: number): ReadonlySet<Mood> {
  const matches = new Set<Mood>();
  const recentFailures = (windowMs: number): number =>
    model.failures.filter((failure) => now - failure.at < windowMs).length;

  // angry: >= 2 failures in 60 s, budget exceeded, or the build broken.
  const budget = budgetView(model);
  const buildBroken = Object.values(model.threads).some((thread) => thread.phase === "build" && thread.status === "failed");
  if (recentFailures(ANGRY_WINDOW_MS) >= ANGRY_FAILURE_COUNT || budget.level === "red" || buildBroken) {
    matches.add("angry");
  }

  // sad: one failure in 30 s, or a worker that crashed in the last 30 s.
  const crashed = liveWorkers(model).some(
    (worker) => worker.status === "error" && now - worker.statusAt < SAD_WINDOW_MS,
  );
  if (recentFailures(SAD_WINDOW_MS) >= 1 || crashed) matches.add("sad");

  // curious: a question is waiting for the user.
  if (model.questions.length > 0) matches.add("curious");

  // joyful: a phase completed in the last 4 s.
  if (model.lastPhaseAt !== null && now - model.lastPhaseAt < JOY_WINDOW_MS) matches.add("joyful");

  // proud: every pipeline phase is done.
  if (SWARM_PHASES.every((phase) => Object.hasOwn(model.phasesDone, phase))) matches.add("proud");

  // happy: a task completed in the last 4 s.
  if (model.lastTaskCompletedAt !== null && now - model.lastTaskCompletedAt < JOY_WINDOW_MS) matches.add("happy");

  // worried: retries in flight, or the budget at 80% or more. Reaching 100% is already angry.
  const retrying = Object.values(model.taskStates).some((state) => state === "retrying");
  if (retrying || budget.level !== "ok") matches.add("worried");

  // focused: at least one worker is running.
  if (liveWorkers(model).some((worker) => displayStatus(worker) === "working")) matches.add("focused");

  // sleepy: no events for 2 minutes.
  if (model.lastEventAt !== null && now - model.lastEventAt >= SLEEPY_IDLE_MS) matches.add("sleepy");

  return matches;
}

/**
 * The mood before the hold is applied. An empty run is curious (spec §12, "No context yet: Head curious").
 * Otherwise the highest-priority match wins, and neutral is the fallback.
 */
export function pickMood(model: SwarmModel, now: number): Mood {
  if (model.appliedCount === 0) return "curious";
  const matches = matchingMoods(model, now);
  return MOOD_PRIORITY.find((mood) => matches.has(mood)) ?? "neutral";
}

/**
 * Applies the 2.5 s minimum hold. A new mood replaces the previous one only after the previous one has held for
 * MOOD_HOLD_MS. A clock that moved backwards does not freeze the face: a negative elapsed time counts as expired.
 */
export function computeMood(model: SwarmModel, now: number, previous: MoodState | null): MoodState {
  const candidate = pickMood(model, now);
  if (previous === null) return { mood: candidate, since: now };
  if (candidate === previous.mood) return previous;
  const elapsed = now - previous.since;
  if (elapsed >= 0 && elapsed < MOOD_HOLD_MS) return previous;
  return { mood: candidate, since: now };
}
