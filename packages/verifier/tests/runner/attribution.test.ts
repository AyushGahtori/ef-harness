// covers: AREA-VERIFIER — the worker is told why a visible check failed, and never why a held-back one did
import { expect, it } from "vitest";
import { attributeVerificationFailure } from "../../src/runner/attribution.js";
import type { AttributionInput } from "../../src/runner/types.js";

const failed = (visibility: "visible" | "held_back"): string =>
  attributeVerificationFailure({
    checkId: "C-1",
    status: "fail",
    visibility,
    ruleId: null,
    signals: { plainMessage: "What happened (threw): unable to open database file." },
    flakyDisagreement: false,
  } as AttributionInput).workerMessage;

it("passes on the real error of a visible check", () => {
  expect(failed("visible")).toContain("unable to open database file");
});

it("keeps the reason of a held-back check to itself", () => {
  expect(failed("held_back")).not.toContain("database");
});
