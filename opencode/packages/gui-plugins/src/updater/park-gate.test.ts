import { describe, expect, test } from "bun:test"
import { installDecision, installsAtLaunch, parkNotice } from "./park-gate"

// F20: the gate parks an update while any build is active, installs when none is, and parks when the count is unknown.

describe("installDecision", () => {
  test("installs when no build is active", () => {
    expect(installDecision({ activeBuilds: 0 })).toBe("install")
  })

  test("parks while a build is active", () => {
    expect(installDecision({ activeBuilds: 1 })).toBe("park")
    expect(installDecision({ activeBuilds: 3 })).toBe("park")
  })

  test("parks when the active build count is unknown", () => {
    expect(installDecision({ activeBuilds: undefined })).toBe("park")
  })
})

describe("installsAtLaunch", () => {
  const launch = { automatic: true, version: "0.2.0", triedVersion: "", elapsedMs: 20_000, activeBuilds: 0 }

  test("restarts into an update that is ready soon after launch", () => {
    expect(installsAtLaunch(launch)).toBe(true)
  })

  test.each([
    ["the user turned automatic installs off", { automatic: false }],
    ["a launch already tried this version", { triedVersion: "0.2.0" }],
    ["the download finished long after launch", { elapsedMs: 121_000 }],
    ["a build is running", { activeBuilds: 1 }],
    ["the build count is unknown", { activeBuilds: undefined }],
  ])("waits when %s", (_, change) => {
    expect(installsAtLaunch({ ...launch, ...change })).toBe(false)
  })
})

describe("parkNotice", () => {
  test("names the version and says when it installs", () => {
    expect(parkNotice("2.4.6")).toBe("Update 2.4.6 is ready and installs when no build is running.")
  })
})
