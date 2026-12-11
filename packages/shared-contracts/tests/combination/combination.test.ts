// covers: AREA-CONTRACTS — combination domain contracts
import { describe, expect, it } from "vitest";
import {
  AUTHORITY_ORDER,
  COMBINATION_CHANNEL1_EVENT_TYPES,
  COMBINATION_OUTBOX_EVENT_TYPES,
  COMBINATION_RPC_METHODS,
  COMBINATION_STATUSES,
  CombinationStatusSchema,
  FINDING_CATEGORIES,
  FINDING_SEVERITIES,
  FindingCategorySchema,
  FindingSeveritySchema,
  SIZING_TIERS,
  SizingTierSchema,
} from "../../src/combination/index.js";
import {
  CombinationExecutorV1Schema,
  CombinationPlannerV1Schema,
  CombinationScoutV1Schema,
  IntegrationAuditorV1Schema,
  WaveGateAuditorV1Schema,
} from "../../src/prompts/index.js";
import { VALID_OUTPUTS } from "../prompts/fixtures.js";

describe("combination domain contracts", () => {
  it("exposes AUTHORITY_ORDER ranks 1 through 8 in strict ascending order", () => {
    expect(AUTHORITY_ORDER.map((entry) => entry.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    for (const entry of AUTHORITY_ORDER) {
      expect(entry.sources.length).toBeGreaterThan(0);
    }
  });

  it("validates closed enums and rejects unknown values", () => {
    for (const severity of FINDING_SEVERITIES) {
      expect(FindingSeveritySchema.parse(severity)).toBe(severity);
    }
    expect(() => FindingSeveritySchema.parse("critical")).toThrow();

    for (const category of FINDING_CATEGORIES) {
      expect(FindingCategorySchema.parse(category)).toBe(category);
    }
    expect(() => FindingCategorySchema.parse("OTHER")).toThrow();

    for (const status of COMBINATION_STATUSES) {
      expect(CombinationStatusSchema.parse(status)).toBe(status);
    }
    expect(() => CombinationStatusSchema.parse("DONE")).toThrow();

    for (const tier of SIZING_TIERS) {
      expect(SizingTierSchema.parse(tier)).toBe(tier);
    }
    expect(() => SizingTierSchema.parse("XL")).toThrow();
  });

  it("exposes all 11 RPC methods, 9 outbox events, and 6 Channel-1 events", () => {
    expect(COMBINATION_RPC_METHODS).toHaveLength(11);
    expect(COMBINATION_OUTBOX_EVENT_TYPES).toHaveLength(9);
    expect(COMBINATION_CHANNEL1_EVENT_TYPES).toHaveLength(6);
  });

  it("enforces strict closed schemas on all 5 @1 combination prompt contracts", () => {
    const pairs = [
      ["integration-auditor@1", IntegrationAuditorV1Schema],
      ["combination-planner@1", CombinationPlannerV1Schema],
      ["combination-scout@1", CombinationScoutV1Schema],
      ["combination-executor@1", CombinationExecutorV1Schema],
      ["wave-gate-auditor@1", WaveGateAuditorV1Schema],
    ] as const;

    for (const [id, schema] of pairs) {
      const valid = VALID_OUTPUTS[id];
      expect(schema.parse(valid)).toEqual(valid);
      expect(() => schema.parse({ ...valid, extraUnexpectedField: true })).toThrow();
      expect(schema.parse({ blocked: true, reason: "Missing upstream evidence." })).toEqual({
        blocked: true,
        reason: "Missing upstream evidence.",
      });
    }
  });
});
