import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assertCredentialTarget } from "./dpapi-store.js";
import type { SecretMaterialStore } from "./ports.js";
import { VaultError } from "./types.js";

/**
 * Non-Windows stand-in for the DPAPI material store, used ONLY by tests that run the real daemon on
 * Linux or macOS (where DPAPI does not exist and the daemon could not otherwise save a key).
 *
 * It stores secrets as plain files, so it refuses to exist on Windows and only activates when
 * `EF_HARNESS_TEST_PLAINTEXT_VAULT=1` is set explicitly. Production Windows builds can never reach it.
 */
export function plaintextTestVaultEnabled(): boolean {
  return process.platform !== "win32" && process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT === "1";
}

export class TestPlaintextMaterialStore implements SecretMaterialStore {
  constructor(private readonly vaultDir: string) {
    if (!plaintextTestVaultEnabled()) {
      throw new VaultError("dpapi_windows_only", "The plaintext test vault is only for non-Windows tests.");
    }
    mkdirSync(this.dir(), { recursive: true });
  }

  private dir(): string {
    return path.join(this.vaultDir, "test-plaintext-material");
  }

  private file(target: string): string {
    assertCredentialTarget(target);
    return path.join(this.dir(), `${Buffer.from(target).toString("hex")}.bin`);
  }

  async protectAndWrite(target: string, plaintext: Buffer): Promise<void> {
    writeFileSync(this.file(target), plaintext);
  }

  async readAndUnprotect(target: string, _overflowPath = ""): Promise<Buffer | null> {
    try {
      return readFileSync(this.file(target));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async deleteMaterial(target: string): Promise<void> {
    rmSync(this.file(target), { force: true });
  }

  async replaceStoredCiphertext(target: string, ciphertext: Buffer): Promise<void> {
    writeFileSync(this.file(target), ciphertext);
  }

  async close(): Promise<void> {}
}
