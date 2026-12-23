import { describe, expect, test } from "bun:test"
import type { BackendSnapshot } from "../harnessd-status"
import { createExitGuard, type ExitChoice, type ExitGuardDeps } from "./ef-exit"

const online = (building: boolean): BackendSnapshot => ({
  state: "online",
  building,
  activeWorkers: building ? 2 : 0,
  needsYou: 0,
  projectName: building ? "Swipe Shop" : "",
  reason: "",
})

function fixture(options: { snapshot: BackendSnapshot | Error; choice?: ExitChoice; stopFails?: boolean; pauseFails?: boolean }) {
  const calls: string[] = []
  const deps: ExitGuardDeps = {
    summary: async () => {
      calls.push("summary")
      if (options.snapshot instanceof Error) throw options.snapshot
      return options.snapshot
    },
    ask: async () => {
      calls.push("ask")
      return options.choice ?? "cancel"
    },
    pauseAll: async () => {
      calls.push("pause")
      if (options.pauseFails) throw new Error("refused")
    },
    stopDaemon: async () => {
      calls.push("stop")
      if (options.stopFails) throw new Error("no answer")
    },
    quit: () => calls.push("quit"),
    log: (message) => calls.push(`log:${message}`),
  }
  const guard = createExitGuard(deps)
  return { guard, calls, settle: () => new Promise((resolve) => setTimeout(resolve, 5)) }
}

describe("exit guard", () => {
  test("no build: stops the daemon and quits, without asking", async () => {
    const f = fixture({ snapshot: online(false) })
    expect(f.guard.holdsQuit()).toBe(true)
    await f.settle()
    expect(f.calls).toEqual(["summary", "stop", "quit"])
    expect(f.guard.holdsQuit()).toBe(false)
  })

  test("a daemon that is not running: quits at once", async () => {
    const f = fixture({ snapshot: new Error("connect ENOENT") })
    f.guard.holdsQuit()
    await f.settle()
    expect(f.calls).toEqual(["summary", "quit"])
  })

  test("a build is running and the person keeps it running: only the app closes", async () => {
    const f = fixture({ snapshot: online(true), choice: "keep" })
    f.guard.holdsQuit()
    await f.settle()
    expect(f.calls).toEqual(["summary", "ask", "quit"])
  })

  test("a build is running and the person pauses: pause, stop, then quit", async () => {
    const f = fixture({ snapshot: online(true), choice: "pause" })
    f.guard.holdsQuit()
    await f.settle()
    expect(f.calls).toEqual(["summary", "ask", "pause", "stop", "quit"])
  })

  test("cancel keeps the app open, and the next quit asks again", async () => {
    const f = fixture({ snapshot: online(true), choice: "cancel" })
    f.guard.holdsQuit()
    await f.settle()
    expect(f.calls).toEqual(["summary", "ask"])
    f.guard.holdsQuit()
    await f.settle()
    expect(f.calls).toEqual(["summary", "ask", "summary", "ask"])
  })

  test("a second quit request while it is checking waits instead of starting another check", async () => {
    const f = fixture({ snapshot: online(false) })
    expect(f.guard.holdsQuit()).toBe(true)
    expect(f.guard.holdsQuit()).toBe(true)
    await f.settle()
    expect(f.calls.filter((call) => call === "summary")).toHaveLength(1)
  })

  test("a stop or pause that fails never traps the person: it is logged and the app quits", async () => {
    const f = fixture({ snapshot: online(true), choice: "pause", pauseFails: true, stopFails: true })
    f.guard.holdsQuit()
    await f.settle()
    expect(f.calls).toEqual(["summary", "ask", "pause", "log:pausing before quit failed", "stop", "log:stopping harnessd before quit failed", "quit"])
  })
})
