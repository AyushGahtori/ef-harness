import { describe, expect, test } from "bun:test"
import { createDesktopNativeBundle, DESKTOP_NATIVE_ENGLISH } from "./desktop-native"

describe("EF Harness branding in English desktop-native messages", () => {
  test("uses EF Harness for the product name, menus, recovery and background notice", () => {
    const bundle = createDesktopNativeBundle("en", (key) => DESKTOP_NATIVE_ENGLISH[key])

    expect(bundle.messages["desktop.menu.app"]).toBe("EF Harness")
    expect(bundle.messages["desktop.menu.documentation"]).toBe("EF Harness Documentation")
    expect(bundle.messages["desktop.menu.ariaLabel"]).toBe("EF Harness menu")
    expect(bundle.messages["desktop.recovery.loadFailed"]).toBe("EF Harness failed to load")
    expect(bundle.messages["desktop.recovery.terminated"]).toBe("EF Harness window terminated unexpectedly")
    expect(bundle.messages["desktop.recovery.unresponsive"]).toBe("EF Harness is not responding")
    expect(bundle.messages["desktop.backgroundNotice.message"]).toBe("EF Harness keeps running in the background")
    expect(bundle.messages["desktop.microphoneUsage"]).toContain("EF Harness")
  })
})
