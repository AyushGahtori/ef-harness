// covers: AREA-VERIFY — binds AcceptanceChecks through RedBeforeGreenBlindBinder and blocks false greens
// System tier: the binder type-checks the snapshots with the TypeScript compiler (about 2 s), so it is not a fast test.
import { describe, expect, it } from "vitest";
import { EF_HARNESS_CONTRACT_STUB_NOT_IMPLEMENTED } from "@ef-harness/verifier";
import { RedBeforeGreenBlindBinder, VacuousSealedCheckError } from "../../src/feature-integrator/index.js";
import type { CodeSnapshot, SealedCheck } from "../../src/feature-integrator/index.js";

function snapshot(label: "base" | "feature", files: Record<string, string>): CodeSnapshot {
  return { label, commit: label, files: new Map(Object.entries(files)) };
}

describe("FeatureJourneyGate binding (system)", () => {
  it("binds AcceptanceChecks through RedBeforeGreenBlindBinder and blocks false greens", async () => {
    const binder = new RedBeforeGreenBlindBinder();
    const checkWithAcceptance: SealedCheck = {
      id: "sealed-contract",
      acceptanceCheck: {
        checkId: "sealed-contract",
        checkVersion: "1",
        entries: [
          {
            kind: "exported_function",
            surface: "user_facing",
            name: "greet",
            exportName: "greet",
            signature: "export function greet(name: string): string",
            modulePath: "src/greet.ts",
          },
        ],
        input: "Ada",
        setupInstructions: "",
        expected: "Hello, Ada",
        observationsSchema: { fields: [{ name: "greeting", type: "string" }] },
      },
      run() {
        return { pass: true, observed: "ok" };
      },
    };
    const boundValid = await binder.bind(checkWithAcceptance, {
      base: snapshot("base", {
        "src/greet.ts": `export function greet() { throw new Error(${JSON.stringify(EF_HARNESS_CONTRACT_STUB_NOT_IMPLEMENTED)}); }\n`,
      }),
      feature: snapshot("feature", {
        "src/greet.ts": 'export function greet(name: string) { return `Hello, ${name}`; }\n',
      }),
    });
    expect(await boundValid.run(snapshot("feature", {}))).toEqual({ pass: true, observed: "ok" });

    await expect(
      binder.bind(checkWithAcceptance, {
        base: snapshot("base", {
          "src/greet.ts": 'export function greet(name: string) { return `Hello, ${name}`; }\n',
        }),
        feature: snapshot("feature", {}),
      }),
    ).rejects.toThrow(VacuousSealedCheckError);
  });
});
