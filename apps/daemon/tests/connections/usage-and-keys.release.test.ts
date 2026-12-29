// covers: AREA-CONN — Windows vault save for a console key
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GlobalBrokerDb, openProjectStateDb } from "@ef-harness/db";
import { ApiKeyGlobalDbConnections } from "@ef-harness/providers";
import { saveConnectionKey } from "../../src/connections/usage-and-keys.js";
import { tempDir } from "@ef-harness/test-kit";

const closers: Array<() => void> = [];
const dirs: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function consoleKey(): string {
  return `${["sk", "-ant", "-api"].join("")}sample8841`;
}

function assertWindowsVaultSvcRunning(): void {
  if (process.platform !== "win32") return;
  const status = execSync(
    "powershell -NoProfile -Command \"(Get-Service VaultSvc).Status\"",
    { encoding: "utf8" },
  ).trim();
  if (status !== "Running") {
    throw new Error("VaultSvc is stopped: owner runs `Start-Service VaultSvc` as admin");
  }
}

describe("connections IPC", () => {
  it("uses the Windows vault for a console key", async () => {
    assertWindowsVaultSvcRunning();
    const rootDir = tempDir("ef-c55-key");
    dirs.push(rootDir);
    const broker = GlobalBrokerDb.open({ root: path.join(rootDir, "global") });
    const project = openProjectStateDb({
      projectId: `c55-${process.pid}`,
      rootDir: path.join(rootDir, "state"),
      appVersion: "0.0.0",
    });
    closers.push(() => {
      project.close();
      broker.close();
    });
    const context = { broker, project, profileDir: rootDir };
    const params = { projectId: "harbor", label: "Anthropic", rawKey: consoleKey(), provider: "anthropic" as const };
    if (process.platform === "win32") {
      // DPAPI exists, so the console key is wrapped and stored; the reply never echoes the key.
      const saved = await saveConnectionKey(context, params);
      expect(saved).toMatchObject({ outcome: "saved", provider: "anthropic" });
      expect(JSON.stringify(saved)).not.toContain(params.rawKey);
    } else {
      // The plaintext store the test tiers switch on is not the product: without it a key is refused here.
      vi.stubEnv("EF_HARNESS_TEST_PLAINTEXT_VAULT", "");
      await expect(saveConnectionKey(context, params)).rejects.toThrow(/Windows DPAPI/);
    }
  });

  it("saves another service's key with its address, and a new address replaces the old one", async () => {
    assertWindowsVaultSvcRunning();
    if (process.platform !== "win32") {
      vi.stubEnv("EF_HARNESS_TEST_PLAINTEXT_VAULT", "1");
    }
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
});
