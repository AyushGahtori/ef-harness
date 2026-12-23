import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { DESKTOP_NATIVE_ENGLISH } from "@opencode/app/i18n/desktop-native"
import { installedCliPath } from "./installed-cli-path"

// The installer at the repository root; this test sits five directories below it.
const installer = readFileSync(path.resolve(import.meta.dir, "../../../../../install"), "utf8")

describe("installed command name", () => {
  test("the desktop installs and reports the command as ef", () => {
    const installed = installedCliPath("/home/user")
    expect(path.basename(installed)).toBe("ef")
    expect(installed.startsWith(path.join("/home/user"))).toBe(true)
    expect(DESKTOP_NATIVE_ENGLISH["desktop.cli.installed.message"]).toContain("the 'ef' command")
  })

  test("the installer names the installed binary ef, and its alias runs ef", () => {
    expect(installer).toMatch(/^APP=ef$/m)
    expect(installer).toMatch(/^SOURCE_APP=/m)
    expect(installer).toContain('exec "$(dirname "$0")/ef" "$@"')
    expect(installer).toContain('"%~dp0ef.exe" %*')
    expect(installer).toContain('echo -e "ef            ${MUTED}# Run command${NC}"')
  })
})
