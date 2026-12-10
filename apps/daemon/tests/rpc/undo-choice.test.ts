// covers: AREA-RPC — undo choice rpc restores the chosen checkpoint
import { describe, expect, it } from "vitest";
import { undoChoiceFor, undoOutcome } from "../../src/rpc/undo-rpc.js";

type OutcomeInput = Parameters<typeof undoOutcome>[0];

/**
 * `undo.execute` (MUST 8): "Undo together" passes the hard dependents to the integrator's engine as `dependents:
 * "undo_together"`. These tests pin the choice it builds and the outcome it reports, without a git fixture: the engine's own
 * rules (blocked without a dependents choice, cancel, in-flight) are the integrator's tests.
 */

function result(overrides: Partial<OutcomeInput>): OutcomeInput {
  return { landed: false, blockedReason: "", ...overrides };
}

describe("undo.execute choice", () => {
  it("a plain confirmed undo carries no dependents choice, so hard dependents still block it", () => {
    expect(undoChoiceFor({ apply: true, includeDependents: false })).toEqual({ apply: true, dataHandling: "keep_dormant" });
    expect(undoChoiceFor({ apply: true, includeDependents: false })).not.toHaveProperty("dependents");
  });

  it("Undo together (includeDependents: true) passes dependents undo_together", () => {
    expect(undoChoiceFor({ apply: true, includeDependents: true })).toEqual({
      apply: true,
      dataHandling: "keep_dormant",
      dependents: "undo_together",
    });
  });

  it("an unconfirmed request keeps apply false whatever the dependents choice is", () => {
    expect(undoChoiceFor({ apply: false, includeDependents: true }).apply).toBe(false);
    expect(undoChoiceFor({ apply: false, includeDependents: false }).apply).toBe(false);
  });
});

describe("undo.execute outcome", () => {
  it("a landed undo is reported as undone", () => {
    expect(undoOutcome(result({ landed: true }))).toEqual({ ok: true, undone: true });
  });

  it("a blocked undo is reported as not undone, with the engine's reason", () => {
    expect(undoOutcome(result({ landed: false, blockedReason: "Choose undo together or cancel undo" }))).toEqual({
      ok: false,
      undone: false,
      reason: "Choose undo together or cancel undo",
    });
  });

  it("a stopped in-flight feature with no reason says nothing was removed", () => {
    expect(undoOutcome(result({ landed: false, blockedReason: "" }))).toEqual({
      ok: false,
      undone: false,
      reason: "nothing was removed",
    });
  });
});
