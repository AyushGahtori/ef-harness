// Brand plan items that only show on a screen, kept from coming back with an update from upstream: R4, R6, R10, R21,
// R25, R32 and R34. Their logo and addresses are checked everywhere by gate.test.ts.
import { expect, test } from "bun:test"
import path from "node:path"

const packages = path.join(import.meta.dir, "../..")
const read = (file: string) => Bun.file(path.join(packages, file)).text()

test("R4: notifications use the bundled icon", async () => {
  for (const file of ["app/src/runtime/platform/web.ts", "desktop/src/renderer/platform/notifications.ts"]) {
    const source = await read(file)
    expect(source).toContain('import notificationIcon from "@opencode/brand/art/inko-512.png"')
    expect(source).toContain("icon: notificationIcon")
    expect(source).not.toMatch(/icon:\s*["'`]https?:/)
  }
  expect(await Bun.file(path.join(packages, "brand/art/inko-512.png")).exists()).toBe(true)
})

test("R6: the startup screen draws EF's face and says what is happening", async () => {
  const splash = await read("desktop/src/renderer/startup/splash.tsx")
  expect(splash).toContain('import { Splash } from "@opencode/ui/logo"')
  expect(splash).toContain("<Splash")
  expect(splash).toContain("Opening your projects")
  expect(await read("ui/src/components/logo.tsx")).toContain("faceArt(props.face)")
})

test("R10: fixed names in the code are EF's", async () => {
  expect(await read("core/src/plugin/host.ts")).toContain("session.title || brand.name")
  expect(await read("core/src/plugin/skill.ts")).toContain('Skill.Name.make("EF Harness")')
  expect(await read("ui/src/data-display/project-avatar/project-avatar.tsx")).not.toMatch(/opencode/i)
})

test("R21: the built-in skills are about EF Harness and report to its repository", async () => {
  for (const file of ["core/src/plugin/skill/report.md", "core/src/plugin/skill/opencode.md"]) {
    const text = await read(file)
    expect(text).toContain("EF Harness")
    expect(text).not.toContain("OpenCode")
    expect(text).not.toMatch(/opencode\.ai|anomalyco/i)
  }
  expect(await read("core/src/plugin/skill/report.md")).toContain("--repo ayushgahtori/ef-harness")
})

test("R25 and R34: WSL, SSH and pairing are not built in", async () => {
  const builtins = await read("gui-plugins/src/renderer.ts")
  expect(builtins).not.toMatch(/from "\.\/(wsl|ssh|pairing)/)
  expect(builtins).not.toMatch(/^\s*(wsl|ssh|pairing):/m)
  const main = await read("gui-plugins/src/main.ts")
  // Their ids stay reserved there, with no code that runs.
  expect(main).not.toMatch(/(wsl|ssh|pairing)\/main|(wsl|ssh|pairing):/)
})

test("R32: What's New reads this project's release notes", async () => {
  const source = await read("gui-plugins/src/updater/whats-new.tsx")
  expect(source).toContain("https://raw.githubusercontent.com/ayushgahtori/ef-harness/main/changelog.json")
})
