import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { bundledPluginTarget } from "../src/config/ef-defaults"

// The installed app loads its own EF Harness plugin, whatever copy the settings file names.

const root = await mkdtemp(path.join(tmpdir(), "ef-bundled-"))
const bundled = path.join(root, "app", "resources", "plugins", "ef-harness")
const checkout = path.join(root, "source", "apps", "opencode-plugin")
const other = path.join(root, "someone-elses-plugin")

for (const [folder, name] of [
  [checkout, "@ef-harness/opencode-plugin"],
  [other, "a-different-plugin"],
] as const) {
  await mkdir(folder, { recursive: true })
  await writeFile(path.join(folder, "package.json"), JSON.stringify({ name }))
}

process.on("exit", () => void rm(root, { recursive: true, force: true }))

const installed = { EF_HARNESS_BUNDLED_PLUGIN_DIR: bundled }

describe("bundledPluginTarget", () => {
  test("loads the app's copy in place of a source checkout", () => {
    expect(bundledPluginTarget(checkout, installed)).toBe(bundled)
  })

  test("loads the app's copy in place of an install that is gone", () => {
    expect(bundledPluginTarget(path.join(root, "old", "resources", "plugins", "ef-harness"), installed)).toBe(bundled)
  })

  test("leaves other plugins and package names alone", () => {
    expect(bundledPluginTarget(other, installed)).toBe(other)
    expect(bundledPluginTarget("some-npm-package", installed)).toBe("some-npm-package")
    expect(bundledPluginTarget(path.join(root, "missing"), installed)).toBe(path.join(root, "missing"))
  })

  test("changes nothing in a run from source", () => {
    expect(bundledPluginTarget(checkout, {})).toBe(checkout)
  })
})
