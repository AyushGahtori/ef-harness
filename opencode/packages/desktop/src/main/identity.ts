import path from "node:path"

export type Channel = "local" | "dev" | "beta" | "prod"

const appNames: Record<Channel, string> = {
  local: "EF Harness Dev",
  dev: "EF Harness Dev",
  beta: "EF Harness Beta",
  prod: "EF Harness",
}

const appIDs: Record<Channel, string> = {
  local: "com.efharness.desktop.dev",
  dev: "com.efharness.desktop.dev",
  beta: "com.efharness.desktop.beta",
  prod: "com.efharness.desktop",
}

// EF Harness: the Windows AppUserModelID. Packaged prod uses EFHarness.Desktop.
const userModelIDs: Record<Channel, string> = {
  local: "EFHarness.Desktop.Local",
  dev: "EFHarness.Desktop.Dev",
  beta: "EFHarness.Desktop.Beta",
  prod: "EFHarness.Desktop",
}

// Unpackaged dev runs keep the dev profile directory (`appID`), but use a separate Windows
// AppUserModelID: Electron writes a Start Menu `Electron.lnk` with the active AUMID on the first
// toast, which would otherwise shadow the installed OpenCode Dev shortcut and route its toast
// clicks to bare `electron.exe`.
const LOCAL_APP_USER_MODEL_ID = "EFHarness.Desktop.Local"

export function resolveIdentity(channel: Channel, packaged: boolean) {
  return {
    appName: packaged ? appNames[channel] : "EF Harness",
    appID: packaged ? appIDs[channel] : "com.efharness.desktop.dev",
    appUserModelID: packaged ? userModelIDs[channel] : LOCAL_APP_USER_MODEL_ID,
  }
}

export function isCollidingDevShortcut(
  shortcut: { readonly appUserModelId?: string; readonly target: string },
  appUserModelID: string,
  execPath: string,
) {
  if (!shortcut.appUserModelId) return false

  if (shortcut.appUserModelId.toLowerCase() !== appUserModelID.toLowerCase()) return false

  return path.win32.normalize(shortcut.target).toLowerCase() !== path.win32.normalize(execPath).toLowerCase()
}
