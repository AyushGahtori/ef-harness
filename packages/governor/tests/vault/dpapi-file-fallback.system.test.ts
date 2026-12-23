// covers: AREA-VAULT — a full Credential Manager (win32=8) still stores and reads a key from the DPAPI file
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WindowsDpapiMaterialStore, type BridgeStarter } from "../../src/vault/dpapi-store.js";
import { overflowBlobName } from "../../src/vault/vault.js";

const windows = process.platform === "win32";
const TARGET = "EFHarness:vault:probe-file-fallback";
const SECRET = "saved-without-credential-manager";

/** Stands in for the native calls: the store takes one entry and then refuses every write with win32=8. */
const FILLS_UP_NATIVE = `
public static class EfVaultNative {
  static System.Collections.Generic.Dictionary<string, byte[]> entries = new System.Collections.Generic.Dictionary<string, byte[]>();
  static bool full;
  public static byte[] Protect(byte[] plain, byte[] entropy) { return (byte[])plain.Clone(); }
  public static byte[] Unprotect(byte[] cipher, byte[] entropy) { return (byte[])cipher.Clone(); }
  public static void WriteCred(string target, byte[] blob) {
    if (full) throw new System.ComponentModel.Win32Exception(8);
    entries[target] = blob;
    full = true;
  }
  public static byte[] ReadCred(string target) { byte[] blob; return entries.TryGetValue(target, out blob) ? blob : null; }
  public static void DeleteCred(string target) { entries.Remove(target); }
}
`.trim();

/** Runs the real bridge script with the native class swapped out, so no credential is touched. */
function fillsUpBridge(dir: string): BridgeStarter {
  return (scriptPath) => {
    const source = fs.readFileSync(scriptPath, "utf8");
    const swapped = source.replace(/(Add-Type -TypeDefinition @'\n)[\s\S]*?(\n'@)/, (_all, open: string, end: string) => `${open}${FILLS_UP_NATIVE}${end}`);
    expect(swapped).not.toBe(source);
    const copy = path.join(dir, "bridge-fills-up.ps1");
    fs.writeFileSync(copy, swapped, "utf8");
    const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    return spawn(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", copy], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  };
}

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

  it("reads the new key, not the old entry, when the store fills up between two saves", async () => {
    const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-vault-stale-"));
    dirs.push(vaultDir);
    const overflow = path.join(vaultDir, "blobs", "probe.bin");
    const store = new WindowsDpapiMaterialStore(vaultDir, fillsUpBridge(vaultDir));
    try {
      await store.protectAndWrite(TARGET, Buffer.from("old-key", "utf8"), overflow);
      await store.protectAndWrite(TARGET, Buffer.from("new-key", "utf8"), overflow);
      const read = await store.readAndUnprotect(TARGET, overflow);
      expect(read?.toString("utf8")).toBe("new-key");
    } finally {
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
