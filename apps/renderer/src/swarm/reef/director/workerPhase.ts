/**
 * The Octling state machine (spec §3.5). Pure: `nextPhase(phase, event)` returns the next phase, and unknown pairs
 * return the phase unchanged. The table is data, so the tests can walk every legal edge and check the illegal ones.
 *
 * Truth (the store) reaches the machine as `truth` events. Hand-off phases ignore truth until the worker is back at
 * a bench, so a status change during a hand-off is never lost; it is applied on arrival.
 */

export type WorkerPhase =
  | "standby"
  | "arriving"
  | "idle"
  | "working"
  | "waiting"
  | "done"
  | "error"
  | "sleeping"
  | "swimToTable"
  | "requesting"
  | "receiving"
  | "swimToBench"
  | "reporting"
  | "despawning"
  | "gone";

export type TruthPhase = "arriving" | "idle" | "working" | "waiting" | "done" | "error" | "sleeping";

export type PhaseEvent =
  | { readonly type: "spawn"; readonly inRoom: boolean }
  | { readonly type: "promote" }
  | { readonly type: "truth"; readonly phase: TruthPhase }
  | { readonly type: "requested" }
  | { readonly type: "delivered" }
  | { readonly type: "docked" }
  | { readonly type: "giveUp" }
  | { readonly type: "launched" }
  | { readonly type: "arrived" }
  | { readonly type: "report" }
  | { readonly type: "celebrated" }
  | { readonly type: "removed" }
  | { readonly type: "despawned" };

/** Phases that sit at a bench and show truth. */
export const BENCH_PHASES: readonly WorkerPhase[] = ["idle", "working", "waiting", "done", "error", "sleeping"];

/** Phases where truth is deferred: the worker is mid-hand-off and finishes it first. */
export const HANDOFF_PHASES: readonly WorkerPhase[] = ["swimToTable", "requesting", "receiving", "reporting"];

export function isBenchPhase(phase: WorkerPhase): boolean {
  return BENCH_PHASES.includes(phase);
}

/**
 * The bench phase a truth status shows. A worker whose status says "arriving" is already at its bench, so it shows
 * idle; the swim-in itself is driven by the arriving phase, not by the status.
 */
export function phaseForTruth(truth: TruthPhase): WorkerPhase {
  return truth === "arriving" ? "idle" : truth;
}

/**
 * Transition table. Keys are "phase|event". A missing key means the event is ignored in that phase.
 * Every removal path ends in despawning, so a removed worker always leaves visibly.
 */
const TABLE: Readonly<Record<string, WorkerPhase>> = {
  // Spawn and promotion.
  "gone|spawn": "arriving",
  "gone|removed": "gone",
  "standby|spawn": "standby",
  "standby|promote": "arriving",
  "standby|removed": "gone",
  "arriving|arrived": "idle",
  "arriving|removed": "despawning",

  // Truth is handled by nextPhase directly (see below). The celebration timer ends a DONE display.
  "done|celebrated": "sleeping",
  "idle|requested": "swimToTable",
  "working|requested": "swimToTable",
  "waiting|requested": "swimToTable",
  "done|requested": "swimToTable",
  "error|requested": "swimToTable",
  "sleeping|requested": "swimToTable",
  "idle|report": "reporting",
  "working|report": "reporting",
  "waiting|report": "reporting",
  "done|report": "reporting",
  "sleeping|report": "reporting",
  "error|report": "reporting",

  // Hand-off: request, dock, deliver, give up.
  "swimToTable|docked": "requesting",
  "swimToTable|delivered": "swimToTable",
  "requesting|delivered": "receiving",
  "requesting|giveUp": "swimToBench",
  "swimToTable|giveUp": "swimToBench",
  "receiving|launched": "swimToBench",
  "swimToBench|arrived": "idle",
  "reporting|docked": "swimToBench",
  "reporting|giveUp": "swimToBench",

  // Removal can interrupt anything that is in the room.
  "idle|removed": "despawning",
  "working|removed": "despawning",
  "waiting|removed": "despawning",
  "done|removed": "despawning",
  "error|removed": "despawning",
  "sleeping|removed": "despawning",
  "swimToTable|removed": "despawning",
  "requesting|removed": "despawning",
  "receiving|removed": "despawning",
  "swimToBench|removed": "despawning",
  "reporting|removed": "despawning",
  "despawning|despawned": "gone",
};

/** The next phase for an event. Unknown pairs keep the current phase. */
export function nextPhase(phase: WorkerPhase, event: PhaseEvent): WorkerPhase {
  if (event.type === "truth") {
    // Truth only lands at a bench. Mid-swim or mid-hand-off, it waits for the arrival (the director re-applies it).
    return isBenchPhase(phase) ? phaseForTruth(event.phase) : phase;
  }
  if (event.type === "spawn") {
    // A spawn only creates a worker that does not exist yet. A worker already in the room or on standby is left alone.
    if (phase !== "gone") return phase;
    return event.inRoom ? "arriving" : "standby";
  }
  return TABLE[`${phase}|${event.type}`] ?? phase;
}

/** Whether an event would change the phase. Used by the director to skip no-op work. */
export function changesPhase(phase: WorkerPhase, event: PhaseEvent): boolean {
  return nextPhase(phase, event) !== phase;
}

/** Every "from|event" pair in the table, for exhaustive tests. */
export function transitionKeys(): readonly string[] {
  return Object.keys(TABLE);
}

/** Looks up a raw table entry, so tests can assert on the data itself. */
export function tableTarget(phase: WorkerPhase, eventType: string): WorkerPhase | undefined {
  return TABLE[`${phase}|${eventType}`];
}
