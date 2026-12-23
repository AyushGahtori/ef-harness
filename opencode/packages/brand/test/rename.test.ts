import { describe, expect, test } from "bun:test"
import { readdirSync } from "node:fs"
import path from "node:path"
import { KEEP, renameDictionary, REWRITE } from "../src/rename.ts"

const packages = path.resolve(import.meta.dir, "../..")
const roots = [
  "app/src/runtime/i18n",
  "ui/src/i18n",
  ...readdirSync(path.join(packages, "gui-plugins/src"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `gui-plugins/src/${entry.name}/i18n`),
]

/** Every language file of the app: its folder, locale and messages. */
async function catalogs() {
  const found: { root: string; locale: string; messages: Record<string, unknown> }[] = []
  for (const root of roots) {
    const dir = path.join(packages, root)
    const names = (() => {
      try {
        return readdirSync(dir)
      } catch {
        return []
      }
    })()
    for (const name of names) {
      if (!/^[a-z]{2,3}\.ts$/.test(name)) continue
      const module = await import(path.join(dir, name))
      found.push({ root, locale: name.slice(0, -3), messages: module.dict ?? module.default })
    }
  }
  return found
}

// Loading several hundred language files takes a while, so it happens once, outside the tests' time limit.
const all = await catalogs()

describe("brand rename", () => {
  test("no text of any language says OpenCode, except about OpenCode's own services", async () => {
    expect(all.length).toBeGreaterThan(300)
    const left = all.flatMap(({ root, locale, messages }) =>
      Object.entries(renameDictionary(messages))
        .filter(([key, value]) => typeof value === "string" && /open\s?code/i.test(value))
        .filter(([key]) => !KEEP.has(key) && key !== "settings.about.trademark")
        .map(([key, value]) => `${root}/${locale} ${key}: ${value}`)
        .filter((line) => !/OPENCODE_[A-Z_]+/.test(line)),
    )
    expect(left).toEqual([])
  })

  test("every key that is kept or rewritten exists", async () => {
    const english = new Set(
      all.filter((c) => c.locale === "en").flatMap((c) => Object.keys(c.messages)),
    )
    expect([...KEEP, ...Object.keys(REWRITE)].filter((key) => !english.has(key))).toEqual([])
  })

  test("a rewritten sentence keeps the placeholders of the original", async () => {
    const english = Object.assign({}, ...all.filter((c) => c.locale === "en").map((c) => c.messages))
    for (const [key, value] of Object.entries(REWRITE)) {
      const placeholders = (text: string) => [...new Set(text.match(/{{\w+}}/g) ?? [])].sort()
      expect([key, placeholders(value)]).toEqual([key, placeholders(String(english[key]))])
    }
  })
})
