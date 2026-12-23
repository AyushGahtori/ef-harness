// EF Harness patch kit for OpenCode v2.4.5 (upstream commit 891bb1ba27226896e237752663fa4d9e5067ed1d).
//
// Each patch edits the REAL upstream file at the real call site. Edits are exact-anchor replacements (see
// engine.mjs). A helper module is allowed only when the same patch also edits the real file that imports it.
// Paths were mapped in ef-harness-app/EF-BOOTSTRAP-NOTES.md; the old F1-F10 paths (packages/opencode/...,
// build/nsis/...) do not exist at v2.4.5.

import fs from "node:fs";
import path from "node:path";
import { PatchError } from "./engine.mjs";
import { fileURLToPath } from "node:url";

// Module sources the kit writes into the clone. They live as real files so they are not escaped inside JS strings.
const TEMPLATE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "templates");
function readTemplate(name) {
  return fs.readFileSync(path.join(TEMPLATE_DIR, name), "utf8");
}

export const OPENCODE_UPSTREAM_VERSION = "2.4.5";
export const OPENCODE_UPSTREAM_COMMIT = "891bb1ba27226896e237752663fa4d9e5067ed1d";

// ---------------------------------------------------------------------------------------------------------------
// F5 helper: seeds the global config. Written only when no global opencode.json / opencode.jsonc exists.
// ---------------------------------------------------------------------------------------------------------------
const F5_SEED_MODULE = readTemplate("ef-defaults.ts.tmpl")

// ---------------------------------------------------------------------------------------------------------------
// F9 helper: EF runtime locations handed to the CLI sidecar. harnessd/, ef-renderer/ and plugins/ef-harness/ are
// bundled into resources by F3.
// ---------------------------------------------------------------------------------------------------------------
const F9_ENV_MODULE = readTemplate("ef-runtime-env.ts.tmpl")
const F1_SERVICE_PORT_TEST = readTemplate("f1-service-port.test.ts.txt")

// ---------------------------------------------------------------------------------------------------------------
// F11: tray module. Ported from apps/desktop/src/lifecycle/{system-tray-controller,window-close-policy,
// quit-while-building-dialog}.ts in the EF Harness repo. Installed by src/main/lifecycle/index.ts.
// ---------------------------------------------------------------------------------------------------------------
const F11_TRAY_MODULE = readTemplate("system-tray.ts.tmpl")

// ---------------------------------------------------------------------------------------------------------------
// F8: third-party notice, generated from the upstream LICENSE so the attribution text is never retyped.
// ---------------------------------------------------------------------------------------------------------------
function f8Notice(targetRoot) {
  const licensePath = path.join(targetRoot, "LICENSE")
  if (!fs.existsSync(licensePath)) {
    throw new PatchError("F8", "resources/THIRD_PARTY_LICENSES.md", "upstream LICENSE not found at the fork root")
  }
  const license = fs.readFileSync(licensePath, "utf8").trimEnd()
  return [
    "# Third-Party Licenses",
    "",
    "EF Harness Desktop includes components built on OpenCode v2.4.5.",
    "",
    "## OpenCode v2.4.5 (MIT License)",
    "",
    "Source: https://github.com/anomalyco/opencode, tag v2.4.5, commit " + OPENCODE_UPSTREAM_COMMIT + ".",
    "",
    "```text",
    license,
    "```",
    "",
  ].join("\n")
}

// Lifecycle edits for F11, all in packages/desktop/src/main/lifecycle/index.ts.
const F11_LIFECYCLE_IMPORT = [
  'import { Shutdown } from "./shutdown"\n',
  'import { Shutdown } from "./shutdown"\n' +
    'import { getKeepServiceRunning } from "../service/keep-running"\n' +
    'import { efProjectLink, installSystemTray, parseLaunchArgs, trayIconDir, type SystemTrayHandle } from "../system-tray"\n',
]

const F11_LIFECYCLE_CREATE_WINDOW = [
  "    const createWindow = windows.create\n",
  "    // EF: one tray per app. It is installed after the first window exists and keeps the app running when that\n" +
    "    // window is closed (close hides it to the tray; see src/main/system-tray.ts). Its status reads harnessd.\n" +
    "    let tray: SystemTrayHandle | undefined\n" +
    "    const installTray = (win: BrowserWindow) => {\n" +
    "      if (tray) return\n" +
    "      tray = installSystemTray({ window: win, iconDir: trayIconDir() })\n" +
    "    }\n" +
    "    const createWindow = () => {\n" +
    "      const win = windows.create()\n" +
    "      installTray(win)\n" +
    "      return win\n" +
    "    }\n",
]

const F11_LIFECYCLE_WINDOW_ALL_CLOSED = [
  "    const windowAllClosed = () => {\n      if (quitsWhenAllWindowsClosed(driver.state(), process.platform)) app.quit()\n    }\n",
  "    const windowAllClosed = () => {\n" +
    "      // EF: while the tray keeps the app running and keep-running is on, closing the last window does not quit.\n" +
    "      if (tray && getKeepServiceRunning()) return\n" +
    "      if (quitsWhenAllWindowsClosed(driver.state(), process.platform)) app.quit()\n" +
    "    }\n",
]

const F11_LIFECYCLE_SECOND_INSTANCE = [
  "    const secondInstance = (_event: Event, argv: string[]) => {\n",
  "    const secondInstance = (_event: Event, argv: string[]) => {\n" +
    "      // EF: `ef <dir>` while the app runs focuses the window (below) and opens that folder.\n" +
    "      const folder = parseLaunchArgs(argv).projectPath\n" +
    "      if (folder) deepLinks.receive([efProjectLink(folder)])\n",
]

const F11_LIFECYCLE_START_FOLDER = [
  "      deepLinks.receive(launched)\n    }\n",
  "      deepLinks.receive(launched)\n    }\n" +
    "    // EF: `ef <dir>` starts the app with --project <dir>; open that folder the same way.\n" +
    "    const startFolder = parseLaunchArgs(process.argv).projectPath\n" +
    "    if (startFolder) deepLinks.receive([efProjectLink(startFolder)])\n",
]

const F11_LIFECYCLE_RESTORE = [
  "        return restoreWindows()\n      },\n",
  "        return restoreWindows().map((win) => {\n          installTray(win)\n          return win\n        })\n      },\n",
]

/**
 * Patch specifications F1–F13. Each patch has one or more edits; each edit names a real file of the v2.4.5 tree.
 *  - steps: [anchor, replacement] applied in order (exact, unique unless { all: true })
 *  - create(targetRoot): a new file (only for files that do not exist upstream)
 *  - requiredMarkers: all present once the edit is applied (also the idempotency check)
 *  - forbiddenMarkers: must be absent once applied
 */
// F1 moves the CLI config, data, cache and state roots to the ef-harness segment (util/src/global.ts). A CLI test that
// still builds one of those paths under .../opencode/ waits for a file the patched CLI never writes, so each listed
// segment is renamed in that test file.
function f1RootSegmentEdit(file, segments) {
  return {
    file,
    steps: segments.map((segment) => [`"${segment}", "opencode"`, `"${segment}", "ef-harness"`, { all: true }]),
    requiredMarkers: ['"state", "ef-harness"'],
    forbiddenMarkers: ['"state", "opencode"'],
  }
}

// F22: the PowerShell rm translation source, inserted into select.ts. It runs after the permission check, which matched
// the command as the model typed it. Only a plain `rm` with a recursive flag, with no shell operators, is translated.
export const F22_PS_RM_SOURCE = String.raw`// F22: without Git Bash, PowerShell maps rm to Remove-Item, which rejects rm -rf. A plain rm with a recursive flag runs as
// Remove-Item -Recurse -Force. It runs after the permission check, which matched the command as the model typed it.
export function psCommand(command: string): string {
  const match = /^\s*rm\s+((?:-[A-Za-z]+\s+)+)(.+?)\s*$/.exec(command)
  if (!match) return command
  const letters = match[1].replace(/[\s-]/g, "")
  if (!/[rR]/.test(letters)) return command
  if (/[&|;<>$()]/.test(match[2])) return command
  return "Remove-Item -Recurse -Force " + match[2]
}
`;

export const FORK_PATCHES = [
  {
    id: "F1",
    name: "app-id-isolation",
    description:
      'App name segment "opencode" -> "ef-harness". Data, config and state move to <XDG root>/ef-harness, so stock OpenCode state never collides with EF Harness. The EF managed-service port is the stock channel port plus 2 (service-config.ts), so a stock service and an EF service run at the same time.',
    edits: [
      // The client's registration-path tests assert the state directory name, which F1 renames to ef-harness.
      {
        file: "packages/client/test/service-fallback.test.ts",
        steps: [["\"opencode\", \"service.json\"", "\"ef-harness\", \"service.json\"", { all: true }]],
        requiredMarkers: ['"ef-harness", "service.json"'],
        forbiddenMarkers: ['"opencode", "service.json"'],
      },
      {
        file: "packages/util/src/global.ts",
        steps: [['const app = "opencode"', 'const app = "ef-harness"']],
        requiredMarkers: ['const app = "ef-harness"'],
        forbiddenMarkers: ['const app = "opencode"'],
      },
      // Every consumer of the state and log roots follows the new app segment. The CLI writes its registration to
      // XDG_STATE_HOME/ef-harness (roots() in util/src/global-roots.ts); a client still looking under .../opencode/
      // waits forever and fails with "Timed out waiting for the background service to start".
      {
        file: "packages/client/src/service-probe.ts",
        steps: [['"state"), "opencode", "service.json")', '"state"), "ef-harness", "service.json")']],
        requiredMarkers: ['"state"), "ef-harness", "service.json")'],
        forbiddenMarkers: ['"state"), "opencode", "service.json")'],
      },
      {
        file: "packages/desktop/src/main/service/background-service.ts",
        steps: [['        "opencode",\n        "service-local.json",', '        "ef-harness",\n        "service-local.json",']],
        requiredMarkers: ['        "ef-harness",\n        "service-local.json",'],
        forbiddenMarkers: ['        "opencode",\n        "service-local.json",'],
      },
      {
        file: "packages/desktop/src/main/native/logging.ts",
        steps: [
          [
            'path.join(xdgData, "opencode", "log"), path.join(app.getPath("userData"), "opencode", "log")',
            'path.join(xdgData, "ef-harness", "log"), path.join(app.getPath("userData"), "ef-harness", "log")',
          ],
        ],
        requiredMarkers: ['path.join(xdgData, "ef-harness", "log")'],
        forbiddenMarkers: ['path.join(xdgData, "opencode", "log")'],
      },
      {
        file: "packages/desktop/script/dev.ts",
        steps: [['join(sourceDir, "opencode", "service-local.json")', 'join(sourceDir, "ef-harness", "service-local.json")']],
        requiredMarkers: ['join(sourceDir, "ef-harness", "service-local.json")'],
        forbiddenMarkers: ['join(sourceDir, "opencode", "service-local.json")'],
      },
      {
        file: "packages/desktop/perf/startup.bench.ts",
        steps: [
          ['join(devHome, "desktop", "opencode", "service-local.json")', 'join(devHome, "desktop", "ef-harness", "service-local.json")'],
          ['join(ctx.home!, ".local", "state", "opencode", "service.json")', 'join(ctx.home!, ".local", "state", "ef-harness", "service.json")'],
        ],
        requiredMarkers: ['join(devHome, "desktop", "ef-harness", "service-local.json")', 'join(ctx.home!, ".local", "state", "ef-harness", "service.json")'],
        forbiddenMarkers: ['join(devHome, "desktop", "opencode", "service-local.json")', 'join(ctx.home!, ".local", "state", "opencode", "service.json")'],
      },
      // The managed-service port. The stock channel port (0xC0DE latest, 0xC0DF local, hashed for others) is shared by
      // stock OpenCode and EF on the same channel, so a running stock service blocks EF and the reverse. EF uses the
      // stock port plus EF_PORT_OFFSET; Windows remaps both with the same 0x7000 rule. The CLI build define
      // OPENCODE_CLI_NAME is 'ef' in an EF build (F4), and source runs fall back to the stock ports.
      {
        file: "packages/cli/src/services/service-config.ts",
        steps: [
          [
            "export function filename(channel = OPENCODE_CHANNEL) {",
            [
              "// The root command name is the build define OPENCODE_CLI_NAME: 'ef' in an EF build, unset in a source run.",
              "declare const OPENCODE_CLI_NAME: string | undefined",
              'const CLI_NAME = typeof OPENCODE_CLI_NAME === "string" ? OPENCODE_CLI_NAME : ""',
              "// EF Harness listens on the stock channel port plus this offset, so a stock managed service and an EF one never",
              "// claim the same port (the stock latest channel is 0xC0DE, which Windows remaps to 28894).",
              "const EF_PORT_OFFSET = 2",
              "",
              "export function filename(channel = OPENCODE_CHANNEL) {",
            ].join("\n"),
          ],
          [
            "export function defaultPort(channel = OPENCODE_CHANNEL, platform = process.platform) {\n  const port = channelPort(channel)",
            'export function defaultPort(channel = OPENCODE_CHANNEL, platform = process.platform, product = CLI_NAME) {\n  const port = channelPort(channel) + (product === "ef" ? EF_PORT_OFFSET : 0)',
          ],
        ],
        requiredMarkers: [
          'const CLI_NAME = typeof OPENCODE_CLI_NAME === "string"',
          "const EF_PORT_OFFSET = 2",
          "product = CLI_NAME",
          'product === "ef" ? EF_PORT_OFFSET : 0',
        ],
        forbiddenMarkers: ["export function defaultPort(channel = OPENCODE_CHANNEL, platform = process.platform) {"],
      },
      // The registry tests use the Windows sidecar fixture. Its port is the EF managed port (stock 28894 + 2 = 28896).
      {
        file: "packages/app/src/runtime/server/registry.test.ts",
        steps: [
          ['const windowsSidecar = "http://127.0.0.1:28894"', 'const windowsSidecar = "http://127.0.0.1:28896"'],
          ['url: "http://localhost:28894"', 'url: "http://localhost:28896"'],
          ['url: "http://[::1]:28894"', 'url: "http://[::1]:28896"'],
        ],
        requiredMarkers: [
          'const windowsSidecar = "http://127.0.0.1:28896"',
          'url: "http://localhost:28896"',
          'url: "http://[::1]:28896"',
        ],
        forbiddenMarkers: ['const windowsSidecar = "http://127.0.0.1:28894"'],
      },
      {
        file: "packages/cli/test/service-config-ef-port.test.ts",
        create: () => F1_SERVICE_PORT_TEST,
        requiredMarkers: ['ServiceConfig.defaultPort("latest", "win32", "ef")'],
        forbiddenMarkers: [],
      },
      // CLI tests that build F1 roots by hand (the segments listed are the ones each file contains).
      f1RootSegmentEdit("packages/cli/test/debug-config.test.ts", ["state"]),
      f1RootSegmentEdit("packages/cli/test/debug-heap-dump.test.ts", ["state"]),
      f1RootSegmentEdit("packages/cli/test/debug-paths.test.ts", ["config", "cache", "data", "state"]),
      f1RootSegmentEdit("packages/cli/test/server-connection.test.ts", ["state"]),
      f1RootSegmentEdit("packages/cli/test/service-config.test.ts", ["state"]),
      f1RootSegmentEdit("packages/cli/test/service-lifecycle.test.ts", ["state"]),
      f1RootSegmentEdit("packages/cli/test/service.test.ts", ["config", "data", "state"]),
      // The server reports its default tmp root (roots(app) in util/src/global.ts), which F1 renames as well.
      {
        file: "packages/cli/test/service.test.ts",
        steps: [['path.join(os.tmpdir(), "opencode")', 'path.join(os.tmpdir(), "ef-harness")']],
        requiredMarkers: ['path.join(os.tmpdir(), "ef-harness")'],
        forbiddenMarkers: ['path.join(os.tmpdir(), "opencode")'],
      },
      f1RootSegmentEdit("packages/cli/test/upgrade.test.ts", ["state"]),
      // The core preload test asserts the Global.Path roots that F1 moves to the ef-harness segment.
      {
        file: "packages/core/test/preload.test.ts",
        steps: [
          ['".config", "opencode"', '".config", "ef-harness"', { all: true }],
          ['"share", "opencode"', '"share", "ef-harness"', { all: true }],
          ['".cache", "opencode"', '".cache", "ef-harness"', { all: true }],
          ['"state", "opencode"', '"state", "ef-harness"', { all: true }],
        ],
        requiredMarkers: ['path.join(home, ".config", "ef-harness")'],
        forbiddenMarkers: ['".config", "opencode"', '"share", "opencode"'],
      },
      // The preload harness sets OPENCODE_CONFIG_DIR to the F1 config root, which the preload test compares against.
      {
        file: "packages/core/test/preload.ts",
        steps: [['path.join(home, ".config", "opencode")', 'path.join(home, ".config", "ef-harness")']],
        requiredMarkers: ['path.join(home, ".config", "ef-harness")'],
        forbiddenMarkers: ['path.join(home, ".config", "opencode")'],
      },
      // The core test runner sets OPENCODE_CONFIG_DIR for the child test process; it must name the F1 config root too.
      {
        file: "packages/core/script/test.ts",
        steps: [['OPENCODE_CONFIG_DIR: path.join(home, ".config", "opencode")', 'OPENCODE_CONFIG_DIR: path.join(home, ".config", "ef-harness")']],
        requiredMarkers: ['OPENCODE_CONFIG_DIR: path.join(home, ".config", "ef-harness")'],
        forbiddenMarkers: ['OPENCODE_CONFIG_DIR: path.join(home, ".config", "opencode")'],
      },
    ],
  },
  {
    id: "F2",
    name: "desktop-identity",
    description:
      'Product name "EF Harness", appId com.efharness.desktop, AUMID EFHarness.Desktop for packaged prod, window titles "EF Harness". The first-launch splash is an SVG wordmark with no text node, so it is not changed here.',
    edits: [
      {
        file: "packages/desktop/src/main/identity.test.ts",
        steps: [
          [
            '    channel: "dev",\n    packaged: true,\n    appName: "OpenCode Dev",\n    appID: "ai.opencode.desktop.dev",\n    appUserModelID: "ai.opencode.desktop.dev",',
            '    channel: "dev",\n    packaged: true,\n    appName: "EF Harness Dev",\n    appID: "com.efharness.desktop.dev",\n    appUserModelID: "EFHarness.Desktop.Dev",',
          ],
          [
            '    channel: "beta",\n    packaged: true,\n    appName: "OpenCode Beta",\n    appID: "ai.opencode.desktop.beta",\n    appUserModelID: "ai.opencode.desktop.beta",',
            '    channel: "beta",\n    packaged: true,\n    appName: "EF Harness Beta",\n    appID: "com.efharness.desktop.beta",\n    appUserModelID: "EFHarness.Desktop.Beta",',
          ],
          [
            '    channel: "prod",\n    packaged: true,\n    appName: "OpenCode",\n    appID: "ai.opencode.desktop",\n    appUserModelID: "ai.opencode.desktop",',
            '    channel: "prod",\n    packaged: true,\n    appName: "EF Harness",\n    appID: "com.efharness.desktop",\n    appUserModelID: "EFHarness.Desktop",',
          ],
          [
            '    channel: "local",\n    packaged: false,\n    appName: "OpenCode Dev",\n    appID: "ai.opencode.desktop.dev",\n    appUserModelID: "ai.opencode.desktop.local",',
            '    channel: "local",\n    packaged: false,\n    appName: "EF Harness",\n    appID: "com.efharness.desktop.dev",\n    appUserModelID: "EFHarness.Desktop.Local",',
          ],
          [
            '    channel: "dev",\n    packaged: false,\n    appName: "OpenCode Dev",\n    appID: "ai.opencode.desktop.dev",\n    appUserModelID: "ai.opencode.desktop.local",',
            '    channel: "dev",\n    packaged: false,\n    appName: "EF Harness",\n    appID: "com.efharness.desktop.dev",\n    appUserModelID: "EFHarness.Desktop.Local",',
          ],
          [
            '    name: "unpackaged Electron.lnk claiming the installed dev AUMID",\n    shortcut: { appUserModelId: "ai.opencode.desktop.dev", target: devElectron },',
            '    name: "unpackaged Electron.lnk claiming the installed dev AUMID",\n    shortcut: { appUserModelId: "EFHarness.Desktop.Dev", target: devElectron },',
          ],
          [
            '    shortcut: { appUserModelId: "AI.OpenCode.Desktop.Dev", target: devElectron },',
            '    shortcut: { appUserModelId: "efharness.desktop.dev", target: devElectron },',
          ],
          [
            '    shortcut: { appUserModelId: "ai.opencode.desktop.local", target: devElectron },',
            '    shortcut: { appUserModelId: "EFHarness.Desktop.Local", target: devElectron },',
          ],
          [
            '    shortcut: { appUserModelId: "ai.opencode.desktop.dev", target: installedExe.toLowerCase() },',
            '    shortcut: { appUserModelId: "EFHarness.Desktop.Dev", target: installedExe.toLowerCase() },',
          ],
          [
            '  expect(isCollidingDevShortcut(shortcut, "ai.opencode.desktop.dev", installedExe)).toBe(expected)',
            '  expect(isCollidingDevShortcut(shortcut, "EFHarness.Desktop.Dev", installedExe)).toBe(expected)',
          ],
        ],
        requiredMarkers: [
          'appName: "EF Harness Dev",',
          'appUserModelID: "EFHarness.Desktop.Local",',
          'isCollidingDevShortcut(shortcut, "EFHarness.Desktop.Dev", installedExe)',
        ],
        forbiddenMarkers: ['appName: "OpenCode Dev",', 'appName: "OpenCode Beta",', 'appName: "OpenCode",'],
      },
      {
        file: "packages/desktop/src/main/identity.ts",
        steps: [
          [
            '  local: "OpenCode Dev",\n  dev: "OpenCode Dev",\n  beta: "OpenCode Beta",\n  prod: "OpenCode",',
            '  local: "EF Harness Dev",\n  dev: "EF Harness Dev",\n  beta: "EF Harness Beta",\n  prod: "EF Harness",',
          ],
          [
            '  local: "ai.opencode.desktop.dev",\n  dev: "ai.opencode.desktop.dev",\n  beta: "ai.opencode.desktop.beta",\n  prod: "ai.opencode.desktop",',
            '  local: "com.efharness.desktop.dev",\n  dev: "com.efharness.desktop.dev",\n  beta: "com.efharness.desktop.beta",\n  prod: "com.efharness.desktop",',
          ],
          [
            'const LOCAL_APP_USER_MODEL_ID = "ai.opencode.desktop.local"',
            'const LOCAL_APP_USER_MODEL_ID = "EFHarness.Desktop.Local"',
          ],
          [
            "// Unpackaged dev runs keep the dev profile directory",
            [
              "// EF Harness: the Windows AppUserModelID. Packaged prod uses EFHarness.Desktop.",
              "const userModelIDs: Record<Channel, string> = {",
              '  local: "EFHarness.Desktop.Local",',
              '  dev: "EFHarness.Desktop.Dev",',
              '  beta: "EFHarness.Desktop.Beta",',
              '  prod: "EFHarness.Desktop",',
              "}",
              "",
              "// Unpackaged dev runs keep the dev profile directory",
            ].join("\n"),
          ],
          [
            '    appName: packaged ? appNames[channel] : "OpenCode Dev",\n    appID: packaged ? appIDs[channel] : "ai.opencode.desktop.dev",\n    appUserModelID: packaged ? appIDs[channel] : LOCAL_APP_USER_MODEL_ID,',
            '    appName: packaged ? appNames[channel] : "EF Harness",\n    appID: packaged ? appIDs[channel] : "com.efharness.desktop.dev",\n    appUserModelID: packaged ? userModelIDs[channel] : LOCAL_APP_USER_MODEL_ID,',
          ],
        ],
        requiredMarkers: ['prod: "EF Harness",', 'prod: "com.efharness.desktop",', 'prod: "EFHarness.Desktop",', '"EF Harness"'],
        forbiddenMarkers: ['prod: "OpenCode",', 'prod: "ai.opencode.desktop",'],
      },
      {
        file: "packages/desktop/src/main/windows/appearance.ts",
        steps: [['title: "OpenCode",', 'title: "EF Harness",']],
        requiredMarkers: ['title: "EF Harness",'],
        forbiddenMarkers: ['title: "OpenCode",'],
      },
      {
        file: "packages/desktop/src/main/windows/early.ts",
        steps: [['title: "OpenCode",', 'title: "EF Harness",']],
        requiredMarkers: ['title: "EF Harness",'],
        forbiddenMarkers: ['title: "OpenCode",'],
      },
      // The dev profile directory follows the dev appID (identity.ts local/dev channel): Electron's userData is
      // %APPDATA%\<appID>, so the dev launcher must look under com.efharness.desktop.dev.
      {
        file: "packages/desktop/script/dev.ts",
        steps: [['"ai.opencode.desktop.dev"', '"com.efharness.desktop.dev"', { all: true }]],
        requiredMarkers: ['"com.efharness.desktop.dev"'],
        forbiddenMarkers: ['"ai.opencode.desktop.dev"'],
      },
      {
        file: "packages/desktop/perf/startup.bench.ts",
        steps: [
          ['"ai.opencode.desktop.beta"', '"com.efharness.desktop.beta"'],
          ['"ai.opencode.desktop.dev"', '"com.efharness.desktop.dev"'],
          ['"ai.opencode.desktop"', '"com.efharness.desktop"'],
        ],
        requiredMarkers: ['"com.efharness.desktop.beta"', '"com.efharness.desktop.dev"', '"com.efharness.desktop"'],
        forbiddenMarkers: ['"ai.opencode.desktop.beta"', '"ai.opencode.desktop.dev"', '"ai.opencode.desktop"'],
      },
    ],
  },
  {
    id: "F3",
    name: "electron-builder-identity-and-resources",
    description:
      'electron-builder: appId com.efharness.desktop, productName "EF Harness" (prod), extraResources add harnessd/, ef-renderer/, plugins/ef-harness/ and THIRD_PARTY_LICENSES.md. runAsNode stays false and NSIS stays per-user (perMachine false).',
    edits: [
      {
        file: "packages/desktop/electron-builder.config.ts",
        steps: [
          [
            '  dev: "ai.opencode.desktop.dev",\n  beta: "ai.opencode.desktop.beta",\n  prod: "ai.opencode.desktop",',
            '  dev: "com.efharness.desktop.dev",\n  beta: "com.efharness.desktop.beta",\n  prod: "com.efharness.desktop",',
          ],
          ['        productName: "OpenCode Dev",', '        productName: "EF Harness Dev",'],
          ['        productName: "OpenCode Beta",', '        productName: "EF Harness Beta",'],
          ['        productName: "OpenCode",', '        productName: "EF Harness",'],
          [
            "    extraResources: [",
            [
              "    extraResources: [",
              "      // EF Harness runtime: the bundled harnessd Node runtime, the renderer, the plugin, and the license notice.",
              '      { from: "resources/", to: "", filter: ["harnessd/**/*", "ef-renderer/**/*", "plugins/ef-harness/**/*", "THIRD_PARTY_LICENSES.md"] },',
            ].join("\n"),
          ],
        ],
        requiredMarkers: [
          '"com.efharness.desktop",',
          'productName: "EF Harness",',
          "com.efharness.desktop.dev",
          '"harnessd/**/*"',
          '"ef-renderer/**/*"',
          '"plugins/ef-harness/**/*"',
          '"THIRD_PARTY_LICENSES.md"',
          "runAsNode: false",
          "perMachine: false",
        ],
        forbiddenMarkers: ['productName: "OpenCode"', "runAsNode: true"],
      },
    ],
  },
  {
    id: "F4",
    name: "ef-cli-rename",
    description:
      "The bundled CLI is named ef-cli (ef-cli.exe on Windows). Every desktop lookup, copy, probe and packaging check uses that name.",
    edits: [
      {
        file: "packages/cli/script/build.ts",
        // The root command name is the define OPENCODE_CLI_NAME. It prints in USAGE and in --version, and it names
        // the command the user runs ('ef', installed by F15), not the bundled binary.
        steps: [
          ['const binary = "opencode"', 'const binary = "ef-cli"'],
          ['OPENCODE_CLI_NAME: "\'opencode\'"', 'OPENCODE_CLI_NAME: "\'ef\'"'],
        ],
        requiredMarkers: ['const binary = "ef-cli"', 'OPENCODE_CLI_NAME: "\'ef\'"'],
        forbiddenMarkers: ['const binary = "opencode"', 'OPENCODE_CLI_NAME: "\'opencode\'"'],
      },
      {
        file: "packages/desktop/electron-builder.config.ts",
        steps: [
          ['      "!resources/opencode-cli*",', '      "!resources/ef-cli*",'],
          ['filter: ["opencode-cli", "opencode-cli.exe", "opencode-cli.version"],', 'filter: ["ef-cli", "ef-cli.exe", "ef-cli.version"],'],
          ['? "opencode-cli.exe" : "opencode-cli")', '? "ef-cli.exe" : "ef-cli")'],
          ['path.join(path.dirname(cli), "opencode-cli.version")', 'path.join(path.dirname(cli), "ef-cli.version")'],
        ],
        requiredMarkers: ['"!resources/ef-cli*"', 'filter: ["ef-cli", "ef-cli.exe", "ef-cli.version"]', '"ef-cli.exe" : "ef-cli"', '"ef-cli.version"'],
        forbiddenMarkers: ['"opencode-cli.exe"', '"opencode-cli.version"'],
      },
      {
        file: "packages/desktop/script/utils.ts",
        steps: [
          ['downloadCliToResources(version = CLI_VERSION, dest = windowsify("resources/opencode-cli"))', 'downloadCliToResources(version = CLI_VERSION, dest = windowsify("resources/ef-cli"))'],
          ['copyBuiltCliToResources(root: string, dest = windowsify("resources/opencode-cli"))', 'copyBuiltCliToResources(root: string, dest = windowsify("resources/ef-cli"))'],
          ['cli.os === "win32" ? "opencode.exe" : "opencode")', 'cli.os === "win32" ? "ef-cli.exe" : "ef-cli")'],
          ['return join(dirname(cli), "opencode-cli.version")', 'return join(dirname(cli), "ef-cli.version")'],
        ],
        requiredMarkers: ['windowsify("resources/ef-cli")', '"ef-cli.exe" : "ef-cli")', '"ef-cli.version"'],
        forbiddenMarkers: ['windowsify("resources/opencode-cli")', '"opencode.exe" : "opencode")'],
      },
      {
        file: "packages/desktop/script/dev.ts",
        steps: [
          ['windowsify("resources/opencode-cli-dev")', 'windowsify("resources/ef-cli-dev")', { all: true }],
          ['"../resources/opencode-cli-wsl"', '"../resources/ef-cli-wsl"'],
        ],
        requiredMarkers: ['windowsify("resources/ef-cli-dev")', '"../resources/ef-cli-wsl"'],
        forbiddenMarkers: ['resources/opencode-cli-dev'],
      },
      {
        file: "packages/desktop/src/main/service/desktop-cli.ts",
        steps: [
          ['path.join(path.dirname(bundled), "opencode-cli.version")', 'path.join(path.dirname(bundled), "ef-cli.version")'],
          ['return process.platform === "win32" ? "opencode-cli.exe" : "opencode-cli"', 'return process.platform === "win32" ? "ef-cli.exe" : "ef-cli"'],
          ['return process.platform === "win32" ? "opencode-cli-dev.exe" : "opencode-cli-dev"', 'return process.platform === "win32" ? "ef-cli-dev.exe" : "ef-cli-dev"'],
        ],
        requiredMarkers: ['"ef-cli.version"', '"ef-cli.exe" : "ef-cli"', '"ef-cli-dev.exe"'],
        forbiddenMarkers: ['"opencode-cli.exe"', '"opencode-cli.version"'],
      },
      {
        file: "packages/desktop/src/main/service/sidecar-probe.ts",
        steps: [['path.join(process.resourcesPath, "opencode-cli.version")', 'path.join(process.resourcesPath, "ef-cli.version")']],
        requiredMarkers: ['"ef-cli.version"'],
        forbiddenMarkers: ['"opencode-cli.version"'],
      },
      {
        file: "packages/desktop/perf/startup.bench.ts",
        steps: [['"opencode-cli.exe" : "opencode-cli")', '"ef-cli.exe" : "ef-cli")']],
        requiredMarkers: ['"ef-cli.exe" : "ef-cli")'],
        forbiddenMarkers: ['"opencode-cli.exe"'],
      },
    ],
  },
  {
    id: "F5",
    name: "global-config-seed",
    description:
      'First run seeds <global config>/opencode.json with default_agent "ef-company" and the bundled plugin (EF_HARNESS_PLUGIN_DIR), but only when that plugin is built (package.json and dist/server/index.js). Written only when no global config exists. The seed is called from config discovery. A configured plugin path that is missing, or a directory with no built entrypoint, is skipped with a warning (config/plugin/source.ts), so the service starts without EF.',
    edits: [
      {
        file: "packages/core/src/config/ef-defaults.ts",
        create: () => F5_SEED_MODULE,
        requiredMarkers: ["export function seedDefaultGlobalConfig", "isBuiltPluginDir(pluginDir)", 'if (!isBuiltPluginDir(pluginDir)) return "skipped"', 'config.default_agent = "ef-company"', 'flag: "wx"'],
        forbiddenMarkers: [],
      },
      {
        file: "packages/core/src/config/discovery.ts",
        steps: [
          ['import type { Options } from "../config.js"\n', 'import type { Options } from "../config.js"\nimport { seedDefaultGlobalConfig } from "./ef-defaults.js"\n'],
          ["  const globalDirectory = AbsolutePath.make(global.config)\n", "  yield* Effect.sync(() => seedDefaultGlobalConfig(global.config))\n  const globalDirectory = AbsolutePath.make(global.config)\n"],
        ],
        requiredMarkers: ["seedDefaultGlobalConfig(global.config)", 'import { seedDefaultGlobalConfig } from "./ef-defaults.js"'],
        forbiddenMarkers: [],
      },
      {
        file: "packages/core/src/config/plugin/source.ts",
        steps: [
          [
            '      if (!(yield* fs.existsSafe(operation.target))) return [operation]\n',
            '      if (!(yield* fs.existsSafe(operation.target))) {\n        // EF: a configured path that is missing is skipped with a warning; the service still starts.\n        yield* Effect.logWarning("configured plugin path does not exist; skipping", { target: operation.target })\n        return []\n      }\n',
          ],
          [
            '      if (!entrypoint) return []\n',
            '      if (!entrypoint) {\n        // EF: a plugin directory that is not built has no entrypoint. A TUI-only or RPC-only directory is valid, so only a directory with none of them is reported.\n        if (!entrypoints.tui && !entrypoints.rpc)\n          yield* Effect.logWarning("configured plugin has no built entrypoint; skipping", { target: operation.target })\n        return []\n      }\n',
          ],
        ],
        requiredMarkers: ["configured plugin path does not exist; skipping", "configured plugin has no built entrypoint; skipping", "!entrypoints.tui && !entrypoints.rpc"],
        forbiddenMarkers: ["if (!(yield* fs.existsSafe(operation.target))) return [operation]"],
      },
    ],
  },
  {
    id: "F6",
    name: "ef-harness-deep-link",
    description:
      'Registers ef-harness:// (and only that) with Electron and electron-builder. Deep links are parsed only for ef-harness://, so a stock OpenCode install keeps its opencode:// links. The app reads ef-harness://open-project?directory=... to open a folder, which is how `ef <dir>` reaches the running app.',
    edits: [
      {
        file: "packages/desktop/src/main/lifecycle/environment.ts",
        steps: [['app.setAsDefaultProtocolClient("opencode")', 'app.setAsDefaultProtocolClient("ef-harness")']],
        requiredMarkers: ['app.setAsDefaultProtocolClient("ef-harness")'],
        forbiddenMarkers: ['app.setAsDefaultProtocolClient("opencode")'],
      },
      {
        file: "packages/desktop/electron-builder.config.ts",
        steps: [
          ['      name: "OpenCode",\n      schemes: ["opencode"],', '      name: "EF Harness",\n      schemes: ["ef-harness"],'],
          ['protocols: { name: "OpenCode Beta", schemes: ["opencode"] },', 'protocols: { name: "EF Harness Beta", schemes: ["ef-harness"] },'],
          ['protocols: { name: "OpenCode", schemes: ["opencode"] },', 'protocols: { name: "EF Harness", schemes: ["ef-harness"] },'],
        ],
        requiredMarkers: ['schemes: ["ef-harness"],', 'protocols: { name: "EF Harness", schemes: ["ef-harness"] },'],
        forbiddenMarkers: ['schemes: ["opencode"]'],
      },
      {
        file: "packages/desktop/src/shared/deep-links.ts",
        steps: [['  if (url.protocol !== "opencode:") return', '  if (url.protocol !== "ef-harness:") return']],
        requiredMarkers: ['url.protocol !== "ef-harness:"'],
        forbiddenMarkers: ['url.protocol !== "opencode:"'],
      },
      {
        file: "packages/app/src/shell/deep-links/machine.ts",
        steps: [['  if (url.protocol !== "opencode:") return', '  if (url.protocol !== "ef-harness:") return']],
        requiredMarkers: ['url.protocol !== "ef-harness:"'],
        forbiddenMarkers: ['url.protocol !== "opencode:"'],
      },
      // Argv links (Windows and Linux pass a deep link on the command line) must match the scheme we now register,
      // or an ef-harness:// link launched with the app is silently dropped.
      {
        file: "packages/desktop/src/main/lifecycle/launch-links.ts",
        steps: [
          ["// The `opencode://` links the app was started with", "// The `ef-harness://` links the app was started with"],
          ['  return argv.filter((arg) => arg.startsWith("opencode://"))', '  return argv.filter((arg) => arg.startsWith("ef-harness://"))'],
        ],
        requiredMarkers: ['arg.startsWith("ef-harness://")', "// The `ef-harness://` links the app was started with"],
        forbiddenMarkers: ['arg.startsWith("opencode://")'],
      },
      // The kit's own deep-link tests assert the scheme the app accepts, so they move with it (opencode:// is rejected).
      {
        file: "packages/app/src/shell/deep-links/machine.test.ts",
        steps: [["opencode://", "ef-harness://", { all: true }]],
        requiredMarkers: ["ef-harness://open-project?directory="],
        forbiddenMarkers: ["opencode://"],
      },
      {
        file: "packages/desktop/src/shared/deep-links.test.ts",
        steps: [["opencode://", "ef-harness://", { all: true }]],
        requiredMarkers: ['consoleReturnWindow("ef-harness://console/authorized?window=window-a")'],
        forbiddenMarkers: ["opencode://"],
      },
      {
        file: "packages/desktop/src/renderer/startup/deep-links.test.ts",
        steps: [["opencode://", "ef-harness://", { all: true }]],
        requiredMarkers: ["ef-harness://open-project?directory=/a"],
        forbiddenMarkers: ["opencode://"],
      },
      {
        file: "packages/desktop/src/main/native/jump-list.test.ts",
        steps: [["opencode://", "ef-harness://", { all: true }]],
        requiredMarkers: ["ef-harness://open-project?directory=C:"],
        forbiddenMarkers: ["opencode://"],
      },
    ],
  },
  {
    id: "F7",
    name: "nsis-uninstall-preserve-repos",
    description:
      "customUnInstall (the electron-builder hook; installer.nsh had no repo guard) never deletes user repositories. The AppData cache removal is opt-in. Ported from apps/desktop/build/nsis/uninstall-preserve-repos.nsh.",
    edits: [
      {
        file: "packages/desktop/resources/windows/installer.nsh",
        steps: [
          [
            "!macro customUnInstall\n  ${IfNot} ${isUpdated}\n    !insertmacro removeStagedUpdates $INSTDIR\n  ${EndIf}\n!macroend",
            [
              "; Preserves user Git repositories unconditionally. The AppData cache removal is opt-in only.",
              "; Repositories live under $PROFILE\\.local\\share\\ef-harness\\repos and are never deleted here.",
              "!macro customUnInstall",
              "  ${IfNot} ${isUpdated}",
              "    !insertmacro removeStagedUpdates $INSTDIR",
              '    MessageBox MB_YESNO "Remove cached EF Harness data (logs, components cache)? Your Git repositories are never deleted." /SD IDNO IDYES ef_clear_cache IDNO ef_keep_cache',
              "    ef_clear_cache:",
              '      RMDir /r "$PROFILE\\.cache\\ef-harness"',
              "      Goto ef_cache_done",
              "    ef_keep_cache:",
              "    ef_cache_done:",
              "  ${EndIf}",
              "!macroend",
            ].join("\n"),
          ],
        ],
        requiredMarkers: ["Your Git repositories are never deleted.", "!macro customUnInstall", '$PROFILE\\.cache\\ef-harness'],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F8",
    name: "mit-attribution",
    description:
      "Ships resources/THIRD_PARTY_LICENSES.md with the OpenCode v2.4.5 MIT notice (text copied from the upstream LICENSE). Adds Help > Third-party licenses on every platform (opens the shipped file with shell.openPath from efResourcesRoot) and Help > About EF Harness on Windows (app.showAboutPanel); macOS keeps its native App > About.",
    edits: [
      {
        file: "packages/desktop/resources/THIRD_PARTY_LICENSES.md",
        create: (targetRoot) => f8Notice(targetRoot),
        requiredMarkers: ["# Third-Party Licenses", "OpenCode v2.4.5 (MIT License)", "anomalyco/opencode", "MIT License"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/app/src/shell/commands/desktop-menu.ts",
        steps: [
          ['  | "app.installCli"', '  | "app.about"\n  | "app.installCli"'],
          ['  | "window.toggleMaximize"', '  | "window.toggleMaximize"\n  | "help.thirdPartyLicenses"'],
          [
            '      },\n    ],\n  },\n]\n\nexport function desktopMenuVisible(item',
            '      },\n      { type: "separator" },\n      { type: "item", labelKey: "desktop.menu.thirdPartyLicenses", action: "help.thirdPartyLicenses" },\n      { type: "item", labelKey: "desktop.menu.about", action: "app.about", platforms: ["windows"] },\n    ],\n  },\n]\n\nexport function desktopMenuVisible(item',
          ],
        ],
        requiredMarkers: [
          '  | "help.thirdPartyLicenses"',
          '  | "app.about"',
          'labelKey: "desktop.menu.thirdPartyLicenses", action: "help.thirdPartyLicenses"',
          'labelKey: "desktop.menu.about", action: "app.about", platforms: ["windows"]',
        ],
        forbiddenMarkers: [],
      },
      {
        file: "packages/desktop/src/shared/ipc-rpc/menu.ts",
        steps: [
          ['  "app.installCli",', '  "app.about",\n  "app.installCli",'],
          ['  "window.toggleMaximize",', '  "window.toggleMaximize",\n  "help.thirdPartyLicenses",'],
        ],
        requiredMarkers: ['  "app.about",', '  "help.thirdPartyLicenses",'],
        forbiddenMarkers: [],
      },
      {
        file: "packages/desktop/src/main/native/menu-actions.ts",
        steps: [
          [
            'import { BrowserWindow } from "electron"',
            'import path from "node:path"\nimport { app, BrowserWindow, shell } from "electron"',
          ],
          [
            'import { setZoomLevel } from "../windows"',
            'import { efResourcesRoot } from "../service/ef-runtime-env"\nimport { setZoomLevel } from "../windows"',
          ],
          ['    case "app.installCli":', '    case "app.about":\n      app.showAboutPanel()\n\n      return\n    case "app.installCli":'],
          [
            '    case "edit.selectAll":',
            '    case "help.thirdPartyLicenses": {\n      const file = path.join(efResourcesRoot(), "THIRD_PARTY_LICENSES.md")\n      void shell.openPath(file).then((error) => {\n        if (error) console.error("[desktop-menu] failed to open third-party licenses", { file, error })\n      })\n\n      return\n    }\n    case "edit.selectAll":',
          ],
        ],
        requiredMarkers: [
          'case "app.about":',
          "app.showAboutPanel()",
          'case "help.thirdPartyLicenses": {',
          "shell.openPath(file)",
          "efResourcesRoot()",
        ],
        forbiddenMarkers: [],
      },
      {
        file: "packages/app/src/runtime/i18n/desktop-native.ts",
        steps: [
          [
            '  "desktop.menu.reportBug": "Report a Bug",',
            '  "desktop.menu.reportBug": "Report a Bug",\n  "desktop.menu.thirdPartyLicenses": "Third-party licenses",\n  "desktop.menu.about": "About EF Harness",',
          ],
        ],
        requiredMarkers: [
          '"desktop.menu.thirdPartyLicenses": "Third-party licenses",',
          '"desktop.menu.about": "About EF Harness",',
        ],
        forbiddenMarkers: [],
      },
      {
        file: "packages/app/src/shell/commands/desktop-menu.test.ts",
        steps: [
          [
            'import { DESKTOP_MENU, nextDesktopZoomLevel } from "./desktop-menu"',
            'import { DESKTOP_MENU, desktopMenuVisible, nextDesktopZoomLevel } from "./desktop-menu"',
          ],
          [
            'test("every desktop menu command is one its owner registers", () => {',
            'test("help menu offers Third-party licenses everywhere and About EF Harness on Windows", () => {\n  const help = DESKTOP_MENU.find((menu) => menu.id === "help")\n  const items = (help?.items ?? []).flatMap((entry) => (entry.type === "item" ? [entry] : []))\n  const licenses = items.find((entry) => entry.action === "help.thirdPartyLicenses")\n  const about = items.find((entry) => entry.action === "app.about")\n  expect(licenses?.labelKey).toBe("desktop.menu.thirdPartyLicenses")\n  expect(licenses ? desktopMenuVisible(licenses, "windows") : false).toBe(true)\n  expect(licenses ? desktopMenuVisible(licenses, "macos") : false).toBe(true)\n  expect(about?.labelKey).toBe("desktop.menu.about")\n  expect(about ? desktopMenuVisible(about, "windows") : false).toBe(true)\n  expect(about ? desktopMenuVisible(about, "macos") : false).toBe(false)\n})\n\ntest("every desktop menu command is one its owner registers", () => {',
          ],
        ],
        requiredMarkers: [
          'desktopMenuVisible, nextDesktopZoomLevel } from "./desktop-menu"',
          'test("help menu offers Third-party licenses everywhere and About EF Harness on Windows"',
        ],
        forbiddenMarkers: [],
      },
      {
        file: "packages/app/src/runtime/i18n/desktop-native.test.ts",
        steps: [
          [
            '  test("accepts the exact typed bundle", () => {',
            '  test("falls back to English for the Help menu license and About labels", async () => {\n    expect(DESKTOP_NATIVE_ENGLISH["desktop.menu.thirdPartyLicenses"]).toBe("Third-party licenses")\n    expect(DESKTOP_NATIVE_ENGLISH["desktop.menu.about"]).toBe("About EF Harness")\n    const { dict } = await import("./hr")\n    const bundle = createDesktopNativeBundle("hr", (key) => (dict as Record<string, string | undefined>)[key] ?? DESKTOP_NATIVE_ENGLISH[key])\n    expect(bundle.messages["desktop.menu.thirdPartyLicenses"]).toBe("Third-party licenses")\n    expect(bundle.messages["desktop.menu.about"]).toBe("About EF Harness")\n  })\n\n  test("accepts the exact typed bundle", () => {',
          ],
        ],
        requiredMarkers: ['test("falls back to English for the Help menu license and About labels"'],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F9",
    name: "sidecar-runtime-env",
    description:
      "The CLI sidecar is spawned with EF_HARNESS_NODE, EF_HARNESS_RENDERER_DIR and EF_HARNESS_PLUGIN_DIR in its environment (ensure options.env, the same path the sidecar's env already uses).",
    edits: [
      {
        file: "packages/desktop/src/main/service/ef-runtime-env.ts",
        create: () => F9_ENV_MODULE,
        requiredMarkers: ["export function efRuntimeEnv", "EF_HARNESS_NODE", "EF_HARNESS_RENDERER_DIR", "export function efMissingPluginDir", "export function isBuiltEfPluginDir"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/desktop/src/main/service/background-service.ts",
        steps: [
          [
            'import type { Endpoint } from "@opencode/client/service"',
            'import type { Endpoint } from "@opencode/client/service"\nimport { efMissingPluginDir, efRuntimeEnv } from "./ef-runtime-env"',
          ],
          [
            "      version,\n      // A fixed port makes a second contender fail to bind and back off;",
            "      version,\n      env: efRuntimeEnv(),\n      // A fixed port makes a second contender fail to bind and back off;",
          ],
          [
            '  yield* Effect.logInfo("starting v2 background service")\n',
            '  yield* Effect.logInfo("starting v2 background service")\n' +
              "  // EF: a missing plugin never stops the service. It starts without EF, and the desktop log says why.\n" +
              "  const missingPlugin = efMissingPluginDir()\n" +
              "  if (missingPlugin)\n" +
              '    yield* Effect.logError("EF Harness plugin not found; starting the background service without EF", { pluginDir: missingPlugin })\n',
          ],
        ],
        requiredMarkers: [
          "env: efRuntimeEnv()",
          'import { efMissingPluginDir, efRuntimeEnv } from "./ef-runtime-env"',
          "const missingPlugin = efMissingPluginDir()",
        ],
        forbiddenMarkers: [],
      },
      {
        // The dev launcher plugs the EF plugin in from the EF Harness repo and gives the run its own harnessd pipe and
        // profile. A dev run must not reuse or park the harnessd that a running EF Harness owns on the default pipe.
        file: "packages/desktop/script/dev.ts",
        steps: [
          [
            'import { constants, homedir, hostname, setPriority, tmpdir } from "node:os"',
            'import { constants, homedir, hostname, setPriority, tmpdir, userInfo } from "node:os"',
          ],
          [
            '  process.env.OPENCODE_CHANNEL = "local"\n',
            '  process.env.OPENCODE_CHANNEL = "local"\n' +
              "  // EF: the built EF plugin in the sibling EF Harness repo, and a dev-only harnessd pipe and profile.\n" +
              '  process.env.EF_HARNESS_PLUGIN_DIR ??= join(import.meta.dirname, "../../../../ef-harness/apps/opencode-plugin")\n' +
              '  process.env.EF_HARNESS_PROFILE ??= join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "EFHarness-dev")\n' +
              "  // EF: the backend's pipe rule: a name with letters outside ASCII also carries a hash of the real name.\n" +
              "  const efUser = userInfo().username\n" +
              "  const efHash = [...efUser].reduce((hash, letter) => Math.imul(hash ^ letter.charCodeAt(0), 0x01000193) >>> 0, 0x811c9dc5)\n" +
              '  const efSuffix = /[^\\x00-\\x7f]/.test(efUser) ? "-" + efHash.toString(16).padStart(8, "0") : ""\n' +
              '  process.env.EF_HARNESS_PIPE ??= process.platform === "win32"\n' +
              '    ? "\\\\\\\\.\\\\pipe\\\\efharness-dev-" + (efUser.replace(/[^A-Za-z0-9._-]/g, "_") || "user") + efSuffix\n' +
              '    : join(process.env.EF_HARNESS_PROFILE, "harnessd.sock")\n',
          ],
        ],
        requiredMarkers: ['process.env.EF_HARNESS_PLUGIN_DIR ??= join(import.meta.dirname, "../../../../ef-harness/apps/opencode-plugin")', 'process.env.EF_HARNESS_PIPE ??= process.platform === "win32"', "userInfo }"],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F10",
    name: "session-revert-stage-hook",
    description:
      'Adds a "revert.stage" plugin hook (SessionHooks in @opencode/plugin) and triggers it at the top of SessionRevert.stage. A plugin can set veto (with a reason) to refuse the revert before anything is staged.',
    edits: [
      {
        file: "packages/plugin/src/effect/session.ts",
        steps: [
          [
            "export interface SessionHooks {",
            [
              "/** EF Harness: fired before a revert is staged. Set veto to refuse it; reason is reported to the caller. */",
              "export interface SessionRevertStage {",
              "  readonly sessionID: Session.ID",
              "  readonly messageID: SessionMessage.ID",
              "  veto?: boolean",
              "  reason?: string",
              "}",
              "",
              "export interface SessionHooks {",
            ].join("\n"),
          ],
          ['  readonly "experimental.idle": SessionIdle\n}', '  readonly "experimental.idle": SessionIdle\n  readonly "revert.stage": SessionRevertStage\n}'],
        ],
        requiredMarkers: ["export interface SessionRevertStage", 'readonly "revert.stage": SessionRevertStage'],
        forbiddenMarkers: [],
      },
      {
        file: "packages/core/src/session/error.ts",
        steps: [
          [
            "export class InvalidListCursorError extends Schema.TaggedError<InvalidListCursorError>()(",
            [
              "/** EF Harness: a plugin vetoed a revert through the revert.stage hook. Typed so callers can report the reason. */",
              "export class RevertVetoedError extends Schema.TaggedError<RevertVetoedError>()(\"Session.RevertVetoedError\", {",
              "  sessionID: SessionSchema.ID,",
              "  messageID: SessionMessage.ID,",
              "  reason: Schema.String,",
              "}) {",
              "  override get message() {",
              '    return `Revert vetoed by plugin: ${this.reason}`',
              "  }",
              "}",
              "",
              "export class InvalidListCursorError extends Schema.TaggedError<InvalidListCursorError>()(",
            ].join("\n"),
          ],
        ],
        requiredMarkers: ["export class RevertVetoedError"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/core/src/session.ts",
        steps: [
          ["  SyntheticConflictError,\n} from \"./session/error.js\"", "  SyntheticConflictError,\n  RevertVetoedError,\n} from \"./session/error.js\""],
          [
            "      NotFoundError | MessageNotFoundError | BusyError | Snapshot.Error | FileSystem.DirectoryNotFoundError",
            "      NotFoundError | MessageNotFoundError | BusyError | Snapshot.Error | FileSystem.DirectoryNotFoundError | RevertVetoedError",
          ],
        ],
        requiredMarkers: ["  RevertVetoedError,\n} from \"./session/error.js\"", "Snapshot.Error | FileSystem.DirectoryNotFoundError | RevertVetoedError"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/core/src/session/revert.ts",
        steps: [
          ['import { MessageNotFoundError } from "./error.js"', 'import { MessageNotFoundError, RevertVetoedError } from "./error.js"'],
          ['import { Effect } from "effect"\n', 'import { Effect, Option } from "effect"\n'],
          ['import { SessionMessageTable } from "./sql.js"', 'import { SessionMessageTable } from "./sql.js"\nimport { PluginHooks } from "../plugin/hooks.js"'],
          [
            "  const bus = yield* Bus.Service\n\n  return yield* Effect.gen(function* () {",
            [
              "  const bus = yield* Bus.Service",
              "",
              "  // EF: plugins may veto a revert before anything is staged. The hook is read with serviceOption so this",
              "  // effect adds no environment requirement: a runtime without PluginHooks (tests, headless tools) has no veto.",
              '  const hooks = yield* Effect.serviceOption(PluginHooks.Service)',
              "  if (Option.isSome(hooks)) {",
              '    const pre = yield* hooks.value.trigger("session", "revert.stage", { sessionID: input.session.id, messageID: input.messageID })',
              '    if (pre.veto) {',
              '      return yield* Effect.fail(new RevertVetoedError({ sessionID: input.session.id, messageID: input.messageID, reason: pre.reason ?? "no reason given" }))',
              "    }",
              "  }",
              "",
              "  return yield* Effect.gen(function* () {",
            ].join("\n"),
          ],
        ],
        requiredMarkers: [
          'hooks.value.trigger("session", "revert.stage"',
          "Effect.serviceOption(PluginHooks.Service)",
          "new RevertVetoedError({",
          'import { PluginHooks } from "../plugin/hooks.js"',
          'import { Effect, Option } from "effect"',
        ],
        forbiddenMarkers: ["const hooks = yield* PluginHooks.Service", "Effect.die(new Error(\"Revert vetoed"],
      },
      {
        file: "packages/protocol/src/errors.ts",
        steps: [
          [
            "export class SkillNotFoundError extends Schema.TaggedError<SkillNotFoundError>()(",
            [
              "// EF: a plugin vetoed a revert through the revert.stage hook; the reason travels in the message.",
              "export class RevertVetoedError extends Schema.TaggedError<RevertVetoedError>()(",
              '  "RevertVetoedError",',
              "  {",
              "    sessionID: Schema.String,",
              "    messageID: Schema.String,",
              "    message: Schema.String,",
              "  },",
              "  { httpApiStatus: 409 },",
              ") {}",
              "",
              "export class SkillNotFoundError extends Schema.TaggedError<SkillNotFoundError>()(",
            ].join("\n"),
          ],
        ],
        requiredMarkers: [
          "export class RevertVetoedError extends Schema.TaggedError<RevertVetoedError>()(",
          "  { httpApiStatus: 409 },",
        ],
        forbiddenMarkers: [],
      },
      {
        file: "packages/protocol/src/groups/session.ts",
        steps: [
          [
            "  MessageNotFoundError,\n  ServiceUnavailableError,",
            "  MessageNotFoundError,\n  RevertVetoedError,\n  ServiceUnavailableError,",
          ],
          [
            "        error: [MessageNotFoundError, SessionNotFoundError, SessionBusyError, UnknownError],",
            "        error: [MessageNotFoundError, RevertVetoedError, SessionNotFoundError, SessionBusyError, UnknownError],",
          ],
        ],
        requiredMarkers: [
          "  RevertVetoedError,\n  ServiceUnavailableError,",
          "error: [MessageNotFoundError, RevertVetoedError, SessionNotFoundError, SessionBusyError, UnknownError],",
        ],
        forbiddenMarkers: [],
      },
      {
        file: "packages/server/src/handlers/session-error.ts",
        steps: [
          [
            'import { Session } from "@opencode/core/session"',
            'import { SessionErrors } from "@opencode/core/session/error"\nimport { Session } from "@opencode/core/session"',
          ],
          [
            'import { MessageNotFoundError, SessionNotFoundError, SkillLoadError, UnknownError } from "@opencode/protocol/errors"',
            'import {\n  MessageNotFoundError,\n  RevertVetoedError,\n  SessionNotFoundError,\n  SkillLoadError,\n  UnknownError,\n} from "@opencode/protocol/errors"',
          ],
          [
            "export function failedMessageDecode(error: Session.MessageDecodeError) {",
            "/** EF: a plugin vetoed the revert; the reason travels in the message. */\nexport function revertVetoed(error: SessionErrors.RevertVetoedError) {\n  return new RevertVetoedError({ sessionID: error.sessionID, messageID: error.messageID, message: error.message })\n}\n\nexport function failedMessageDecode(error: Session.MessageDecodeError) {",
          ],
        ],
        requiredMarkers: [
          "export function revertVetoed(error: SessionErrors.RevertVetoedError) {",
          'import { SessionErrors } from "@opencode/core/session/error"',
          "  RevertVetoedError,\n  SessionNotFoundError,",
        ],
        forbiddenMarkers: [],
      },
      {
        file: "packages/server/src/handlers/session.ts",
        steps: [
          [
            'import { failedMessageDecode, failedSnapshot, missingMessage, missingSession, skillLoadFailed } from "./session-error"',
            'import {\n  failedMessageDecode,\n  failedSnapshot,\n  missingMessage,\n  missingSession,\n  revertVetoed,\n  skillLoadFailed,\n} from "./session-error"',
          ],
          [
            '                Effect.catchTag("Session.BusyError", busySession),\n                Effect.catchTag("Snapshot.Error", failedSnapshot("stage session revert", ctx.params.sessionID)),',
            '                Effect.catchTag("Session.BusyError", busySession),\n                Effect.catchTag("Session.RevertVetoedError", revertVetoed),\n                Effect.catchTag("Snapshot.Error", failedSnapshot("stage session revert", ctx.params.sessionID)),',
          ],
        ],
        requiredMarkers: [
          'Effect.catchTag("Session.RevertVetoedError", revertVetoed),',
          "  revertVetoed,\n  skillLoadFailed,",
        ],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F11",
    name: "system-tray-close-to-tray",
    description:
      "Installs the tray (src/main/system-tray.ts, ported from apps/desktop lifecycle) after the first window exists. Closing the window hides it to the tray and keeps the app and its harnessd alive. Tray menu: Open / Pause all / Quit; Quit confirms while a build runs. Keep-running stops the last-window quit. A second `ef <dir>` opens that folder in the running app.",
    edits: [
      {
        file: "packages/desktop/src/main/harnessd-status.ts",
        create: () => readTemplate("harnessd-status.ts.tmpl"),
        requiredMarkers: [
          "export function harnessdLocation",
          "export function callHarnessd",
          "export function summarizeBackend",
          "export function startHarnessdMonitor",
          '"projects.summary"',
          '"build.pauseProject"',
          "export async function pauseActiveProjects",
          "export function activeProjectIds",
        ],
        forbiddenMarkers: ['"build.pauseAll"'],
      },
      {
        file: "packages/desktop/src/main/harnessd-status.test.ts",
        create: () => readTemplate("f11-harnessd-status.test.ts.txt"),
        requiredMarkers: ["pauses each project with a build or a worker through build.pauseProject", "a wrong session token is refused at session.hello"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/desktop/src/main/system-tray.ts",
        create: () => F11_TRAY_MODULE,
        requiredMarkers: [
          "F11: system tray + close-to-tray",
          "export function installSystemTray",
          "export function decideWindowClose",
          "export function decideQuit",
          "export function efProjectLink",
          "Open EF Harness",
          "Pause all",
          "Quit while building?",
          'window.on("close"',
          "startHarnessdMonitor({",
        ],
        forbiddenMarkers: ['"opencode://"', "Pause Build", "Stop Build", "getActivity:"],
      },
      {
        file: "packages/desktop/src/main/lifecycle/index.ts",
        steps: [
          F11_LIFECYCLE_IMPORT,
          F11_LIFECYCLE_CREATE_WINDOW,
          F11_LIFECYCLE_WINDOW_ALL_CLOSED,
          F11_LIFECYCLE_SECOND_INSTANCE,
          F11_LIFECYCLE_START_FOLDER,
          F11_LIFECYCLE_RESTORE,
        ],
        requiredMarkers: [
          'from "../system-tray"',
          "installSystemTray({",
          "getKeepServiceRunning()",
          "efProjectLink(folder)",
          "efProjectLink(startFolder)",
        ],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F12",
    name: "visible-strings",
    description:
      "Renames the user-visible English product name from OpenCode to EF Harness: page and window titles, the Windows app menu heading, the desktop-native English menus, dialogs and macOS permission text, and the CLI root and command descriptions. The desktop-native locale files and the upstream tokens (opencode.json, OPENCODE_* variables, opencode/ service tags, @opencode/ scopes, Console, Go and Free names, URLs, i18n keys) are unchanged. Not changed: the wordmark and logo SVG art that spells opencode (needs new art), and the non-English locale strings.",
    edits: [
      {
        file: "packages/app/index.html",
        steps: [["    <title data-sm>OpenCode</title>", "    <title data-sm>EF Harness</title>"]],
        requiredMarkers: ["<title data-sm>EF Harness</title>"],
        forbiddenMarkers: ["<title data-sm>OpenCode</title>"],
      },
      {
        file: "packages/desktop/src/renderer/index.html",
        steps: [["    <title data-sm>OpenCode</title>", "    <title data-sm>EF Harness</title>"]],
        requiredMarkers: ["<title data-sm>EF Harness</title>"],
        forbiddenMarkers: ["<title data-sm>OpenCode</title>"],
      },
      {
        file: "packages/app/src/app.tsx",
        steps: [["      <Title>OpenCode</Title>", "      <Title>EF Harness</Title>"]],
        requiredMarkers: ["<Title>EF Harness</Title>"],
        forbiddenMarkers: ["<Title>OpenCode</Title>"],
      },
      {
        file: "packages/app/src/shell/shell.tsx",
        steps: [["· OpenCode`}</Title>", "· EF Harness`}</Title>"]],
        requiredMarkers: ["· EF Harness`}</Title>"],
        forbiddenMarkers: ["· OpenCode`}</Title>"],
      },
      {
        file: "packages/app/src/session/route.tsx",
        steps: [["· OpenCode`}</Title>}", "· EF Harness`}</Title>}"]],
        requiredMarkers: ["· EF Harness`}</Title>}"],
        forbiddenMarkers: ["· OpenCode`}</Title>}"],
      },
      {
        file: "packages/app/src/shell/titlebar/windows-menu.tsx",
        steps: [['class="desktop-app-menu-heading">OpenCode</Menu.GroupLabel>', 'class="desktop-app-menu-heading">EF Harness</Menu.GroupLabel>']],
        requiredMarkers: ['desktop-app-menu-heading">EF Harness</Menu.GroupLabel>'],
        forbiddenMarkers: ['desktop-app-menu-heading">OpenCode</Menu.GroupLabel>'],
      },
      {
        file: "packages/app/src/runtime/i18n/desktop-native.ts",
        steps: [
          ["OpenCode uses your microphone", "EF Harness uses your microphone"],
          ["OpenCode lets websites you allow in the browser pane use your camera.", "EF Harness lets websites you allow in the browser pane use your camera."],
          ["OpenCode uses files in your Documents folder", "EF Harness uses files in your Documents folder"],
          ["OpenCode uses files on your Desktop", "EF Harness uses files on your Desktop"],
          ["OpenCode uses files in your Downloads folder", "EF Harness uses files in your Downloads folder"],
          ["OpenCode uses files on network volumes", "EF Harness uses files on network volumes"],
          ["OpenCode uses files on removable volumes", "EF Harness uses files on removable volumes"],
          ['"desktop.menu.app": "OpenCode",', '"desktop.menu.app": "EF Harness",'],
          ['"desktop.menu.documentation": "OpenCode Documentation",', '"desktop.menu.documentation": "EF Harness Documentation",'],
          ['"desktop.menu.ariaLabel": "OpenCode menu",', '"desktop.menu.ariaLabel": "EF Harness menu",'],
          ['"desktop.recovery.loadFailed": "OpenCode failed to load",', '"desktop.recovery.loadFailed": "EF Harness failed to load",'],
          ['"desktop.recovery.terminated": "OpenCode window terminated unexpectedly",', '"desktop.recovery.terminated": "EF Harness window terminated unexpectedly",'],
          ['"desktop.recovery.unresponsive": "OpenCode is not responding",', '"desktop.recovery.unresponsive": "EF Harness is not responding",'],
          ['"desktop.backgroundNotice.message": "OpenCode keeps running in the background",', '"desktop.backgroundNotice.message": "EF Harness keeps running in the background",'],
        ],
        requiredMarkers: ['"desktop.menu.app": "EF Harness",', '"desktop.backgroundNotice.message": "EF Harness keeps running in the background",'],
        forbiddenMarkers: ['"desktop.menu.app": "OpenCode",'],
      },
      {
        file: "packages/app/src/runtime/i18n/desktop-native-branding.test.ts",
        create: () => readTemplate("f12-desktop-native-branding.test.ts.txt"),
        requiredMarkers: ["uses EF Harness for the product name"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/cli/src/commands/commands.ts",
        steps: [
          ['description: "OpenCode command line interface",', 'description: "EF Harness command line interface",'],
          ['Argument.withDescription("Directory to start OpenCode in")', 'Argument.withDescription("Directory to start EF Harness in")'],
          ['description: "Upgrade OpenCode to the latest or a specific version",', 'description: "Upgrade EF Harness to the latest or a specific version",'],
          ['description: "Uninstall OpenCode, keeping session data, configuration, and state",', 'description: "Uninstall EF Harness, keeping session data, configuration, and state",'],
          ['description: "Run OpenCode with a message",', 'description: "Run EF Harness with a message",'],
        ],
        requiredMarkers: ['description: "EF Harness command line interface",', 'description: "Run EF Harness with a message",'],
        forbiddenMarkers: ['description: "OpenCode command line interface",'],
      },
    ],
  },
  {
    id: "F13",
    name: "sidecar-probe-and-dev-launch",
    description:
      "Fixes the background-service startup timeout (docs/plans/FORK-SIDECAR-ROOT-CAUSE.md). A dev run whose profile is locked reuses the live service or starts its own isolated one, never a reuse without a registration file. Wildcard bind addresses are registered and probed as loopback. A startup timeout names the attempts, their stderr and the last probe. The dev desktop launches the CLI with the launching bun, and an isolated desktop keeps its global config in its own profile.",
    edits: [
      {
        file: "packages/client/src/service-probe.ts",
        steps: [
          [
            '  const result = await fetch(new URL("/api/info", info.url), { headers: headers(endpoint), signal })',
            '  const result = await fetch(new URL("/api/info", connectableURL(info.url)), { headers: headers(endpoint), signal })',
          ],
          ["    url: info.url,\n", "    url: connectableURL(info.url),\n"],
          ["/** Whether two registrations describe the same service instance. */", readTemplate("f13-connectable-url.ts.txt") + "/** Whether two registrations describe the same service instance. */"],
        ],
        requiredMarkers: ["connectableURL(info.url)", "export function connectableURL("],
        forbiddenMarkers: ['fetch(new URL("/api/info", info.url)'],
      },
      {
        file: "packages/client/src/service-probe.ts",
        steps: [
          [
            "/** Whether two registrations describe the same service instance. */",
            readTemplate("f13-probe-diagnostics.ts.txt") + "/** Whether two registrations describe the same service instance. */",
          ],
        ],
        requiredMarkers: ["export function timeoutError(", "export function describeProbe("],
        forbiddenMarkers: [],
      },
      {
        file: "packages/client/src/promise/service.ts",
        steps: [
          ["  let announced = false\n", '  let announced = false\n  let probe = "not checked yet"\n'],
          [
            "      const registration = await registered(options.file, timing.requestTimeout)\n",
            "      const registration = await registered(options.file, timing.requestTimeout)\n      probe = describeProbe(options.file ?? fallback(), registration)\n",
          ],
          [
            '        throw pool.failure() ?? new Error("Timed out waiting for the background service to start")',
            "        throw pool.failure() ?? timeoutError(pool.describe(), probe)",
          ],
          [
            'import { decide, fallback, headers, probeResult, same } from "../service-probe.js"',
            'import { decide, describeProbe, fallback, headers, probeResult, same, timeoutError } from "../service-probe.js"',
          ],
        ],
        requiredMarkers: ["probe = describeProbe(", "timeoutError(pool.describe(), probe)", "describeProbe, fallback, headers, probeResult, same, timeoutError"],
        forbiddenMarkers: ['pool.failure() ?? new Error("Timed out waiting', "function describeProbe("],
      },
      {
        file: "packages/client/src/effect/service.ts",
        steps: [
          [
            'import { decide, fallback, headers, probeResult, same } from "../service-probe.js"',
            'import { decide, describeProbe, fallback, headers, probeResult, same, timeoutError } from "../service-probe.js"',
          ],
          ["  let announced = false\n", '  let announced = false\n  let probe = "not checked yet"\n'],
          [
            "    const registration = yield* registered(options.file, timing.requestTimeout)\n",
            "    const registration = yield* registered(options.file, timing.requestTimeout)\n    probe = describeProbe(options.file ?? fallback(), registration)\n",
          ],
          [
            '    return yield* Effect.fail(pool.failure() ?? new Error("Timed out waiting for the background service to start"))',
            "    return yield* Effect.fail(pool.failure() ?? timeoutError(pool.describe(), probe))",
          ],
        ],
        requiredMarkers: ["probe = describeProbe(", "timeoutError(pool.describe(), probe)", "describeProbe, fallback, headers, probeResult, same, timeoutError"],
        forbiddenMarkers: ['pool.failure() ?? new Error("Timed out waiting'],
      },
      {
        file: "packages/client/src/service-contender.ts",
        steps: [
          [
            "  let failure: Error | undefined\n",
            "  let failure: Error | undefined\n  const attempts: ServiceContender[] = []\n  // The stderr of an attempt is kept once it is released, so a timeout still reports what an evicted attempt said.\n  const releasedStderr = new Map<ServiceContender, string>()\n",
          ],
          [
            "    add(contender: ServiceContender) {\n      contenders.add(contender)\n",
            "    add(contender: ServiceContender) {\n      attempts.push(contender)\n      contenders.add(contender)\n",
          ],
          ["          item.release()\n", "          releasedStderr.set(item, item.stderr())\n          item.release()\n"],
          ["    releaseAll() {", readTemplate("f13-describe-attempts.ts.txt") + "    releaseAll() {"],
          [
            "      contenders.forEach((contender) => contender.release())\n",
            "      contenders.forEach((contender) => {\n        releasedStderr.set(contender, contender.stderr())\n        contender.release()\n      })\n",
          ],
        ],
        requiredMarkers: [
          "const attempts: ServiceContender[] = []",
          "attempts.push(contender)",
          "    describe() {",
          "releasedStderr.set(item, item.stderr())",
          "split(/\\r?\\n/)",
        ],
        forbiddenMarkers: [],
      },
      {
        file: "packages/cli/src/services/service-registration.ts",
        steps: [
          [
            "    url: HttpServer.formatAddress(options.address),\n",
            '    // A wildcard bind is listened on, not a client address: the registration names loopback on the same port.\n    url: HttpServer.formatAddress(options.address).replace("://0.0.0.0", "://127.0.0.1").replace("://[::]", "://[::1]"),\n',
          ],
        ],
        requiredMarkers: ['.replace("://0.0.0.0", "://127.0.0.1")'],
        forbiddenMarkers: ["    url: HttpServer.formatAddress(options.address),\n"],
      },
      {
        file: "packages/cli/src/server-process.ts",
        steps: [
          [
            "function serviceURL(hostname: string, port: number) {\n",
            'function serviceURL(bindHost: string, port: number) {\n  // A wildcard bind is not a client address; the service answers on loopback on the same port.\n  const hostname = bindHost === "0.0.0.0" ? "127.0.0.1" : bindHost === "::" ? "::1" : bindHost\n',
          ],
        ],
        requiredMarkers: ['bindHost === "0.0.0.0"'],
        forbiddenMarkers: ["function serviceURL(hostname: string, port: number) {"],
      },
      {
        file: "packages/desktop/src/main/service/background-service.ts",
        steps: [
          [
            'const reuse = !app.isPackaged && process.env.OPENCODE_DESKTOP_REUSE_SERVER === "1"',
            "const reuse = reusableServer()",
            { all: true },
          ],
          ["function serviceFile(path: Path.Path, reuse: boolean) {", readTemplate("f13-reusable-server.ts.txt") + "function serviceFile(path: Path.Path, reuse: boolean) {"],
          ['  if (isolated) process.env.XDG_STATE_HOME = app.getPath("userData")\n', readTemplate("f13-isolated-env.ts.txt")],
        ],
        requiredMarkers: ["const reuse = reusableServer()", "function reusableServer()", 'process.env.XDG_CONFIG_HOME = app.getPath("userData")'],
        forbiddenMarkers: ['const reuse = !app.isPackaged && process.env.OPENCODE_DESKTOP_REUSE_SERVER === "1"'],
      },
      {
        file: "packages/desktop/src/main/service/desktop-cli.ts",
        steps: [['          "bun",\n          "run",', '          process.env.BUN_EXE || "bun",\n          "run",']],
        requiredMarkers: ['process.env.BUN_EXE || "bun"'],
        forbiddenMarkers: ['          "bun",\n          "run",'],
      },
      {
        file: "packages/desktop/src/main/service/cli-version.ts",
        steps: [
          [
            '    message === "Timed out waiting for the background service to start"',
            '    message.split("\\n")[0] === "Timed out waiting for the background service to start"',
          ],
        ],
        requiredMarkers: ['message.split("\\n")[0] === "Timed out waiting for the background service to start"'],
        forbiddenMarkers: ['    message === "Timed out waiting for the background service to start"'],
      },
      {
        file: "packages/desktop/src/main/service/cli-version.test.ts",
        steps: [
          [
            '    { version: undefined, message: "Timed out waiting for the background service to start", expected: true },',
            '    { version: undefined, message: "Timed out waiting for the background service to start", expected: true },\n    { version: undefined, message: "Timed out waiting for the background service to start\\nLast probe: no registration at file", expected: true },',
          ],
        ],
        requiredMarkers: ["Last probe: no registration at file"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/desktop/script/dev.ts",
        steps: [
          [
            '  process.env.OPENCODE_DESKTOP_ISOLATED_SERVER ??= "1"\n',
            '  process.env.OPENCODE_DESKTOP_ISOLATED_SERVER ??= "1"\n' + readTemplate("f13-dev-bun-plugin.ts.txt"),
          ],
          [
            '  if (hasLiveRegisteredService(isolatedServiceFile)) {\n    process.env.XDG_STATE_HOME = sourceDir\n    process.env.OPENCODE_DESKTOP_REUSE_SERVICE_FILE = isolatedServiceFile\n  }\n\n  process.env.OPENCODE_DESKTOP_USER_DATA = cloneDir\n  process.env.OPENCODE_DESKTOP_REUSE_SERVER = "1"\n  process.env.OPENCODE_DESKTOP_ISOLATED_SERVER = "0"\n',
            readTemplate("f13-locked-profile.ts.txt"),
          ],
          [
            '  console.log(`OpenCode Dev is already running; cloned UI state into ${cloneDir} and reusing live background server`)',
            '  console.log(`EF Harness Dev is already running; cloned UI state into ${cloneDir}; ${process.env.OPENCODE_DESKTOP_REUSE_SERVER === "1" ? "reusing its live background server" : "starting its own background server"}`)',
          ],
        ],
        requiredMarkers: ["process.env.BUN_EXE ??= process.execPath", "starting its own background server", "const callerReuse ="],
        forbiddenMarkers: ['  process.env.OPENCODE_DESKTOP_USER_DATA = cloneDir\n  process.env.OPENCODE_DESKTOP_REUSE_SERVER = "1"'],
      },
      {
        file: "packages/client/src/pty-handoff.ts",
        steps: [
          ['import { headers } from "./service-probe.js"', 'import { connectableURL, headers } from "./service-probe.js"'],
          [
            "  if (existing !== undefined && existing.expiresAt > Date.now() && same(existing.source, info)) return\n",
            "  if (existing !== undefined && existing.expiresAt > Date.now() && same(existing.source, info)) return\n  // A wildcard bind is not a client address; the handoff call goes to loopback on the same port.\n  const url = connectableURL(info.url)\n",
          ],
          [
            "    baseUrl: info.url,\n    headers: headers({\n      url: info.url,\n",
            "    baseUrl: url,\n    headers: headers({\n      url,\n",
          ],
        ],
        requiredMarkers: ["connectableURL, headers", "const url = connectableURL(info.url)", "baseUrl: url,"],
        forbiddenMarkers: ["    baseUrl: info.url,"],
      },
      {
        file: "packages/client/test/service-diagnostics.test.ts",
        create: () => readTemplate("f13-service-diagnostics.test.ts.txt"),
        requiredMarkers: ["contenderPool.describe keeps evicted stderr and normalizes CRLF lines"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/desktop/script/dev.ts",
        steps: [
          [
            '  const build = Bun.spawn(["bun", "run", "build"], {',
            '  const build = Bun.spawn([process.env.BUN_EXE || "bun", "run", "build"], {',
          ],
        ],
        requiredMarkers: ['Bun.spawn([process.env.BUN_EXE || "bun", "run", "build"]'],
        forbiddenMarkers: ['Bun.spawn(["bun", "run", "build"]'],
      },
      {
        file: "packages/desktop/script/dev-profile.ts",
        create: () => readTemplate("f13-dev-profile.ts.txt"),
        requiredMarkers: ["export function pickCloneDir", "export async function registeredServiceLive", "export function applyEnv"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/desktop/script/dev-profile.test.ts",
        create: () => readTemplate("f13-dev-profile.test.ts.txt"),
        requiredMarkers: ['describe("locked-profile service environment"', 'test("is live only when the pid runs and the server answers'],
        forbiddenMarkers: [],
      },
      {
        file: "packages/desktop/src/main/service/isolated-port.ts",
        create: () => readTemplate("f13-isolated-port.ts.txt"),
        requiredMarkers: ["export function isolatedServiceArgs", "export function isolatedServicePort"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/desktop/src/main/service/isolated-port.test.ts",
        create: () => readTemplate("f13-isolated-port.test.ts.txt"),
        requiredMarkers: ["never uses the retired fixed port 3084"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/desktop/src/main/lifecycle/environment-env.ts",
        create: () => readTemplate("f13-environment-env.ts.txt"),
        requiredMarkers: ["export function applicationEnvironmentPatch", "const DEV_RUN_KEYS = ["],
        forbiddenMarkers: [],
      },
      {
        file: "packages/desktop/src/main/lifecycle/environment-env.test.ts",
        create: () => readTemplate("f13-environment-env.test.ts.txt"),
        requiredMarkers: ["a dev run keeps its own XDG_STATE_HOME over the shell's"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/client/test/startup-timeout-parity.test.ts",
        create: () => readTemplate("f13-startup-timeout-parity.test.ts.txt"),
        requiredMarkers: ["startup timeout diagnostics match across clients", "describeProbe names each probe outcome"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/client/test/pty-handoff.test.ts",
        create: () => readTemplate("f13-pty-handoff.test.ts.txt"),
        requiredMarkers: ['describe("PtyHandoff.prepare"', "publishes the ticket for a wildcard owner"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/desktop/script/dev.ts",
        steps: [
          ['import { Option, Schema } from "effect"\n', ""],
          [
            'const RegisteredServicePid = Schema.fromJsonString(Schema.Struct({ pid: Schema.Number }))\n\nfunction hasLiveRegisteredService(serviceFile: string) {\n  if (!existsSync(serviceFile)) return false\n\n  try {\n    const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(RegisteredServicePid)(readFileSync(serviceFile, "utf8")))\n\n    return decoded ? isPidAlive(decoded.pid) : false\n  } catch {\n    return false\n  }\n}\n\n',
            "",
          ],
          [
            'import { prepareDevElectron } from "./dev-electron"',
            'import { prepareDevElectron } from "./dev-electron"\nimport { answersInfo, applyEnv, lockedServiceEnv, pickCloneDir, registeredServiceLive } from "./dev-profile"',
          ],
          ["  const cloneDir = join(tmpdir(), `opencode-desktop-dev-${slug}`)", "  const cloneDir = pickCloneDir(tmpdir(), slug, isProfileLocked)"],
          ["function cloneLockedDevProfile() {", "async function cloneLockedDevProfile() {"],
          ["  cloneLockedDevProfile()\n", "  await cloneLockedDevProfile()\n"],
        ],
        requiredMarkers: [
          "pickCloneDir(tmpdir(), slug, isProfileLocked)",
          "async function cloneLockedDevProfile() {",
          "  await cloneLockedDevProfile()",
          'from "./dev-profile"',
          "await registeredServiceLive(isolatedServiceFile, { isPidAlive, answers: answersInfo })",
          "applyEnv(lockedServiceEnv({ callerReuse, live, serviceFile: isolatedServiceFile, sourceDir }))",
        ],
        forbiddenMarkers: ["function hasLiveRegisteredService", "const RegisteredServicePid", 'import { Option, Schema } from "effect"'],
      },
      {
        file: "packages/desktop/src/main/lifecycle/environment.ts",
        steps: [
          [
            'import { APP_USER_MODEL_ID } from "../constants"',
            'import { APP_USER_MODEL_ID } from "../constants"\nimport { applicationEnvironmentPatch } from "./environment-env"',
          ],
          [
            '  yield* Effect.sync(() => {\n    if (!shellEnv?.XDG_STATE_HOME) delete process.env.XDG_STATE_HOME\n    Object.assign(process.env, {\n      ...shellEnv,\n      OPENCODE_EXPERIMENTAL_ICON_DISCOVERY: "true",\n      OPENCODE_EXPERIMENTAL_FILEWATCHER: "true",\n      OPENCODE_CLIENT: "desktop",\n    })\n  })',
            '  yield* Effect.sync(() => {\n    // EF: a dev or isolated run keeps its launcher values over the login shell (environment-env.ts).\n    const patch = applicationEnvironmentPatch(process.env, shellEnv ?? {})\n    for (const key of patch.unset) delete process.env[key]\n    Object.assign(process.env, patch.set)\n  })',
          ],
        ],
        requiredMarkers: [
          "applicationEnvironmentPatch(process.env, shellEnv ?? {})",
          'import { applicationEnvironmentPatch } from "./environment-env"',
        ],
        forbiddenMarkers: ["if (!shellEnv?.XDG_STATE_HOME) delete process.env.XDG_STATE_HOME"],
      },
      {
        file: "packages/desktop/src/main/service/background-service.ts",
        steps: [
          [
            'import { efMissingPluginDir, efRuntimeEnv } from "./ef-runtime-env"',
            'import { efMissingPluginDir, efRuntimeEnv } from "./ef-runtime-env"\nimport { isolatedServiceArgs } from "./isolated-port"',
          ],
          [
            '        ...(setup.isolated ? ["--hostname", "0.0.0.0", "--port", String(0x0c0c)] : []),',
            '        ...(setup.isolated ? isolatedServiceArgs(app.getPath("userData")) : []),',
          ],
          [
            '        process.env.XDG_STATE_HOME ?? path.join(app.getPath("home"), ".local", "state"),',
            '        process.env.XDG_STATE_HOME || path.join(app.getPath("home"), ".local", "state"),',
          ],
        ],
        requiredMarkers: [
          'isolatedServiceArgs(app.getPath("userData"))',
          'process.env.XDG_STATE_HOME || path.join(app.getPath("home")',
        ],
        forbiddenMarkers: ["String(0x0c0c)", "process.env.XDG_STATE_HOME ?? path.join(app.getPath"],
      },
    ],
  },
  {
    id: "F14",
    name: "sidebar-project-slot",
    description:
      "Adds the sidebar.project plugin slot to the home sidebar. It renders below each project row and receives { directory, projectId, title }; with no contribution it renders nothing. The built-in slot type is in packages/plugin/src/gui/builtin.ts, HomeProjectSlot in packages/app/src/home/projects/view.tsx wraps each row with the slot, and PluginSlot selects its contributions through slotContributions (render.tsx), which the tests check directly.",
    edits: [
      {
        file: "packages/app/src/runtime/plugin/render.tsx",
        steps: [
          [
            "export function PluginSlot<At extends keyof BuiltinSlotMap>(props: {\n",
            readTemplate("f14-slot-contributions.ts.txt") + "export function PluginSlot<At extends keyof BuiltinSlotMap>(props: {\n",
          ],
          [
            "  const items = createMemo(() =>\n    host\n      .items(BuiltinSlot)\n      .filter((item) => item.value.at === props.at)\n      .toSorted((a, b) => (a.value.order ?? 0) - (b.value.order ?? 0)),\n  )\n",
            "  const items = createMemo(() => slotContributions(host.items(BuiltinSlot), props.at))\n",
          ],
        ],
        requiredMarkers: ["export function slotContributions<", "slotContributions(host.items(BuiltinSlot), props.at)"],
        forbiddenMarkers: [".filter((item) => item.value.at === props.at)"],
      },
      {
        file: "packages/plugin/src/gui/builtin.ts",
        steps: [
          [
            "export interface BuiltinSlotMap extends SlotMap {\n",
            "/** The project row in the home sidebar, and the input its slot receives. */\n" +
              "export interface SidebarProjectSlotInput {\n" +
              "  /** The project's directory, its worktree. */\n" +
              "  readonly directory: string\n" +
              "  /** The project's id on its server, when the server reports one. */\n" +
              "  readonly projectId: string | undefined\n" +
              "  /** The project's display name, as the row shows it. */\n" +
              "  readonly title: string\n" +
              "}\n\n" +
              "export interface BuiltinSlotMap extends SlotMap {\n",
          ],
          [
            '  readonly "session.panel.new.list": NewTabSlotInput\n}',
            '  readonly "session.panel.new.list": NewTabSlotInput\n  /** In the home sidebar, below each project row. Receives the project that row shows. */\n  readonly "sidebar.project": SidebarProjectSlotInput\n}',
          ],
        ],
        requiredMarkers: ["export interface SidebarProjectSlotInput", '"sidebar.project": SidebarProjectSlotInput'],
        forbiddenMarkers: [],
      },
      {
        file: "packages/app/src/home/projects/view.tsx",
        steps: [
          [
            'import { ServerConnection } from "@/runtime/server/registry"\n',
            'import { PluginSlot } from "@/runtime/plugin/render"\nimport { ServerConnection } from "@/runtime/server/registry"\n',
          ],
          [
            "  return (\n    <HomeProjectRow\n      {...props}\n      project={project()}\n",
            "  return (\n    <>\n    <HomeProjectRow\n      {...props}\n      project={project()}\n",
          ],
          [
            "      unread={props.hasUnread(props.server, project())}\n    />\n  )\n}\n",
            '      unread={props.hasUnread(props.server, project())}\n    />\n    <PluginSlot\n      at="sidebar.project"\n      input={{ directory: project().worktree, projectId: project().id, title: displayName(project()) }}\n    />\n    </>\n  )\n}\n',
          ],
        ],
        requiredMarkers: ['at="sidebar.project"', 'import { PluginSlot } from "@/runtime/plugin/render"'],
        forbiddenMarkers: [],
      },
      {
        file: "packages/app/src/runtime/plugin/sidebar-project-slot.test.ts",
        create: () => readTemplate("f14-sidebar-project-slot.test.ts.txt"),
        requiredMarkers: ["sidebar.project slot selection", "keeps the sidebar.project contributions in ascending order"],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F15",
    name: "installed-cli-name",
    description:
      "The desktop's CLI install and the installer name the command `ef`, not `opencode`: the installer writes ef under .opencode/bin, its opencode2 alias runs ef, desktop-cli reports that path, and the English message names 'ef'. SOURCE_APP stays opencode because it names the upstream release asset. Other locales still name the old command (known gap).",
    edits: [
      {
        file: "install",
        steps: [
          ["set -euo pipefail\nAPP=opencode\n", "set -euo pipefail\nAPP=ef\n"],
          ["    ./install --binary /path/to/opencode\n", "    ./install --binary /path/to/ef\n"],
          ['exec "$(dirname "$0")/opencode" "$@"', 'exec "$(dirname "$0")/ef" "$@"'],
          ['"%~dp0opencode.exe" %*', '"%~dp0ef.exe" %*'],
          ["${NC}opencode ${MUTED}to", "${NC}ef ${MUTED}to"],
          ['echo -e "opencode      ${MUTED}# Run command${NC}"', 'echo -e "ef            ${MUTED}# Run command${NC}"'],
        ],
        requiredMarkers: [
          "set -euo pipefail\nAPP=ef\n",
          'exec "$(dirname "$0")/ef" "$@"',
          '"%~dp0ef.exe" %*',
          "${NC}ef ${MUTED}to",
          'echo -e "ef            ${MUTED}# Run command${NC}"',
        ],
        forbiddenMarkers: [
          "set -euo pipefail\nAPP=opencode\n",
          'exec "$(dirname "$0")/opencode" "$@"',
          "${NC}opencode ${MUTED}to",
          'echo -e "opencode      ${MUTED}# Run command${NC}"',
        ],
      },
      {
        file: "packages/desktop/src/main/service/desktop-cli.ts",
        steps: [
          [
            'import { DesktopCliState } from "./desktop-cli-state"\n',
            'import { DesktopCliState } from "./desktop-cli-state"\nimport { installedCliPath } from "./installed-cli-path"\n',
          ],
          ['      return path.join(home, ".opencode", "bin", "opencode")\n', "      return installedCliPath(home)\n"],
          ["    const path = yield* Path.Path\n\n    // A failed lookup", "    // A failed lookup"],
        ],
        requiredMarkers: ['import { installedCliPath } from "./installed-cli-path"', "return installedCliPath(home)"],
        forbiddenMarkers: ['path.join(home, ".opencode", "bin", "opencode")', "    const path = yield* Path.Path\n\n    // A failed lookup"],
      },
      {
        file: "packages/app/src/runtime/i18n/desktop-native.ts",
        steps: [["Restart your terminal to use the 'opencode' command.", "Restart your terminal to use the 'ef' command."]],
        requiredMarkers: ["Restart your terminal to use the 'ef' command."],
        forbiddenMarkers: ["Restart your terminal to use the 'opencode' command."],
      },
      {
        file: "packages/desktop/src/main/service/installed-cli-path.ts",
        create: () => readTemplate("f15-installed-cli-path.ts.txt"),
        requiredMarkers: ["export function installedCliPath(", '".opencode", "bin", "ef"'],
        forbiddenMarkers: [],
      },
      {
        file: "packages/desktop/src/main/service/installed-cli-path.test.ts",
        create: () => readTemplate("f15-installed-cli-path.test.ts.txt"),
        requiredMarkers: ["the desktop installs and reports the command as ef", "the installer names the installed binary ef"],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F16",
    name: "stale-registration-eviction",
    description:
      "A stale registration is evicted at once, and an ensure that fails or times out stops the attempts it started. A registration is stale when its owner pid is not running, or when a live owner's URL answers as another process (its pid differs from the registration); an owner whose answer is unreadable or slow is left to the ensure loop, so a service that is still starting is not evicted. The PTY handoff sidecar is left for the next service. The Promise and Effect clients share the rule in service-probe.ts and are covered by the new service-eviction.test.ts.",
    edits: [
      {
        file: "packages/client/src/service-probe.ts",
        steps: [
          ['import { homedir } from "node:os"', 'import { readFile, rm } from "node:fs/promises"\nimport { homedir } from "node:os"'],
          [
            "/** Whether two registrations describe the same service instance. */",
            `${readTemplate("f16-stale-registration.ts.txt")}/** Whether two registrations describe the same service instance. */`,
          ],
          [
            "  readonly service: LocalService | undefined\n  readonly timedOut: boolean\n}",
            "  readonly service: LocalService | undefined\n  readonly timedOut: boolean\n  // Set when the URL answers as another process: the registered pid is not the one serving it.\n  readonly foreign?: boolean\n}",
          ],
          [
            "  if (serverInfo.pid !== info.pid) return { service: undefined, timedOut: false }",
            "  if (serverInfo.pid !== info.pid) return { service: undefined, timedOut: false, foreign: true }",
          ],
        ],
        requiredMarkers: [
          'import { readFile, rm } from "node:fs/promises"',
          "export function staleRegistration(",
          "export async function evictStale(",
          "return registration.foreign === true",
          "readonly foreign?: boolean",
          "if (serverInfo.pid !== info.pid) return { service: undefined, timedOut: false, foreign: true }",
        ],
        forbiddenMarkers: [],
      },
      {
        file: "packages/client/src/promise/service.ts",
        steps: [
          [
            'import { decide, describeProbe, fallback, headers, probeResult, same, timeoutError } from "../service-probe.js"',
            'import { decide, describeProbe, fallback, headers, probeResult, same, timeoutError, evictStale, staleRegistration, type Registration } from "../service-probe.js"',
          ],
          [
            "      const registration = await registered(options.file, timing.requestTimeout)\n      probe = describeProbe(options.file ?? fallback(), registration)\n",
            "      let registration: Registration = await registered(options.file, timing.requestTimeout)\n      probe = describeProbe(options.file ?? fallback(), registration)\n      if (staleRegistration(registration) && registration.info !== undefined) {\n        // The owner is not running, or answers as another instance: evict its registration now, so the attempt below does\n        // not wait on it.\n        await evictStale(registration.info, options.file ?? fallback())\n        probe = `${probe}; evicted`\n        registration = { info: undefined, service: undefined, timedOut: false }\n      }\n",
          ],
          [
            "  } finally {\n    pool.releaseAll()\n  }\n}",
            "  } catch (error) {\n    // Attempts this call started are orphans once it gives up, so stop the ones still running.\n    await pool.stopRunning(timing)\n    throw error\n  } finally {\n    pool.releaseAll()\n  }\n}",
          ],
        ],
        requiredMarkers: [
          "let registration: Registration = await registered(",
          "await evictStale(registration.info, options.file ?? fallback())",
          "await pool.stopRunning(timing)",
        ],
        forbiddenMarkers: [],
      },
      {
        file: "packages/client/src/effect/service.ts",
        steps: [
          [
            'import { decide, describeProbe, fallback, headers, probeResult, same, timeoutError } from "../service-probe.js"',
            'import { decide, describeProbe, fallback, headers, probeResult, same, timeoutError, evictStale, staleRegistration, type Registration } from "../service-probe.js"',
          ],
          [
            "    const registration = yield* registered(options.file, timing.requestTimeout)\n    probe = describeProbe(options.file ?? fallback(), registration)\n    const info = registration.info\n",
            "    let registration: Registration = yield* registered(options.file, timing.requestTimeout)\n    probe = describeProbe(options.file ?? fallback(), registration)\n    if (staleRegistration(registration) && registration.info !== undefined) {\n      // The same rule as the Promise client: evict the registration now, so the attempt below does not wait on it.\n      const stale = registration.info\n      yield* Effect.tryPromise(() => evictStale(stale, options.file ?? fallback())).pipe(Effect.ignore)\n      probe = `${probe}; evicted`\n      registration = { info: undefined, service: undefined, timedOut: false }\n    }\n    const info = registration.info\n",
          ],
          [
            "  if (Option.isNone(found))\n    return yield* Effect.fail(pool.failure() ?? timeoutError(pool.describe(), probe))\n",
            "  if (Option.isNone(found)) {\n    // The message is built before the attempts stop, so it still reports them as running.\n    const failure = pool.failure() ?? timeoutError(pool.describe(), probe)\n    yield* Effect.promise(() => pool.stopRunning(timing))\n    return yield* Effect.fail(failure)\n  }\n",
          ],
          [
            "    Effect.ensuring(Effect.sync(() => pool.releaseAll())),\n  )",
            "    Effect.ensuring(Effect.sync(() => pool.releaseAll())),\n    // Attempts this call started are orphans once it fails, so stop the ones still running.\n    Effect.onError(() => Effect.promise(() => pool.stopRunning(timing))),\n  )",
          ],
        ],
        requiredMarkers: [
          "let registration: Registration = yield* registered(",
          "yield* Effect.tryPromise(() => evictStale(stale, options.file ?? fallback()))",
          "Effect.onError(() => Effect.promise(() => pool.stopRunning(timing)))",
          "const failure = pool.failure() ?? timeoutError(pool.describe(), probe)",
        ],
        forbiddenMarkers: [],
      },
      {
        file: "packages/client/src/service-contender.ts",
        steps: [
          [
            "    releaseAll() {",
            "    /**\n     * Stops the attempts still running once the call has given up, so none outlives it as an orphan. Each gets SIGTERM, then\n     * SIGKILL if it has not exited within the stop poll window.\n     */\n    async stopRunning(stopTiming: EnsureTiming) {\n      const running = attempts.filter((item) => !contenderFinished(item))\n      running.forEach((item) => item.child.kill(\"SIGTERM\"))\n      for (let attempt = 0; attempt < stopTiming.stopPollAttempts; attempt++) {\n        if (running.every((item) => contenderFinished(item))) return\n        await new Promise((resolve) => setTimeout(resolve, stopTiming.stopPollInterval))\n      }\n      running.filter((item) => !contenderFinished(item)).forEach((item) => item.child.kill(\"SIGKILL\"))\n    },\n    releaseAll() {",
          ],
        ],
        requiredMarkers: [
          "async stopRunning(stopTiming: EnsureTiming)",
          'running.filter((item) => !contenderFinished(item)).forEach((item) => item.child.kill("SIGKILL"))',
        ],
        forbiddenMarkers: [],
      },
      {
        file: "packages/client/test/service-eviction.test.ts",
        create: () => readTemplate("f16-service-eviction.test.ts.txt"),
        requiredMarkers: ['test("a registration whose owner is gone', 'test("stopRunning stops the attempts that are still running"'],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F17",
    name: "stale-test-repairs",
    description:
      "Repairs the tests the patches broke, without changing what they guard. The channel identity tests expect the EF app ids com.efharness.desktop* (F3), and the packaging test expects the EF exclude !resources/ef-cli* and the harnessd and ef-cli resource entries (F3, F4). The descendant teardown in service-contender-pool.test.ts treats ESRCH as already exited, since Windows reports it for a process that has gone. The two survivor tests in promise-service.test.ts and service.test.ts now expect a failed ensure to have stopped the survivor it started (F16).",
    edits: [
      {
        file: "packages/desktop/electron-builder.config.test.ts",
        steps: [
          ['{ channel: "dev", appId: "ai.opencode.desktop.dev", feed: "dev" }', '{ channel: "dev", appId: "com.efharness.desktop.dev", feed: "dev" }'],
          ['{ channel: "beta", appId: "ai.opencode.desktop.beta", feed: "beta" }', '{ channel: "beta", appId: "com.efharness.desktop.beta", feed: "beta" }'],
          ['{ channel: "prod", appId: "ai.opencode.desktop", feed: "latest" }', '{ channel: "prod", appId: "com.efharness.desktop", feed: "latest" }'],
          ['expect(config.files).toContain("!resources/opencode-cli*")', 'expect(config.files).toContain("!resources/ef-cli*")'],
          [
            '    { from: "resources/", to: "", filter: ["opencode-cli", "opencode-cli.exe", "opencode-cli.version"] },',
            '    { from: "resources/", to: "", filter: ["harnessd/**/*", "ef-renderer/**/*", "plugins/ef-harness/**/*", "THIRD_PARTY_LICENSES.md"] },\n    { from: "resources/", to: "", filter: ["ef-cli", "ef-cli.exe", "ef-cli.version"] },',
          ],
        ],
        requiredMarkers: ['appId: "com.efharness.desktop.dev"', 'toContain("!resources/ef-cli*")', '"ef-cli.version"] },'],
        forbiddenMarkers: [],
      },
      {
        file: "packages/client/test/service-contender-pool.test.ts",
        steps: [
          [
            '    if (descendant) process.kill(descendant, "SIGKILL")',
            '    // The descendant may exit before teardown: a process that is gone is already stopped (ESRCH on Windows).\n    if (descendant) {\n      try {\n        process.kill(descendant, "SIGKILL")\n      } catch (error) {\n        if ((error as { code?: string }).code !== "ESRCH") throw error\n      }\n    }',
          ],
        ],
        requiredMarkers: ['if ((error as { code?: string }).code !== "ESRCH") throw error'],
        forbiddenMarkers: [],
      },
      {
        file: "packages/client/test/promise-service.test.ts",
        steps: [
          [
            "  expect(() => process.kill(second, 0)).not.toThrow()\n",
            "  // A failed ensure stops the attempts it started (F16), so the survivor is gone once the call fails.\n  expect(() => process.kill(second, 0)).toThrow()\n",
          ],
        ],
        requiredMarkers: ["expect(() => process.kill(second, 0)).toThrow()"],
        forbiddenMarkers: ["expect(() => process.kill(second, 0)).not.toThrow()"],
      },
      {
        file: "packages/client/test/service.test.ts",
        steps: [
          [
            "  expect(() => process.kill(second, 0)).not.toThrow()\n",
            "  // A failed ensure stops the attempts it started (F16), so the survivor is gone once the call fails.\n  expect(() => process.kill(second, 0)).toThrow()\n",
          ],
        ],
        requiredMarkers: ["expect(() => process.kill(second, 0)).toThrow()"],
        forbiddenMarkers: ["expect(() => process.kill(second, 0)).not.toThrow()"],
      },
    ],
  },
  {
    id: "F18",
    name: "solid-test-jsx-mount",
    description:
      "Lets the app's DOM tests render JSX. The canonical test preload (packages/ui/test/solid-jsx.ts) sets autoImportJSX, because Bun's transform does not import the automatic JSX runtime by itself and any rendered component threw a ReferenceError on jsx_*. The new sidebar-project-slot-mount.test.tsx mounts the real PluginSlot, with only the host lookup replaced.",
    edits: [
      {
        file: "packages/ui/test/solid-jsx.ts",
        steps: [
          [
            'const transpiler = new Bun.Transpiler({\n  loader: "tsx",\n  trimUnusedImports: true,',
            '// autoImportJSX makes the transform import the automatic runtime (jsx and jsxs from solid-js/h/jsx-runtime). Without it\n// the output calls jsxs_* identifiers that nothing imports, so any component that renders throws.\nconst transpiler = new Bun.Transpiler({\n  loader: "tsx",\n  autoImportJSX: true,\n  trimUnusedImports: true,',
          ],
        ],
        requiredMarkers: ["autoImportJSX: true,"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/app/src/runtime/plugin/sidebar-project-slot-mount.test.tsx",
        create: () => readTemplate("f18-sidebar-project-slot-mount.test.tsx.txt"),
        requiredMarkers: ['mock.module("./host"', "sidebar.project slot mount: renders each registered contribution"],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F19",
    name: "model-default-refusal",
    description:
      "Model.default refuses a configured default model that is unknown or disabled, with ConfiguredModelUnavailableError, instead of falling back to the last session's model or the first available (free) model. A silent replacement would run a session on another provider's model. The fallback stays for a client with no configured model. Also updates model-free.test.ts: with free models disabled and a free default configured, the default is now refused rather than replaced by the paid model. The new error is typed through the session runner (SessionRunnerModel.select), the error switch in generate.ts (an unavailable service) and toSessionError (provider.no-route). The new core test covers the refusal, the enabled default, and the unchanged fallback.",
    edits: [
      {
        file: "packages/core/src/model.ts",
        steps: [
          [
            'import { Context, Effect, Layer, Stream } from "effect"',
            'import { Context, Effect, Layer, Schema, Stream } from "effect"',
          ],
          [
            'import { AISDKNative } from "./aisdk-native.js"\n',
            'import { AISDKNative } from "./aisdk-native.js"\n\n/**\n * The configured default model is unknown or disabled. It is refused rather than replaced: a silent fallback would run the\n * session on another provider\'s model. The fallback to the last session\'s model or a free model applies only when no model is configured.\n */\nexport class ConfiguredModelUnavailableError extends Schema.TaggedError<ConfiguredModelUnavailableError>()(\n  "Model.ConfiguredModelUnavailableError",\n  { providerID: Schema.String, modelID: Schema.String },\n) {\n  override get message() {\n    return "configured model " + this.providerID + "/" + this.modelID + " is unknown or disabled; refusing to run on another model. Enable it or change the configured model."\n  }\n}\n',
          ],
          [
            "  readonly default: () => Effect.Effect<Info | undefined>",
            "  readonly default: () => Effect.Effect<Info | undefined, ConfiguredModelUnavailableError>",
          ],
          [
            "        const configured = enabled(value.data.defaultModel)\n        if (configured) return configured\n",
            "        const configured = enabled(value.data.defaultModel)\n        if (configured) return configured\n        // A configured default that is unknown or disabled is refused, never replaced (F19).\n        if (value.data.defaultModel) {\n          return yield* new ConfiguredModelUnavailableError({\n            providerID: value.data.defaultModel.providerID,\n            modelID: value.data.defaultModel.modelID,\n          })\n        }\n",
          ],
        ],
        requiredMarkers: ["export class ConfiguredModelUnavailableError", "if (value.data.defaultModel) {"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/core/src/model-resolver.ts",
        steps: [
          [
            'import { Capabilities, Compatibility, ID, Info, Model, Ref, VariantID } from "./model.js"',
            'import { Capabilities, Compatibility, ConfiguredModelUnavailableError, ID, Info, Model, Ref, VariantID } from "./model.js"',
          ],
          [
            "  | UnsupportedCompactionError\n  | Integration.AuthorizationError\n",
            "  | UnsupportedCompactionError\n  | Integration.AuthorizationError\n  | ConfiguredModelUnavailableError\n",
          ],
          [
            "  readonly fallback: () => Effect.Effect<Info | undefined>",
            "  readonly fallback: () => Effect.Effect<Info | undefined, ConfiguredModelUnavailableError>",
          ],
        ],
        requiredMarkers: ["| ConfiguredModelUnavailableError", "readonly fallback: () => Effect.Effect<Info | undefined, ConfiguredModelUnavailableError>"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/core/test/model-free.test.ts",
        steps: [
          [
            "          expect((yield* models.default())?.id).toBe(disabled ? paid : free)",
            '          // A configured default that is disabled is refused, not replaced by the paid model (F19).\n          if (disabled) expect((yield* models.default().pipe(Effect.flip))._tag).toBe("Model.ConfiguredModelUnavailableError")\n          else expect((yield* models.default())?.id).toBe(free)',
          ],
        ],
        requiredMarkers: ['Model.ConfiguredModelUnavailableError"'],
        forbiddenMarkers: ["expect((yield* models.default())?.id).toBe(disabled ? paid : free)"],
      },
      {
        file: "packages/core/test/model-default-refusal.test.ts",
        create: () => readTemplate("f19-model-default-refusal.test.ts.txt"),
        requiredMarkers: ["refuses a configured default model that the catalog does not have", "keeps the fallback when no model is configured"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/core/src/generate.ts",
        steps: [
          [
            "    default:\n      return absurd<never>(error)",
            '    case "Model.ConfiguredModelUnavailableError":\n      return new UnavailableError({ message: error.message, service: error.providerID })\n    default:\n      return absurd<never>(error)',
          ],
        ],
        requiredMarkers: ['case "Model.ConfiguredModelUnavailableError":'],
        forbiddenMarkers: [],
      },
      {
        file: "packages/core/src/session/runner/model.ts",
        steps: [
          [
            'import { ModelResolver } from "../../model-resolver.js"',
            'import { ConfiguredModelUnavailableError } from "../../model.js"\nimport { ModelResolver } from "../../model-resolver.js"',
          ],
          [
            "    ModelNotSelectedError | ModelUnavailableError\n  >\n  /** Availability is sampled lazily",
            "    ModelNotSelectedError | ModelUnavailableError | ConfiguredModelUnavailableError\n  >\n  /** Availability is sampled lazily",
          ],
        ],
        requiredMarkers: [
          'import { ConfiguredModelUnavailableError } from "../../model.js"',
          "ModelUnavailableError | ConfiguredModelUnavailableError",
        ],
        forbiddenMarkers: [],
      },
      {
        file: "packages/core/src/session/to-session-error.ts",
        steps: [
          [
            'import { ModelResolver } from "../model-resolver.js"',
            'import { ConfiguredModelUnavailableError } from "../model.js"\nimport { ModelResolver } from "../model-resolver.js"',
          ],
          [
            '  if (cause instanceof Integration.AuthorizationError) return { type: "provider.auth", message: cause.message }',
            '  if (cause instanceof ConfiguredModelUnavailableError) return { type: "provider.no-route", message: cause.message }\n  if (cause instanceof Integration.AuthorizationError) return { type: "provider.auth", message: cause.message }',
          ],
        ],
        requiredMarkers: ["cause instanceof ConfiguredModelUnavailableError"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/core/test/model-free.test.ts",
        steps: [
          [
            "          expect((yield* models.default())?.providerID).toBe(other)",
            '          // A configured default that is disabled is refused, not replaced by another provider (F19).\n          expect((yield* models.default().pipe(Effect.flip))._tag).toBe("Model.ConfiguredModelUnavailableError")',
          ],
        ],
        requiredMarkers: ['expect((yield* models.default().pipe(Effect.flip))._tag).toBe("Model.ConfiguredModelUnavailableError")'],
        forbiddenMarkers: ["expect((yield* models.default())?.providerID).toBe(other)"],
      },
      {
        file: "packages/core/test/catalog.test.ts",
        steps: [
          [
            'it.effect("ignores a configured default on a disabled provider", () =>',
            'it.effect("refuses a configured default on a disabled provider", () =>',
          ],
          [
            "      expect(yield* models.default()).toMatchObject({\n        providerID: enabledProvider,\n        id: fallbackModel,\n      })",
            '      // A configured default on a disabled provider is refused, not replaced (F19). The fallback needs no configured default.\n      const refused = yield* models.default().pipe(Effect.flip)\n      expect(refused._tag).toBe("Model.ConfiguredModelUnavailableError")',
          ],
        ],
        requiredMarkers: ['it.effect("refuses a configured default on a disabled provider"', 'expect(refused._tag).toBe("Model.ConfiguredModelUnavailableError")'],
        forbiddenMarkers: ['it.effect("ignores a configured default on a disabled provider"'],
      },
      {
        file: "packages/server/src/handlers/model.ts",
        steps: [
          [
            'import { Model } from "@opencode/core/model"\n',
            'import { Model } from "@opencode/core/model"\nimport { ServiceUnavailableError } from "@opencode/protocol/errors"\n',
          ],
          [
            "          return yield* response(models.default())\n",
            "          // A configured default that is unknown or disabled is refused (F19). It carries the model.configured service code, which the ACP client maps to its message.\n          return yield* response(\n            models.default().pipe(\n              Effect.mapError((error) => new ServiceUnavailableError({ message: error.message, service: \"model.configured\" })),\n            ),\n          )\n",
          ],
        ],
        requiredMarkers: [
          'import { ServiceUnavailableError } from "@opencode/protocol/errors"',
          'Effect.mapError((error) => new ServiceUnavailableError({ message: error.message, service: "model.configured" }))',
        ],
        forbiddenMarkers: ["return yield* response(models.default())"],
      },
      {
        file: "packages/cli/src/acp/client.ts",
        steps: [
          [
            '  InvalidRequestError,\n  SessionNotFoundError,\n} from "@opencode/protocol/errors"',
            '  InvalidRequestError,\n  ServiceUnavailableError,\n  SessionNotFoundError,\n} from "@opencode/protocol/errors"',
          ],
          [
            "  return Effect.die(error)\n}",
            "  // Only the configured-model refusal (F19) carries its message to the client; other service failures stay generic.\n  if (error instanceof ServiceUnavailableError && error.service === \"model.configured\")\n    return Effect.fail(\n      new ACPError.ServiceFailureError({\n        safeMessage: error.message,\n        service: error.service,\n        errorName: \"ConfiguredModelUnavailable\",\n      }),\n    )\n  return Effect.die(error)\n}",
          ],
        ],
        requiredMarkers: [
          'if (error instanceof ServiceUnavailableError && error.service === "model.configured")',
          "  ServiceUnavailableError,\n  SessionNotFoundError,",
        ],
        forbiddenMarkers: ["if (error instanceof ServiceUnavailableError)"],
      },
    ],
  },
  {
    id: "F20",
    name: "park-first-updater",
    description:
      "An update that is downloaded waits while an EF build is active, and installs when none is. The gate is a pure decision (park-gate.ts) that platform.ts polls before the install handoff; it logs when an update is parked.",
    edits: [
      {
        file: "packages/gui-plugins/src/updater/park-gate.ts",
        create: () => readTemplate("f20-park-gate.ts.txt"),
        requiredMarkers: ["export function installDecision", "export function parkNotice"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/gui-plugins/src/updater/park-gate.test.ts",
        create: () => readTemplate("f20-park-gate.test.ts.txt"),
        requiredMarkers: ["installDecision", "parks while a build is active"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/gui-plugins/src/updater/platform.ts",
        steps: [
          [
            "    readonly onQuitPendingChanged?: () => void\n  },\n) {",
            "    readonly onQuitPendingChanged?: () => void\n    /** Builds running now. An update waits while this is above zero (F20). */\n    readonly activeBuilds?: () => Effect.Effect<number, unknown>\n  },\n) {",
          ],
          [
            'import type { Platform } from "./machine"\n',
            'import type { Platform } from "./machine"\nimport { installDecision } from "./park-gate"\n',
          ],
          [
            "const unpackTimeout = 120_000\n",
            "const unpackTimeout = 120_000\n\n// F20: how often a parked update rechecks whether a build is still active.\nconst PARK_RECHECK_MS = 15_000\n",
          ],
          [
            "  const installAndRestart = Effect.suspend(() => {\n",
            '  // F20: wait while a build is active, then install.\n  const parkWhileBuilding = Effect.gen(function* () {\n    if (!options.activeBuilds) return\n    while (installDecision({ activeBuilds: yield* options.activeBuilds() }) === "park") {\n      yield* Effect.logInfo("update parked while a build is active")\n      yield* Effect.sleep(PARK_RECHECK_MS)\n    }\n  })\n\n  const installNow = Effect.suspend(() => {\n',
          ],
          [
            "  return {\n    checkForUpdate: Effect.tryPromise({",
            "  const installAndRestart = parkWhileBuilding.pipe(Effect.andThen(installNow))\n\n  return {\n    checkForUpdate: Effect.tryPromise({",
          ],
        ],
        requiredMarkers: [
          "parkWhileBuilding",
          "const installAndRestart = parkWhileBuilding.pipe(Effect.andThen(installNow))",
        ],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F21",
    name: "park-first-activity-wiring",
    description:
      "Connects the park-first gate (F20) to the daemon: the daemon writes a build activity file, the updater reads it to park an install, and an update stays parked at quit while a build runs (electron-updater installs on quit only when autoInstallOnAppQuit is still true).",
    edits: [
      {
        file: "packages/gui-plugins/src/updater/build-activity.ts",
        create: () => readTemplate("f21-build-activity.ts.txt"),
        requiredMarkers: ["export function activeBuildCount", "export function activityFile"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/gui-plugins/src/updater/build-activity.test.ts",
        create: () => readTemplate("f21-build-activity.test.ts.txt"),
        requiredMarkers: ["counts running builds from a fresh file", "treats a stale file as none"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/gui-plugins/src/updater/platform.ts",
        steps: [
          [
            "    readonly activeBuilds?: () => Effect.Effect<number, unknown>\n  },\n) {",
            "    readonly activeBuilds?: () => Effect.Effect<number, unknown>\n    /** Builds running now, read synchronously for the quit handler (F21). */\n    readonly activeBuildsNow?: () => number\n  },\n) {",
          ],
          [
            "  updateClient.autoInstallOnAppQuit = options.installOnQuit\n",
            "  updateClient.autoInstallOnAppQuit = options.installOnQuit\n\n  // F21: an update stays parked at quit while a build runs. electron-updater installs on quit only while\n  // autoInstallOnAppQuit is true, so clearing it here keeps the downloaded update for the next quit.\n  app.on(\"before-quit\", () => {\n    if ((options.activeBuildsNow?.() ?? 0) > 0) {\n      updateClient.autoInstallOnAppQuit = false\n      runFork(Effect.logInfo(\"update parked at quit while a build is active\"))\n    }\n  })\n",
          ],
        ],
        requiredMarkers: ["activeBuildsNow", "before-quit"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/gui-plugins/src/updater/main.ts",
        steps: [
          [
            'import { make } from "./machine"\n',
            'import { make } from "./machine"\nimport { activeBuildCount, activityFile } from "./build-activity"\n',
          ],
          [
            "            onQuitPendingChanged: () => publishPreferences.changed(),\n",
            "            onQuitPendingChanged: () => publishPreferences.changed(),\n            activeBuildsNow: () => activeBuildCount(activityFile(process.env), Date.now()),\n            activeBuilds: () => Effect.sync(() => activeBuildCount(activityFile(process.env), Date.now())),\n",
          ],
        ],
        requiredMarkers: ["activeBuildCount(activityFile(process.env), Date.now())", "build-activity"],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F22",
    name: "windows-shell-gitbash-first",
    description:
      "On Windows, shell commands run under Git Bash (bash.exe) when it is installed, not PowerShell. PowerShell maps rm to Remove-Item, which rejects rm -rf, so a model's rm -rf ./dist failed. Git Bash runs the command as typed, and the permission rules (which match the command text) are unchanged. Without Git Bash the candidate order is unchanged for the shell, and a plain rm with a recursive flag is translated to Remove-Item -Recurse -Force at execution (after the permission check).",
    edits: [
      {
        file: "packages/core/src/shell/select.ts",
        steps: [
          [
            `      [
        findExecutable("pwsh", bin),
        findExecutable("powershell", bin),
        gitbash(options, bin),
        process.env.COMSPEC || "cmd.exe",
      ]`,
            `      [
        // F22: Git Bash first, so commands run as typed (rm -rf works); PowerShell only when Git Bash is absent.
        gitbash(options, bin),
        findExecutable("pwsh", bin),
        findExecutable("powershell", bin),
        process.env.COMSPEC || "cmd.exe",
      ]`,
          ],
          [
            "export function args(file: string, command: string) {\n",
            F22_PS_RM_SOURCE + "export function args(file: string, command: string) {\n",
          ],
          [
            '  if (ps(file)) return ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command]',
            '  if (ps(file)) return ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", psCommand(command)]',
          ],
          [
            "  const git = findExecutable(\"git\", bin)\n  if (!git) return\n  const file = path.join(git, \"..\", \"..\", \"bin\", \"bash.exe\")\n  if (stat(file)?.size) return file\n}",
            "  // F22: a git on PATH can be MSYS's own (/mingw64/bin/git), whose derived bash.exe does not exist; the standard install is tried too.\n  const git = findExecutable(\"git\", bin)\n  const file = git ? path.join(git, \"..\", \"..\", \"bin\", \"bash.exe\") : undefined\n  if (file && stat(file)?.size) return file\n  const installed = path.join(process.env.ProgramFiles || \"C:/Program Files\", \"Git\", \"bin\", \"bash.exe\")\n  if (stat(installed)?.size) return installed\n}",
          ],
        ],
        requiredMarkers: [
          "// F22: Git Bash first",
          "F22: a git on PATH can be MSYS's own",
          "        gitbash(options, bin),\n        findExecutable(\"pwsh\", bin),",
          "export function psCommand(command: string): string {",
          "-Command\", psCommand(command)]",
        ],
        forbiddenMarkers: ["        findExecutable(\"pwsh\", bin),\n        findExecutable(\"powershell\", bin),\n        gitbash(options, bin),"],
      },
    ],
  },
  {
    id: "F23",
    name: "registration-shape-guard",
    description:
      "The Promise client validates the registration file before it uses it. A file that is not JSON, or lacks a string url or a positive pid (the CLI's config record, a partial write), is not a registration: the ensure loop keeps polling and never throws. Before this, the registration's url reached connectableURL and crashed the desktop's startup with a TypeError. connectableURL and probeResult also guard a missing url.",
    edits: [
      {
        file: "packages/client/src/service-probe.ts",
        steps: [
          [
            '/** Whether two registrations describe the same service instance. */',
            readTemplate("f23-registration-info.ts.txt") + "/** Whether two registrations describe the same service instance. */",
          ],
          [
            "export function connectableURL(raw: string) {\n  if (!raw.includes(\"://0.0.0.0\") && !raw.includes(\"://[::]\")) return raw\n",
            "export function connectableURL(raw: string) {\n  // F23: a registration without a string url names no address; probeResult treats it as not registered.\n  if (typeof raw !== \"string\") return \"\"\n  if (!raw.includes(\"://0.0.0.0\") && !raw.includes(\"://[::]\")) return raw\n",
          ],
          [
            "export async function probeResult(info: Info, timeout = defaultEnsureTiming.requestTimeout) {\n",
            "export async function probeResult(info: Info, timeout = defaultEnsureTiming.requestTimeout) {\n  // F23: a registration whose url is not a string names no service yet.\n  if (typeof info.url !== \"string\") return { service: undefined, timedOut: false }\n",
          ],
          [
            "  let current: Info\n  try {\n    current = JSON.parse(text) as Info\n  } catch {\n    return\n  }\n  if (!same(current, info)) return\n",
            "  let parsed: unknown\n  try {\n    parsed = JSON.parse(text)\n  } catch {\n    return\n  }\n  // F23: a file that is not a registration names no service, so there is nothing to evict.\n  const current = registrationInfo(parsed)\n  if (current === undefined || !same(current, info)) return\n",
          ],
        ],
        requiredMarkers: [
          "export function registrationInfo(value: unknown): Info | undefined {",
          "// F23: a registration without a string url names no address",
          "// F23: a registration whose url is not a string names no service yet.",
          "const current = registrationInfo(parsed)",
        ],
        forbiddenMarkers: ["    current = JSON.parse(text) as Info\n"],
      },
      {
        file: "packages/client/src/promise/service.ts",
        steps: [
          [
            "evictStale, staleRegistration, type Registration } from \"../service-probe.js\"",
            "evictStale, staleRegistration, type Registration, registrationInfo } from \"../service-probe.js\"",
          ],
          [
            "    return JSON.parse(text) as Info\n",
            "    // F23: only a registration (a string url and a positive pid) is read as one; anything else is not registered yet.\n    return registrationInfo(JSON.parse(text))\n",
          ],
        ],
        requiredMarkers: [
          "return registrationInfo(JSON.parse(text))",
          "type Registration, registrationInfo } from \"../service-probe.js\"",
        ],
        forbiddenMarkers: ["    return JSON.parse(text) as Info\n"],
      },
      {
        file: "packages/client/test/service-registration-shape.test.ts",
        create: () => readTemplate("f23-registration-shape.test.ts.txt"),
        requiredMarkers: ["a registration file without a url is not registered, and discover does not throw"],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F24",
    name: "registration-rename-retry",
    description:
      "The CLI writes its registration file with a bounded rename that survives Windows EPERM. A rename that keeps failing while a reader holds the file retries 50 times 20 ms apart, then writes the file in place (a reader treats a partial file as not registered, F23). The temp file is removed on every path.",
    edits: [
      {
        file: "packages/cli/src/services/service-registration.ts",
        steps: [
          [
            "export const register = Effect.fnUntraced(function* (options: {\n",
            readTemplate("f24-place.ts.txt") + "export const register = Effect.fnUntraced(function* (options: {\n",
          ],
          [
            '  yield* fs\n    .writeFileString(temp, encoded, { mode: 0o600 })\n    .pipe(\n      // Windows rename can fail with EPERM while a contender or test polls the registration file.\n      Effect.andThen(\n        fs.rename(temp, options.file).pipe(Effect.retry({ times: 20, schedule: Schedule.spaced("10 millis") })),\n      ),\n    )\n',
            "  // F24: a bounded rename that survives Windows EPERM, then an in-place write (see place).\n  yield* place(temp, options.file, encoded)\n",
          ],
        ],
        requiredMarkers: ["export const place = Effect.fnUntraced(function* (temp: string, file: string, encoded: string) {", "  yield* place(temp, options.file, encoded)"],
        forbiddenMarkers: ["Effect.retry({ times: 20, schedule: Schedule.spaced(\"10 millis\") })"],
      },
      {
        file: "packages/cli/test/service-registration-place.test.ts",
        create: () => readTemplate("f24-registration-place.test.ts.txt"),
        requiredMarkers: ["a rename that keeps failing is retried 50 times, then the file is written in place"],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F25",
    name: "config-registration-separate-files",
    description:
      "The CLI's service config takes its own file name when its folder is also the registration folder. An isolated desktop profile points the state and config directories at one folder, and both files were service-local.json, so a config write (the password on first start) replaced the registration with a record that has no url. This is the content that crashed the desktop reader (F23). Non-isolated profiles keep their names.",
    edits: [
      {
        file: "packages/cli/src/services/service-config.ts",
        steps: [
          [
            "export function filename(channel = OPENCODE_CHANNEL) {\n",
            readTemplate("f25-config-file-name.ts.txt") + "export function filename(channel = OPENCODE_CHANNEL) {\n",
          ],
          [
            "  const file = path.join(global.state, name)\n",
            "  const file = path.join(global.state, name)\n  // F25: the config keeps its own file when it shares the registration folder (see configFileName).\n  const configName = configFileName(name, global.config, global.state)\n",
          ],
          ["    configFile: path.join(global.config, name),\n", "    configFile: path.join(global.config, configName),\n"],
        ],
        requiredMarkers: [
          "export function configFileName(name: string, config: string, state: string) {",
          "    configFile: path.join(global.config, configName),",
        ],
        forbiddenMarkers: ["    configFile: path.join(global.config, name),\n"],
      },
      {
        file: "packages/cli/test/service-config-collision.test.ts",
        create: () => readTemplate("f25-config-collision.test.ts.txt"),
        requiredMarkers: ["writing the config leaves a registration in the same folder untouched"],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F26",
    name: "dev-prebuilt-cli",
    description:
      "The dev run can start a prebuilt CLI binary. With OPENCODE_DESKTOP_PREBUILT_CLI=1 (set by bin/ef.mjs, which builds and caches resources/ef-cli-dev.exe per CLI source hash), script/dev.ts skips the source CLI and the pairing web UI build. The desktop then starts the binary instead of `bun run src/index.ts`, which spent about 40 s in bun startup before the service announced itself.",
    edits: [
      {
        file: "packages/desktop/script/dev.ts",
        steps: [
          [
            'async function prepareDevServer(source: ServerSource) {\n  if (process.env.OPENCODE_DESKTOP_REUSE_SERVER !== "1") return prepareServer(source)\n',
            'async function prepareDevServer(source: ServerSource) {\n  // F26: a prebuilt CLI (resources/ef-cli-dev.exe, see bin/ef.mjs) needs neither the source CLI nor the web UI build.\n  if (process.env.OPENCODE_DESKTOP_PREBUILT_CLI === "1") return\n  if (process.env.OPENCODE_DESKTOP_REUSE_SERVER !== "1") return prepareServer(source)\n',
          ],
        ],
        requiredMarkers: ['if (process.env.OPENCODE_DESKTOP_PREBUILT_CLI === "1") return'],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F27",
    name: "context-panel-top-slot",
    description:
      "Adds the session.panel.top plugin slot: a strip above a side panel's body, for the tab's owning plugin. Its input is { screen, session, plugin, tab }; plugin is the owner's id. The EF Harness plugin fills it for an EF session, at the top of OpenCode's Context tab (the built-in 'context' plugin's tab 'main'). With no contribution the slot renders nothing, so other tabs keep their layout. The slot type is in packages/plugin/src/gui/registries.ts, the render is in packages/app/src/runtime/plugin/panels.tsx (the single-tab content site).",
    edits: [
      {
        file: "packages/plugin/src/gui/registries.ts",
        steps: [
          [
            "  /** The actions at the end of the side region's tab strip. */\n  readonly \"session.panel.end\": {\n",
            "  /**\n   * Above a side panel's body, for the tab's owning plugin (F27). `plugin` is that plugin's id and `tab` is the tab.\n   * OpenCode's Context tab is the built-in that the EF Harness plugin fills, with its EF section for an EF session.\n   */\n" +
              '  readonly "session.panel.top": {\n    /** The owning session screen; always present. */\n    readonly screen: SessionScreen\n    /** The routed session. */\n    readonly session: MountedSession\n    /** The id of the plugin that owns the tab. */\n    readonly plugin: string\n    /** The tab whose body the slot sits above. */\n    readonly tab: PanelTab\n  }\n' +
              "  /** The actions at the end of the side region's tab strip. */\n  readonly \"session.panel.end\": {\n",
          ],
        ],
        requiredMarkers: ['readonly "session.panel.top": {'],
        forbiddenMarkers: [],
      },
      {
        file: "packages/app/src/runtime/plugin/panels.tsx",
        steps: [
          ['import { Contribution } from "./render"\n', 'import { Contribution, PluginSlot } from "./render"\n'],
          [
            "                      {() =>\n                        entry()!.provider.render(\n                          panelInput(() => props.view, props.screen, {\n                            get tab() {\n                              return entry()!.tab\n                            },\n                          }),\n                        )\n                      }\n",
            "                      {() => (\n                        <>\n" +
              '                          <PluginSlot\n                            at="session.panel.top"\n                            input={panelInput(() => props.view, props.screen, {\n                              get tab() {\n                                return entry()!.tab\n                              },\n                              plugin,\n                            })}\n                          />\n' +
              "                          {entry()!.provider.render(\n                            panelInput(() => props.view, props.screen, {\n                              get tab() {\n                                return entry()!.tab\n                              },\n                            }),\n                          )}\n" +
              "                        </>\n                      )}\n",
          ],
        ],
        requiredMarkers: ['at="session.panel.top"', 'import { Contribution, PluginSlot } from "./render"'],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F28",
    name: "dev-open-folder",
    description:
      "`ef <dir>` in the sibling dev build: the folder arrives in OPENCODE_DESKTOP_OPEN_FOLDER (set by scripts/bin/ef.mjs) and script/dev.ts passes it to Electron as ELECTRON_CLI_ARGS, the --project argument the packaged app receives. The folder is never an argument of `electron-vite dev`, where it would become the project root and the dev run would fail with 'An entry point is required'. The helper and its test are new files in packages/desktop/script.",
    edits: [
      {
        file: "packages/desktop/script/dev-open-folder.ts",
        create: () => readTemplate("f28-dev-open-folder.ts.txt"),
        requiredMarkers: ["export const OPEN_FOLDER_ENV = \"OPENCODE_DESKTOP_OPEN_FOLDER\"", "export function electronArgsForFolder"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/desktop/script/dev-open-folder.test.ts",
        create: () => readTemplate("f28-dev-open-folder.test.ts.txt"),
        requiredMarkers: ['test("hands the folder to Electron as the --project argument the packaged app receives"'],
        forbiddenMarkers: [],
      },
      {
        file: "packages/desktop/script/dev.ts",
        steps: [
          [
            'import { downloadCliToResources, windowsify } from "./utils"',
            'import { downloadCliToResources, windowsify } from "./utils"\nimport { electronArgsForFolder } from "./dev-open-folder"',
          ],
          [
            "async function startDesktop(args: string[]) {\n",
            "async function startDesktop(args: string[]) {\n" +
              "  // F28: `ef <dir>` hands its folder over in OPENCODE_DESKTOP_OPEN_FOLDER. electron-vite reads a positional argument as\n" +
              "  // the project root, so the folder reaches Electron through ELECTRON_CLI_ARGS (electron-vite appends it to argv).\n" +
              "  const openFolder = electronArgsForFolder(process.env)\n" +
              "  if (openFolder) process.env.ELECTRON_CLI_ARGS = openFolder\n",
          ],
        ],
        requiredMarkers: ["electronArgsForFolder(process.env)", 'import { electronArgsForFolder } from "./dev-open-folder"'],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F29",
    name: "open-project-focus-existing-tab",
    description:
      "`ef <dir>` while the app runs sends an open-project deep link. The link used to open a new draft tab every time, which left one more empty 'EF Harness project' tab per run. It now shows the folder's existing draft, else its newest session tab, and opens a draft only for a folder that has no tab (a new-session link, which carries a prompt, still always opens a draft). The lookup is a pure helper with its own test, new files next to the deep-link code.",
    edits: [
      {
        file: "packages/app/src/shell/deep-links/open-project-target.ts",
        create: () => readTemplate("f29-open-project-target.ts.txt"),
        requiredMarkers: ["export function findProjectTab", "export function normalizeDirectory"],
        forbiddenMarkers: [],
      },
      {
        file: "packages/app/src/shell/deep-links/open-project-target.test.ts",
        create: () => readTemplate("f29-open-project-target.test.ts.txt"),
        requiredMarkers: ['test("finds the existing draft of the folder instead of a second one"'],
        forbiddenMarkers: [],
      },
      {
        file: "packages/app/src/shell/deep-links/deep-links.tsx",
        steps: [
          [
            'import { useTabs } from "@/shell/tabs/tabs"',
            'import { tabKey, useTabs } from "@/shell/tabs/tabs"',
          ],
          [
            'import { promptPreview } from "./prompt-preview"',
            'import { findProjectTab } from "./open-project-target"\nimport { promptPreview } from "./prompt-preview"',
          ],
          [
            "    const prompt = link.type === \"new-session\" ? link.prompt : undefined\n\n    await tabs.newDraft({ server: own, directory: project.worktree }, prompt)",
            "    const prompt = link.type === \"new-session\" ? link.prompt : undefined\n\n" +
              "    // F29: an open-project link for a folder that already has a tab shows that tab, not one more draft.\n" +
              "    if (link.type === \"open-project\") {\n" +
              "      const existing = findProjectTab(tabs.store, own, project.worktree, (tab) => tabs.info[tabKey(tab)]?.directory)\n\n" +
              "      if (existing) return tabs.select(existing)\n" +
              "    }\n\n" +
              "    await tabs.newDraft({ server: own, directory: project.worktree }, prompt)",
          ],
        ],
        requiredMarkers: ["findProjectTab(tabs.store, own, project.worktree", 'import { tabKey, useTabs } from "@/shell/tabs/tabs"'],
        forbiddenMarkers: [],
      },
    ],
  },
  {
    id: "F30",
    name: "form-created-without-location",
    description:
      "A plugin that creates a form while answering an earlier one publishes form.created with no Location, and the client dropped every such event: the card existed on the server and appeared only after a reload. Forms are filed by Session, so the event is now taken without a Location, as form.replied already is. Only a Location-owned (global) form still needs one.",
    edits: [
      {
        file: "packages/client/src/solid/data.ts",
        steps: [
          [
            '      case "form.cancelled":\n        removeForm(event.data.sessionID, event.data.id, event.location)\n        return\n    }\n',
            '      case "form.cancelled":\n        removeForm(event.data.sessionID, event.data.id, event.location)\n        return\n      case "form.created": {\n' +
              '        // A card a plugin creates outside a Location\'s context (while answering an earlier card) is published without\n' +
              "        // one. A Session's cards are filed by Session, so only a Location-owned (\"global\") card needs it.\n" +
              "        const form = event.data.form\n" +
              '        if (form.sessionID === "global" && !event.location) return\n' +
              "        if (store.session.form[form.sessionID]?.some((item) => item.id === form.id)) return\n" +
              '        setStore("session", "form", form.sessionID, [\n' +
              "          ...(store.session.form[form.sessionID] ?? []),\n" +
              '          form.sessionID === "global" ? { ...form, location: event.location } : form,\n' +
              "        ])\n        return\n      }\n    }\n",
          ],
          [
            '      case "form.created":\n        if (store.session.form[event.data.form.sessionID]?.some((form) => form.id === event.data.form.id)) break\n' +
              '        setStore("session", "form", event.data.form.sessionID, [\n          ...(store.session.form[event.data.form.sessionID] ?? []),\n' +
              '          event.data.form.sessionID === "global" ? { ...event.data.form, location } : event.data.form,\n        ])\n        break\n',
            "",
          ],
        ],
        requiredMarkers: ['if (form.sessionID === "global" && !event.location) return'],
        forbiddenMarkers: ['event.data.form.sessionID === "global" ? { ...event.data.form, location }'],
      },
    ],
  },
]

/** Validates the kit definitions themselves (ids F1..FN contiguous and unique; every edit well formed). */
export function selfCheckPatchKit() {
  const issues = []
  const count = FORK_PATCHES.length
  const seen = new Set()
  for (const patch of FORK_PATCHES) {
    if (!/^F[1-9][0-9]*$/.test(patch.id)) issues.push(`Patch id ${JSON.stringify(patch.id)} is not of the form F<n>`)
    if (seen.has(patch.id)) issues.push(`Duplicate patch ${patch.id}`)
    seen.add(patch.id)
    if (!Array.isArray(patch.edits) || patch.edits.length === 0) {
      issues.push(`Patch ${patch.id} has no edits`)
      continue
    }
    for (const edit of patch.edits) {
      if (!edit.file || edit.file.startsWith("/") || edit.file.includes("..")) {
        issues.push(`Patch ${patch.id} has an invalid file path ${JSON.stringify(edit.file)}`)
      }
      if (typeof edit.create !== "function" && !Array.isArray(edit.steps)) {
        issues.push(`Patch ${patch.id} edit ${edit.file} has neither steps nor create()`)
      }
      if (!Array.isArray(edit.requiredMarkers) || edit.requiredMarkers.length === 0) {
        issues.push(`Patch ${patch.id} edit ${edit.file} has no requiredMarkers`)
      }
      if (!Array.isArray(edit.forbiddenMarkers)) issues.push(`Patch ${patch.id} edit ${edit.file} has no forbiddenMarkers array`)
    }
  }
  for (let index = 1; index <= count; index += 1) {
    if (!seen.has(`F${index}`)) issues.push(`Missing patch F${index}: ids must be contiguous F1..F${count}`)
  }
  return { ok: issues.length === 0, issues, count }
}
