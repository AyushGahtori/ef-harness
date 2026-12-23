import { expect, test } from "bun:test"
import { readdirSync } from "node:fs"
import path from "node:path"
import { brand } from "@opencode/brand"

const source = path.join(import.meta.dir, "../src")
const prompts = [
  "session/runner/prompt",
  "plugin/system-prompt",
  "plugin/command",
  "plugin/skill",
].flatMap((dir) =>
  readdirSync(path.join(source, dir))
    .filter((name) => /\.(txt|md)$/.test(name) && name !== "opencode-api.md")
    .map((name) => path.join(source, dir, name)),
)

test("no instruction given to the AI calls the app OpenCode", async () => {
  expect(prompts.length).toBeGreaterThan(5)
  for (const file of prompts) {
    // The old settings file names and the tool-guidance placeholder are identifiers, not the product's name.
    const prose = (await Bun.file(file).text()).replace(/\.?opencode\.jsonc?|\.opencode\b|OPENCODE_[A-Z_]+/g, "")
    expect([path.basename(file), prose.match(/open\s?code/i)?.[0]]).toEqual([path.basename(file), undefined])
  }
})

test("every main instruction says which app it runs in", async () => {
  for (const name of ["session/runner/prompt/system.txt", "plugin/system-prompt/gpt.txt"]) {
    expect((await Bun.file(path.join(source, name)).text()).split("\n")[0]).toContain(brand.name)
  }
})
