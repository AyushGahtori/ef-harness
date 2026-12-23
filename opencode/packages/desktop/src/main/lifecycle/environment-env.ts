// EF: the environment the desktop main process applies from the login shell, as a pure function so it can be tested
// without Electron. A dev or isolated run sets its own XDG roots, BUN_EXE and reuse flags (script/dev.ts and the
// background service). Those values must survive the login-shell merge, and the shell must not delete them.
// A test-root run sets its XDG roots and database in configureApplication, which runs before the login-shell merge.
const DEV_RUN_KEYS = [
  "OPENCODE_DESKTOP_USER_DATA",
  "OPENCODE_DESKTOP_REUSE_SERVER",
  "OPENCODE_DESKTOP_ISOLATED_SERVER",
  "OPENCODE_DESKTOP_TEST_ROOT",
  "OPENCODE_TEST_ONBOARDING",
]

// Launcher values the dev run and the test root set before this merge. Each keeps its launcher value over the shell's.
const LAUNCHER_KEYS = [
  "XDG_STATE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "BUN_EXE",
  "OPENCODE_DB",
  "OPENCODE_DESKTOP_REUSE_SERVER",
  "OPENCODE_DESKTOP_REUSE_SERVICE_FILE",
  "OPENCODE_DESKTOP_ISOLATED_SERVER",
  "OPENCODE_DESKTOP_USER_DATA",
  "OPENCODE_DESKTOP_TEST_ROOT",
  "OPENCODE_TEST_ONBOARDING",
  "OPENCODE_CHANNEL",
  "OPENCODE_DISABLE_CHANNEL_DB",
  "OPENCODE_DESKTOP_SERVER_CHANNEL",
  "OPENCODE_DESKTOP_CLI_DEV",
  "OPENCODE_DESKTOP_REMOTE_DEBUGGING_PORT",
  "OPENCODE_DESKTOP_WSL_CLI_BUILD",
  "OPENCODE_DESKTOP_WSL_CLI_OUTPUT",
  "OPENCODE_VERSION",
  "EF_HARNESS_PLUGIN_DIR",
  "EF_HARNESS_PROFILE",
  "EF_HARNESS_PIPE",
]

export interface ApplicationEnvironmentPatch {
  readonly set: Record<string, string>
  readonly unset: readonly string[]
}

/**
 * The patch the main process applies. A packaged run drops an inherited XDG_STATE_HOME that the login shell does
 * not define, as before. A dev or isolated run keeps every launcher value over the shell's, and deletes nothing.
 */
export function applicationEnvironmentPatch(
  current: Readonly<Record<string, string | undefined>>,
  shellEnv: Readonly<Record<string, string>>,
): ApplicationEnvironmentPatch {
  const devRun = DEV_RUN_KEYS.some((key) => current[key] !== undefined)
  const set: Record<string, string> = {
    ...shellEnv,
    OPENCODE_EXPERIMENTAL_ICON_DISCOVERY: "true",
    OPENCODE_EXPERIMENTAL_FILEWATCHER: "true",
    OPENCODE_CLIENT: "desktop",
  }
  const unset: string[] = []
  if (devRun) {
    for (const key of LAUNCHER_KEYS) {
      const value = current[key]
      if (value !== undefined) set[key] = value
    }
  } else if (!shellEnv.XDG_STATE_HOME) {
    unset.push("XDG_STATE_HOME")
  }
  return { set, unset }
}
