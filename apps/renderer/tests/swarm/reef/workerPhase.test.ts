import { describe, expect, it } from "vitest";
import {
  BENCH_PHASES,
  HANDOFF_PHASES,
  changesPhase,
  isBenchPhase,
  nextPhase,
  phaseForTruth,
  tableTarget,
  transitionKeys,
  type PhaseEvent,
  type TruthPhase,
  type WorkerPhase,
} from "../../../src/swarm/reef/director/workerPhase.js";

function eventForName(name: string): PhaseEvent {
  switch (name) {
    case "spawn":
      return { type: "spawn", inRoom: true };
    case "promote":
      return { type: "promote" };
    case "requested":
      return { type: "requested" };
    case "delivered":
      return { type: "delivered" };
    case "docked":
      return { type: "docked" };
    case "giveUp":
      return { type: "giveUp" };
    case "launched":
      return { type: "launched" };
    case "arrived":
      return { type: "arrived" };
    case "report":
      return { type: "report" };
    case "celebrated":
      return { type: "celebrated" };
    case "removed":
      return { type: "removed" };
    case "despawned":
      return { type: "despawned" };
    default:
      throw new Error(`unexpected event ${name}`);
  }
}

describe("workerPhase state machine", () => {
  it("walks every transition entry in the table", () => {
    const keys = transitionKeys();
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      const [from, eventName] = key.split("|") as [WorkerPhase, string];
      const expected = tableTarget(from, eventName);
      expect(expected).toBeDefined();
      expect(nextPhase(from, eventForName(eventName))).toBe(expected);
    }
  });

  it("never leaves arriving (or any non-bench phase) on a truth event", () => {
    const truthStatuses: readonly TruthPhase[] = ["arriving", "idle", "working", "waiting", "done", "error", "sleeping"];
    const nonBench: readonly WorkerPhase[] = ["standby", "arriving", ...HANDOFF_PHASES, "swimToBench", "despawning", "gone"];

    for (const phase of nonBench) {
      expect(isBenchPhase(phase)).toBe(false);
      for (const status of truthStatuses) {
        expect(nextPhase(phase, { type: "truth", phase: status })).toBe(phase);
      }
    }

    for (const bench of BENCH_PHASES) {
      expect(isBenchPhase(bench)).toBe(true);
      for (const status of truthStatuses) {
        expect(nextPhase(bench, { type: "truth", phase: status })).toBe(phaseForTruth(status));
      }
    }
    expect(phaseForTruth("arriving")).toBe("idle");
  });

  it("treats illegal events as no-ops", () => {
    expect(changesPhase("working", { type: "docked" })).toBe(false);
    expect(nextPhase("working", { type: "docked" })).toBe("working");
    expect(nextPhase("idle", { type: "despawned" })).toBe("idle");
    expect(nextPhase("arriving", { type: "giveUp" })).toBe("arriving");
    expect(nextPhase("gone", { type: "spawn", inRoom: false })).toBe("standby");
    expect(nextPhase("standby", { type: "promote" })).toBe("arriving");
  });

  it("does not reset a worker that already exists when a spawn event repeats", () => {
    expect(nextPhase("idle", { type: "spawn", inRoom: true })).toBe("idle");
    expect(nextPhase("working", { type: "spawn", inRoom: true })).toBe("working");
    expect(nextPhase("standby", { type: "spawn", inRoom: true })).toBe("standby");
    expect(nextPhase("standby", { type: "spawn", inRoom: false })).toBe("standby");
  });

  it("returns a reporting worker to its bench when the hand-off gives up", () => {
    expect(tableTarget("reporting", "giveUp")).toBe("swimToBench");
    expect(nextPhase("reporting", { type: "giveUp" })).toBe("swimToBench");
  });
});
