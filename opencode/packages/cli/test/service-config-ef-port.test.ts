import { expect, test } from "bun:test"
import { ServiceConfig } from "../src/services/service-config"

// EF Harness keeps its own managed-service port: the stock channel port plus 2. A stock OpenCode service and an EF
// service on the same machine therefore never claim the same port. Windows keeps the 0x7000 remap for both.
test("EF managed-service ports sit beside the stock ports on every channel", () => {
  expect(ServiceConfig.defaultPort("latest", "linux", "ef")).toBe(0xc0e0)
  expect(ServiceConfig.defaultPort("latest", "linux")).toBe(0xc0de)
  expect(ServiceConfig.defaultPort("local", "linux", "ef")).toBe(0xc0e1)
  expect(ServiceConfig.defaultPort("latest", "win32", "ef")).toBe(0x70e0)
  expect(ServiceConfig.defaultPort("latest", "win32")).toBe(0x70de)
  expect(ServiceConfig.defaultPort("preview-a", "linux", "ef")).not.toBe(
    ServiceConfig.defaultPort("preview-a", "linux"),
  )
})

test("a source run with no build define keeps the stock ports", () => {
  expect(ServiceConfig.defaultPort("latest", "linux")).toBe(0xc0de)
  expect(ServiceConfig.defaultPort("latest", "win32")).toBe(0x70de)
})
