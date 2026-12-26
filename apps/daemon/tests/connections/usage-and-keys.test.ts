// covers: AREA-CONN — connections: rejected oauth pastes and public usage rows
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GlobalBrokerDb, openProjectStateDb } from "@ef-harness/db";
import { TelemetryDb } from "@ef-harness/db/auxiliary-dbs/telemetry-db.js";
import { ANTHROPIC_COMPLIANCE_MESSAGE } from "@ef-harness/providers/policy/compliance-policy-locks.js";
import {
  insertUsageReceipts,
  loadUsageLedger,
  saveConnectionKey,
  type ConnectionKeyContext,
} from "../../src/connections/usage-and-keys.js";
import type { UsageReceiptInput } from "@ef-harness/shared-contracts";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { ApiKeyGlobalDbConnections } from "@ef-harness/providers";

const closers: Array<() => void> = [];
const dirs: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function subscriptionToken(): string {
  return `${["sk", "-ant", "-oat"].join("")}01sample8841`;
}

function receipt(secret: string): UsageReceiptInput {
  return {
    timestamp: Date.now(),
    project: "Harbor",
    feature: "billing",
    taskId: "task-50",
    role: "senior",
    connection: "anthropic",
    model: "claude-test",
    phase: "coding",
    currency: "micro_usd",
    inputTokens: 8,
    cachedTokens: 0,
    outputTokens: 2,
    reasoningTokens: 0,
    costMicroUsd: 10,
    windowDeltaPpm: 0,
    premiumRequests: 0,
    tokPerSec: 0,
    gpuMs: 0,
    pricingSource: "estimated",
    priceTableVersion: "7",
    provider: "anthropic",
    kModel: "",
    windowKind: "5h",
    allowanceUsedPpm: 0,
    resetAt: 0,
    rawSecret: secret,
    vaultRef: "vault-ref-sample",
  };
}

describe("connections IPC", () => {
  it("rejects a subscription oauth paste before opening the vault", async () => {
    const rejected = await saveConnectionKey({} as ConnectionKeyContext, {
      projectId: "harbor",
      label: "Anthropic",
      rawKey: subscriptionToken(),
      provider: "anthropic",
    });
    expect(rejected).toEqual({ outcome: "rejected", message: ANTHROPIC_COMPLIANCE_MESSAGE });
  });

  it("saves another service's key with its address, and a new address replaces the old one", async () => {
    vi.stubEnv("EF_HARNESS_TEST_PLAINTEXT_VAULT", "1");
    const rootDir = tempDir("ef-c55-custom");
    dirs.push(rootDir);
    const broker = GlobalBrokerDb.open({ root: path.join(rootDir, "global") });
    const project = openProjectStateDb({ projectId: "custom-address", rootDir: path.join(rootDir, "state"), appVersion: "0.0.0" });
    closers.push(() => {
      project.close();
      broker.close();
    });
    const context = { broker, project, profileDir: rootDir };
    const params = { projectId: "harbor", label: "Mine", rawKey: "test-key-for-a-local-service", provider: "custom" };
    const addresses = () => new ApiKeyGlobalDbConnections(rootDir, broker).list().map((row) => row.customBaseUrl);

    expect(await saveConnectionKey(context, params)).toMatchObject({ outcome: "rejected" });
    expect(await saveConnectionKey(context, { ...params, customBaseUrl: "http://127.0.0.1:4177/v1" })).toMatchObject({ outcome: "saved" });
    expect(addresses()).toEqual(["http://127.0.0.1:4177/v1"]);
    expect(await saveConnectionKey(context, { ...params, customBaseUrl: "http://127.0.0.1:4178/v1" })).toMatchObject({ outcome: "saved" });
    expect(addresses()).toEqual(["http://127.0.0.1:4178/v1"]);
  });

  it("stores public usage rows in telemetry.db and leaves the secret out", () => {
    const rootDir = tempDir("ef-c55-usage");
    dirs.push(rootDir);
    const telemetry = TelemetryDb.open({ filePath: path.join(rootDir, "telemetry.db") });
    closers.push(() => {
      telemetry.close();
    });
    const secret = "do-not-leak-sample";
    const filePath = path.join(rootDir, "telemetry.db");
    insertUsageReceipts(telemetry, [receipt(secret)]);
    telemetry.close();
    const reopened = TelemetryDb.open({ filePath });
    closers.push(() => reopened.close());
    const ledger = loadUsageLedger(reopened);
    expect(ledger.count({ currency: "micro_usd", search: "" })).toBe(1);
    expect(ledger.persistedDataIncludes(secret)).toBe(false);
    expect(ledger.persistedDataIncludes("vault-ref-sample")).toBe(false);
    expect(ledger.apiAggregates().some((row) => row.key === "Harbor" && row.microUsd === 10)).toBe(true);
    const stored = reopened.readPage({ limit: 20 });
    expect(JSON.stringify(stored)).not.toContain(secret);
    expect(JSON.stringify(stored)).toContain("usage-receipt@1");
  });
});
