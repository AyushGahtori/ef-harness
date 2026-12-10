import { describe, expect, test } from "bun:test"
import type { ChildProcess } from "node:child_process"
import { contenderPool, type ServiceContender } from "../src/service-contender"
import { defaultEnsureTiming } from "../src/service-timing"

describe("startup timeout diagnostics", () => {
  test("contenderPool.describe keeps evicted stderr and normalizes CRLF lines", () => {
    const pool = contenderPool(defaultEnsureTiming)
    let buffer = "first line\r\nsecond line"
    const contender: ServiceContender = {
      child: { pid: 4242, exitCode: 1, signalCode: null } as unknown as ChildProcess,
      error: () => undefined,
      exited: () => true,
      stderr: () => buffer,
      release: () => {
        buffer = ""
      },
    }

    pool.add(contender)
    pool.evict(4242)

    expect(contender.stderr()).toBe("")
    expect(pool.describe()).toEqual(["  pid 4242: exited 1\n      first line\n      second line"])
  })
})
