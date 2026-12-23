// The changes build-win-installer.ts makes to the app's installer.nsh, kept apart so a test can run them on the real file
// without a full installer build: an anchor that no longer matches must fail there, not at step 6 of a release.

function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error(`NSIS anchor must occur exactly once: ${anchor.slice(0, 60)}`);
  return source.replace(anchor, () => replacement);
}

/**
 * @param {string} installerNsh the app's resources/windows/installer.nsh
 * @returns {string} with `ef` put on the user PATH, the service stopped before an uninstall, and a silent uninstall
 *   that waits for running processes instead of giving up
 */
export function patchInstallerNsh(installerNsh) {
  // The clone checks files out with CRLF; the anchors below are written with LF.
  let nsh = installerNsh.replace(/\r\n/g, "\n");
  nsh = replaceOnce(
    nsh,
    "  !insertmacro leaveSharedInstall\n",
    '  !insertmacro efAddDirToUserPath "$INSTDIR\\resources\\bin"\n  !insertmacro efInstallUninstallHelper\n  !insertmacro leaveSharedInstall\n',
  );
  nsh = replaceOnce(
    nsh,
    "    ef_cache_done:\n  ${EndIf}\n!macroend",
    '    ef_cache_done:\n    !insertmacro efRemoveDirFromUserPath "$INSTDIR\\resources\\bin"\n  ${EndIf}\n!macroend',
  );
  // The service is stopped before the first file goes: the uninstaller's own macro runs first in customUnInstall.
  nsh = replaceOnce(
    nsh,
    "!macro customUnInstall\n  ${IfNot} ${isUpdated}",
    "!macro customUnInstall\n  !insertmacro efUninstallService\n  ${IfNot} ${isUpdated}",
  );
  // The app-running check quit the silent uninstall (RETRY/CANCEL answers CANCEL in silent mode) when a process
  // under the install directory outlived its termination pass by two seconds. The uninstaller now keeps waiting
  // for up to 60 seconds, then carries on: the helper stops what is left and file removal retries.
  return replaceOnce(
    nsh,
    '      ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDCANCEL`\n        Quit\n      ${EndIf}\n      System::Call "kernel32::GetTickCount() i .R8"\n    ${EndIf}',
    [
      "      !ifdef BUILD_UNINSTALLER",
      "        ${If} $1 >= 60000",
      '          DetailPrint "EF Harness: still running after 60 seconds, continuing the uninstall"',
      "          ${ExitDo}",
      "        ${EndIf}",
      "      !else",
      '        ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDCANCEL`',
      "          Quit",
      "        ${EndIf}",
      '        System::Call "kernel32::GetTickCount() i .R8"',
      "      !endif",
      "    ${EndIf}",
    ].join("\n"),
  );
}
