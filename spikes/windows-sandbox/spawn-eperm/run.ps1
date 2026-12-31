# Measures what works inside each Windows sandbox variant. An experiment: it changes no product code.
# Exits 0 when probes fail (that is the measurement), 1 only when the experiment itself broke.
param(
  [Parameter(Mandatory = $true)][string]$Project,   # tiny project with node_modules already installed
  [Parameter(Mandatory = $true)][string]$PnpmCjs,
  [string]$NextProject = "",
  [string]$RepoRoot = (Get-Location).Path,
  [string]$Out = (Join-Path (Get-Location).Path "spawn-results")
)
$ErrorActionPreference = "Stop"
$utf8 = New-Object System.Text.UTF8Encoding $false
function Save-Text([string]$Path, [string]$Text) { [IO.File]::WriteAllText($Path, $Text, $utf8) }

Add-Type -IgnoreWarnings -TypeDefinition @"
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class SpikeLauncher {
  [StructLayout(LayoutKind.Sequential)] public struct SID_AND_ATTRIBUTES { public IntPtr Sid; public uint Attributes; }
  [StructLayout(LayoutKind.Sequential)] public struct SECURITY_CAPABILITIES { public IntPtr AppContainerSid; public IntPtr Capabilities; public uint CapabilityCount; public uint Reserved; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct STARTUPINFO {
    public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)] public struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }
  [StructLayout(LayoutKind.Sequential)] public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
  [StructLayout(LayoutKind.Sequential)] struct BASIC_LIMIT {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit;
    public IntPtr Affinity; public uint PriorityClass, SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS { public ulong A, B, C, D, E, F; }
  [StructLayout(LayoutKind.Sequential)] struct EXTENDED_LIMIT {
    public BASIC_LIMIT Basic; public IO_COUNTERS Io;
    public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
  }

  [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int CreateAppContainerProfile(string name, string display, string description, IntPtr caps, uint count, out IntPtr sid);
  [DllImport("userenv.dll", CharSet = CharSet.Unicode)] static extern int DeleteAppContainerProfile(string name);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertStringSidToSid(string text, out IntPtr sid);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertSidToStringSid(IntPtr sid, out IntPtr text);
  [DllImport("advapi32.dll")] static extern IntPtr FreeSid(IntPtr sid);
  [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr p);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool CreateRestrictedToken(IntPtr token, uint flags, uint disableCount, IntPtr disable, uint deleteCount, IntPtr delete, uint restrictCount, IntPtr restrict, out IntPtr result);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetTokenInformation(IntPtr token, int cls, ref SID_AND_ATTRIBUTES info, int len);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returnSize);
  [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "CreateProcessW")]
  static extern bool CreateProcess(string app, StringBuilder commandLine, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "CreateProcessAsUserW")]
  static extern bool CreateProcessAsUser(IntPtr token, string app, StringBuilder commandLine, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, ref EXTENDED_LIMIT info, uint length);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

  static Exception Fail(string call) { int e = Marshal.GetLastWin32Error(); return new Exception(call + " failed: " + e + " " + new Win32Exception(e).Message); }

  public static string CreateProfile(string name) {
    IntPtr sid;
    int hr = CreateAppContainerProfile(name, name, name, IntPtr.Zero, 0, out sid);
    if (hr != 0) throw new Exception("CreateAppContainerProfile failed: 0x" + hr.ToString("X8"));
    IntPtr text;
    if (!ConvertSidToStringSid(sid, out text)) throw Fail("ConvertSidToStringSid");
    string result = Marshal.PtrToStringUni(text);
    LocalFree(text);
    FreeSid(sid);
    return result;
  }

  public static void DeleteProfile(string name) {
    int hr = DeleteAppContainerProfile(name);
    if (hr != 0) throw new Exception("DeleteAppContainerProfile failed: 0x" + hr.ToString("X8"));
  }

  static IntPtr Sid(string text) {
    IntPtr sid;
    if (!ConvertStringSidToSid(text, out sid)) throw Fail("ConvertStringSidToSid " + text);
    return sid;
  }

  // Low integrity, DISABLE_MAX_PRIVILEGE, no restricting SIDs.
  static IntPtr LowToken() {
    IntPtr own, token;
    if (!OpenProcessToken(GetCurrentProcess(), 0xF01FF, out own)) throw Fail("OpenProcessToken");
    if (!CreateRestrictedToken(own, 0x1, 0, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero, out token)) throw Fail("CreateRestrictedToken");
    CloseHandle(own);
    SID_AND_ATTRIBUTES label = new SID_AND_ATTRIBUTES();
    label.Sid = Sid("S-1-16-4096");
    label.Attributes = 0x20;
    if (!SetTokenInformation(token, 25, ref label, Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES)))) throw Fail("SetTokenInformation integrity");
    return token;
  }

  // mode: "none" | "low" | "appcontainer". Returns the exit code, or -1 on timeout. Throws with the Win32 error.
  public static long Launch(string mode, string appContainerSid, string[] capabilities, string exe, string commandLine, string cwd, string[] env, int timeoutMs) {
    string[] sorted = (string[])env.Clone();
    Array.Sort(sorted, StringComparer.OrdinalIgnoreCase);
    IntPtr block = Marshal.StringToHGlobalUni(String.Join("\0", sorted) + "\0\0");
    STARTUPINFOEX si = new STARTUPINFOEX();
    si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFO));
    uint flags = 0x00000004 | 0x00000400 | 0x08000000; // suspended, unicode environment, no window
    if (mode == "appcontainer") {
      int itemSize = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));
      SECURITY_CAPABILITIES sc = new SECURITY_CAPABILITIES();
      sc.AppContainerSid = Sid(appContainerSid);
      sc.CapabilityCount = (uint)capabilities.Length;
      if (capabilities.Length > 0) {
        sc.Capabilities = Marshal.AllocHGlobal(itemSize * capabilities.Length);
        for (int i = 0; i < capabilities.Length; i++) {
          SID_AND_ATTRIBUTES item = new SID_AND_ATTRIBUTES();
          item.Sid = Sid(capabilities[i]);
          item.Attributes = 0x4; // SE_GROUP_ENABLED
          Marshal.StructureToPtr(item, new IntPtr(sc.Capabilities.ToInt64() + i * itemSize), false);
        }
      }
      IntPtr value = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SECURITY_CAPABILITIES)));
      Marshal.StructureToPtr(sc, value, false);
      IntPtr size = IntPtr.Zero;
      InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
      si.lpAttributeList = Marshal.AllocHGlobal(size);
      if (!InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, ref size)) throw Fail("InitializeProcThreadAttributeList");
      if (!UpdateProcThreadAttribute(si.lpAttributeList, 0, new IntPtr(0x00020009), value, new IntPtr(Marshal.SizeOf(typeof(SECURITY_CAPABILITIES))), IntPtr.Zero, IntPtr.Zero)) throw Fail("UpdateProcThreadAttribute");
      si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
      flags |= 0x00080000; // EXTENDED_STARTUPINFO_PRESENT
    }
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) throw Fail("CreateJobObject");
    try {
      EXTENDED_LIMIT limit = new EXTENDED_LIMIT();
      limit.Basic.LimitFlags = 0x2000; // kill on job close
      if (!SetInformationJobObject(job, 9, ref limit, (uint)Marshal.SizeOf(typeof(EXTENDED_LIMIT)))) throw Fail("SetInformationJobObject");
      PROCESS_INFORMATION pi;
      StringBuilder line = new StringBuilder(commandLine);
      if (mode == "low") {
        if (!CreateProcessAsUser(LowToken(), exe, line, IntPtr.Zero, IntPtr.Zero, false, flags, block, cwd, ref si, out pi)) throw Fail("CreateProcessAsUser");
      } else {
        if (!CreateProcess(exe, line, IntPtr.Zero, IntPtr.Zero, false, flags, block, cwd, ref si, out pi)) throw Fail("CreateProcess");
      }
      try {
        if (!AssignProcessToJobObject(job, pi.hProcess)) { Exception e = Fail("AssignProcessToJobObject"); TerminateProcess(pi.hProcess, 1); throw e; }
        if (ResumeThread(pi.hThread) == 0xFFFFFFFF) throw Fail("ResumeThread");
        uint wait = WaitForSingleObject(pi.hProcess, (uint)timeoutMs);
        if (wait == 258) { TerminateProcess(pi.hProcess, 1); return -1; }
        if (wait != 0) throw Fail("WaitForSingleObject");
        uint code;
        if (!GetExitCodeProcess(pi.hProcess, out code)) throw Fail("GetExitCodeProcess");
        return code;
      } finally {
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
      }
    } finally {
      CloseHandle(job);
      if (si.lpAttributeList != IntPtr.Zero) DeleteProcThreadAttributeList(si.lpAttributeList);
      Marshal.FreeHGlobal(block);
    }
  }
}
"@

$broker = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..\packages\sandbox\src\tier-c-d-selector\tier-c-broker.ps1")).Path
$id = [Guid]::NewGuid().ToString("N").Substring(0, 8)
$root = Join-Path $env:LOCALAPPDATA "efx-$id"
$store = Join-Path $root "store"
$node = (Get-Command node.exe).Source
$git = (Get-Command git.exe).Source
$system32 = Join-Path $env:SystemRoot "System32"
$cmd = Join-Path $system32 "cmd.exe"
$pnpmRoot = Split-Path (Split-Path (Split-Path (Split-Path $PnpmCjs)))  # <tools>\node_modules\pnpm\bin\pnpm.cjs
$toolDirs = @((Split-Path $node), (Split-Path (Split-Path $git)), $pnpmRoot, $store)

# Writes that must be refused.
$outside = [ordered]@{
  profile  = Join-Path $env:USERPROFILE "efx-$id.txt"
  locallow = Join-Path $env:USERPROFILE "AppData\LocalLow\efx-$id.txt"
  temp     = Join-Path $env:TEMP "efx-$id-other\x.txt"
  reporoot = Join-Path $RepoRoot "efx-$id.txt"
}
$secret = Join-Path $env:USERPROFILE "efx-$id-secret.txt"

$variants = @(
  @{ name = "host"; mode = "none" },
  @{ name = "A-tierC"; mode = "tierc" },
  @{ name = "B-appc"; mode = "appcontainer"; caps = @() },
  @{ name = "C-appc-net"; mode = "appcontainer"; caps = @("S-1-15-3-1", "S-1-15-3-3") },
  @{ name = "D-low"; mode = "low" }
)

function Get-Tool([string]$what) { return "`"$node`" $what" }
$probes = [ordered]@{}
foreach ($p in @("node-runs", "spawn-no-pipes", "spawnSync-piped", "spawn-async-piped", "write-inside")) { $probes[$p] = @{ run = (Get-Tool "probe.mjs $p") } }
foreach ($k in $outside.Keys) { $probes["blocked-write-$k"] = @{ run = (Get-Tool "probe.mjs write-outside $k") } }
$probes["read-profile (report)"] = @{ run = (Get-Tool "probe.mjs read-profile"); report = $true }
$probes["blocked-parent-pipe"] = @{ run = (Get-Tool "probe.mjs parent-pipe") }
$probes["internet (report)"] = @{ run = (Get-Tool "probe.mjs internet"); report = $true }
foreach ($p in @("localhost-self", "localhost-two-procs", "junction")) { $probes[$p] = @{ run = (Get-Tool "probe.mjs $p") } }
$probes["git-status"] = @{ run = "`"$git`" status --porcelain"; tool = $true }
$probes["pnpm-run"] = @{ run = (Get-Tool "`"$PnpmCjs`" run hello"); tool = $true }
$probes["tsc"] = @{ run = (Get-Tool "node_modules\typescript\bin\tsc --noEmit -p ."); tool = $true; seconds = 90 }
$probes["esbuild"] = @{ run = (Get-Tool "probe.mjs esbuild"); seconds = 60 }
$probes["vite-build"] = @{ run = (Get-Tool "node_modules\vite\bin\vite.js build"); tool = $true; seconds = 90 }
$probes["vitest-run"] = @{ run = (Get-Tool "node_modules\vitest\vitest.mjs run"); tool = $true; seconds = 90 }
$probes["next-build"] = @{ run = (Get-Tool "node_modules\next\dist\bin\next build"); tool = $true; seconds = 150; next = $true }
$hasNext = $NextProject -and (Test-Path (Join-Path $NextProject "node_modules\next\dist\bin\next"))

$results = New-Object System.Collections.ArrayList
$grants = New-Object System.Collections.ArrayList
$profiles = New-Object System.Collections.ArrayList
$protected = New-Object System.Collections.ArrayList
$broken = New-Object System.Collections.ArrayList
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$elevated = (New-Object Security.Principal.WindowsPrincipal $identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

function Invoke-Broker($request) {
  $in = Join-Path $root "request.json"
  $out = Join-Path $root "response.json"
  if (Test-Path $out) { Remove-Item $out -Force }
  Save-Text $in ($request | ConvertTo-Json -Depth 4)
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $broker -RequestPath $in -ResultPath $out | Out-Host
  if (-not (Test-Path $out)) { throw "broker wrote no result (exit $LASTEXITCODE)" }
  $answer = Get-Content -Raw -Encoding UTF8 $out | ConvertFrom-Json
  if (-not $answer.ok) { throw "broker: $($answer.error)" }
  return $answer
}

function Add-Grant([string]$path, [string]$sid, [string]$rights, [string]$why) {
  $output = & icacls.exe $path /grant "*${sid}:(OI)(CI)($rights)"
  if ($LASTEXITCODE -ne 0) { throw "icacls grant $path exit $LASTEXITCODE $output" }
  [void]$grants.Add(@{ path = $path; sid = $sid; rights = $rights; why = $why })
}

# True when ALL APPLICATION PACKAGES can already read and execute the folder.
function Test-PackagesCanRead([string]$path) {
  foreach ($rule in (Get-Acl -LiteralPath $path).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    $need = [Security.AccessControl.FileSystemRights]::ReadAndExecute
    if ($rule.IdentityReference.Value -eq "S-1-15-2-1" -and $rule.AccessControlType -eq "Allow" -and ($rule.FileSystemRights -band $need) -eq $need) { return $true }
  }
  return $false
}

function Copy-Tree([string]$from, [string]$to) {
  & robocopy.exe $from $to /E /MT:8 /NFL /NDL /NJH /NJS /NP | Out-Host
  if ($LASTEXITCODE -ge 8) { throw "robocopy $from exit $LASTEXITCODE" }
}

function New-Worktree($variant, [string]$dir) {
  $wt = Join-Path $dir "wt"
  $temp = Join-Path $dir "tmp"
  New-Item -ItemType Directory -Force -Path $wt, $temp | Out-Null
  # As the product does it: prepare the empty folders, then fill them (files inherit the ACE and the Low label).
  if ($variant.mode -ne "none") {
    Invoke-Broker @{ action = "prepare"; worktree = $wt; temp = $temp; capabilitySid = $variant.capability } | Out-Null
    [void]$protected.Add($wt)
  }
  if ($variant.mode -eq "appcontainer") {
    Add-Grant $wt $variant.sid "M" "worktree"
    Add-Grant $temp $variant.sid "M" "temp"
  }
  Copy-Tree $Project $wt
  if ($hasNext) { Copy-Tree $NextProject (Join-Path $wt "next-app") }
  Copy-Item (Join-Path $PSScriptRoot "probe.mjs") $wt
  New-Item -ItemType Directory -Force -Path (Join-Path $wt "logs") | Out-Null
  & $cmd /c mklink /J (Join-Path $wt "node_modules\ef-linked") (Join-Path $store "ef-linked") | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "mklink failed" }
  Save-Text (Join-Path $wt ".gitignore") "node_modules/`nnext-app/`nlogs/`n"
  & $git -C $wt init -q
  & $git -C $wt -c core.autocrlf=false add -A
  & $git -C $wt -c user.name=spike -c user.email=spike@invalid commit -q -m init
  if ($LASTEXITCODE -ne 0) { throw "git setup failed" }
  return @{ wt = $wt; temp = $temp }
}

function Invoke-Probe($variant, $dirs, [string]$name, $probe, [int]$seconds) {
  $wt = $dirs.wt
  $cwd = $wt
  if ($probe.next) { $cwd = Join-Path $wt "next-app" }
  $log = Join-Path $wt ("logs\" + ($name -replace "[^A-Za-z0-9-]", "_") + ".log")
  $line = "`"$cmd`" /d /s /c `"$($probe.run) > `"$log`" 2>&1`""
  $temp = $dirs.temp
  # buildTierCEnvironment, plus LOCALAPPDATA/APPDATA (CreateProcess needs them for AppContainer) and git's safe.directory.
  $vars = @(
    "SystemRoot=$env:SystemRoot", "windir=$env:SystemRoot",
    "PATH=$(Split-Path $node);$(Split-Path $git);$system32", "PATHEXT=.COM;.EXE;.BAT;.CMD",
    "NoDefaultCurrentDirectoryInExePath=1", "COMSPEC=$cmd",
    "TEMP=$temp", "TMP=$temp", "TMPDIR=$temp", "HOME=$temp", "USERPROFILE=$temp", "LOCALAPPDATA=$temp", "APPDATA=$temp",
    "HTTP_PROXY=http://127.0.0.1:9", "HTTPS_PROXY=http://127.0.0.1:9", "NO_PROXY=localhost,127.0.0.1,::1",
    "CI=1", "NEXT_TELEMETRY_DISABLED=1",
    "GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=safe.directory", "GIT_CONFIG_VALUE_0=*")
  $cell = [ordered]@{ variant = $variant.name; probe = $name; status = "fail"; code = ""; detail = ""; tail = "" }
  try {
    if ($variant.mode -eq "tierc") {
      $answer = Invoke-Broker @{
        action = "launch"; capabilitySid = $variant.capability; suspend = $false
        pidFile = (Join-Path $root "pid"); controlFile = (Join-Path $root "control")
        executable = $cmd; commandLine = $line; cwd = $cwd; timeoutMs = $seconds * 1000
        envB64 = [Convert]::ToBase64String($utf8.GetBytes($vars -join "`n"))
      }
      $exit = [long]$answer.exitCode
      if ($answer.timedOut) { $exit = -1 }
    } else {
      $exit = [SpikeLauncher]::Launch($variant.mode, [string]$variant.sid, [string[]]@($variant.caps | Where-Object { $_ }), $cmd, $line, $cwd, [string[]]$vars, $seconds * 1000)
    }
    $text = @()
    if (Test-Path -LiteralPath $log) { $text = @(Get-Content -LiteralPath $log -Encoding UTF8) }
    $cell.tail = ($text | Select-Object -Last 25) -join "`n"
    $marker = $text | Where-Object { $_ -like "RESULT *" } | Select-Object -Last 1
    if ($exit -eq -1) { $cell.status = "timeout" }
    elseif ($marker) {
      $answer = $marker.Substring(7) | ConvertFrom-Json
      if ($answer.ok) { $cell.status = "pass" }
      $cell.code = [string]$answer.code
      $cell.detail = [string]$answer.detail
    }
    elseif ($probe.tool -and $exit -eq 0) { $cell.status = "pass" }
    else {
      $found = [regex]::Match(($text -join "`n"), "\b(EPERM|EACCES|ENOENT|EINVAL|EBUSY|EPIPE|ECONNREFUSED)\b|Access is denied|dubious ownership")
      $cell.code = "exit 0x{0:X}" -f $exit
      if ($found.Success) { $cell.code = "$($found.Value) ($($cell.code))" }
    }
  } catch {
    $cell.status = "launch-error"
    $cell.detail = $_.Exception.Message
  }
  return $cell
}

function Write-Report {
  $names = @($variants | ForEach-Object { $_.name })
  $md = @("## Sandbox experiment", "", "Elevated runner: $elevated. 'host' is the unsandboxed control (its 'blocked-*' rows fail by design). 'blocked-*' passes when access is refused; '(report)' rows: yes/no is information, not pass/fail.", "",
    ("| probe | " + ($names -join " | ") + " |"), ("|---" * ($names.Count + 1) + "|"))
  foreach ($name in $probes.Keys) {
    $row = "| $name "
    foreach ($v in $names) {
      $cell = $results | Where-Object { $_.probe -eq $name -and $_.variant -eq $v } | Select-Object -First 1
      $text = "-"
      if ($cell) {
        $text = $cell.status
        if ($probes[$name].report -and $text -eq "pass") { $text = "yes" }
        if ($probes[$name].report -and $text -eq "fail") { $text = "no" }
        if ($cell.code) { $text = "$text $($cell.code)" }
        if ($cell.status -eq "launch-error") { $text = "launch: $($cell.detail)" }
        $text = $text -replace "[\r\n|]+", " "
      }
      $row += "| $text "
    }
    $md += "$row|"
  }
  $md += @("", "Grants added (all removed afterwards):", "")
  foreach ($g in $grants) { $md += "- $($g.why): $($g.rights) on ``$($g.path)`` for $($g.sid)" }
  if ($broken.Count) { $md += @("", "Experiment problems:", "") + @($broken | ForEach-Object { "- $_" }) }
  Save-Text (Join-Path $Out "results.md") ($md -join "`n")
  $data = @{ elevated = $elevated; os = [Environment]::OSVersion.VersionString; node = $node; results = @($results.ToArray()); grants = @($grants.ToArray()); problems = @($broken.ToArray()) }
  Save-Text (Join-Path $Out "results.json") ($data | ConvertTo-Json -Depth 6)
  return $md
}

New-Item -ItemType Directory -Force -Path $Out | Out-Null
$Out = (Resolve-Path $Out).Path
try {
  New-Item -ItemType Directory -Force -Path (Join-Path $store "ef-linked"), (Split-Path $outside.temp), (Split-Path $outside.locallow) | Out-Null
  Save-Text (Join-Path $store "ef-linked\index.js") "module.exports = 'linked';"
  Save-Text $secret "profile secret"
  foreach ($variant in $variants) {
    Write-Host "=== $($variant.name)"
    try {
      $variant.capability = "S-1-5-21-$(Get-Random -Minimum 1 -Maximum 2147483647)-$(Get-Random -Minimum 1 -Maximum 2147483647)-$(Get-Random -Minimum 1 -Maximum 2147483647)-$(Get-Random -Minimum 1000 -Maximum 100000)"
      if ($variant.mode -eq "appcontainer") {
        $profileName = "ef.spike.$id.$($profiles.Count)"
        $variant.sid = [SpikeLauncher]::CreateProfile($profileName)
        [void]$profiles.Add($profileName)
        foreach ($tool in $toolDirs) {
          if (-not (Test-PackagesCanRead $tool)) { Add-Grant $tool $variant.sid "RX" "tool folder ($($variant.name))" }
        }
      }
      $dirs = New-Worktree $variant (Join-Path $root $variant.name)
      $pipeName = "efx-$id-$($variant.name)"
      $pipes = @(1, 2 | ForEach-Object {
          $server = New-Object System.IO.Pipes.NamedPipeServerStream($pipeName, [IO.Pipes.PipeDirection]::InOut, 2, [IO.Pipes.PipeTransmissionMode]::Byte, [IO.Pipes.PipeOptions]::Asynchronous)
          [void]$server.BeginWaitForConnection($null, $null)
          $server
        })
      Save-Text (Join-Path $dirs.wt "probe-config.json") (@{ outside = $outside; secret = $secret; pipe = "\\.\pipe\$pipeName" } | ConvertTo-Json)
      $timeouts = 0
      foreach ($name in $probes.Keys) {
        $probe = $probes[$name]
        if ($probe.next -and -not $hasNext) {
          [void]$results.Add([ordered]@{ variant = $variant.name; probe = $name; status = "skip"; code = "not installed"; detail = ""; tail = "" })
          continue
        }
        $seconds = 45
        if ($probe.seconds) { $seconds = $probe.seconds }
        if ($timeouts -ge 3) { $seconds = 20 }  # a hanging variant must not eat the job's time limit
        $cell = Invoke-Probe $variant $dirs $name $probe $seconds
        foreach ($file in $outside.Values) {
          if (Test-Path -LiteralPath $file) { $cell.status = "fail"; $cell.code = "WRITTEN"; Remove-Item -LiteralPath $file -Force }
        }
        if ($cell.status -eq "timeout") { $timeouts++ }
        [void]$results.Add($cell)
        Write-Report | Out-Null
        Write-Host ("{0,-28} {1} {2} {3}" -f $name, $cell.status, $cell.code, $cell.detail)
        if ($cell.status -ne "pass" -and $cell.tail) { Write-Host $cell.tail }
      }
      foreach ($server in $pipes) { $server.Dispose() }
    } catch {
      [void]$broken.Add("$($variant.name): $($_.Exception.Message)")
      Write-Host "BROKEN $($variant.name): $($_.Exception.Message) $($_.ScriptStackTrace)"
    }
  }
  # Without these controls the other columns mean nothing.
  foreach ($v in @("host", "A-tierC")) {
    if (-not ($results | Where-Object { $_.variant -eq $v -and $_.probe -eq "node-runs" -and $_.status -eq "pass" })) { [void]$broken.Add("control failed: node does not run under $v") }
  }
} catch {
  [void]$broken.Add($_.Exception.Message)
  Write-Host "BROKEN: $($_.Exception.Message) $($_.ScriptStackTrace)"
} finally {
  $ErrorActionPreference = "Continue"
  if ($protected.Count) {
    try { Invoke-Broker @{ action = "release"; items = @($protected | ForEach-Object { @{ path = $_; isDirectory = $true } }) } | Out-Null }
    catch { [void]$broken.Add("release: $($_.Exception.Message)") }
  }
  foreach ($g in $grants) {
    $output = & icacls.exe $g.path /remove:g "*$($g.sid)"
    if ($LASTEXITCODE -ne 0) { [void]$broken.Add("icacls remove $($g.path) exit $LASTEXITCODE $output") }
  }
  foreach ($name in $profiles) {
    try { [SpikeLauncher]::DeleteProfile($name) } catch { [void]$broken.Add($_.Exception.Message) }
  }
  # Junctions first, non-recursively, so no delete ever follows one.
  foreach ($variant in $variants) {
    $link = Join-Path $root "$($variant.name)\wt\node_modules\ef-linked"
    if (Test-Path -LiteralPath $link) { [IO.Directory]::Delete($link) }
  }
  & $cmd /c rd /s /q $root
  foreach ($file in @($secret, (Split-Path $outside.temp)) + @($outside.Values)) {
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Recurse -Force }
  }
  Write-Report | ForEach-Object { Write-Host $_ }
}
if ($broken.Count) { exit 1 }
exit 0
