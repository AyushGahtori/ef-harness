// covers: AREA-EXEC — credential manager targets: accepts vault ids the app assigns and refuses any other target
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { GlobalBrokerDb, openProjectStateDb } from "@ef-harness/db";
import { describe, expect, it } from "vitest";
import { assertCredentialTarget } from "../../src/vault/dpapi-store.js";
import type { SecretMaterialStore } from "../../src/vault/ports.js";
import { VaultError } from "../../src/vault/types.js";
import { credentialTargetFor, WindowsDpapiSecretsVault } from "../../src/vault/vault.js";

class GuardingMaterialStore implements SecretMaterialStore {
  private readonly blobs = new Map<string, Buffer>();

  async protectAndWrite(target: string, plaintext: Buffer, overflowPath: string): Promise<void> {
    void overflowPath;
    assertCredentialTarget(target);
    this.blobs.set(target, Buffer.from(plaintext));
  }

  async readAndUnprotect(target: string): Promise<Buffer | null> {
    assertCredentialTarget(target);
    const value = this.blobs.get(target);
    return value ? Buffer.from(value) : null;
  }

  async deleteMaterial(target: string, overflowPath: string): Promise<void> {
    void overflowPath;
    assertCredentialTarget(target);
    this.blobs.delete(target);
  }

  async replaceStoredCiphertext(target: string, ciphertext: Buffer, overflowPath: string): Promise<void> {
    void overflowPath;
    assertCredentialTarget(target);
    this.blobs.set(target, Buffer.from(ciphertext));
  }

  async close(): Promise<void> {
    this.blobs.clear();
  }
}

describe("credential manager targets", () => {
  it("accepts vault ids the app assigns and refuses any other target", () => {
    const connectionId = "api-key-550e8400-e29b-41d4-a716-446655440000";
    const accepted = [
      credentialTargetFor(`api-key:${connectionId}`),
      credentialTargetFor("api-key:reopen"),
      credentialTargetFor("sec_1a2b_abcd"),
      credentialTargetFor("vault:openrouter:ab12cd34"),
      credentialTargetFor("vault:cursorUserApiKey:cursor-primary:1700000000000"),
      credentialTargetFor("siwc/chatgpt-personal/tokens"),
    ];
    for (const target of accepted) {
      expect(() => assertCredentialTarget(target)).not.toThrow();
    }

    expect(credentialTargetFor("../outside")).toBe("EFHarness:vault:../outside");
    const refused = [
      "LegacyGeneric:target=name",
      "WindowsLive:target=user@example.com",
      "EFHarness:vault:",
      "EFHarness:other:api-key",
      "efharness:vault:api-key",
      credentialTargetFor("api key"),
      credentialTargetFor("api-key\\windows"),
      "EFHarness:vault:api-key\u0000hidden",
      "",
    ];
    for (const target of refused) {
      expect(() => assertCredentialTarget(target)).toThrow(VaultError);
      expect(() => assertCredentialTarget(target)).toThrow(/unexpected Credential Manager target/);
    }
  });

  it("stores and reads a provider key whose vault ref contains a colon", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ef-vault-target-"));
    const vaultDir = path.join(dir, "vault");
    const global = GlobalBrokerDb.open({ root: path.join(dir, "harness") });
    const state = openProjectStateDb({
      projectId: `vault-${path.basename(dir)}`,
      rootDir: path.join(dir, "project"),
    });
    const vault = new WindowsDpapiSecretsVault({
      global,
      state,
      vaultDir,
      materialStore: new GuardingMaterialStore(),
    });
    const secretId = "api-key:api-key-550e8400-e29b-41d4-a716-446655440000";
    const value = "CANARY_PROVIDER_KEY_0001";
    try {
      const saved = await vault.storeSecret({
        projectId: "provider-connections",
        envScope: "prod",
        name: "API_KEY_deepseek",
        value,
        providerHint: "deepseek",
        secretId,
      });
      expect(saved.credentialTarget).toBe(`EFHarness:vault:${secretId}`);
      expect(await vault.readPlaintextForKernel(secretId)).toBe(value);
    } finally {
      await vault.close();
      state.close();
      global.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
