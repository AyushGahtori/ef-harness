import { describe, expect, test } from "bun:test"
import { applicationEnvironmentPatch } from "./environment-env"

describe("application environment patch", () => {
  test("a packaged run drops an inherited XDG_STATE_HOME that the login shell does not define", () => {
    const patch = applicationEnvironmentPatch({ XDG_STATE_HOME: "/from/terminal" }, { PATH: "/usr/bin" })
    expect(patch.unset).toEqual(["XDG_STATE_HOME"])
    expect(patch.set.PATH).toBe("/usr/bin")
    expect(patch.set.OPENCODE_CLIENT).toBe("desktop")
  })

  test("a packaged run keeps the shell's XDG_STATE_HOME when the shell defines one", () => {
    const patch = applicationEnvironmentPatch({}, { XDG_STATE_HOME: "/shell/state" })
    expect(patch.unset).toEqual([])
    expect(patch.set.XDG_STATE_HOME).toBe("/shell/state")
  })

  test("a dev run keeps its own XDG_STATE_HOME over the shell's, and deletes nothing", () => {
    const patch = applicationEnvironmentPatch(
      { OPENCODE_DESKTOP_REUSE_SERVER: "1", XDG_STATE_HOME: "/dev/state" },
      { XDG_STATE_HOME: "/shell/state" },
    )
    expect(patch.unset).toEqual([])
    expect(patch.set.XDG_STATE_HOME).toBe("/dev/state")
  })

  test("an isolated run keeps BUN_EXE and its reuse settings over the shell's values", () => {
    const patch = applicationEnvironmentPatch(
      { OPENCODE_DESKTOP_ISOLATED_SERVER: "1", BUN_EXE: "C:/bun/bun.exe", XDG_CONFIG_HOME: "/dev/config" },
      { BUN_EXE: "/usr/local/bin/bun", XDG_CONFIG_HOME: "/shell/config" },
    )
    expect(patch.set.BUN_EXE).toBe("C:/bun/bun.exe")
    expect(patch.set.XDG_CONFIG_HOME).toBe("/dev/config")
    expect(patch.set.OPENCODE_DESKTOP_ISOLATED_SERVER).toBe("1")
    expect(patch.unset).toEqual([])
  })

  test("a dev run leaves a launcher value unset when the launcher did not set it", () => {
    const patch = applicationEnvironmentPatch({ OPENCODE_DESKTOP_USER_DATA: "/clone" }, { PATH: "/usr/bin" })
    expect(patch.set.XDG_STATE_HOME).toBeUndefined()
    expect(patch.set.OPENCODE_DESKTOP_USER_DATA).toBe("/clone")
  })

  test("a test-root run keeps its XDG roots and database over the shell's", () => {
    const patch = applicationEnvironmentPatch(
      {
        OPENCODE_DESKTOP_TEST_ROOT: "/tmp/test-root",
        XDG_DATA_HOME: "/tmp/test-root/data",
        XDG_CACHE_HOME: "/tmp/test-root/cache",
        OPENCODE_DB: ":memory:",
      },
      { XDG_DATA_HOME: "/shell/data", XDG_CACHE_HOME: "/shell/cache", OPENCODE_DB: "/shell/state.db" },
    )
    expect(patch.unset).toEqual([])
    expect(patch.set.XDG_DATA_HOME).toBe("/tmp/test-root/data")
    expect(patch.set.XDG_CACHE_HOME).toBe("/tmp/test-root/cache")
    expect(patch.set.OPENCODE_DB).toBe(":memory:")
  })

  test("a dev run keeps the launcher's channel and profile over the shell's", () => {
    const patch = applicationEnvironmentPatch(
      { OPENCODE_DESKTOP_USER_DATA: "/clone", OPENCODE_CHANNEL: "local", EF_HARNESS_PROFILE: "/clone/profile" },
      { OPENCODE_CHANNEL: "prod", EF_HARNESS_PROFILE: "/shell/profile" },
    )
    expect(patch.set.OPENCODE_CHANNEL).toBe("local")
    expect(patch.set.EF_HARNESS_PROFILE).toBe("/clone/profile")
  })
})
