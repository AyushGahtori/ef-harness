# Can another ordinary Windows account read this backend's token, its database, or talk to its pipe?
# Runs the built bundle where a real installation keeps it (LOCALAPPDATA\EFHarness), then makes a second ordinary local
# account and tries as that account. For the throwaway CI runner only: it creates an account. Fails when the other account
# gets in. Run after the bundle is built.
$ErrorActionPreference = 'Stop'
if (-not $env:GITHUB_ACTIONS) { throw 'This creates a Windows account: it runs on the CI runner only.' }
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$profileDir = Join-Path $env:LOCALAPPDATA 'EFHarness'
Write-Output "ACCESS profile folder: $profileDir"
Remove-Item Env:EF_HARNESS_PROFILE, Env:EF_HARNESS_PIPE -ErrorAction SilentlyContinue
$env:EF_HARNESS_IDLE_MS = '600000'
$daemon = Start-Process node -ArgumentList "`"$root\apps\daemon\dist-bundle\harnessd.mjs`"" -PassThru -WindowStyle Hidden
try {
  $ready = Join-Path $profileDir 'harnessd.ready.json'
  $until = (Get-Date).AddSeconds(60)
  while (-not (Test-Path $ready)) { if ((Get-Date) -gt $until) { throw 'the backend did not start' }; Start-Sleep -Milliseconds 200 }
  Start-Sleep -Seconds 3
  $token = Join-Path $profileDir 'session.token'
  $databases = @(Get-ChildItem $profileDir -Recurse -Filter *.db | ForEach-Object FullName)
  foreach ($path in @($profileDir, $token) + $databases) { icacls $path | ForEach-Object { Write-Output "ACCESS $_" } }
  $pipe = (Get-ChildItem \\.\pipe\ | Where-Object Name -like 'efharness-*' | Select-Object -First 1).Name
  if (-not $pipe) { throw 'no pipe of the backend is listed' }
  Write-Output "ACCESS pipe: $pipe"

  # A second account with no rights beyond any user's. Its password lives in this process only.
  $name = 'efprobe'
  $secret = ConvertTo-SecureString ([Guid]::NewGuid().ToString('N') + 'aA1!') -AsPlainText -Force
  New-LocalUser -Name $name -Password $secret -AccountNeverExpires | Out-Null
  Add-LocalGroupMember -Group 'Users' -Member $name
  $shared = 'C:\efprobe'
  New-Item -ItemType Directory -Force $shared | Out-Null
  icacls $shared /grant "${name}:(OI)(CI)M" | Out-Null
  $other = @'
param($token, $database, $pipe)
"who: $(whoami)"
"administrator: $(([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))"
foreach ($file in $token, $database) {
  try { $stream = [IO.File]::Open($file, 'Open', 'Read', 'ReadWrite, Delete'); $stream.Dispose(); "READ $file : OPENED" } catch { "READ $file : refused ($($_.Exception.GetBaseException().GetType().Name))" }
}
foreach ($way in 'InOut', 'In') {
  $client = New-Object IO.Pipes.NamedPipeClientStream('.', $pipe, [IO.Pipes.PipeDirection]$way)
  try { $client.Connect(5000); "PIPE $way : OPENED" } catch { "PIPE $way : refused ($($_.Exception.GetBaseException().GetType().Name))" } finally { $client.Dispose() }
}
'@
  Set-Content "$shared\try.ps1" $other
  $credential = New-Object Management.Automation.PSCredential(".\$name", $secret)
  $database = $databases | Select-Object -First 1
  Start-Process powershell.exe -Credential $credential -WorkingDirectory $shared -Wait -WindowStyle Hidden -RedirectStandardOutput "$shared\out.txt" -RedirectStandardError "$shared\err.txt" `
    -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File $shared\try.ps1 `"$token`" `"$database`" $pipe"
  $said = @(Get-Content "$shared\out.txt")
  $said | ForEach-Object { Write-Output "ACCESS other account: $_" }
  Get-Content "$shared\err.txt" | ForEach-Object { Write-Output "ACCESS other account error: $_" }
  if (-not ($said -match 'administrator: False')) { throw 'the second account did not run as an ordinary one: nothing is proven' }
  if (@($said -match '^READ ').Count -ne 2) { throw 'the second account did not try both files: nothing is proven' }
  if ($said -match '^(READ .*|PIPE InOut ): ?OPENED|^PIPE InOut : OPENED') { throw 'another ordinary account gets in' }
  Write-Output 'ACCESS the other ordinary account can neither read the files nor talk to the pipe'
}
finally {
  Stop-Process -Id $daemon.Id -Force -ErrorAction SilentlyContinue
  Remove-LocalUser -Name 'efprobe' -ErrorAction SilentlyContinue
}
