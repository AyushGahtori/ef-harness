// EF Harness: runtime locations for the CLI sidecar. The packaged app ships harnessd/, ef-renderer/ and
// plugins/ef-harness/ under process.resourcesPath (electron-builder.config.ts extraResources). In a dev run they are
// read from packages/desktop/resources, where they exist only after the fusion staging step. An explicit environment
// value always wins: scripts/dev.ts sets EF_HARNESS_PLUGIN_DIR to the EF repo's built plugin.
import fs from "node:fs"
import path from "node:path"
import { app } from "electron"

export function efResourcesRoot(): string {
  return app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), "resources")
}

/**
 * A plugin directory is usable only when it is built: the package manifest and the server entry the CLI loads must both
 * exist. A checkout that exists but is not built would otherwise be seeded into the config and fail on every start.
 */
export function isBuiltEfPluginDir(dir: string | undefined): dir is string {
  if (!dir) return false

  return fs.existsSync(path.join(dir, "package.json")) && fs.existsSync(path.join(dir, "dist", "server", "index.js"))
}

/** The candidates in order: an explicit value, the sibling EF Harness repo for a dev run, then the bundled copy. */
function candidatePluginDirs(root: string): string[] {
  const explicit = nonEmpty(process.env.EF_HARNESS_PLUGIN_DIR)

  if (explicit !== undefined) return [explicit]

  const bundled = path.join(root, "plugins", "ef-harness")

  if (app.isPackaged) return [bundled]

  return [path.join(app.getAppPath(), "..", "..", "..", "ef-harness", "apps", "opencode-plugin"), bundled]
}

export function efRuntimeEnv(root: string = efResourcesRoot()) {
  const node = process.platform === "win32" ? "node.exe" : "node"
  const bundledNode = path.join(root, "harnessd", node)

  // Empty when no built plugin exists: the CLI then seeds no plugin and the service starts without EF.
  const plugin = candidatePluginDirs(root).find(isBuiltEfPluginDir)

  return {
    // A dev run has no bundled Node runtime, so the plugin falls back to `node` on PATH.
    EF_HARNESS_NODE: nonEmpty(process.env.EF_HARNESS_NODE) ?? (fs.existsSync(bundledNode) ? bundledNode : "node"),
    EF_HARNESS_RENDERER_DIR: path.join(root, "ef-renderer"),
    EF_HARNESS_PLUGIN_DIR: plugin ?? "",
    // The installed app loads its own plugin even when the settings file names another copy (see ef-defaults.ts).
    // Empty in a run from source, which loads whatever the settings file names.
    EF_HARNESS_BUNDLED_PLUGIN_DIR: app.isPackaged ? (plugin ?? "") : "",
    // The installed app runs its own service even when the open project is the EF Harness source folder.
    EF_HARNESS_DAEMON_ENTRY: app.isPackaged
      ? path.join(root, "harnessd", "app", "harnessd-main.js")
      : (process.env.EF_HARNESS_DAEMON_ENTRY ?? ""),
  }
}

/** The first candidate plugin directory when none is built (the path the log names), otherwise undefined. */
export function efMissingPluginDir(root: string = efResourcesRoot()): string | undefined {
  const dirs = candidatePluginDirs(root)

  if (dirs.some(isBuiltEfPluginDir)) return undefined

  return dirs[0]
}

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0 ? value : undefined
}
