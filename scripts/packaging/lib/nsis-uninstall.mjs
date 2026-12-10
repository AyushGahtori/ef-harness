// Uninstall-side NSIS support for the EF Harness installer.
//
// The helper script is written to the NSIS build directory and installed to <INSTDIR>\resources\efh-uninstall.ps1.
// The clone's installer.nsh calls efUninstallService at the start of customUnInstall, which runs the helper with
// `powershell -File`. The helper:
//   1. asks the bundled CLI to stop the registered service with its own `service stop` command, bounded to 30 s;
//   2. if a registered process is still alive and its path is the staged ef-cli.exe under
//      %APPDATA%\com.efharness.desktop*\cli, ends that process. latest registers service.json;
//      ef-main registers service-ef-main.json. Any other staged ef-cli.exe is ended too;
//   3. ends any remaining process started from this install directory;
//   4. deletes those service registrations and the staged cli folders (not user data, not service-local.json);
//   5. with /PURGE only, deletes this channel's database files and the Electron profile (settings, logs).
// customRemoveFiles replaces the stock single RMDir /r with a bounded retry, so a file that is held open for a moment
// is not left behind. Without /PURGE, the user's data (databases, logs, settings) is kept.

// The channel whose registration this installer owns. It matches the CLI's channel for the installed build.
export const EF_CHANNEL = "ef-main";

export const UNINSTALL_HELPER = [
  "param([string] $InstallDir, [string] $Purge)",
  "$ErrorActionPreference = 'Continue'",
  "$cli = Join-Path $InstallDir 'resources\\ef-cli.exe'",
  "$stateRoot = if ($env:XDG_STATE_HOME) { Join-Path $env:XDG_STATE_HOME 'ef-harness' } else { Join-Path $env:USERPROFILE '.local\\state\\ef-harness' }",
  "# latest/dev/beta/next register service.json. The ef-main channel registers service-ef-main.json. service-local.json is not this installer's.",
  "$registrations = @(",
  "  (Join-Path $stateRoot 'service.json'),",
  `  (Join-Path $stateRoot 'service-${EF_CHANNEL}.json')`,
  ")",
  "$stagedPattern = '\\\\com\\.efharness\\.desktop[^\\\\]*\\\\cli\\\\[^\\\\]+\\\\ef-cli\\.exe$'",
  "if (Test-Path -LiteralPath $cli) {",
  "  try { $stop = Start-Process -FilePath $cli -ArgumentList 'service','stop' -WindowStyle Hidden -PassThru; if (-not $stop.WaitForExit(30000)) { $stop.Kill() } } catch { }",
  "}",
  "foreach ($registration in $registrations) {",
  "  $svcPid = $null",
  "  if (Test-Path -LiteralPath $registration) { try { $svcPid = [int](Get-Content -LiteralPath $registration -Raw | ConvertFrom-Json).pid } catch { } }",
  "  if ($svcPid) {",
  "    $owner = Get-CimInstance Win32_Process -Filter \"ProcessId=$svcPid\" -ErrorAction SilentlyContinue",
  "    if ($owner -and $owner.ExecutablePath -match $stagedPattern) { Stop-Process -Id $svcPid -Force -ErrorAction SilentlyContinue }",
  "    $deadline = (Get-Date).AddSeconds(30)",
  "    while ((Get-Process -Id $svcPid -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }",
  "  }",
  "}",
  "Get-CimInstance Win32_Process -Filter \"Name='ef-cli.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.ExecutablePath -match $stagedPattern } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
  "Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($InstallDir, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
  "foreach ($registration in $registrations) { Remove-Item -LiteralPath $registration -Force -ErrorAction SilentlyContinue }",
  "Get-ChildItem -LiteralPath $env:APPDATA -Directory -Filter 'com.efharness.desktop*' -ErrorAction SilentlyContinue | ForEach-Object { Remove-Item -LiteralPath (Join-Path $_.FullName 'cli') -Recurse -Force -ErrorAction SilentlyContinue }",
  "if ($Purge -eq '1') {",
  "  Get-ChildItem -LiteralPath (Join-Path $env:USERPROFILE '.local\\share\\ef-harness') -Filter 'opencode-ef-main.db*' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue",
  "  Get-ChildItem -LiteralPath $env:APPDATA -Directory -Filter 'com.efharness.desktop*' -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue",
  "}",
  "",
].join("\r\n");

// Macros for the installer include. helperPath is the absolute path of the helper written by the build.
export function buildInstallHelperNsis(helperPath) {
  return `
; Installs the uninstall helper next to the app so the uninstaller can run it after the app's files are in place.
!macro efInstallUninstallHelper
  SetOutPath "$INSTDIR\\resources"
  File "/oname=efh-uninstall.ps1" "${helperPath}"
  SetOutPath "$INSTDIR"
!macroend
`;
}

export function buildUninstallNsis() {
  return `
; Stops the EF service and removes its registration and staged CLI before any file is removed.
; $R2 is "1" only when the uninstaller was run with /PURGE.
!macro efUninstallService
  StrCpy $R2 "0"
  \${GetParameters} $R3
  \${GetOptions} $R3 "/PURGE" $R4
  \${IfNot} \${Errors}
    StrCpy $R2 "1"
  \${EndIf}
  nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\\resources\\efh-uninstall.ps1" -InstallDir "$INSTDIR" -Purge "$R2"'
  Pop $R5
  DetailPrint "EF service stop helper exit: $R5"
!macroend

; Replaces the stock single RMDir /r. The updated-install branch is kept as the stock template has it. Then the
; removal is retried for up to 60 seconds while the application executable is still present, so a file held open
; for a moment (a scan or a process still exiting) is not left behind.
!macro customRemoveFiles
  \${if} \${isUpdated}
    CreateDirectory "$PLUGINSDIR\\old-install"

    Push ""
    Call un.atomicRMDir
    Pop $R0

    \${if} $R0 != 0
      DetailPrint "File is busy, aborting: $R0"

      Push ""
      Call un.restoreFiles
      Pop $R0

      Abort \`Can't rename "$INSTDIR" to "$PLUGINSDIR\\old-install".\`
    \${endif}
  \${endif}

  SetOutPath $TEMP
  StrCpy $R9 0
  efRemoveAgain:
  RMDir /r $INSTDIR
  IfFileExists "$INSTDIR\\\${APP_EXECUTABLE_FILENAME}" efRemoveBusy efRemoveDone
  efRemoveBusy:
  IntOp $R9 $R9 + 1
  \${If} $R9 >= 60
    DetailPrint "EF Harness: still locked after 60 retries: $INSTDIR\\\${APP_EXECUTABLE_FILENAME}"
    Goto efRemoveDone
  \${EndIf}
  Sleep 1000
  Goto efRemoveAgain
  efRemoveDone:
!macroend
`;
}
