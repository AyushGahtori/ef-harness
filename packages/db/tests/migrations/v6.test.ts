import { describe, expect, it } from "vitest";
import {
  GLOBAL_COMBINATION_HANDOFFS_MIGRATION_NAME,
  STATE_V6_MIGRATION_NAME,
  globalCombinationHandoffsMigration,
  productionMigrations,
  stateV6Migration,
} from "../../src/migrations/index.js";
import { validateMigrationRegistry } from "../../src/migrations/registry.js";

describe("v6 combination subsystem migrations", () => {
  it("registers state v7 and global v4 migrations and passes registry validation", () => {
    expect(stateV6Migration.version).toBe(7);
    expect(stateV6Migration.targetDb).toBe("state");
    expect(stateV6Migration.name).toBe(STATE_V6_MIGRATION_NAME);

    expect(globalCombinationHandoffsMigration.version).toBe(4);
    expect(globalCombinationHandoffsMigration.targetDb).toBe("global");
    expect(globalCombinationHandoffsMigration.name).toBe(
      GLOBAL_COMBINATION_HANDOFFS_MIGRATION_NAME,
    );

    expect(productionMigrations).toContain(stateV6Migration);
    expect(productionMigrations.at(-1)).toBe(globalCombinationHandoffsMigration);
    expect(() => validateMigrationRegistry(productionMigrations)).not.toThrow();
  });
});
