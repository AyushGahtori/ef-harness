// covers: F25 — the config takes its own file name when it shares a folder with the registration, so a config write never replaces a registration
import { NodeServices } from "@effect/platform-node"
import { Global } from "@opencode/util/global"
import { expect, test } from "bun:test"
import { Effect, FileSystem } from "effect"
import path from "node:path"
import { ServiceConfig } from "../src/services/service-config"
import { it } from "../../core/test/lib/effect"

test("the config file name differs only when config and state share a folder", () => {
  expect(ServiceConfig.configFileName("service-local.json", "/a", "/a")).toBe("service-local.config.json")
  expect(ServiceConfig.configFileName("service-local.json", "/a/config", "/a/state")).toBe("service-local.json")
})

it.live("writing the config leaves a registration in the same folder untouched", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "ef-config-collision-" })
    const registration = path.join(root, ServiceConfig.filename())
    const record = JSON.stringify({ id: "x", version: "v", url: "http://127.0.0.1:1", pid: 999999 })
    yield* fs.writeFileString(registration, record)
    yield* Effect.gen(function* () {
      expect(yield* ServiceConfig.registrationFile()).toBe(registration)
      // password() writes only the config file; set() would stop the service, which signals and removes the registration.
      yield* ServiceConfig.password()
      expect(yield* fs.readFileString(registration)).toBe(record)
    }).pipe(Effect.provideService(Global.Service, Global.make({ config: root, state: root })))
  }).pipe(Effect.provide(NodeServices.layer)),
)
