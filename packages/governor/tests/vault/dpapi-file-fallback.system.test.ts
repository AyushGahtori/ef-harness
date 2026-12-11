// covers: AREA-VAULT — a full Credential Manager (win32=8) still stores and reads a key from the DPAPI file
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WindowsDpapiMaterialStore } from "../../src/vault/dpapi-store.js";
import { overflowBlobName } from "../../src/vault/vault.js";

const windows = process.platform === "win32";
const TARGET = "EFHarness:vault:probe-file-fallback";
const SECRET = "saved-without-credential-manager";

describe.skipIf(!windows)("DPAPI file fallback when Credential Manager is full", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips a secret when CredWrite returns win32=8", async () => {
    const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-vault-file-"));
    dirs.push(vaultDir);
    const overflow = path.join(vaultDir, "blobs", "probe.bin");
    const store = new WindowsDpapiMaterialStore(vaultDir);
    try {
      await store.protectAndWrite(TARGET, Buffer.from(SECRET, "utf8"), overflow);
      const read = await store.readAndUnprotect(TARGET, overflow);
      expect(read?.toString("utf8")).toBe(SECRET);
    } finally {
      await store.deleteMaterial(TARGET, overflow).catch(() => undefined);
      await store.close();
    }
  }, 90_000);

  it("stores an api-key id, which contains a colon Windows rejects in a file name", async () => {
    const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-vault-colon-"));
    dirs.push(vaultDir);
    const secretId = "api-key:conn-1";
    const fileName = overflowBlobName(secretId);
    expect(fileName).not.toContain(":");
    const overflow = path.join(vaultDir, "blobs", fileName);
    const store = new WindowsDpapiMaterialStore(vaultDir);
    try {
      await store.protectAndWrite(`EFHarness:vault:${secretId}`, Buffer.from(SECRET, "utf8"), overflow);
      const read = await store.readAndUnprotect(`EFHarness:vault:${secretId}`, overflow);
      expect(read?.toString("utf8")).toBe(SECRET);
    } finally {
      await store.deleteMaterial(`EFHarness:vault:${secretId}`, overflow).catch(() => undefined);
      await store.close();
    }
  }, 90_000);
});
