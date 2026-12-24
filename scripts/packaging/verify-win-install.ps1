<#
.SYNOPSIS
  Installs the EF Harness installer per-user into a scratch folder and checks the install end to end.

.DESCRIPTION
  1. Silent per-user install into <Scratch>\install\EF Harness.
  2. PATH: the user PATH holds resources\bin, and `ef` resolves in a fresh environment built the way a new shell builds it.
  3. `ef --version` prints the version the installer shipped (resources\ef-cli.version).
  4. The app is started. The background service (ef-cli serve --service, started by the app from a staged copy of
     the CLI under its userData) is checked through its process, its registration file, its port, and the database
     bootstrap line in its log.
  5. The app and its service are stopped and the silent uninstaller removes the install directory.
  6. Residue: the install directory, PATH entry, uninstall entry and shortcuts must be gone. The app's data is user
     data and is kept under <Scratch>; it is listed, not deleted.

  Isolation for the app and its service (step 4 only; restored afterwards):
    APPDATA, LOCALAPPDATA        -> <Scratch>\appdata, <Scratch>\localappdata (Electron userData, staged CLI)
    EF_HARNESS_HOME              -> <Scratch>\ef-home (telemetry and logs)
    EF_HARNESS_PROFILE           -> <Scratch>\profile-state (harnessd profile)
    EF_HARNESS_PIPE              -> a unique named pipe for this run
    XDG_DATA_HOME, XDG_STATE_HOME, XDG_CACHE_HOME, XDG_CONFIG_HOME -> <Scratch>\xdg\{data,state,cache,config}
  The service port comes from the build's channel default unless the scratch config sets one; the script writes a free
  port into the scratch config with the installed `ef-cli service set port`, so a service already listening on the
  default port is never used, stopped or changed.
  USERPROFILE is not redirected: with it pointed at an empty folder, Electron fails with
  "Failed to get 'appData' path" and the app never starts. Real profile folders are snapshotted before and after,
  and any write made during the run is reported.
  The installer always writes its PATH entry, uninstall entry, shortcuts and the ef-harness protocol key to the real
  user profile; the script reports those and the uninstall removes the ones it owns.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\packaging\verify-win-install.ps1 -Installer dist\win-installer\EF-Harness-Setup.exe
#>
param(
  [Parameter(Mandatory = $true)] [string] $Installer,
  [string] $Scratch = (Join-Path $env:TEMP ("efh-install-verify-" + (Get-Date -Format yyyyMMddHHmmss))),
  [int] $ServiceWaitSeconds = 90
)

$ErrorActionPreference = 'Stop'
$Installer = (Resolve-Path -LiteralPath $Installer).Path
$InstallDir = Join-Path $Scratch 'install\EF Harness'
$EfHomeDir = Join-Path $Scratch 'ef-home'
$AppDataDir = Join-Path $Scratch 'appdata'
$LocalAppDataDir = Join-Path $Scratch 'localappdata'
$ProfileDir = Join-Path $Scratch 'profile-state'
$XdgDir = Join-Path $Scratch 'xdg'
$PipeName = '\\.\pipe\efh-verify-' + [guid]::NewGuid().ToString('N')
$RunStart = Get-Date
$Checks = [ordered]@{}
$Evidence = [ordered]@{}

function Get-FreeTcpPort {
  $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
  $listener.Start()
  $port = $listener.LocalEndpoint.Port
  $listener.Stop()
  $port
}

function Get-UserPath { [Environment]::GetEnvironmentVariable('Path', 'User') }

function Get-EfUninstallEntries {
  Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
    Where-Object { (Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue).DisplayName -eq 'EF Harness' }
}

function Get-ShortcutPaths {
  @(
    (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\EF Harness.lnk'),
    (Join-Path ([Environment]::GetFolderPath('Desktop')) 'EF Harness.lnk')
  )
}

# files/bytes for the whole tree; writtenSinceStart counts files last written at or after $Since.
function Get-TreeSummary([string] $Root, [datetime] $Since = [datetime]::MinValue) {
  if (-not (Test-Path -LiteralPath $Root)) { return @{ files = 0; bytes = 0; writtenSinceStart = 0 } }
  $files = @(Get-ChildItem -LiteralPath $Root -Recurse -File -Force -ErrorAction SilentlyContinue)
  @{
    files = $files.Count
    bytes = [int64](($files | Measure-Object -Property Length -Sum).Sum)
    writtenSinceStart = @($files | Where-Object { $_.LastWriteTime -ge $Since }).Count
  }
}

# Processes started from the install directory or from the scratch folder (the staged CLI lives under scratch userData).
function Get-RunningEfProcesses {
  Get-CimInstance Win32_Process |
    Where-Object { $_.ExecutablePath -and ($_.ExecutablePath.StartsWith($InstallDir, [StringComparison]::OrdinalIgnoreCase) -or $_.ExecutablePath.StartsWith($Scratch, [StringComparison]::OrdinalIgnoreCase)) } |
    Select-Object Name, ProcessId, ExecutablePath
}

function Get-RegistrationFiles {
  # latest/dev/beta/next write service.json. Named channels write service-<channel>.json.
  @(Get-ChildItem -LiteralPath (Join-Path $XdgDir 'state') -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'service.json' -or $_.Name -like 'service-*.json' })
}

New-Item -ItemType Directory -Force -Path $Scratch, $EfHomeDir, $AppDataDir, $LocalAppDataDir, $ProfileDir, $XdgDir | Out-Null

# Real-profile locations the installer or the app could write to during the run.
function Get-RealProfileState {
  $state = [ordered]@{}
  foreach ($dir in @(
      (Join-Path $env:APPDATA 'EF Harness'),
      (Join-Path $env:APPDATA 'com.efharness.desktop'),
      (Join-Path $env:APPDATA 'com.efharness.desktop.dev'),
      (Join-Path $env:LOCALAPPDATA 'EF Harness'),
      (Join-Path $env:LOCALAPPDATA 'com.efharness.desktop'),
      (Join-Path $env:LOCALAPPDATA 'EFHarness'),
      (Join-Path $env:USERPROFILE '.cache\ef-harness'),
      (Join-Path $env:USERPROFILE '.config\ef-harness'),
      (Join-Path $env:USERPROFILE '.local\share\ef-harness'),
      (Join-Path $env:USERPROFILE '.local\state\ef-harness'))) {
    $state[$dir] = Get-TreeSummary $dir $RunStart
  }
  $state['registry.ef-harness-protocol'] = Test-Path -LiteralPath 'HKCU:\Software\Classes\ef-harness'
  $state
}

# Before: what the installer and the app may touch in the real profile.
$Checks['before.uninstallEntries'] = @(Get-EfUninstallEntries).Count
$Checks['before.shortcuts'] = @(Get-ShortcutPaths | Where-Object { Test-Path -LiteralPath $_ }).Count
$pathBefore = Get-UserPath
$realBefore = Get-RealProfileState
# ef-cli processes that were already running before this run (for example a service left by an earlier run). They are
# reported, not counted against this run.
$preCli = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'ef-cli.exe' } | ForEach-Object { [pscustomobject]@{ ProcessId = $_.ProcessId; ExecutablePath = $_.ExecutablePath } })
$Evidence['preRun.cliProcesses'] = @($preCli | ForEach-Object { "pid=$($_.ProcessId) $($_.ExecutablePath)" })

# A step that throws must not leave the install, its PATH entry and its desktop icon behind.
trap {
  $leftover = Join-Path $InstallDir 'Uninstall EF Harness.exe'
  if (Test-Path -LiteralPath $leftover) { Start-Process -FilePath $leftover -ArgumentList '/S' }
  break
}

# 1. Silent per-user install into the scratch folder.
$install = Start-Process -FilePath $Installer -ArgumentList '/S', "/D=$InstallDir" -Wait -PassThru
$Checks['install.exitCode'] = $install.ExitCode
$Checks['install.appExe'] = Test-Path -LiteralPath (Join-Path $InstallDir 'EF Harness.exe')
$Checks['install.efShim'] = Test-Path -LiteralPath (Join-Path $InstallDir 'resources\bin\ef.cmd')
$Checks['install.cli'] = Test-Path -LiteralPath (Join-Path $InstallDir 'resources\ef-cli.exe')
$Checks['install.harnessdNode'] = Test-Path -LiteralPath (Join-Path $InstallDir 'resources\harnessd\node.exe')
$Checks['install.renderer'] = Test-Path -LiteralPath (Join-Path $InstallDir 'resources\ef-renderer\index.html')
$Checks['install.plugin'] = Test-Path -LiteralPath (Join-Path $InstallDir 'resources\plugins\ef-harness\package.json')
$Checks['install.uninstaller'] = Test-Path -LiteralPath (Join-Path $InstallDir 'Uninstall EF Harness.exe')
$Evidence['install.size'] = Get-TreeSummary $InstallDir

# 2. PATH, then a fresh environment built as a new shell builds it (machine PATH plus user PATH from the registry).
$shimDir = Join-Path $InstallDir 'resources\bin'
$Checks['path.userHasShimDir'] = (Get-UserPath) -split ';' -contains $shimDir
$newShellPath = ([Environment]::GetEnvironmentVariable('Path', 'Machine')) + ';' + (Get-UserPath)
$savedPath = $env:Path
$env:Path = $newShellPath
try {
  $whereEf = (& cmd.exe /d /c 'where ef' 2>&1 | Out-String).Trim()
  # Named by full path: a run from source also puts an `ef` on PATH, and that one must not stand in for this install.
  $efVersion = (& cmd.exe /d /c (Join-Path $shimDir 'ef.cmd') --version | Out-String).Trim()
  $efVersionExit = $LASTEXITCODE
} finally {
  $env:Path = $savedPath
}
$Checks['path.newShellResolvesEf'] = $whereEf -like "*$shimDir*"
$Evidence['path.where'] = $whereEf

# 3. `ef --version` prints the version the installer shipped.
$shippedVersion = (Get-Content -LiteralPath (Join-Path $InstallDir 'resources\ef-cli.version') -Raw).Trim()
$Checks['version.exitCode'] = $efVersionExit
$Checks['version.matchesShipped'] = $efVersion -eq "ef v$shippedVersion"
$Evidence['version.output'] = $efVersion

# 4. Start the app in the isolated environment and wait for the background service.
$saved = @{}
$isolatedNames = 'APPDATA', 'LOCALAPPDATA', 'EF_HARNESS_HOME', 'EF_HARNESS_PROFILE', 'EF_HARNESS_PIPE', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME'
foreach ($name in $isolatedNames) { $saved[$name] = [Environment]::GetEnvironmentVariable($name) }
$savedLaunchPath = $env:Path
$xdgData = Join-Path $XdgDir 'data'
$xdgState = Join-Path $XdgDir 'state'
$xdgCache = Join-Path $XdgDir 'cache'
$xdgConfig = Join-Path $XdgDir 'config'
New-Item -ItemType Directory -Force -Path $xdgData, $xdgState, $xdgCache, $xdgConfig | Out-Null
$env:APPDATA = $AppDataDir
$env:LOCALAPPDATA = $LocalAppDataDir
$env:EF_HARNESS_HOME = $EfHomeDir
$env:EF_HARNESS_PROFILE = $ProfileDir
$env:EF_HARNESS_PIPE = $PipeName
$env:XDG_DATA_HOME = $xdgData
$env:XDG_STATE_HOME = $xdgState
$env:XDG_CACHE_HOME = $xdgCache
$env:XDG_CONFIG_HOME = $xdgConfig
$env:Path = $newShellPath
# The service port is set in the scratch config only. The channel default can be held by another running service.
$servicePort = Get-FreeTcpPort
$setOut = Join-Path $Scratch 'service-set.out.txt'
$setErr = Join-Path $Scratch 'service-set.err.txt'
$set = Start-Process -FilePath (Join-Path $InstallDir 'resources\ef-cli.exe') -ArgumentList 'service', 'set', 'port', "$servicePort" -WorkingDirectory $InstallDir -RedirectStandardOutput $setOut -RedirectStandardError $setErr -PassThru -Wait
$Checks['service.portConfigExit'] = $set.ExitCode
$Evidence['service.port'] = $servicePort
try {
  # Opened the way the desktop icon opens it.
  $app = Start-Process -FilePath (Join-Path $InstallDir 'EF Harness.exe') -PassThru
  $Checks['launch.started'] = -not $app.HasExited
  # Wait for the service: its process and its registration file in the scratch state root.
  $deadline = (Get-Date).AddSeconds($ServiceWaitSeconds)
  while ((Get-Date) -lt $deadline) {
    $serviceUp = @(Get-NetTCPConnection -State Listen -LocalPort $servicePort -ErrorAction SilentlyContinue).Count -gt 0
    if ($serviceUp) { break }
    Start-Sleep -Seconds 2
  }
  Start-Sleep -Seconds 5
  $procs = @(Get-RunningEfProcesses)
  # The service is the process listening on the scratch port. It can run from the CLI staged under userData, which
  # lives outside the install directory and the scratch folder, so it is found by the port, not by its path.
  $portOwner = @(Get-NetTCPConnection -State Listen -LocalPort $servicePort -ErrorAction SilentlyContinue | ForEach-Object { $_.OwningProcess } | Select-Object -First 1)
  $ownerPath = if ($portOwner.Count -gt 0) { (Get-CimInstance Win32_Process -Filter "ProcessId=$($portOwner[0])" -ErrorAction SilentlyContinue).ExecutablePath } else { $null }
  $Checks['service.processRunning'] = [bool]($ownerPath -and $ownerPath -like '*\ef-cli.exe')
  $Evidence['service.portOwnerPath'] = $ownerPath
  # The registration names the port; it is written to the scratch state root when that root is honoured, otherwise to the real one.
  $registrations = @(Get-RegistrationFiles) + @(Get-ChildItem -LiteralPath (Join-Path $env:USERPROFILE '.local\state\ef-harness') -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'service.json' -or $_.Name -like 'service-*.json' })
  $Checks['service.registrationWritten'] = @($registrations | Where-Object { (Get-Content -LiteralPath $_.FullName -Raw) -match "127\.0\.0\.1:$servicePort" }).Count -gt 0
  $Checks['service.portListening'] = @(Get-NetTCPConnection -State Listen -LocalPort $servicePort -ErrorAction SilentlyContinue).Count -gt 0
  $logs = @(Get-ChildItem -LiteralPath $xdgData, $EfHomeDir -Recurse -File -Filter '*.log' -ErrorAction SilentlyContinue)
  $bootstrapLines = @($logs | ForEach-Object { Select-String -LiteralPath $_.FullName -Pattern 'database schema bootstrap completed' -ErrorAction SilentlyContinue })
  $Checks['service.databaseBootstrapped'] = $bootstrapLines.Count -gt 0
  $Evidence['service.processes'] = @($procs | ForEach-Object { "$($_.Name) pid=$($_.ProcessId) $($_.ExecutablePath.Substring($Scratch.Length))" })
  $Evidence['service.registrationFiles'] = @(Get-RegistrationFiles | ForEach-Object { $_.FullName.Substring($Scratch.Length) })
  $Evidence['service.logFiles'] = @($logs | ForEach-Object { $_.FullName.Substring($Scratch.Length) })
  $Evidence['service.logLines'] = @($logs | ForEach-Object { Select-String -LiteralPath $_.FullName -Pattern 'cli starting|database schema bootstrap|listening' -ErrorAction SilentlyContinue } | ForEach-Object { $_.Line } | Select-Object -First 20)
} finally {
  foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
  $env:Path = $savedLaunchPath
}

# 4b. The EF service works from the installed files alone: its libraries load, it starts, and it reads a folder of code.
$serviceCheck = (& node (Join-Path $PSScriptRoot 'check-installed-service.mjs') (Join-Path $InstallDir 'resources\harnessd') | Out-String).Trim()
$Checks['efService.works'] = $LASTEXITCODE -eq 0
$Evidence['efService.check'] = $serviceCheck

# 5. Uninstall while the app and its service are still running. The installer must stop the service itself; nothing
# is stopped here. Whether the install's executable is locked just before the uninstall is recorded as evidence.
$Evidence['uninstall.processesBefore'] = @(Get-RunningEfProcesses | ForEach-Object { "$($_.Name) pid=$($_.ProcessId)" })
$Evidence['uninstall.exeLockedBefore'] = try { $probe = [System.IO.File]::Open((Join-Path $InstallDir 'EF Harness.exe'), 'Open', 'ReadWrite', 'None'); $probe.Close(); $false } catch { $true }

# The silent uninstaller copies itself out of the install directory and exits; wait for that copy, the directory
# and the shortcuts to go.
$uninstaller = Join-Path $InstallDir 'Uninstall EF Harness.exe'
# The timeline has one line per change: the uninstaller copy (it runs as Un_A.exe), the helper, ef-cli and app
# processes, and whether the install directory, the registration and NSIS's temp folder are still there.
function Get-UninstallSample([string] $Dir) {
  $copies = @(Get-Process -Name 'Uninstall EF Harness', 'Un_A' -ErrorAction SilentlyContinue | ForEach-Object { "$($_.ProcessName)#$($_.Id)" })
  $helper = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*efh-uninstall*' } | ForEach-Object { "$($_.ProcessId)" })
  $cli = @(Get-CimInstance Win32_Process -Filter "Name='ef-cli.exe'" -ErrorAction SilentlyContinue | ForEach-Object { "$($_.ProcessId)" })
  $app = @(Get-Process -Name 'EF Harness' -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id)" })
  "installDir=$(Test-Path -LiteralPath $Dir) uninstaller=[$($copies -join ',')] helper=[$($helper -join ',')] cli=[$($cli -join ',')] app=[$($app -join ',')] registration=$(Test-Path -LiteralPath (Join-Path $env:USERPROFILE '.local\state\ef-harness\service-ef-main.json')) nsisTemp=$(Test-Path -LiteralPath (Join-Path $env:TEMP '~nsu.tmp'))"
}
$null = Start-Process -FilePath $uninstaller -ArgumentList '/S' -PassThru
$deadline = (Get-Date).AddSeconds(240)
$uninstallStart = Get-Date
$timeline = [System.Collections.Generic.List[string]]::new()
$lastSample = ''
while ((Get-Date) -lt $deadline -and ((Test-Path -LiteralPath $InstallDir) -or @(Get-Process -Name 'Uninstall EF Harness', 'Un_A' -ErrorAction SilentlyContinue).Count -gt 0 -or @(Get-ShortcutPaths | Where-Object { Test-Path -LiteralPath $_ }).Count -gt 0)) {
  $sample = Get-UninstallSample $InstallDir
  if ($sample -ne $lastSample -and $timeline.Count -lt 300) { $timeline.Add("$([int]((Get-Date) - $uninstallStart).TotalSeconds)s $sample"); $lastSample = $sample }
  Start-Sleep -Milliseconds 500
}
$timeline.Add("$([int]((Get-Date) - $uninstallStart).TotalSeconds)s end $(Get-UninstallSample $InstallDir)")
$Evidence['uninstall.timeline'] = @($timeline)
# The silent uninstaller runs as a copy in NSIS's temp folder and cannot delete that folder itself. Record it, then
# remove only the folder when the copy has exited and the folder holds nothing but the copy.
$nsisTemp = Join-Path $env:TEMP '~nsu.tmp'
$Evidence['uninstall.nsisTempLeftByUninstaller'] = Test-Path -LiteralPath $nsisTemp
if ((Test-Path -LiteralPath $nsisTemp) -and @(Get-Process -Name 'Un_A' -ErrorAction SilentlyContinue).Count -eq 0) {
  $nsisFiles = @(Get-ChildItem -LiteralPath $nsisTemp -Force -ErrorAction SilentlyContinue)
  if ($nsisFiles.Count -eq 1 -and $nsisFiles[0].Name -eq 'Un_A.exe') { Remove-Item -LiteralPath $nsisTemp -Recurse -Force -ErrorAction SilentlyContinue }
}

# 6. Residue. The install directory, PATH entry, uninstall entry and shortcuts must be gone.
$Checks['uninstall.installDirRemoved'] = -not (Test-Path -LiteralPath $InstallDir)
$Checks['uninstall.appProcessesGone'] = @(Get-RunningEfProcesses).Count -eq 0
$Checks['uninstall.serviceStopped'] = @(Get-NetTCPConnection -State Listen -LocalPort $servicePort -ErrorAction SilentlyContinue).Count -eq 0
# No ef-cli process may remain that this run started. Pre-existing ones are listed, not counted.
$preIds = @($preCli | ForEach-Object { $_.ProcessId })
$newCli = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'ef-cli.exe' -and $preIds -notcontains $_.ProcessId })
$Checks['uninstall.noNewCliProcess'] = $newCli.Count -eq 0
$Evidence['uninstall.cliProcessesStillRunning'] = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'ef-cli.exe' } | ForEach-Object { "pid=$($_.ProcessId) $($_.ExecutablePath) preExisting=$($preIds -contains $_.ProcessId)" })
# The service registration of this channel is removed by the uninstaller.
$Checks['uninstall.registrationRemoved'] = -not (Test-Path -LiteralPath (Join-Path $env:USERPROFILE '.local\state\ef-harness\service-ef-main.json'))
# Staged CLI folders: whatever is left must belong to a process that was running before this run.
$preDirs = @($preCli | ForEach-Object { Split-Path -Parent $_.ExecutablePath })
$stagedRemaining = @(Get-ChildItem -LiteralPath $env:APPDATA -Directory -Filter 'com.efharness.desktop*' -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName 'cli' } | Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object { Get-ChildItem -LiteralPath $_ -Recurse -File -Force -ErrorAction SilentlyContinue })
$Evidence['uninstall.stagedCliRemaining'] = @($stagedRemaining | ForEach-Object { $_.FullName })
$Checks['uninstall.stagedCliRemoved'] = @($stagedRemaining | Where-Object { $preDirs -notcontains (Split-Path -Parent $_.FullName) -and $preDirs -notcontains (Split-Path -Parent (Split-Path -Parent $_.FullName)) }).Count -eq 0
# User data is kept: the run's database under the scratch data root must survive the uninstall.
# latest/dev/beta/next keep opencode.db. A named channel keeps opencode-<channel>.db. Either file is the run's database.
$Checks['uninstall.userDataKept'] = (Test-Path -LiteralPath (Join-Path $xdgData 'ef-harness\opencode-ef-main.db')) -or (Test-Path -LiteralPath (Join-Path $xdgData 'ef-harness\opencode.db'))
$Checks['uninstall.pathEntryRemoved'] = -not (((Get-UserPath) -split ';') -contains $shimDir)
$Checks['uninstall.uninstallEntryRemoved'] = @(Get-EfUninstallEntries).Count -eq 0
$Checks['uninstall.shortcutsRemoved'] = @(Get-ShortcutPaths | Where-Object { Test-Path -LiteralPath $_ }).Count -eq 0
$Checks['uninstall.pathUnchangedOverall'] = ((Get-UserPath) -eq $pathBefore)
if (-not $Checks['uninstall.pathUnchangedOverall']) { $Evidence['uninstall.userPathBeforeAndAfter'] = @([string]$pathBefore, [string](Get-UserPath)) }
$Evidence['uninstall.leftoverInstallDir'] = if (Test-Path -LiteralPath $InstallDir) { Get-TreeSummary $InstallDir } else { $null }
# User data the app and service wrote during the run; the uninstaller keeps it by design.
$Evidence['kept.efHome'] = Get-TreeSummary $EfHomeDir
$Evidence['kept.appData'] = Get-TreeSummary $AppDataDir
$Evidence['kept.localAppData'] = Get-TreeSummary $LocalAppDataDir
$Evidence['kept.profileState'] = Get-TreeSummary $ProfileDir
$Evidence['kept.xdg'] = Get-TreeSummary $XdgDir
$Evidence['kept.files'] = @(Get-ChildItem -LiteralPath $Scratch -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notlike "*\install\*" } | Select-Object -First 80 | ForEach-Object { $_.FullName.Substring($Scratch.Length) })
# Real-profile residue: anything the app or installer wrote outside the scratch folder.
$Evidence['realProfile.before'] = $realBefore
$Evidence['realProfile.after'] = Get-RealProfileState

# Only a real false fails a check, and only a nonzero exit code fails an exit check. (PowerShell treats 0 -eq $false as true.)
$failed = @($Checks.GetEnumerator() | Where-Object { ($_.Value -is [bool] -and -not $_.Value) -or ($_.Value -is [int] -and $_.Value -ne 0 -and ($_.Key -like '*exitCode' -or $_.Key -like '*Exit')) })
$summary = [ordered]@{ ok = ($failed.Count -eq 0); scratch = $Scratch; installer = $Installer; checks = $Checks; evidence = $Evidence }
$json = $summary | ConvertTo-Json -Depth 6
Set-Content -LiteralPath (Join-Path $Scratch 'verify-summary.json') -Value $json -Encoding utf8
Write-Output $json
if ($failed.Count -gt 0) { exit 1 }
