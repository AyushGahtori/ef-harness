// covers: F24 — the registration rename retries while Windows holds the file, falls back to an in-place write, and leaves no temp file
import { NodeServices } from "@effect/platform-node"
import { expect, test } from "bun:test"
import { Effect, FileSystem } from "effect"
import path from "node:path"
import { ServiceRegistration } from "../src/services/service-registration"
import { it } from "../../core/test/lib/effect"

const encoded = '{"url":"http://127.0.0.1:1","pid":5}'

it.live("a rename that keeps failing is retried 50 times, then the file is written in place", () =>
  Effect.gen(function* () {
    const base = yield* FileSystem.FileSystem
    const root = yield* base.makeTempDirectoryScoped({ prefix: "ef-register-locked-" })
    const temp = path.join(root, "service-local.json.abc.tmp")
    const file = path.join(root, "service-local.json")
    let renames = 0
    const locked = {
      ...base,
      rename: () =>
        Effect.suspend(() => {
          renames += 1
          return Effect.fail(new Error("EPERM")) as never
        }),
    }
    yield* ServiceRegistration.place(temp, file, encoded).pipe(Effect.provideService(FileSystem.FileSystem, locked as never))
    expect(renames).toBe(51)
    expect(yield* base.readFileString(file)).toBe(encoded)
    expect(yield* base.exists(temp)).toBe(false)
  }).pipe(Effect.provide(NodeServices.layer)),
)

it.live("a rename that fails a few times is retried until it succeeds", () =>
  Effect.gen(function* () {
    const base = yield* FileSystem.FileSystem
    const root = yield* base.makeTempDirectoryScoped({ prefix: "ef-register-retry-" })
    const temp = path.join(root, "service-local.json.def.tmp")
    const file = path.join(root, "service-local.json")
    let renames = 0
    const flaky = {
      ...base,
      rename: (from: string, to: string) =>
        Effect.suspend(() => {
          renames += 1
          return renames <= 3 ? (Effect.fail(new Error("EPERM")) as never) : base.rename(from, to)
        }),
    }
    yield* ServiceRegistration.place(temp, file, encoded).pipe(Effect.provideService(FileSystem.FileSystem, flaky as never))
    expect(renames).toBe(4)
    expect(yield* base.readFileString(file)).toBe(encoded)
    expect(yield* base.exists(temp)).toBe(false)
  }).pipe(Effect.provide(NodeServices.layer)),
)
