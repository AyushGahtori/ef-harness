// EF Harness: seeds the default global config on first run, and only when there is EF content to seed (the plugin is built).
// The file is created only when the global config directory has no settings file under the old or the new name, and it is
// created exclusively ("wx"), so a user's own config is never overwritten. With no built plugin nothing is written, so a
// $schema-only file never hides the config defaults.
import fs from "node:fs"
import path from "node:path"

export type SeedStatus = "created" | "exists" | "skipped" | "failed"

function isBuiltPluginDir(pluginDir: string | undefined): pluginDir is string {
  if (!pluginDir) return false
  return fs.existsSync(path.join(pluginDir, "package.json")) && fs.existsSync(path.join(pluginDir, "dist", "server", "index.js"))
}

// The settings file is shared with a run from source and outlives a reinstall, so it can name another copy of the EF
// plugin. The installed app names its own copy in EF_HARNESS_BUNDLED_PLUGIN_DIR and loads that one instead, so an app
// update updates the plugin too. The settings file itself is left as it is.
export function bundledPluginTarget(target: string, env: NodeJS.ProcessEnv = process.env): string {
  const bundled = env.EF_HARNESS_BUNDLED_PLUGIN_DIR
  if (!bundled || !path.isAbsolute(target)) return target
  const manifest = path.join(target, "package.json")
  // A copy that no longer exists is known only by its folder name: an install elsewhere, or a moved checkout.
  if (!fs.existsSync(manifest)) return /[\\/](plugins[\\/]ef-harness|apps[\\/]opencode-plugin)[\\/]?$/.test(target) ? bundled : target
  return fs.readFileSync(manifest, "utf8").includes('"@ef-harness/opencode-plugin"') ? bundled : target
}

export function seedDefaultGlobalConfig(configDir: string, env: NodeJS.ProcessEnv = process.env): SeedStatus {
  const pluginDir = env.EF_HARNESS_PLUGIN_DIR
  // An unbuilt or missing plugin has nothing to seed: no file is written, and the service starts without EF.
  if (!isBuiltPluginDir(pluginDir)) return "skipped"
  const existing = ["opencode.json", "opencode.jsonc", "ef-harness.json", "ef-harness.jsonc"]
  if (existing.some((name) => fs.existsSync(path.join(configDir, name)))) {
    return "exists"
  }
  const config: Record<string, unknown> = {
    $schema: "https://opencode.ai/config.json",
  }
  config.default_agent = "ef-company"
  config.plugin = [pluginDir]
  try {
    fs.mkdirSync(configDir, { recursive: true })
    fs.writeFileSync(path.join(configDir, "ef-harness.json"), JSON.stringify(config, null, 2) + "\n", { flag: "wx" })
    return "created"
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return "exists"
    return "failed"
  }
}
