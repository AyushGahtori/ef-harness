// The brand gate (brand plan section 10): fails when OpenCode's addresses or logo come back, for example with an
// update from upstream. Their name in texts is checked by rename.test.ts, and in AI instructions by
// core/test/brand-prompts.test.ts.
import { expect, test } from "bun:test"
import { Glob } from "bun"
import path from "node:path"

const packages = path.join(import.meta.dir, "../..")
const shipped = ["app", "ui", "desktop", "core", "cli", "tui", "gui-plugins"]

const address = /opencode\.ai|anoma\.ly|github\.com\/(?:anomalyco|sst)\b|discord\.(?:gg|com\/invite)\//i

// The only addresses of theirs that stay, each with why. Keys are paths under packages/, or a folder ending in "/".
const allowed: Record<string, string> = {
  "app/src/settings/providers/console-extensions.ts": "OpenCode Console, their service, for people who connected it",
  "app/src/session/composer/go-limit-tray.tsx": "the limit page for people who pay for OpenCode Go",
  "app/src/providers/connect/dialog.tsx": "signing in to OpenCode Console",
  "core/src/console-access.ts": "OpenCode Console's server",
  "core/src/model-resolver.ts": "recognises requests to their Zen service",
  "core/src/models-dev.ts": "the public model list, until EF hosts its own copy (R27)",
  "ui/src/theme/": "the theme files' schema identifier, never contacted",
  "desktop/resources/THIRD_PARTY_LICENSES.md": "licence notices",
  "core/src/plugin/skill/opencode-api.md": "a generated reference the app does not load",
  "core/src/config/ef-defaults.ts": "the settings format description, read by code editors",
  "cli/src/config/schema.ts": "the settings format description, read by code editors",
  "cli/src/services/updater.ts": "unreachable in EF builds: upgrade.test.ts proves the copy inside EF never looks",
  "tui/src/theme/assets/": "the theme files' schema identifier, never contacted",
  "tui/src/parsers-config.ts": "syntax grammars they publish, downloaded as they are",
  "tui/src/util/usage-limits.ts": "the limit page for people who use OpenCode Console",
}

function skipped(file: string) {
  return (
    /(^|\/)(lab|node_modules|dist|out|test|tests|fixtures|e2e|component-tests|test-browser)\//.test(file) ||
    /\.(test|spec|lab|stories|fixture)\.[a-z]+$|\.lab\/|storybook/.test(file) ||
    /(^|\/)i18n\//.test(file) ||
    /(^|\/)(AGENTS\.md|snapshot\.txt)$/.test(file)
  )
}

async function files() {
  const found: string[] = []
  for (const name of shipped) {
    for await (const file of new Glob("{src,resources,public}/**/*.{ts,tsx,js,json,txt,md,html,css,nsh,xml,desktop}").scan(
      { cwd: path.join(packages, name) },
    )) {
      const relative = `${name}/${file.replaceAll("\\", "/")}`
      if (!skipped(relative)) found.push(relative)
    }
  }
  return found
}

// Comments are not shipped to the user's eyes.
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1")

test("no address of OpenCode's outside the listed exceptions", async () => {
  const all = await files()
  expect(all.length).toBeGreaterThan(500)
  const hits: string[] = []
  for (const file of all) {
    if (Object.keys(allowed).some((key) => file === key || (key.endsWith("/") && file.startsWith(key)))) continue
    const text = await Bun.file(path.join(packages, file)).text()
    const code = /\.(ts|tsx|js)$/.test(file) ? withoutComments(text) : text
    for (const [index, line] of code.split("\n").entries()) {
      if (address.test(line)) hits.push(`${file}:${index + 1}  ${line.trim().slice(0, 110)}`)
    }
  }
  expect(hits).toEqual([])
}, 120_000)

test("OpenCode's logo shapes are gone", async () => {
  const before = Bun.spawnSync(["git", "show", "HEAD:packages/ui/src/components/logo.tsx"], { cwd: packages })
  const shapes = [...before.stdout.toString().matchAll(/\sd="([^"]{20,})"/g)].map((match) => match[1])
  const hits: string[] = []
  for (const file of await files()) {
    const text = await Bun.file(path.join(packages, file)).text()
    if (shapes.some((shape) => text.includes(shape))) hits.push(file)
  }
  expect(hits).toEqual([])
}, 120_000)
