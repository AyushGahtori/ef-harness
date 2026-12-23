// EF: the folder `ef <dir>` opens in the dev run (script/dev.ts). The launcher (scripts/bin/ef.mjs) sends it in
// OPENCODE_DESKTOP_OPEN_FOLDER. electron-vite reads a positional argument as its project root, so the folder cannot be
// an argument of `electron-vite dev`. It reaches Electron through ELECTRON_CLI_ARGS, which electron-vite appends to
// Electron's argv: the same `--project <dir>` the packaged app receives (src/main/system-tray.ts parseLaunchArgs).
export const OPEN_FOLDER_ENV = "OPENCODE_DESKTOP_OPEN_FOLDER"

/** The ELECTRON_CLI_ARGS value for the folder in OPENCODE_DESKTOP_OPEN_FOLDER, or undefined when no folder is set. */
export function electronArgsForFolder(env: Record<string, string | undefined>): string | undefined {
  const folder = env[OPEN_FOLDER_ENV]
  if (folder === undefined || folder.trim() === "") return undefined
  return JSON.stringify(["--project", folder])
}
