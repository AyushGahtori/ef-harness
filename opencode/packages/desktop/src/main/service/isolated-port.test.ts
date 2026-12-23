import { describe, expect, test } from "bun:test"
import { isolatedServiceArgs, isolatedServicePort } from "./isolated-port"

describe("isolated service port", () => {
  test("stays in the ephemeral range and is stable for one profile", () => {
    const dir = "C:/Users/me/AppData/Local/Temp/opencode-desktop-dev-1a2b3c4d"
    const port = isolatedServicePort(dir)
    expect(port).toBeGreaterThanOrEqual(49_152)
    expect(port).toBeLessThan(65_152)
    expect(isolatedServicePort(dir)).toBe(port)
  })

  test("gives two profiles different ports, so they never collide on one", () => {
    const first = isolatedServicePort("C:/tmp/opencode-desktop-dev-aaaaaaaa")
    const second = isolatedServicePort("C:/tmp/opencode-desktop-dev-bbbbbbbb")
    expect(first).not.toBe(second)
  })

  test("never uses the retired fixed port 3084", () => {
    for (const dir of ["a", "b", "c", "C:/x", "C:/y"]) expect(isolatedServicePort(dir)).not.toBe(3084)
  })

  test("builds the serve arguments with the bind host and the profile's port", () => {
    const dir = "C:/tmp/profile"
    expect(isolatedServiceArgs(dir)).toEqual([
      "--hostname",
      "0.0.0.0",
      "--port",
      String(isolatedServicePort(dir)),
    ])
  })
})
