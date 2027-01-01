import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { lockDownOwnerOnly } from "./ntfs-acl.js";
import type { SecretMaterialStore } from "./ports.js";
import { CredentialsNeedReentryError, VaultError } from "./types.js";

const CSHARP = `
using System;
using System.Runtime.InteropServices;
using System.ComponentModel;
public static class EfVaultNative {
  [StructLayout(LayoutKind.Sequential)]
  public struct DATA_BLOB {
    public int cbData;
    public IntPtr pbData;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public long LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
  [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CryptProtectData(ref DATA_BLOB pDataIn, string szDataDescr, ref DATA_BLOB pOptionalEntropy, IntPtr pvReserved, IntPtr pPromptStruct, uint dwFlags, ref DATA_BLOB pDataOut);
  [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CryptUnprotectData(ref DATA_BLOB pDataIn, IntPtr ppszDataDescr, ref DATA_BLOB pOptionalEntropy, IntPtr pvReserved, IntPtr pPromptStruct, uint dwFlags, ref DATA_BLOB pDataOut);
  [DllImport("kernel32.dll")]
  static extern IntPtr LocalFree(IntPtr hMem);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CredWrite(ref CREDENTIAL credential, uint flags);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CredRead(string target, uint type, uint reservedFlag, out IntPtr credential);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CredDelete(string target, uint type, uint flags);
  [DllImport("advapi32.dll")]
  static extern void CredFree(IntPtr cred);
  static DATA_BLOB ToBlob(byte[] bytes) {
    var blob = new DATA_BLOB();
    blob.cbData = bytes.Length;
    blob.pbData = Marshal.AllocHGlobal(bytes.Length);
    Marshal.Copy(bytes, 0, blob.pbData, bytes.Length);
    return blob;
  }
  static void FreeBlob(DATA_BLOB blob) {
    if (blob.pbData != IntPtr.Zero) Marshal.FreeHGlobal(blob.pbData);
  }
  public static byte[] Protect(byte[] plain, byte[] entropy) {
    var input = ToBlob(plain);
    var ent = ToBlob(entropy);
    var output = new DATA_BLOB();
    try {
      if (!CryptProtectData(ref input, "EFHarness", ref ent, IntPtr.Zero, IntPtr.Zero, 0x1, ref output))
        throw new Win32Exception(Marshal.GetLastWin32Error());
      var result = new byte[output.cbData];
      Marshal.Copy(output.pbData, result, 0, output.cbData);
      return result;
    } finally {
      FreeBlob(input);
      FreeBlob(ent);
      if (output.pbData != IntPtr.Zero) LocalFree(output.pbData);
    }
  }
  public static byte[] Unprotect(byte[] cipher, byte[] entropy) {
    var input = ToBlob(cipher);
    var ent = ToBlob(entropy);
    var output = new DATA_BLOB();
    try {
      if (!CryptUnprotectData(ref input, IntPtr.Zero, ref ent, IntPtr.Zero, IntPtr.Zero, 0x1, ref output))
        throw new Win32Exception(Marshal.GetLastWin32Error());
      var result = new byte[output.cbData];
      Marshal.Copy(output.pbData, result, 0, output.cbData);
      return result;
    } finally {
      FreeBlob(input);
      FreeBlob(ent);
      if (output.pbData != IntPtr.Zero) LocalFree(output.pbData);
    }
  }
  public static void WriteCred(string target, byte[] blob) {
    if (blob.Length > 2560) throw new InvalidOperationException("CRED_BLOB_TOO_LARGE");
    var ptr = Marshal.AllocHGlobal(blob.Length);
    Marshal.Copy(blob, 0, ptr, blob.Length);
    var cred = new CREDENTIAL();
    cred.Type = 1;
    cred.TargetName = target;
    cred.Comment = "ef-harness";
    cred.CredentialBlobSize = (uint)blob.Length;
    cred.CredentialBlob = ptr;
    cred.Persist = 2;
    cred.UserName = "ef-harness";
    try {
      if (!CredWrite(ref cred, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
    } finally {
      Marshal.FreeHGlobal(ptr);
    }
  }
  public static byte[] ReadCred(string target) {
    IntPtr pcred;
    if (!CredRead(target, 1, 0, out pcred)) {
      int err = Marshal.GetLastWin32Error();
      if (err == 1168) return null;
      throw new Win32Exception(err);
    }
    try {
      var cred = (CREDENTIAL)Marshal.PtrToStructure(pcred, typeof(CREDENTIAL));
      var bytes = new byte[cred.CredentialBlobSize];
      if (cred.CredentialBlobSize > 0) Marshal.Copy(cred.CredentialBlob, bytes, 0, bytes.Length);
      return bytes;
    } finally {
      CredFree(pcred);
    }
  }
  public static void DeleteCred(string target) {
    if (!CredDelete(target, 1, 0)) {
      int err = Marshal.GetLastWin32Error();
      if (err == 1168) return;
      throw new Win32Exception(err);
    }
  }
}
`.trim();

const BRIDGE_BODY = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
${CSHARP}
'@
function Get-Entropy { return [Text.Encoding]::UTF8.GetBytes('ef-harness-vault-v1') }
$script:Prefix = [Text.Encoding]::ASCII.GetBytes('EFHFILE1:')
function Test-FilePointer([byte[]]$blob) {
  if ($null -eq $blob -or $blob.Length -lt $script:Prefix.Length) { return $false }
  for ($i = 0; $i -lt $script:Prefix.Length; $i++) {
    if ($blob[$i] -ne $script:Prefix[$i]) { return $false }
  }
  return $true
}
function Read-FilePointer([byte[]]$blob) {
  $count = $blob.Length - $script:Prefix.Length
  $pathBytes = New-Object byte[] $count
  [Array]::Copy($blob, $script:Prefix.Length, $pathBytes, 0, $count)
  return [Text.Encoding]::UTF8.GetString($pathBytes)
}
function Write-FilePointer([string]$target, [string]$filePath) {
  $pathBytes = [Text.Encoding]::UTF8.GetBytes($filePath)
  $marker = New-Object byte[] ($script:Prefix.Length + $pathBytes.Length)
  [Array]::Copy($script:Prefix, 0, $marker, 0, $script:Prefix.Length)
  [Array]::Copy($pathBytes, 0, $marker, $script:Prefix.Length, $pathBytes.Length)
  [EfVaultNative]::WriteCred($target, $marker)
}
function Remove-Overflow([string]$overflow) {
  if ($overflow -and (Test-Path -LiteralPath $overflow)) {
    Remove-Item -LiteralPath $overflow -Force
  }
}
function Test-StoreFull($errorRecord) {
  $inner = $errorRecord.Exception
  if ($null -eq $inner) { return $false }
  while ($inner.InnerException) { $inner = $inner.InnerException }
  return ($inner -is [ComponentModel.Win32Exception] -and $inner.NativeErrorCode -eq 8)
}
function Save-DpapiCipher([string]$target, [string]$overflow, [byte[]]$cipher) {
  $inCred = $false
  if ($cipher.Length -le 2560) {
    try {
      [EfVaultNative]::WriteCred($target, $cipher)
      Remove-Overflow $overflow
      $inCred = $true
    } catch {
      if (-not (Test-StoreFull $_)) { throw }
    }
  }
  if ($inCred) { return }
  if (-not $overflow) { throw 'Credential Manager is full and no vault file was given' }
  $dir = Split-Path -Parent $overflow
  if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
  [IO.File]::WriteAllBytes($overflow, $cipher)
  try { Write-FilePointer $target $overflow } catch {
    if (-not (Test-StoreFull $_)) { throw }
    # A read takes an existing entry before the file, so an older one would give back the previous key.
    if ($null -ne [EfVaultNative]::ReadCred($target)) { [EfVaultNative]::DeleteCred($target) }
  }
}
[Console]::Out.WriteLine('{"ready":true}')
while ($true) {
  $line = [Console]::In.ReadLine()
  if ([object]::ReferenceEquals($line, $null)) { break }
  if ($line -eq 'EXIT') { break }
  if ($line.Trim().Length -eq 0) { continue }
  $id = 0
  try {
    $req = $line | ConvertFrom-Json
    $id = [int]$req.id
    $target = [string]$req.target
    $overflow = [string]$req.overflowPath
    switch ([string]$req.op) {
      'put' {
        $plain = [Convert]::FromBase64String([string]$req.plainB64)
        $cipher = [EfVaultNative]::Protect($plain, (Get-Entropy))
        Save-DpapiCipher $target $overflow $cipher
        [Console]::Out.WriteLine(('{"id":' + $id + ',"ok":true}'))
      }
      'get' {
        $blob = [EfVaultNative]::ReadCred($target)
        $cipher = $null
        if ($null -eq $blob) {
          if ($overflow -and (Test-Path -LiteralPath $overflow)) {
            $cipher = [IO.File]::ReadAllBytes($overflow)
          } else {
            [Console]::Out.WriteLine(('{"id":' + $id + ',"ok":true,"missing":true}'))
            continue
          }
        } else {
          $cipher = $blob
          if (Test-FilePointer $blob) {
            $file = Read-FilePointer $blob
            if (-not (Test-Path -LiteralPath $file)) { throw 'missing blob' }
            $cipher = [IO.File]::ReadAllBytes($file)
          }
        }
        $plain = [EfVaultNative]::Unprotect($cipher, (Get-Entropy))
        $b64 = [Convert]::ToBase64String($plain)
        [Console]::Out.WriteLine(('{"id":' + $id + ',"ok":true,"plainB64":"' + $b64 + '"}'))
      }
      'del' {
        $blob = [EfVaultNative]::ReadCred($target)
        if ($null -ne $blob -and (Test-FilePointer $blob)) {
          $file = Read-FilePointer $blob
          if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
        }
        [EfVaultNative]::DeleteCred($target)
        Remove-Overflow $overflow
        [Console]::Out.WriteLine(('{"id":' + $id + ',"ok":true}'))
      }
      'raw' {
        $bytes = [Convert]::FromBase64String([string]$req.cipherB64)
        Save-DpapiCipher $target $overflow $bytes
        [Console]::Out.WriteLine(('{"id":' + $id + ',"ok":true}'))
      }
      default { throw 'bad op' }
    }
  } catch {
    $code = 'store'
    if ($line -match '"op"\\s*:\\s*"get"') { $code = 'reenter' }
    $inner = $_.Exception
    while ($inner.InnerException) { $inner = $inner.InnerException }
    $native = -1
    if ($inner -is [ComponentModel.Win32Exception]) { $native = $inner.NativeErrorCode }
    $detail = ('win32=' + $native + ' ' + [string]$inner.Message).Replace('"', ' ').Replace([string][char]13, ' ').Replace([string][char]10, ' ').Replace([string][char]92, '/')
    [Console]::Out.WriteLine(('{"id":' + $id + ',"ok":false,"code":"' + $code + '","detail":"' + $detail + '"}'))
  }
}
`.replace("${CSHARP}", CSHARP);

interface BridgeResponse {
  readonly id: number;
  readonly ok: boolean;
  readonly missing?: boolean;
  readonly plainB64?: string;
  readonly code?: string;
  /** The Win32 native error code and message from the bridge, so a failed save says why it failed. */
  readonly detail?: string;
}

interface Pending {
  resolve(value: BridgeResponse): void;
  reject(error: Error): void;
  /** The bridge attempt the request was written to. Only that attempt's child may answer or fail it. */
  readonly attempt: number;
}

/** How long a freshly started DPAPI bridge gets to print its ready line. A cold PowerShell start can take this long. */
export const BRIDGE_START_MS = 45_000;

/** Starts the bridge process for a script. The default runs Windows PowerShell; tests inject a fake. */
export type BridgeStarter = (scriptPath: string) => ChildProcessWithoutNullStreams;

const startPowerShellBridge: BridgeStarter = (scriptPath) => {
  const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return spawn(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    shell: false,
  });
};

export class WindowsDpapiMaterialStore implements SecretMaterialStore {
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  /** Counts bridge starts. The attempt that owns `child` is `childAttempt`; events from any other child are ignored. */
  private attempt = 0;
  private childAttempt = 0;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private stderr = "";

  constructor(
    private readonly vaultDir: string,
    private readonly startBridge: BridgeStarter = startPowerShellBridge,
  ) {
    if (process.platform !== "win32") {
      throw new VaultError("dpapi_windows_only", "Windows DPAPI is only available on Windows.");
    }
    mkdirSync(vaultDir, { recursive: true });
  }

  async protectAndWrite(target: string, plaintext: Buffer, overflowPath: string): Promise<void> {
    assertCredentialTarget(target);
    assertOverflow(this.vaultDir, overflowPath);
    await this.request({
      op: "put",
      target,
      overflowPath,
      plainB64: plaintext.toString("base64"),
    });
    if (existsSync(overflowPath)) await lockDownOwnerOnly(overflowPath);
  }

  async readAndUnprotect(target: string, overflowPath = ""): Promise<Buffer | null> {
    assertCredentialTarget(target);
    if (overflowPath.length > 0) assertOverflow(this.vaultDir, overflowPath);
    const response = await this.requestRetryingStart({ op: "get", target, overflowPath });
    if (response.missing) return null;
    if (!response.ok || !response.plainB64) {
      throw new CredentialsNeedReentryError();
    }
    return Buffer.from(response.plainB64, "base64");
  }

  async deleteMaterial(target: string, overflowPath: string): Promise<void> {
    assertCredentialTarget(target);
    assertOverflow(this.vaultDir, overflowPath);
    await this.request({ op: "del", target, overflowPath });
  }

  async replaceStoredCiphertext(target: string, ciphertext: Buffer, overflowPath: string): Promise<void> {
    assertCredentialTarget(target);
    assertOverflow(this.vaultDir, overflowPath);
    await this.request({
      op: "raw",
      target,
      overflowPath,
      cipherB64: ciphertext.toString("base64"),
    });
  }

  /** Starts the bridge now, so the first key read does not pay the cold PowerShell start. Rejects when it cannot start. */
  async warm(): Promise<void> {
    await this.ensureReady();
  }

  async close(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.ready = null;
    if (!child) return;
    if (child.stdin.writable) {
      child.stdin.write("EXIT\n");
      child.stdin.end();
    }
    await Promise.race([
      onceExit(child),
      new Promise<void>((resolve) => {
        setTimeout(resolve, 2_000);
      }),
    ]);
    if (child.exitCode === null) child.kill();
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      pending.reject(new VaultError("dpapi_closed", "The DPAPI bridge closed."));
    }
  }

  /**
   * A read whose bridge did not start (it timed out, or exited during startup) retries once on a fresh bridge. A second
   * failure propagates; the daemon reports it as a saved key that could not be read.
   */
  private async requestRetryingStart(body: Record<string, string>): Promise<BridgeResponse> {
    try {
      return await this.request(body);
    } catch (error) {
      if (!(error instanceof VaultError) || error.code !== "dpapi_bridge") throw error;
      return this.request(body);
    }
  }

  private async request(body: Record<string, string>): Promise<BridgeResponse> {
    await this.ensureReady();
    const child = this.child;
    if (!child) throw new VaultError("dpapi_closed", "The DPAPI bridge is not running.");
    const attempt = this.childAttempt;
    const id = this.nextId;
    this.nextId += 1;
    const response = new Promise<BridgeResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, attempt });
    });
    child.stdin.write(`${JSON.stringify({ id, ...body })}\n`);
    const result = await response;
    if (!result.ok) {
      if (result.code === "reenter" || body.op === "get") throw new CredentialsNeedReentryError();
      const reason = result.detail ? ` (${result.detail.slice(0, 240)})` : "";
      throw new VaultError(
        "dpapi_store",
        `Windows DPAPI or Credential Manager rejected the vault operation${reason}.`,
      );
    }
    return result;
  }

  private async ensureReady(): Promise<void> {
    if (this.ready) return this.ready;
    const scriptPath = bridgeScriptPath();
    if (!existsSync(scriptPath)) {
      writeFileSync(scriptPath, BRIDGE_BODY, "utf8");
    }
    const attempt = (this.attempt += 1);
    const child = this.startBridge(scriptPath);
    this.child = child;
    this.childAttempt = attempt;
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4_000);
    });
    // A write to a program that has just ended fails here too. Unheard, that error would end the whole backend; "exit" below rejects what was asked.
    child.stdin.on("error", () => undefined);
    child.on("exit", () => {
      // Fails only the requests written to this attempt. A killed child exits later and must not reject a newer attempt.
      for (const [id, pending] of this.pending) {
        if (pending.attempt !== attempt) continue;
        this.pending.delete(id);
        pending.reject(new VaultError("dpapi_closed", "The DPAPI bridge exited."));
      }
      if (this.child === child) {
        this.child = null;
        this.ready = null;
      }
    });
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      // Output from a child this store no longer uses (killed after a start timeout) is ignored.
      if (this.child !== child) return;
      const trimmed = line.replace(/^﻿/, "").trim();
      if (!trimmed.startsWith("{")) return;
      let parsed: BridgeResponse;
      try {
        parsed = JSON.parse(trimmed) as BridgeResponse;
      } catch (error) {
        if (error instanceof SyntaxError) return;
        throw error;
      }
      if (!("id" in parsed)) return;
      const pending = this.pending.get(parsed.id);
      if (!pending || pending.attempt !== attempt) return;
      this.pending.delete(parsed.id);
      pending.resolve(parsed);
    });
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        // No ready line in time: kill this bridge and forget it, so the next call starts a fresh one.
        if (this.child === child) {
          this.child = null;
          this.ready = null;
        }
        child.kill();
        reject(new VaultError("dpapi_bridge", "Windows DPAPI bridge did not start."));
      }, BRIDGE_START_MS);
      const onLine = (line: string) => {
        if (this.child !== child) return;
        if (line.includes('"ready":true')) {
          clearTimeout(timer);
          lines.off("line", onLine);
          resolve();
        }
      };
      lines.on("line", onLine);
      child.on("exit", () => {
        clearTimeout(timer);
        if (this.child === child) {
          this.child = null;
          this.ready = null;
        }
        reject(new VaultError("dpapi_bridge", "Windows DPAPI bridge exited during startup."));
      });
    });
    return this.ready;
  }
}

const sharedStores = new Map<string, WindowsDpapiMaterialStore>();

/**
 * The one bridge per vault directory in this process. Vault instances on the same directory share it, so a warm start
 * and the reads that follow use the same PowerShell. Its owner is the process: a vault instance does not close it.
 */
export function sharedDpapiMaterialStore(vaultDir: string): WindowsDpapiMaterialStore {
  const key = path.resolve(vaultDir);
  const existing = sharedStores.get(key);
  if (existing) return existing;
  const store = new WindowsDpapiMaterialStore(vaultDir);
  sharedStores.set(key, store);
  return store;
}

function bridgeScriptPath(): string {
  const digest = createHash("sha256").update(BRIDGE_BODY).digest("hex").slice(0, 16);
  return path.join(process.env.TEMP ?? process.env.TMP ?? "C:\\Windows\\Temp", `ef-harness-vault-bridge-${digest}.ps1`);
}

/**
 * Names this process may pass to Credential Manager.
 * The `EFHarness:vault:` prefix is the whole namespace. Ids this vault assigns
 * include `sec_<time>_<random>`, `api-key:<connectionId>`, `vault:<kind>:<id>`,
 * and `siwc/<connectionId>/tokens`, so the id may contain `:` and `/`.
 * Anything else, including another application's target, is refused.
 */
const OWNED_CREDENTIAL_TARGET = /^EFHarness:vault:[A-Za-z0-9._:/-]+$/;

export function assertCredentialTarget(target: string): void {
  if (!OWNED_CREDENTIAL_TARGET.test(target)) {
    throw new VaultError("credential_target", "Refusing an unexpected Credential Manager target.");
  }
}

function assertOverflow(vaultDir: string, overflowPath: string): void {
  if (overflowPath.length === 0) return;
  const root = path.resolve(vaultDir);
  const target = path.resolve(overflowPath);
  const relative = path.relative(root, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new VaultError("overflow_path", "Refusing a ciphertext path outside the vault directory.");
  }
}

function onceExit(child: ChildProcessWithoutNullStreams): Promise<void> {
  return new Promise((resolve) => {
    child.once("exit", () => resolve());
  });
}
