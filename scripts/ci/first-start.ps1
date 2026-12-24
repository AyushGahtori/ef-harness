# Windows proof: installs the built installer silently on a clean runner, starts the app once the way a person does,
# checks that the app, its service and the EF backend are really answering, takes a picture of the desktop, stops it.
# Nothing is redirected: this is the runner user's real profile, which is thrown away with the runner.
param(
  [Parameter(Mandatory = $true)] [string] $Installer,
  [Parameter(Mandatory = $true)] [string] $Out,
  # The service password and the pipe token are written here, outside the upload folder, for check-artifacts.mjs.
  [Parameter(Mandatory = $true)] [string] $SecretsFile
)
$ErrorActionPreference = 'Stop'
$Installer = (Resolve-Path -LiteralPath $Installer).Path
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$Out = (Resolve-Path -LiteralPath $Out).Path
$installDir = Join-Path $env:RUNNER_TEMP 'first start\EF Harness'
$eh = Join-Path $env:LOCALAPPDATA 'EFHarness'
$checks = [ordered]@{}
$evidence = [ordered]@{}

function Get-EfProcesses {
  @(Get-CimInstance Win32_Process | Where-Object {
      ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($installDir, [StringComparison]::OrdinalIgnoreCase)) -or $_.Name -eq 'ef-cli.exe' })
}
function Wait-For([int] $Seconds, [scriptblock] $Probe) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    $value = & $Probe
    if ($value) { return $value }
    Start-Sleep -Seconds 2
  }
  return $null
}
function Get-Registration {
  $roots = @($env:APPDATA, (Join-Path $env:USERPROFILE '.local\state')) | Where-Object { Test-Path -LiteralPath $_ }
  foreach ($file in Get-ChildItem -Path $roots -Recurse -File -Filter 'service*.json' -Force -ErrorAction SilentlyContinue) {
    try { $json = Get-Content -LiteralPath $file.FullName -Raw | ConvertFrom-Json } catch { continue }
    if ($json.url -and $json.pid -and (Get-Process -Id $json.pid -ErrorAction SilentlyContinue)) {
      return [pscustomobject]@{ file = $file.FullName; url = $json.url; pid = $json.pid; password = $json.password; version = $json.version }
    }
  }
}
function Get-Harnessd {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*harnessd-main.js*' -and $_.ExecutablePath.StartsWith($installDir, [StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1
}
function Save-Screenshot([string] $Name) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
  $bitmap.Save((Join-Path $Out $Name), [System.Drawing.Imaging.ImageFormat]::Png)
  $graphics.Dispose(); $bitmap.Dispose()
}

try {
  $install = Start-Process -FilePath $Installer -ArgumentList '/S', "/D=$installDir" -Wait -PassThru
  $checks['install.exitCode0'] = $install.ExitCode -eq 0
  $exe = Join-Path $installDir 'EF Harness.exe'
  $checks['install.appExe'] = Test-Path -LiteralPath $exe
  $signature = Get-AuthenticodeSignature -LiteralPath $exe
  $evidence['signature'] = "$($signature.Status)"

  $started = Get-Date
  $app = Start-Process -FilePath $exe -PassThru
  $window = Wait-For 180 { Get-Process -Name 'EF Harness' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1 }
  $checks['app.hasWindow'] = [bool]$window
  if ($window) { $evidence['app.windowTitle'] = $window.MainWindowTitle }

  $service = Wait-For 180 { Get-Registration }
  $checks['service.registered'] = [bool]$service
  if ($service) {
    Add-Content -LiteralPath $SecretsFile -Value $service.password
    $evidence['service.url'] = $service.url
    $evidence['service.version'] = $service.version
    $evidence['service.executable'] = (Get-CimInstance Win32_Process -Filter "ProcessId=$($service.pid)").ExecutablePath
    $auth = @{ Authorization = 'Basic ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("opencode:$($service.password)")) }
    $info = Wait-For 120 { try { Invoke-WebRequest -Uri "$($service.url)/api/info" -Headers $auth -TimeoutSec 20 -UseBasicParsing } catch { $null } }
    $checks['service.answersHttp'] = [bool]($info -and $info.StatusCode -eq 200)

    # Does the EF backend come up with no project open? Recorded, not required: the plugin starts it for a folder.
    $backend = Wait-For 45 { Get-Harnessd }
    $evidence['backend.startedWithoutOpeningAFolder'] = [bool]$backend
    # What opening a folder in the app does: the service loads the folder's plugins, and EF's starts its backend.
    $folder = Join-Path $env:RUNNER_TEMP 'first start\my project'
    New-Item -ItemType Directory -Force -Path $folder | Out-Null
    $uri = "$($service.url)/api/plugin?location%5Bdirectory%5D=$([uri]::EscapeDataString($folder))"
    # The service answers before the folder's plugins have finished loading, so ask until EF is listed.
    $plugins = Wait-For 180 {
      try {
        $reply = Invoke-WebRequest -Uri $uri -Headers $auth -TimeoutSec 60 -UseBasicParsing
        $script:pluginList = $reply.Content.Substring(0, [Math]::Min(3000, $reply.Content.Length))
        if ($reply.Content -match 'ef-harness') { $reply }
      } catch { $script:pluginError = "$($_.Exception.Message)" }
    }
    $checks['plugin.efListed'] = [bool]$plugins
    $evidence['plugin.list'] = $script:pluginList
    if (-not $plugins) { $evidence['plugin.error'] = $script:pluginError }
  }
  $backend = Wait-For 180 { Get-Harnessd }
  $checks['backend.processFromInstall'] = [bool]$backend
  if ($backend) { $evidence['backend.executable'] = $backend.ExecutablePath }
  $checks['backend.readyFile'] = [bool](Wait-For 120 { Test-Path -LiteralPath (Join-Path $eh 'harnessd.ready.json') })
  # A request over its named pipe, answered: a running process alone proves nothing.
  $token = Join-Path $eh 'session.token'
  if (Test-Path -LiteralPath $token) { Add-Content -LiteralPath $SecretsFile -Value (Get-Content -LiteralPath $token -Raw).Trim() }
  $answer = (& node (Join-Path $PSScriptRoot 'ask-backend.mjs') $eh 2>&1 | Out-String).Trim()
  $checks['backend.answersPipe'] = $LASTEXITCODE -eq 0
  $evidence['backend.answer'] = $answer

  Start-Sleep -Seconds 15
  Save-Screenshot 'first-start.png'
  $checks['app.stillRunning'] = [bool](Get-Process -Name 'EF Harness' -ErrorAction SilentlyContinue)
  $evidence['seconds'] = [int]((Get-Date) - $started).TotalSeconds
  $evidence['processes'] = @(Get-EfProcesses | ForEach-Object { "$($_.Name) pid=$($_.ProcessId) $($_.ExecutablePath)" })
} catch {
  $checks['script.completed'] = $false
  $evidence['script.error'] = "$($_.Exception.Message) at line $($_.InvocationInfo.ScriptLineNumber)"
  try { Save-Screenshot 'first-start-failed.png' } catch { $evidence['screenshot.error'] = "$($_.Exception.Message)" }
} finally {
  foreach ($p in Get-EfProcesses) { & taskkill.exe /PID $p.ProcessId /T /F 2>&1 | Out-Null }
  Start-Sleep -Seconds 5
  $left = @(Get-EfProcesses)
  $checks['stop.nothingLeft'] = $left.Count -eq 0
  $evidence['stop.left'] = @($left | ForEach-Object { "$($_.Name) $($_.CommandLine)" })
  # Logs only: no database, no registration file, no token.
  $logs = Join-Path $Out 'logs'
  $sources = [ordered]@{ backend = $eh; app = $env:APPDATA; service = (Join-Path $env:USERPROFILE '.local\share\ef-harness') }
  foreach ($name in $sources.Keys) {
    if (-not (Test-Path -LiteralPath $sources[$name])) { continue }
    $n = 0
    foreach ($file in Get-ChildItem -LiteralPath $sources[$name] -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '\.(log|jsonl)$' }) {
      New-Item -ItemType Directory -Force -Path (Join-Path $logs $name) | Out-Null
      $n += 1
      Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $logs "$name\$n-$($file.Name)") -ErrorAction SilentlyContinue
    }
  }
  $summary = [ordered]@{ ok = -not ($checks.Values -contains $false); checks = $checks; evidence = $evidence }
  $json = $summary | ConvertTo-Json -Depth 5
  Set-Content -LiteralPath (Join-Path $Out 'first-start.json') -Value $json -Encoding utf8
  Write-Output $json
  # Artifacts cannot always be fetched: on a failure the end of each log goes into the job's own log, secrets removed.
  if (-not $summary.ok -and (Test-Path -LiteralPath $logs)) {
    $secrets = @(if (Test-Path -LiteralPath $SecretsFile) { Get-Content -LiteralPath $SecretsFile | Where-Object { $_.Length -ge 8 } })
    foreach ($file in Get-ChildItem -LiteralPath $logs -Recurse -File) {
      Write-Output "----- $($file.Directory.Name)\$($file.Name)"
      foreach ($line in Get-Content -LiteralPath $file.FullName -Tail 40) {
        foreach ($secret in $secrets) { $line = $line.Replace($secret, '[removed]') }
        Write-Output $line
      }
    }
  }
}
if (-not $summary.ok) { exit 1 }
