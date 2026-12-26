// covers: AREA-PLAN — an address nobody else uses is used by the feature that offers it, without asking the architect again
import { describe, expect, it } from "vitest";
import { normalizeArchitectDraft } from "../../src/system-arch/draft-normalize.js";

const consumersOf = (contract: object): unknown => (normalizeArchitectDraft({ contracts: [contract] }).value.contracts as { consumers: unknown }[])[0]!.consumers;

describe("who uses an address", () => {
  it("is the feature itself when the list is empty or left out", () => {
    expect(consumersOf({ id: "contract:sign-in", producer: "F-Members", consumers: [] })).toEqual(["F-Members"]);
    expect(consumersOf({ id: "contract:sign-in", producer: "F-Members" })).toEqual(["F-Members"]);
  });

  it("stays as the architect wrote it otherwise", () => {
    expect(consumersOf({ id: "contract:session", producer: "F-Members", consumers: ["F-Trainings"] })).toEqual(["F-Trainings"]);
    expect(consumersOf({ id: "contract:nobody", consumers: [] })).toEqual([]);
  });
});
