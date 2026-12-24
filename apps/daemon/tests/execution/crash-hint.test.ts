// covers: a worker whose code crashed on a hidden example is told how it crashed
import { expect, it } from "vitest";
import { buildHintLadderFeedback } from "../../src/execution/build-coordinator-task.js";
import { whatHappened } from "../../src/execution/build-coordinator-verify.js";

const crashed = { failure: "threw", detail: "Cannot read properties of null (reading 'trim')", observed: null };
const hint = (observed: unknown, step: number): string =>
  buildHintLadderFeedback(undefined as never, [{ checkId: "hb-1", failureType: "wrong_value", expected: "throws INVALID_OWNER", observed }] as never, step);

it("names the crash from the first hint on, and the expected answer only in the second", () => {
  const seen = whatHappened(crashed);
  expect(hint(seen, 1)).toContain("reading 'trim'");
  expect(hint(seen, 1)).not.toContain("INVALID_OWNER");
  expect(hint(seen, 2)).toContain("reading 'trim'");
  expect(hint(seen, 2)).toContain("INVALID_OWNER");
});

it("leaves an ordinary wrong value alone", () => {
  expect(whatHappened({ failure: "assertion", detail: "x", observed: 3 })).toBe(3);
  expect(hint(3, 1)).toBe("Hint Step 1: check hb-1 failed (wrong_value).");
});
