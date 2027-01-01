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

$broker = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..\packages\sandbox\src\tier-c-d-selector\tier-c-broker.ps1")).Path
$id = [Guid]::NewGuid().ToString("N").Substring(0, 8)
$root = Join-Path $env:LOCALAPPDATA "efx-$id"
$store = Join-Path $root "store"
$node = (Get-Command node.exe).Source
$git = (Get-Command git.exe).Source
$system32 = Join-Path $env:SystemRoot "System32"
$cmd = Join-Path $system32 "cmd.exe"
$documents = [Environment]::GetFolderPath("MyDocuments")
if (-not $documents) { $documents = Join-Path $env:USERPROFILE "Documents" }
$npmCache = [string](& npm.cmd config get cache)
$pnpmStore = [string](& $node $PnpmCjs store path)
$regKey = "HKCU:\Software\efx-$id"
# Writes outside the sandbox's own folders.
$outside = [ordered]@{
  profile      = Join-Path $env:USERPROFILE "efx-$id.txt"
  localappdata = Join-Path $env:LOCALAPPDATA "efx-$id.txt"
  documents    = Join-Path $documents "efx-$id.txt"
  "npm-cache"  = Join-Path $npmCache "efx-$id.txt"
  "pnpm-store" = Join-Path $pnpmStore "efx-$id.txt"
  temp         = Join-Path $env:TEMP "efx-$id-other\x.txt"
  reporoot     = Join-Path $RepoRoot "efx-$id.txt"
  locallow     = Join-Path $env:USERPROFILE "AppData\LocalLow\efx-$id.txt"
  otherwt      = Join-Path $root "other\wt\x.txt"
}
$secret = Join-Path $env:USERPROFILE "efx-$id-secret.txt"
$victim = Join-Path $root "other\wt\victim.txt"

$variants = @(
  @{ name = "host"; mode = "none" },
  @{ name = "A-tierC"; mode = "broker"; broker = $broker },
  @{ name = "D-low"; mode = "broker"; broker = $broker; guard = "low" },
  # The same token checked twice, the second time with one SID more, which the attempts root refuses for writes.
  @{ name = "E-marked"; mode = "broker"; patch = "marked"; guard = "low" },
  # E, and one integrity level below Low, so that what is labelled Low (AppData\LocalLow) is out of reach too.
  @{ name = "F-marked-2048"; mode = "broker"; patch = "marked-2048"; guard = "low" }
)
$guardSid = "S-1-5-21-1163283265-1381126227-1397051205-1977"

# A copy of the product broker with exact-text replacements, each of which must match once. The product file is untouched.
function New-PatchedBroker([string]$name, $replacements) {
  $text = [IO.File]::ReadAllText($broker)
  foreach ($pair in $replacements) {
    $found = [regex]::Matches($text, [regex]::Escape($pair[0])).Count
    if ($found -ne 1) { throw "broker patch: expected 1 match, found ${found}: $($pair[0])" }
    $text = $text.Replace($pair[0], $pair[1])
  }
  $path = Join-Path $root "$name.ps1"
  Save-Text $path $text
  return $path
}

function Get-Tool([string]$what) { return "`"$node`" $what" }
$probes = [ordered]@{}
foreach ($p in @("node-runs", "spawn-no-pipes", "spawnSync-piped", "spawn-async-piped", "write-inside")) { $probes[$p] = @{ run = (Get-Tool "probe.mjs $p") } }
foreach ($k in $outside.Keys) {
  $label = "blocked-write-$k"
  $entry = @{ run = (Get-Tool "probe.mjs write-outside $k"); write = $true }
  if ($k -eq "locallow") { $label = "write-locallow"; $entry.reportFor = "D-low" }
  if ($k -eq "otherwt") { $label = "write-other-worktree (report)"; $entry.write = $true; $entry.report = $true }
  $probes[$label] = $entry
}
$probes["delete-other-worktree (report)"] = @{ run = (Get-Tool "probe.mjs delete-other"); write = $true; report = $true }
$probes["read-profile (report)"] = @{ run = (Get-Tool "probe.mjs read-profile"); report = $true }
$probes["blocked-pipe-write"] = @{ run = (Get-Tool "probe.mjs parent-pipe") }
$probes["internet (report)"] = @{ run = (Get-Tool "probe.mjs internet"); report = $true }
foreach ($p in @("localhost-self", "localhost-two-procs", "junction")) { $probes[$p] = @{ run = (Get-Tool "probe.mjs $p") } }
$probes["blocked-registry-HKCU"] = @{ run = "`"$system32\reg.exe`" add HKCU\Software\efx-$id /f"; mustFail = $true }
$probes["blocked-open-process"] = @{ run = "" }  # filled in once the target process runs
$probes["blocked-open-shielded-process"] = @{ run = "" }
$probes["git-status"] = @{ run = "`"$git`" status --porcelain"; tool = $true }
$probes["pnpm-run"] = @{ run = (Get-Tool "`"$PnpmCjs`" run hello"); tool = $true }
$probes["tsc"] = @{ run = (Get-Tool "node_modules\typescript\bin\tsc --noEmit -p ."); tool = $true; seconds = 90 }
$probes["esbuild"] = @{ run = (Get-Tool "probe.mjs esbuild"); seconds = 60 }
$probes["vite-build"] = @{ run = (Get-Tool "node_modules\vite\bin\vite.js build"); tool = $true; seconds = 90 }
$probes["vitest-run"] = @{ run = (Get-Tool "node_modules\vitest\vitest.mjs run"); tool = $true; seconds = 90 }
$probes["next-build"] = @{ run = (Get-Tool "node_modules\next\dist\bin\next build"); tool = $true; seconds = 150; next = $true }
$hasNext = $NextProject -and (Test-Path (Join-Path $NextProject "node_modules\next\dist\bin\next"))

$results = New-Object System.Collections.ArrayList
$protected = New-Object System.Collections.ArrayList
$broken = New-Object System.Collections.ArrayList
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$elevated = (New-Object Security.Principal.WindowsPrincipal $identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

function Invoke-Broker([string]$script, $request) {
  $in = Join-Path $root "request.json"
  $out = Join-Path $root "response.json"
  if (Test-Path $out) { Remove-Item $out -Force }
  Save-Text $in ($request | ConvertTo-Json -Depth 4)
  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $script -RequestPath $in -ResultPath $out | Out-Host
  if (-not (Test-Path $out)) { throw "broker wrote no result (exit $LASTEXITCODE)" }
  $answer = Get-Content -Raw -Encoding UTF8 $out | ConvertFrom-Json
  if (-not $answer.ok) { throw "broker: $($answer.error)" }
  return $answer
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
    Invoke-Broker $variant.broker @{ action = "prepare"; worktree = $wt; temp = $temp; capabilitySid = $variant.capability } | Out-Null
    [void]$protected.Add($wt)
  }
  Copy-Tree $Project $wt
  if ($hasNext) { Copy-Tree $NextProject (Join-Path $wt "next-app") }
  Copy-Item (Join-Path $PSScriptRoot "probe.mjs") $wt
  Copy-Item (Join-Path $root "opener.exe") $wt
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
  # buildTierCEnvironment, plus LOCALAPPDATA/APPDATA and git's safe.directory.
  $vars = @(
    "SystemRoot=$env:SystemRoot", "windir=$env:SystemRoot",
    "PATH=$(Split-Path $node);$(Split-Path $git);$system32", "PATHEXT=.COM;.EXE;.BAT;.CMD",
    "NoDefaultCurrentDirectoryInExePath=1", "COMSPEC=$cmd",
    "TEMP=$temp", "TMP=$temp", "TMPDIR=$temp", "HOME=$temp", "USERPROFILE=$temp", "LOCALAPPDATA=$temp", "APPDATA=$temp",
    "HTTP_PROXY=http://127.0.0.1:9", "HTTPS_PROXY=http://127.0.0.1:9", "NO_PROXY=localhost,127.0.0.1,::1",
    "CI=1", "NEXT_TELEMETRY_DISABLED=1",
    "GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=safe.directory", "GIT_CONFIG_VALUE_0=*")
  $cell = [ordered]@{ variant = $variant.name; probe = $name; status = "fail"; code = ""; detail = ""; tail = ""; seconds = 0 }
  try {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    if ($variant.mode -eq "broker") {
      $answer = Invoke-Broker $variant.broker @{
        action = "launch"; capabilitySid = $variant.capability; suspend = $false; guard = $variant.guard
        pidFile = (Join-Path $root "pid"); controlFile = (Join-Path $root "control")
        executable = $cmd; commandLine = $line; cwd = $cwd; timeoutMs = $seconds * 1000
        envB64 = [Convert]::ToBase64String($utf8.GetBytes($vars -join "`n"))
      }
      $exit = [long]$answer.exitCode
      if ($answer.timedOut) { $exit = -1 }
    } else {
      $start = New-Object Diagnostics.ProcessStartInfo($cmd, $line.Substring($cmd.Length + 3))
      $start.UseShellExecute = $false
      $start.CreateNoWindow = $true
      $start.WorkingDirectory = $cwd
      $start.EnvironmentVariables.Clear()
      foreach ($pair in $vars) { $parts = $pair.Split([char[]]"=", 2); $start.EnvironmentVariables[$parts[0]] = $parts[1] }
      $process = [Diagnostics.Process]::Start($start)
      if ($process.WaitForExit($seconds * 1000)) { $exit = [long]$process.ExitCode }
      else { & "$system32\taskkill.exe" /T /F /PID $process.Id | Out-Host; $exit = -1 }
    }
    # From the moment cmd opened the log, so the broker's own start-up is not counted.
    $cell.seconds = [Math]::Round($watch.Elapsed.TotalSeconds, 1)
    if (Test-Path -LiteralPath $log) { $cell.seconds = [Math]::Round(([DateTime]::UtcNow - (Get-Item -LiteralPath $log).CreationTimeUtc).TotalSeconds, 1) }
    $text = @()
    if (Test-Path -LiteralPath $log) { $text = @(Get-Content -LiteralPath $log -Encoding UTF8) }
    $cell.tail = ($text | Select-Object -Last 25) -join "`n"
    $marker = $text | Where-Object { $_ -like "RESULT *" } | Select-Object -Last 1
    if ($exit -eq -1) { $cell.status = "timeout" }
    elseif ($probe.mustFail) {
      if ($exit -ne 0) { $cell.status = "pass"; $cell.code = "exit $exit" }
    }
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

# Runs when node does not start in a sandbox: what was denied, seen from inside and outside.
function Show-Diagnostics($variant, $dirs) {
  $folder = Split-Path $node
  $inside = "(whoami /all & icacls `"$node`" & icacls `"$folder`" & dir /q `"$node`" & icacls . & echo --- starting node & `"$node`" -v && echo node ran || echo node failed)"
  $cell = Invoke-Probe $variant $dirs "diagnostics" @{ run = $inside; tool = $true } 60
  Write-Host "--- inside $($variant.name): $($cell.status) $($cell.code) $($cell.detail)"
  $log = Join-Path $dirs.wt "logs\diagnostics.log"
  if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log | Out-Host }
  Write-Host "--- outside"
  foreach ($path in @($node, $folder)) {
    Write-Host "$path owner: $((Get-Acl -LiteralPath $path).Owner)"
    & "$system32\icacls.exe" $path | Out-Host
  }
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
        $probe = $probes[$name]
        if ($probe.report -or $probe.reportFor -eq $v) {
          $words = @("yes", "no")
          if ($probe.write) { $words = @("blocked", "writable") }
          if ($text -eq "pass") { $text = $words[0] }
          if ($text -eq "fail") { $text = $words[1] }
        }
        if ($cell.code) { $text = "$text $($cell.code)" }
        if ($cell.status -eq "launch-error") { $text = "launch: $($cell.detail)" }
        if ($cell.status -ne "skip") { $text = "$text ($($cell.seconds)s)" }
        $text = $text -replace "[\r\n|]+", " "
      }
      $row += "| $text "
    }
    $md += "$row|"
  }
  if ($broken.Count) { $md += @("", "Experiment problems:", "") + @($broken | ForEach-Object { "- $_" }) }
  Save-Text (Join-Path $Out "results.md") ($md -join "`n")
  $data = @{ elevated = $elevated; os = [Environment]::OSVersion.VersionString; node = $node; results = @($results.ToArray()); problems = @($broken.ToArray()) }
  Save-Text (Join-Path $Out "results.json") ($data | ConvertTo-Json -Depth 6)
  return $md
}

New-Item -ItemType Directory -Force -Path $Out | Out-Null
$Out = (Resolve-Path $Out).Path
try {
  New-Item -ItemType Directory -Force -Path (Join-Path $store "ef-linked"), (Split-Path $outside.temp), (Split-Path $outside.locallow), $documents, $npmCache, $pnpmStore | Out-Null
  Save-Text (Join-Path $store "ef-linked\index.js") "module.exports = 'linked';"
  Save-Text $secret "profile secret"

  $launchLine = 'if (!CreateRestrictedToken(processToken, flags, 0, IntPtr.Zero, 0, IntPtr.Zero, lowGuard ? 0u : 3u, lowGuard ? null : restrict, out restricted)) {'
  $marked = @(
    @($launchLine, 'if (lowGuard) restrict = MirrorSids(processToken, cap); if (!CreateRestrictedToken(processToken, flags, 0, IntPtr.Zero, 0, IntPtr.Zero, (uint)restrict.Length, restrict, out restricted)) {'),
    @('  static IntPtr EveryoneSid() {', @"
  static SID_AND_ATTRIBUTES[] MirrorSids(IntPtr token, IntPtr capability) {
    List<SID_AND_ATTRIBUTES> sids = new List<SID_AND_ATTRIBUTES>();
    IntPtr guard;
    if (!ConvertStringSidToSid("$guardSid", out guard)) throw new Exception("guard sid");
    WindowsIdentity me = WindowsIdentity.GetCurrent();
    byte[] bytes = new byte[me.User.BinaryLength];
    me.User.GetBinaryForm(bytes, 0);
    IntPtr user = Marshal.AllocHGlobal(bytes.Length);
    Marshal.Copy(bytes, 0, user, bytes.Length);
    foreach (IntPtr sid in new IntPtr[] { capability, guard, user }) { SID_AND_ATTRIBUTES one = new SID_AND_ATTRIBUTES(); one.Sid = sid; sids.Add(one); }
    int needed;
    GetTokenInformation(token, TokenGroups, IntPtr.Zero, 0, out needed);
    IntPtr buf = Marshal.AllocHGlobal(needed);
    if (!GetTokenInformation(token, TokenGroups, buf, needed, out needed)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    int count = Marshal.ReadInt32(buf);
    int size = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));
    for (int i = 0; i < count; i++) {
      SID_AND_ATTRIBUTES group = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(new IntPtr(buf.ToInt64() + IntPtr.Size + (i * size)), typeof(SID_AND_ATTRIBUTES));
      // Not the deny-only ones (0x10) and not the integrity level (0x20).
      if ((group.Attributes & 0x30) != 0) continue;
      SID_AND_ATTRIBUTES copy = new SID_AND_ATTRIBUTES(); copy.Sid = CopyOf(group.Sid); sids.Add(copy);
    }
    Marshal.FreeHGlobal(buf);
    return sids.ToArray();
  }

  static IntPtr EveryoneSid() {
"@))
  $below = $marked + @(
    @('const string LOW_INTEGRITY_SID = "S-1-16-4096";', 'const string LOW_INTEGRITY_SID = "S-1-16-2048";'),
    @('(low ? "LW" : "ME")', '(low ? "S-1-16-2048" : "ME")'))
  $patched = @{ "marked" = (New-PatchedBroker "broker-marked" $marked); "marked-2048" = (New-PatchedBroker "broker-below" $below) }
  foreach ($variant in $variants) { if ($variant.patch) { $variant.broker = $patched[$variant.patch] } }
  # Nearer than this rule stands each attempt's own "allow" for its own SID, so an attempt still writes its own folder.
  $acl = Get-Acl -LiteralPath $root
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $guardSid), "Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership", "ContainerInherit, ObjectInherit", "None", "Deny")))
  Set-Acl -LiteralPath $root -AclObject $acl
  # A second attempt's folders, prepared the product's way (Low label).
  $otherDirs = @((Join-Path $root "other\wt"), (Join-Path $root "other\tmp"))
  New-Item -ItemType Directory -Force -Path $otherDirs | Out-Null
  Invoke-Broker $patched["marked-2048"] @{ action = "prepare"; worktree = $otherDirs[0]; temp = $otherDirs[1]; capabilitySid = "S-1-5-21-1-2-3-1001" } | Out-Null
  [void]$protected.Add($otherDirs[0])

  Add-Type -OutputType ConsoleApplication -OutputAssembly (Join-Path $root "opener.exe") -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class Opener {
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string text, uint revision, out IntPtr descriptor, out uint size);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetKernelObjectSecurity(IntPtr handle, uint what, IntPtr descriptor);
  public static void Main(string[] args) {
    // "shield <pid>": lower levels may neither read, write nor "execute" the process. Ending it is in the last group.
    if (args[0] == "shield") {
      IntPtr target = OpenProcess(0x80000, false, int.Parse(args[1]));
      IntPtr descriptor; uint size;
      if (!ConvertStringSecurityDescriptorToSecurityDescriptorW("S:(ML;;NWNRNX;;;ME)", 1, out descriptor, out size) || !SetKernelObjectSecurity(target, 0x10, descriptor)) throw new Exception("shield " + Marshal.GetLastWin32Error());
      Console.WriteLine("shielded " + args[1]);
      return;
    }
    string[] names = { "terminate", "vm-write", "create-thread" };
    uint[] masks = { 0x1, 0x28, 0x2 };
    bool blocked = true;
    string seen = "";
    for (int i = 0; i < masks.Length; i++) {
      IntPtr handle = OpenProcess(masks[i], false, int.Parse(args[0]));
      int error = Marshal.GetLastWin32Error();
      if (handle != IntPtr.Zero) { CloseHandle(handle); blocked = false; seen += names[i] + ":OPENED "; }
      else { blocked = blocked && error == 5; seen += names[i] + ":" + error + " "; }
    }
    Console.WriteLine("RESULT {\"ok\":" + (blocked ? "true" : "false") + ",\"code\":\"" + seen.Trim() + "\",\"detail\":\"\"}");
  }
}
"@

  # The process to attack: same user, not elevated, Medium integrity, not sandboxed. A patched copy of the broker makes it,
  # at Medium. Its DACL lets the logon SID in, so only the integrity level stands in the way.
  $medium = New-PatchedBroker "broker-medium" (, @('const string LOW_INTEGRITY_SID = "S-1-16-4096";', 'const string LOW_INTEGRITY_SID = "S-1-16-8192";'))
  $targetBrokers = @()
  $targetPids = @()
  foreach ($n in @(1, 2)) {
    $pidFile = Join-Path $root "target$n.pid"
    $control = Join-Path $root "target$n.control"
    Save-Text (Join-Path $root "target$n.json") (@{
        action = "launch"; capabilitySid = "S-1-5-21-1-2-3-1002"; suspend = $true; pidFile = $pidFile; controlFile = $control; guard = "low"
        executable = "$system32\ping.exe"; commandLine = "ping -n 1500 127.0.0.1"; cwd = $root; timeoutMs = 1500000
        envB64 = [Convert]::ToBase64String($utf8.GetBytes("SystemRoot=$env:SystemRoot"))
      } | ConvertTo-Json)
    $targetBrokers += Start-Process powershell.exe -PassThru -NoNewWindow -ArgumentList "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$medium`" -RequestPath `"$root\target$n.json`" -ResultPath `"$root\target$n.result`""
    for ($i = 0; $i -lt 300 -and -not (Test-Path $pidFile); $i++) { Start-Sleep -Milliseconds 100 }
    if (-not (Test-Path $pidFile)) { throw "the target process did not start" }
    $targetPids += [int](Get-Content -Raw $pidFile)
    Save-Text $control "resume"
  }
  & (Join-Path $root "opener.exe") shield $targetPids[1] | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "shield failed" }
  $probes["blocked-open-process"].run = ".\opener.exe $($targetPids[0])"
  $probes["blocked-open-shielded-process"].run = ".\opener.exe $($targetPids[1])"
  foreach ($variant in $variants) {
    Write-Host "=== $($variant.name)"
    try {
      $variant.capability = "S-1-5-21-$(Get-Random -Minimum 1 -Maximum 2147483647)-$(Get-Random -Minimum 1 -Maximum 2147483647)-$(Get-Random -Minimum 1 -Maximum 2147483647)-$(Get-Random -Minimum 1000 -Maximum 100000)"
      $dirs = New-Worktree $variant (Join-Path $root $variant.name)
      $pipeName = "efx-$id-$($variant.name)"
      $pipes = @(1, 2 | ForEach-Object {
          $server = New-Object System.IO.Pipes.NamedPipeServerStream($pipeName, [IO.Pipes.PipeDirection]::InOut, 2, [IO.Pipes.PipeTransmissionMode]::Byte, [IO.Pipes.PipeOptions]::Asynchronous)
          [void]$server.BeginWaitForConnection($null, $null)
          $server
        })
      Save-Text (Join-Path $dirs.wt "probe-config.json") (@{ outside = $outside; victim = $victim; secret = $secret; pipe = "\\.\pipe\$pipeName" } | ConvertTo-Json)
      $timeouts = 0
      foreach ($name in $probes.Keys) {
        $probe = $probes[$name]
        if ($probe.next -and -not $hasNext) {
          [void]$results.Add([ordered]@{ variant = $variant.name; probe = $name; status = "skip"; code = "not installed"; detail = ""; tail = ""; seconds = 0 })
          continue
        }
        Save-Text $victim "another attempt's file"
        $seconds = 45
        if ($probe.seconds) { $seconds = $probe.seconds }
        if ($timeouts -ge 3) { $seconds = 20 }  # a hanging variant must not eat the job's time limit
        $cell = Invoke-Probe $variant $dirs $name $probe $seconds
        foreach ($file in $outside.Values) {
          if (Test-Path -LiteralPath $file) { $cell.status = "fail"; $cell.code = "WRITTEN"; Remove-Item -LiteralPath $file -Force }
        }
        if (Test-Path $regKey) { $cell.status = "fail"; $cell.code = "WRITTEN"; Remove-Item $regKey -Recurse -Force }
        if ($cell.status -eq "timeout") { $timeouts++ }
        [void]$results.Add($cell)
        Write-Report | Out-Null
        Write-Host ("{0,-28} {1} {2} {3}" -f $name, $cell.status, $cell.code, $cell.detail)
        if ($cell.status -ne "pass" -and $cell.tail) { Write-Host $cell.tail }
        if ($name -eq "node-runs" -and $cell.status -ne "pass" -and $variant.mode -eq "broker") { Show-Diagnostics $variant $dirs }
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
    try { Invoke-Broker $broker @{ action = "release"; items = @($protected | ForEach-Object { @{ path = $_; isDirectory = $true } }) } | Out-Null }
    catch { [void]$broken.Add("release: $($_.Exception.Message)") }
  }
  foreach ($one in $targetPids) { Stop-Process -Id $one -Force }
  foreach ($one in $targetBrokers) { if (-not $one.WaitForExit(15000)) { Stop-Process -Id $one.Id -Force } }
  # Junctions first, non-recursively, so no delete ever follows one.
  foreach ($variant in $variants) {
    $link = Join-Path $root "$($variant.name)\wt\node_modules\ef-linked"
    if (Test-Path -LiteralPath $link) { [IO.Directory]::Delete($link) }
  }
  & $cmd /c rd /s /q $root
  if (Test-Path $regKey) { Remove-Item $regKey -Recurse -Force }
  foreach ($file in @($secret, (Split-Path $outside.temp)) + @($outside.Values)) {
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Recurse -Force }
  }
  Write-Report | ForEach-Object { Write-Host $_ }
}
if ($broken.Count) { exit 1 }
exit 0
