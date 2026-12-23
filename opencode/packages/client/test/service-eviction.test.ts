import { expect, test } from "bun:test"
import { NodeFileSystem } from "@effect/platform-node"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { ensure as ensureEffect } from "../src/effect/service"
import { ensure } from "../src/promise/service"
import { contenderPool, spawnServiceContender } from "../src/service-contender"
import { defaultEnsureTiming, withEnsureTiming } from "../src/service-timing"

// A contender that stays up and never registers, so an ensure can only end by timing out.
const neverRegisters = [process.execPath, "-e", "setInterval(() => {}, 1000)"]
// The spawn delay is long on purpose: an attempt that starts within the call did not wait for it.
const timing = { promiseTimeout: 3_000, spawnDelay: 60_000 }

function stopped(pid: number) {
  try {
    process.kill(pid, 0)
    return false
  } catch {
    return true
  }
}

async function deadPid() {
  const child = Bun.spawn([process.execPath, "-e", "0"], { stdout: "ignore", stderr: "ignore" })
  await child.exited
  return child.pid
}

function freeURL() {
  const server = Bun.serve({ port: 0, fetch: () => new Response("") })
  const url = `http://127.0.0.1:${server.port}`
  server.stop(true)
  return url
}

function registrationFile(info: Record<string, unknown>) {
  const dir = mkdtempSync(path.join(tmpdir(), "ef-evict-"))
  const file = path.join(dir, "service.json")
  writeFileSync(file, JSON.stringify(info))
  return { dir, file }
}

function attemptPid(message: string) {
  return Number(message.match(/Startup attempts:\n {2}pid (\d+): running/)?.[1])
}

test("a registration whose owner is gone is evicted, and a contender starts without the spawn delay", async () => {
  const { dir, file } = registrationFile({
    id: "gone",
    version: "2.0.0-test",
    url: freeURL(),
    pid: await deadPid(),
    password: "gone",
  })
  try {
    const error = await ensure(withEnsureTiming({ file, command: neverRegisters }, timing)).then(
      () => undefined,
      (cause: Error) => cause,
    )
    expect(error?.message).toMatch(/Startup attempts:\n {2}pid \d+: running/)
    expect(existsSync(file)).toBe(false)
    // The timed-out call stopped the attempt it started.
    expect(stopped(attemptPid(error?.message ?? ""))).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a live registration that answers as another instance is evicted", async () => {
  const other = Bun.serve({ port: 0, fetch: () => Response.json({ version: "2.0.0-test", pid: process.pid + 1 }) })
  const { dir, file } = registrationFile({
    id: "other",
    version: "2.0.0-test",
    url: `http://127.0.0.1:${other.port}`,
    pid: process.pid,
    password: "other",
  })
  try {
    const error = await ensure(withEnsureTiming({ file, command: neverRegisters }, timing)).then(
      () => undefined,
      (cause: Error) => cause,
    )
    // The mismatch note belongs to the first probe; once evicted, the last probe reports no registration.
    expect(error?.message).toContain("Timed out waiting")
    expect(error?.message).toMatch(/Startup attempts:\n {2}pid \d+: running/)
    expect(existsSync(file)).toBe(false)
    expect(stopped(attemptPid(error?.message ?? ""))).toBe(true)
  } finally {
    other.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the Effect client evicts a stale registration and stops the attempts it started", async () => {
  const { dir, file } = registrationFile({
    id: "gone",
    version: "2.0.0-test",
    url: freeURL(),
    pid: await deadPid(),
    password: "gone",
  })
  try {
    const error = await Effect.runPromise(
      Effect.flip(
        ensureEffect(withEnsureTiming({ file, command: neverRegisters }, timing)).pipe(
          Effect.provide(NodeFileSystem.layer),
        ),
      ),
    )
    expect(error.message).toMatch(/Startup attempts:\n {2}pid \d+: running/)
    expect(existsSync(file)).toBe(false)
    expect(stopped(attemptPid(error.message))).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("stopRunning stops the attempts that are still running", async () => {
  const stopTiming = { ...defaultEnsureTiming, stopPollInterval: 20, stopPollAttempts: 200 }
  const pool = contenderPool(stopTiming)
  const attempt = spawnServiceContender(process.execPath, ["-e", "setInterval(() => {}, 1000)"])
  pool.add(attempt)
  await pool.stopRunning(stopTiming)
  expect(attempt.child.exitCode !== null || attempt.child.signalCode !== null).toBe(true)
})
