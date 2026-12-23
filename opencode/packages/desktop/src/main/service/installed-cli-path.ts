import path from "node:path"

// EF: the desktop's CLI install writes the command `ef`, not `opencode`. The installer (install) installs the same name
// under the same directory, and the English message names it (packages/app/src/runtime/i18n/desktop-native.ts). This
// module has no Electron import, so the test can check the path the desktop reports.

/** The file the desktop's CLI install writes: `ef` in the user's `.opencode/bin` directory. */
export function installedCliPath(home: string): string {
  return path.join(home, ".opencode", "bin", "ef")
}
