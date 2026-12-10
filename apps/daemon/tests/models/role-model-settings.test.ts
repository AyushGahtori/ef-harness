// covers: AREA-CONN — role model settings are saved and read back
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GlobalBrokerDb } from "@ef-harness/db/auxiliary-dbs/global-broker-db.js";
import { GATEWAY_ROLES, GatewayRoleModelsSchema } from "@ef-harness/shared-contracts/packets/discovery-rpc.js";
import { afterEach, describe, expect, it } from "vitest";
import { ROLE_MODELS_SETTING, readRoleModels, writeRoleModels } from "../../src/models/role-model-settings.js";
import { tempDir } from "@ef-harness/test-kit/temp.js";

const dirs: string[] = [];
const brokers: GlobalBrokerDb[] = [];

afterEach(() => {
  for (const broker of brokers.splice(0)) broker.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** The real global broker database that stores the role-model settings, opened on a temp root. */
function openSettings(): GlobalBrokerDb {
  const root = tempDir("ef-role-settings");
  dirs.push(root);
  const broker = GlobalBrokerDb.open({ root });
  brokers.push(broker);
  return broker;
}

const LEGACY_FOUR = {
  discoveryPrimary: "deepseek-flash",
  discoveryStrongerReviewer: "deepseek-v4-pro",
  planner: "deepseek-flash",
  worker: "deepseek-flash",
};

describe("role-model settings across the eight roles", () => {
  it("stores and reads back a model for every role", () => {
    const broker = openSettings();
    const roles = Object.fromEntries(GATEWAY_ROLES.map((role) => [role, `model-${role}`]));
    writeRoleModels(broker, { roles });
    expect(readRoleModels(broker)).toEqual(roles);
    expect(GatewayRoleModelsSchema.safeParse(readRoleModels(broker)).success).toBe(true);
  });

  it("refuses an unknown role on write and leaves the stored choices unchanged", () => {
    const broker = openSettings();
    writeRoleModels(broker, { roles: LEGACY_FOUR });
    expect(() => writeRoleModels(broker, { roles: { plannr: "deepseek-flash" } })).toThrow(/unknown role: plannr/);
    expect(readRoleModels(broker)).toEqual(LEGACY_FOUR);
  });

  it("loads a setting saved by an older app version that stored only the four original roles", () => {
    const broker = openSettings();
    broker.setSetting(ROLE_MODELS_SETTING, JSON.stringify(LEGACY_FOUR));
    expect(readRoleModels(broker)).toEqual(LEGACY_FOUR);
    expect(readRoleModels(broker).architect).toBeUndefined();
  });

  it("ignores a stored key for a role this build no longer knows, instead of failing the read", () => {
    const broker = openSettings();
    broker.setSetting(ROLE_MODELS_SETTING, JSON.stringify({ ...LEGACY_FOUR, retiredRole: "old-model" }));
    expect(readRoleModels(broker)).toEqual(LEGACY_FOUR);
  });
});
