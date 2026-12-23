import { expect, test } from "bun:test"
import { isCollidingDevShortcut, resolveIdentity } from "./identity"

test.each([
  {
    channel: "dev",
    packaged: true,
    appName: "EF Harness Dev",
    appID: "com.efharness.desktop.dev",
    appUserModelID: "EFHarness.Desktop.Dev",
  },
  {
    channel: "beta",
    packaged: true,
    appName: "EF Harness Beta",
    appID: "com.efharness.desktop.beta",
    appUserModelID: "EFHarness.Desktop.Beta",
  },
  {
    channel: "prod",
    packaged: true,
    appName: "EF Harness",
    appID: "com.efharness.desktop",
    appUserModelID: "EFHarness.Desktop",
  },
  {
    channel: "local",
    packaged: false,
    appName: "EF Harness",
    appID: "com.efharness.desktop.dev",
    appUserModelID: "EFHarness.Desktop.Local",
  },
  {
    channel: "dev",
    packaged: false,
    appName: "EF Harness",
    appID: "com.efharness.desktop.dev",
    appUserModelID: "EFHarness.Desktop.Local",
  },
] as const)(
  "identity for $channel (packaged=$packaged) isolates unpackaged AUMID from installed channels",
  ({ channel, packaged, appName, appID, appUserModelID }) => {
    expect(resolveIdentity(channel, packaged)).toEqual({ appName, appID, appUserModelID })
  },
)

const installedExe = "C:\\Users\\user\\AppData\\Local\\Programs\\ai.opencode.desktop.dev\\OpenCode Dev.exe"

const devElectron = "D:\\repo\\node_modules\\electron\\dist\\electron.exe"

test.each([
  {
    name: "unpackaged Electron.lnk claiming the installed dev AUMID",
    shortcut: { appUserModelId: "EFHarness.Desktop.Dev", target: devElectron },
    expected: true,
  },
  {
    name: "case-insensitive AUMID match",
    shortcut: { appUserModelId: "efharness.desktop.dev", target: devElectron },
    expected: true,
  },
  {
    name: "unpackaged Electron.lnk with the isolated local AUMID",
    shortcut: { appUserModelId: "EFHarness.Desktop.Local", target: devElectron },
    expected: false,
  },
  {
    name: "unrelated app shortcut",
    shortcut: { appUserModelId: "com.example.other", target: devElectron },
    expected: false,
  },
  {
    name: "shortcut without an AUMID",
    shortcut: { target: devElectron },
    expected: false,
  },
  {
    name: "shortcut targeting the installed executable itself",
    shortcut: { appUserModelId: "EFHarness.Desktop.Dev", target: installedExe.toLowerCase() },
    expected: false,
  },
])("isCollidingDevShortcut returns $expected for $name", ({ shortcut, expected }) => {
  expect(isCollidingDevShortcut(shortcut, "EFHarness.Desktop.Dev", installedExe)).toBe(expected)
})
