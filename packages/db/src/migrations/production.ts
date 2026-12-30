import type { MigrationDefinition } from "./types.js";
import { codeIndexV2Migration, globalFootprintsV2Migration, stateV2Migration } from "./v2.js";
import { stateV3Migration } from "./v3.js";
import { globalEfLinksMigration, stateDurableTurnsMigration } from "./durable-turns.js";
import { stateV4Migration } from "./v4.js";
import { stateV5Migration } from "./v5.js";
import { globalCombinationHandoffsMigration, stateV6Migration } from "./v6.js";
import { stateV8SwarmEventsMigration } from "./swarm-events.js";
import { stateV9DiscoveryTurnThreadMigration } from "./discovery-turn-thread.js";
import { stateV10CodingEngineMigration } from "./coding-engine-v10.js";

/**
 * Frozen `schema/*.sql` files are version 1.
 * Later shapes are forward migrations, not edits to those files.
 */
export const PRODUCTION_SCHEMA_VERSION = 1;

export const productionMigrations: readonly MigrationDefinition[] = Object.freeze([
  stateV2Migration,
  codeIndexV2Migration,
  globalFootprintsV2Migration,
  stateV3Migration,
  stateDurableTurnsMigration,
  globalEfLinksMigration,
  stateV4Migration,
  stateV5Migration,
  stateV6Migration,
  stateV8SwarmEventsMigration,
  globalCombinationHandoffsMigration,
  stateV9DiscoveryTurnThreadMigration,
  stateV10CodingEngineMigration,
]);
