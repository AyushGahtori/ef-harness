import { NodeFileSystem } from "@effect/platform-node"
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { ensure as ensureEffect } from "../src/effect/service"
import { ensure as ensurePromise } from "../src/promise/service"
import { describeProbe, timeoutError } from "../src/service-probe"
import { withEnsureTiming } from "../src/service-timing"

const dirs: string[] = []
const FIRST_LINE = "Timed out waiting for the background service to start"

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// A contender that stays alive and never writes a registration, so every attempt runs out of time.
function silentStart() {
  const dir = mkdtempSync(join(tmpdir(), "ef-startup-timeout-"))
  dirs.push(dir)
  const file = join(dir, "service.json")
  const options = withEnsureTiming(
    { file, command: [process.execPath, "-e", "setInterval(() => {}, 1000)"] },
    { promiseTimeout: 600, pollInterval: 10, requestTimeout: 200 },
  )
  return { file, options }
}

describe("startup timeout diagnostics match across clients", () => {
  test("the Promise and Effect clients fail with the same first line and the same probe", async () => {
    const promise = silentStart()
    const effect = silentStart()
    const promiseError = await ensurePromise(promise.options).then(
      () => undefined,
      (error: unknown) => error,
    )
    const effectError = await Effect.runPromise(
      ensureEffect(effect.options).pipe(Effect.provide(NodeFileSystem.layer), Effect.flip),
    )
    expect(promiseError).toBeInstanceOf(Error)
    expect(effectError).toBeInstanceOf(Error)
    const promiseLines = (promiseError as Error).message.split("\n")
    const effectLines = (effectError as Error).message.split("\n")
    expect(promiseLines[0]).toBe(FIRST_LINE)
    expect(effectLines[0]).toBe(FIRST_LINE)
    expect(promiseLines[1]).toBe(`Last probe: no registration at ${promise.file}`)
    expect(effectLines[1]).toBe(`Last probe: no registration at ${effect.file}`)
    expect(promiseLines[2]).toBe("Startup attempts:")
    expect(effectLines[2]).toBe("Startup attempts:")
  })
})

describe("startup timeout message", () => {
  test("describeProbe names each probe outcome", () => {
    const info = { url: "http://127.0.0.1:1", pid: 1 }
    expect(describeProbe("/s.json", { info: undefined, service: undefined, timedOut: false })).toBe(
      "no registration at /s.json",
    )
    expect(describeProbe("/s.json", { info, service: undefined, timedOut: true })).toBe(
      "registered at http://127.0.0.1:1, but /api/info did not answer before the request timeout",
    )
    expect(describeProbe("/s.json", { info, service: undefined, timedOut: false })).toContain(
      "did not match this instance",
    )
  })

  test("timeoutError keeps the first line and says when no attempt started", () => {
    const none = timeoutError([], "no registration at /s.json").message.split("\n")
    expect(none).toEqual([
      FIRST_LINE,
      "Last probe: no registration at /s.json",
      "Startup attempts: none started",
    ])
    const one = timeoutError(["attempt 1: pid 7 running"], "no registration at /s.json").message.split("\n")
    expect(one[2]).toBe("Startup attempts:")
    expect(one[3]).toBe("attempt 1: pid 7 running")
  })
})
